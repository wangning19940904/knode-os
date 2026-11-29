import path from 'node:path';
import type { AppContext } from '../context.js';
import { search } from '../search/search.js';
import { tableFactsForAsk } from '../search/table-facts.js';
import { queryClaims } from '../store/claims.js';
import { NO_FILTER, NO_TEMPORAL, type ResolvedScopeFilter, type ResolvedTemporal } from '../store/resolver.js';
import { toDateString } from '../store/temporal.js';
import { matchEntities, type PackEntity } from './pack.js';

export interface PreflightEntity {
  id: string;
  name: string;
  type: string;
  aliases: string[];
  wikiPath: string | null;
  mentionCount: number;
  claimCount: number;
}

export interface PreflightRelation {
  source: string;
  type: string;
  target: string;
}

export interface PreflightDirectory {
  dir: string;
  hits: number;
}

export interface PreflightFile {
  path: string;
  title: string | null;
  score: number;
  channels: string[];
  docDate: string | null;
  snippet: string;
}

export interface PreflightClaim {
  subject: string;
  statement: string;
  date: string | null;
  validFrom: string | null;
  validTo: string | null;
  status: string;
  superseded: boolean;
  sourcePath: string | null;
}

export interface PreflightTableFact {
  subject: string;
  statement: string;
  date: string | null;
  sourcePath: string | null;
}

export interface PreflightMap {
  question: string;
  entities: PreflightEntity[];
  relations: PreflightRelation[];
  directories: PreflightDirectory[];
  files: PreflightFile[];
  claims: PreflightClaim[];
  totalMatchedClaims: number;
  tableFacts: PreflightTableFact[];
  elapsedMs: number;
}

export interface PreflightOptions {
  maxEntities?: number;
  maxRelations?: number;
  maxFiles?: number;
  maxClaims?: number;
  maxTableFacts?: number;
  maxChars?: number;
  temporal?: ResolvedTemporal;
  filter?: ResolvedScopeFilter;
}

const DEFAULT_MAX_ENTITIES = 6;
const DEFAULT_MAX_RELATIONS = 8;
const DEFAULT_MAX_FILES = 10;
const DEFAULT_MAX_CLAIMS = 8;
const DEFAULT_MAX_TABLE_FACTS = 8;
const DEFAULT_MAX_CHARS = 3000;

function compactSnippet(text: string, limit = 100): string {
  const cleaned = text.replace(/\s+/g, ' ').trim();
  return cleaned.length > limit ? `${cleaned.slice(0, limit - 1)}…` : cleaned;
}

function channelLabels(signals: { vector?: number; keyword?: number; graph?: number; bridge?: number }): string[] {
  const out: string[] = [];
  if (signals.keyword && signals.keyword > 0) out.push('lexical');
  if (signals.vector && signals.vector > 0) out.push('semantic');
  if ((signals.graph && signals.graph > 0) || (signals.bridge && signals.bridge > 0)) out.push('graph');
  return out.length ? out : ['hybrid'];
}

function parentDirOf(filePath: string): string {
  const normalized = filePath.replace(/\\/g, '/');
  const dir = path.posix.dirname(normalized);
  return dir === '.' ? './' : `${dir}/`;
}

function questionTermsForRanking(question: string): string[] {
  const raw = question.toLowerCase().match(/[a-z0-9_.-]{2,}|[\u4e00-\u9fff]{2,}/g) ?? [];
  return [...new Set(raw)];
}

function claimRelevance(statement: string, terms: readonly string[]): number {
  if (!terms.length) return 0;
  const lowered = statement.toLowerCase();
  let hits = 0;
  for (const term of terms) {
    if (lowered.includes(term)) hits += 1;
  }
  return hits;
}

async function fetchEntityClaimCounts(ctx: AppContext, entityIds: string[]): Promise<Map<string, number>> {
  const counts = new Map<string, number>();
  if (!entityIds.length) return counts;
  const rows = await ctx.store
    .query<{ subject_id: string; cnt: number }>(
      `SELECT subject_id, count(*)::int AS cnt FROM claims WHERE tx_to IS NULL AND subject_id = ANY($1::text[]) GROUP BY subject_id`,
      [entityIds],
    )
    .catch(() => []);
  for (const row of rows) counts.set(row.subject_id, Number(row.cnt) || 0);
  return counts;
}

async function fetchOneHopRelations(ctx: AppContext, entityIds: string[], limit: number): Promise<PreflightRelation[]> {
  if (!entityIds.length || limit <= 0) return [];
  const rows = await ctx.store
    .query<{ source_name: string; type: string; target_name: string }>(
      `SELECT es.name AS source_name, r.type, et.name AS target_name
       FROM relations r
       JOIN entities es ON es.id = r.source_id AND es.tx_to IS NULL
       JOIN entities et ON et.id = r.target_id AND et.tx_to IS NULL
       WHERE r.tx_to IS NULL AND (r.source_id = ANY($1::text[]) OR r.target_id = ANY($1::text[]))
       ORDER BY r.weight DESC NULLS LAST, r.created_at DESC NULLS LAST
       LIMIT $2`,
      [entityIds, limit * 2],
    )
    .catch(() => []);
  const seen = new Set<string>();
  const out: PreflightRelation[] = [];
  for (const row of rows) {
    const key = `${row.source_name}|${row.type}|${row.target_name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ source: row.source_name, type: row.type, target: row.target_name });
    if (out.length >= limit) break;
  }
  return out;
}

async function fetchRelevantClaims(
  ctx: AppContext,
  question: string,
  entities: readonly PackEntity[],
  limit: number,
  temporal: ResolvedTemporal,
  filter: ResolvedScopeFilter,
): Promise<{ claims: PreflightClaim[]; total: number }> {
  if (limit <= 0) return { claims: [], total: 0 };
  const terms = questionTermsForRanking(question);
  const prioritized = [...entities].sort((left, right) => left.mentionCount - right.mentionCount);
  const specificNames = prioritized.slice(0, 3).map((entity) => entity.name.toLowerCase());
  const collected: (PreflightClaim & { specificity: number })[] = [];
  const seenIds = new Set<string>();
  let total = 0;

  for (const entity of prioritized.slice(0, 4)) {
    const res = await queryClaims(ctx.store, {
      subject: entity.id,
      includeSuperseded: true,
      limit: 40,
      temporal,
      filter,
    }).catch(() => null);
    if (!res) continue;
    total += res.matched;
    const entitySpecificity = 1 / Math.log2(Math.max(2, entity.mentionCount + 2));
    for (const claim of res.claims) {
      if (seenIds.has(claim.id)) continue;
      seenIds.add(claim.id);
      const lowered = claim.statement.toLowerCase();
      const coMentionBonus = specificNames.filter((name) => name.length >= 2 && lowered.includes(name)).length;
      collected.push({
        subject: claim.subject,
        statement: claim.statement,
        date: claim.date,
        validFrom: toDateString(claim.validFrom),
        validTo: toDateString(claim.validTo),
        status: claim.status,
        superseded: claim.superseded,
        sourcePath: claim.sourcePath,
        specificity: entitySpecificity + coMentionBonus * 0.5,
      });
    }
  }

  collected.sort((left, right) => {
    const rightScore = claimRelevance(right.statement, terms) + right.specificity;
    const leftScore = claimRelevance(left.statement, terms) + left.specificity;
    if (Math.abs(rightScore - leftScore) > 1e-6) return rightScore - leftScore;
    if (left.superseded !== right.superseded) return left.superseded ? 1 : -1;
    const leftDate = left.date ?? left.validFrom ?? '';
    const rightDate = right.date ?? right.validFrom ?? '';
    return rightDate.localeCompare(leftDate);
  });

  const perSubjectCap = prioritized.length >= 2 ? Math.max(2, Math.ceil(limit / 2)) : limit;
  const perSubject = new Map<string, number>();
  const picked: PreflightClaim[] = [];
  for (const item of collected) {
    const used = perSubject.get(item.subject) ?? 0;
    if (used >= perSubjectCap && picked.length + (collected.length - picked.length) > limit) continue;
    perSubject.set(item.subject, used + 1);
    const { specificity: _ignored, ...clean } = item;
    picked.push(clean);
    if (picked.length >= limit) break;
  }
  return { claims: picked, total };
}

/**
 * Zero-LLM pre-flight knowledge map for coding agents: resolves entities/aliases,
 * 1-hop relations, candidate directories, top hybrid+graph files, key claims, and
 * structured table facts so an agent skips blind exploration before rg/cat.
 */
export async function buildPreflightMap(
  ctx: AppContext,
  question: string,
  opts: PreflightOptions = {},
): Promise<PreflightMap> {
  const started = Date.now();
  const maxEntities = opts.maxEntities ?? DEFAULT_MAX_ENTITIES;
  const maxRelations = opts.maxRelations ?? DEFAULT_MAX_RELATIONS;
  const maxFiles = opts.maxFiles ?? DEFAULT_MAX_FILES;
  const maxClaims = opts.maxClaims ?? DEFAULT_MAX_CLAIMS;
  const maxTableFacts = opts.maxTableFacts ?? DEFAULT_MAX_TABLE_FACTS;
  const temporal = opts.temporal ?? NO_TEMPORAL;
  const filter = opts.filter ?? NO_FILTER;

  const [matchedEntities, searchHits] = await Promise.all([
    matchEntities(ctx, question, maxEntities, { temporal, filter }).catch(() => [] as PackEntity[]),
    search(ctx.store, ctx.embedder, question, {
      k: Math.max(maxFiles + 6, 14),
      mode: 'sag',
      heat: ctx.config.heat,
      sag: ctx.config.retrieval.sag,
      asOf: temporal.txTime ?? undefined,
      filter,
      track: false,
    }).catch(() => []),
  ]);

  const entityIds = matchedEntities.map((entity) => entity.id);
  const subjects = matchedEntities.map((entity) => ({
    id: entity.id,
    ids: [entity.id],
    text: entity.name,
    concept: entity.type === 'concept',
  }));
  const hitPaths = [...new Set(searchHits.map((hit) => hit.path))];

  const [claimCounts, relations, claimBundle, tableBundle] = await Promise.all([
    fetchEntityClaimCounts(ctx, entityIds),
    fetchOneHopRelations(ctx, entityIds, maxRelations),
    fetchRelevantClaims(ctx, question, matchedEntities, maxClaims, temporal, filter),
    tableFactsForAsk(ctx.store, question, subjects, { embedder: ctx.embedder, paths: hitPaths }).catch(() => null),
  ]);

  const entities: PreflightEntity[] = matchedEntities.map((entity) => ({
    id: entity.id,
    name: entity.name,
    type: entity.type,
    aliases: entity.aliases.slice(0, 6),
    wikiPath: entity.wikiPath,
    mentionCount: entity.mentionCount,
    claimCount: claimCounts.get(entity.id) ?? 0,
  }));

  const dirCounts = new Map<string, number>();
  const fileMap = new Map<string, PreflightFile>();
  for (const hit of searchHits) {
    const dir = parentDirOf(hit.path);
    dirCounts.set(dir, (dirCounts.get(dir) ?? 0) + 1);
    if (!fileMap.has(hit.path) && fileMap.size < maxFiles) {
      fileMap.set(hit.path, {
        path: hit.path,
        title: hit.title,
        score: Number(hit.score.toFixed(4)),
        channels: channelLabels(hit.signals),
        docDate: hit.docDate ?? null,
        snippet: compactSnippet(hit.content, 95),
      });
    }
  }

  const directories: PreflightDirectory[] = [...dirCounts.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
    .slice(0, 6)
    .map(([dir, hits]) => ({ dir, hits }));

  const tableFacts: PreflightTableFact[] = (tableBundle?.facts ?? [])
    .slice(0, maxTableFacts)
    .map((fact) => ({
      subject: fact.subject,
      statement: fact.statement,
      date: fact.date ?? null,
      sourcePath: fact.path ?? null,
    }));

  return {
    question,
    entities,
    relations,
    directories,
    files: [...fileMap.values()],
    claims: claimBundle.claims,
    totalMatchedClaims: claimBundle.total,
    tableFacts,
    elapsedMs: Date.now() - started,
  };
}

/** Render a PreflightMap as a compact, char-bounded Markdown guide for Turn 0 prompt injection. */
export function formatPreflightMap(map: PreflightMap, maxChars = DEFAULT_MAX_CHARS): string {
  const hasContent =
    map.entities.length > 0 ||
    map.files.length > 0 ||
    map.claims.length > 0 ||
    map.tableFacts.length > 0;
  if (!hasContent) return '';

  const lines: string[] = [
    '## Preflight Knowledge Map (starting index only — not exhaustive)',
    'Use these resolved entities, directories, and ranked paths to jump directly into verification (`cat`/`sed`/`rg`). For full lists, counts, timelines, or absence checks, verify across the whole directory with `rg` or `knode_claims`/`knode_query`.',
  ];

  if (map.entities.length > 0) {
    lines.push('', '**Entities & Wiki**');
    for (const entity of map.entities) {
      const aliasPart = entity.aliases.length ? ` (aliases: ${entity.aliases.join(', ')})` : '';
      const wikiPart = entity.wikiPath ? ` -> \`${entity.wikiPath}\`` : '';
      const countPart = entity.claimCount > 0 ? ` [${entity.claimCount} claims]` : '';
      lines.push(`- ${entity.name} [${entity.type}]${aliasPart}${wikiPart}${countPart}`);
    }
  }

  if (map.relations.length > 0) {
    lines.push('', '**Graph Relations (1-hop)**');
    lines.push(`- ${map.relations.map((rel) => `${rel.source} --${rel.type}--> ${rel.target}`).join('; ')}`);
  }

  if (map.directories.length > 0) {
    lines.push('', '**Candidate Directories**');
    lines.push(`- ${map.directories.map((entry) => `\`${entry.dir}\` (${entry.hits})`).join(', ')}`);
  }

  if (map.files.length > 0) {
    lines.push('', '**Top Candidate Files**');
    for (const file of map.files) {
      const tag = file.channels.join('+');
      const datePart = file.docDate ? ` (${file.docDate})` : '';
      lines.push(`- \`${file.path}\`${datePart} [${tag}]: ${file.snippet}`);
    }
  }

  if (map.tableFacts.length > 0) {
    lines.push('', '**Matched Table Facts**');
    for (const fact of map.tableFacts) {
      const srcPart = fact.sourcePath ? ` (\`${fact.sourcePath}\`)` : '';
      lines.push(`- ${compactSnippet(fact.statement, 140)}${srcPart}`);
    }
  }

  if (map.claims.length > 0) {
    const suffix = map.totalMatchedClaims > map.claims.length ? ` (showing ${map.claims.length} of ${map.totalMatchedClaims} — query \`knode_claims\` for full set)` : '';
    lines.push('', `**Key Claims${suffix}**`);
    for (const claim of map.claims) {
      const dateLabel = claim.date ?? (claim.validFrom || claim.validTo ? `${claim.validFrom ?? '?'}..${claim.validTo ?? ''}` : '');
      const datePart = dateLabel ? `[${dateLabel}] ` : '';
      const flags = [claim.superseded ? 'superseded' : '', claim.status !== 'fact' ? claim.status : ''].filter(Boolean).join(',');
      const flagPart = flags ? ` (${flags})` : '';
      const srcPart = claim.sourcePath ? ` — \`${claim.sourcePath}\`` : '';
      lines.push(`- ${datePart}${claim.subject}: ${compactSnippet(claim.statement, 110)}${flagPart}${srcPart}`);
    }
  }

  const joined = lines.join('\n');
  if (joined.length <= maxChars) return joined;
  return `${joined.slice(0, maxChars - 24).trimEnd()}\n… (map truncated)`;
}
