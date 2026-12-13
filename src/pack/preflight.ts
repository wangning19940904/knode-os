import path from 'node:path';
import type { AppContext } from '../context.js';
import { isGenericSelfReference } from '../graph/normalize.js';
import { classifyQuestion, isChainQuestion } from '../search/route.js';
import { pathMatchesSources, resolveQuestionScopeFilter, stripScopePreamble } from '../search/scope-prefix.js';
import { search } from '../search/search.js';
import { secondRound } from '../search/second.js';
import { tableFactsForAsk } from '../search/table-facts.js';
import { walkRelations } from '../search/walk.js';
import { queryClaims } from '../store/claims.js';
import { corpusCoverageSummary, formatCoverageNote } from '../store/coverage.js';
import { toVectorLiteral, VECTOR_TYPE } from '../store/db.js';
import { NO_TEMPORAL, type ResolvedScopeFilter, type ResolvedTemporal } from '../store/resolver.js';
import { toDateString } from '../store/temporal.js';
import { collectEscalations } from '../wiki/corpus-views.js';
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

export interface PreflightHop2Path {
  chain: string;
  via: string;
  viaWikiPath: string | null;
  targetWikiPath?: string | null;
  isBridge: boolean;
}

export interface PreflightWalkStep {
  hop: number;
  source: string;
  type: string;
  target: string;
  path: string | null;
}

export interface PreflightCommunity {
  path: string;
  title: string | null;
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
  conflict?: boolean;
  renameHistory?: boolean;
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
  hop2Paths?: PreflightHop2Path[];
  walkSteps?: PreflightWalkStep[];
  communities?: PreflightCommunity[];
  corpusDocCount?: number;
  coverageNote?: string;
  escalations?: string[];
  directories: PreflightDirectory[];
  files: PreflightFile[];
  claims: PreflightClaim[];
  totalMatchedClaims: number;
  tableFacts: PreflightTableFact[];
  tableCoverage?: {
    requestedSubjects: number;
    matchedSubjects: number;
    missingSubjects: string[];
  };
  scopePrefixes?: string[];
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
const DEFAULT_MAX_CHARS = 3600;
const MULTIHOP_MAX_CHARS = 4400;
const SEMANTIC_ENTITY_FLOOR = 0.62;
const RENAME_HISTORY_RE =
  /\b(?:renamed|formerly(?:\s+known\s+as)?|previously(?:\s+known\s+as)?|originally(?:\s+(?:called|named|known\s+as))?|rebranded|changed\s+(?:its|their)\s+name|known\s+as\s+.{1,40}\s+(?:until|before|from)|predecessor|succeeded\s+by)\b|更名为|改名为|原名|曾用名|前身为|此前名为|改为现名/i;
const RENAME_ATTR_RE = /^(?:name|former_name|previous_name|alias|aliases|rename|identity|title|名称|原名|曾用名|更名)$/i;
const HUB_MENTION_CAP = 500;
const NON_TICKER_ACRONYMS = new Set([
  'USD', 'EUR', 'RMB', 'CNY', 'HKD', 'GBP', 'JPY', 'FY', 'Q1', 'Q2', 'Q3', 'Q4',
  'YOY', 'QOQ', 'MOM', 'ROE', 'ROA', 'EPS', 'PE', 'PB', 'PS', 'EV', 'FCF', 'CAPEX',
  'EBITDA', 'EBIT', 'GAAP', 'IFRS', 'SEC', 'IPO', 'USA', 'UK', 'PRC', 'GDP', 'CPI',
  'CEO', 'CFO', 'CTO', 'COO', 'VP', 'AI', 'IT', 'ML', 'LLM', 'API', 'SQL', 'PDF',
  'UTC', 'GMT', 'AND', 'THE', 'FOR', 'NOT', 'ALL', 'ANY', 'ARE', 'WAS', 'HAS', 'HAD',
  'WHO', 'HOW', 'WHY', 'PER', 'NET', 'INC', 'LTD', 'LLC', 'PLC', 'CORP',
]);

/** Extract explicit stock codes (6-digit CN codes or comma-delimited US ticker lists) named in a question. */
export function extractExplicitSubjectCodes(question: string): string[] {
  const codes = new Set<string>();
  for (const match of question.matchAll(/(?<![A-Za-z0-9])(?:00|30|60|68|83|87|43|92)\d{4}(?![A-Za-z0-9])/g)) {
    codes.add(match[0]);
  }
  for (const run of question.matchAll(/(?<![A-Za-z0-9])[A-Z]{2,5}(?:\s*[,，、/]\s*[A-Z]{2,5}){1,}(?![A-Za-z0-9])/g)) {
    const tokens = run[0].split(/\s*[,，、/]\s*/).filter((tok) => tok.length >= 2 && tok.length <= 5 && !NON_TICKER_ACRONYMS.has(tok));
    if (tokens.length >= 2) {
      for (const tok of tokens) codes.add(tok);
    }
  }
  return [...codes].slice(0, 32);
}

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

export function isGlobalOrAggregationQuestion(question: string): boolean {
  if (/所有|全部|列出|列举|统计|汇总|哪些|共有|多少家|对比|比较|排序|总览|概览|总结|清单|缺席|没有更新|矛盾|不一致|阐述|梳理|概述|影响|后果|主要事件|发展历程/.test(question)) {
    return true;
  }
  return /\b(?:all|every|list|summarize|summary|overview|compare|rank|aggregate|count|how many|across|disagree|conflict|missing|without|zero|describe|characterize|outline|key events|major|various|scope|consequences|developments|how have|reshape)\b/i.test(question);
}

async function fetchSemanticEntities(
  ctx: AppContext,
  question: string,
  existingIds: ReadonlySet<string>,
  limit: number,
  queryVector?: number[],
): Promise<PackEntity[]> {
  if (limit <= 0) return [];
  if (ctx.config.embedding.provider === 'local' || ctx.embedder.model === 'local-hash-v1') return [];
  try {
    const vec = queryVector ?? (await ctx.embedder.embed([question.slice(0, 500)]))[0];
    if (!vec?.length) return [];
    const rows = await ctx.store
      .query<{
        id: string;
        name: string;
        type: string;
        description: string;
        aliases: unknown;
        wiki_path: string | null;
        mention_count: number;
        sim: number;
      }>(
        `SELECT e.id, e.name, e.type, e.description, e.aliases, e.wiki_path, e.mention_count,
                (1 - (ee.embedding <=> $1::${VECTOR_TYPE}))::float AS sim
         FROM entity_embeddings ee
         JOIN entities e ON e.id = ee.entity_id AND e.tx_to IS NULL AND e.canonical_id IS NULL
         WHERE e.type <> 'concept'
         ORDER BY ee.embedding <=> $1::${VECTOR_TYPE}
         LIMIT $2`,
        [toVectorLiteral(vec), limit + existingIds.size + 4],
      )
      .catch(() => []);
    const out: PackEntity[] = [];
    for (const row of rows) {
      if (row.sim < SEMANTIC_ENTITY_FLOOR) continue;
      if (existingIds.has(row.id) || isGenericSelfReference(row.name)) continue;
      out.push({
        id: row.id,
        name: row.name,
        type: row.type,
        description: row.description ?? '',
        aliases: Array.isArray(row.aliases) ? (row.aliases as unknown[]).filter((a): a is string => typeof a === 'string') : [],
        wikiPath: row.wiki_path,
        mentionCount: Number(row.mention_count) || 0,
      });
      if (out.length >= limit) break;
    }
    return out;
  } catch {
    return [];
  }
}

async function fetchChunkSeedEntityIds(
  ctx: AppContext,
  chunkIds: readonly string[],
  hitPaths: readonly string[],
  existingIds: ReadonlySet<string>,
  limit: number,
): Promise<string[]> {
  const out: string[] = [];
  const picked = new Set<string>(existingIds);
  if (limit <= 0) return out;

  const wikiEntityPaths = hitPaths.filter((p) => p.startsWith('wiki/entities/')).slice(0, 6);
  if (wikiEntityPaths.length > 0) {
    const wikiRows = await ctx.store
      .query<{ id: string; name: string; wiki_path: string }>(
        `SELECT id, name, wiki_path
           FROM entities
          WHERE wiki_path = ANY($1::text[])
            AND tx_to IS NULL
            AND canonical_id IS NULL
            AND type <> 'concept'`,
        [wikiEntityPaths],
      )
      .catch(() => []);
    const byPath = new Map(wikiRows.map((row) => [row.wiki_path, row]));
    for (const p of wikiEntityPaths) {
      const row = byPath.get(p);
      if (!row || picked.has(row.id) || isGenericSelfReference(row.name)) continue;
      picked.add(row.id);
      out.push(row.id);
      if (out.length >= limit) return out;
    }
  }

  if (chunkIds.length > 0) {
    const rows = await ctx.store
      .query<{ id: string; name: string; mention_count: number; hits: number }>(
        `SELECT e.id, e.name, e.mention_count, count(DISTINCT m.chunk_id)::int AS hits
           FROM entity_mentions m
           JOIN entities e ON e.id = m.entity_id AND e.tx_to IS NULL AND e.canonical_id IS NULL
          WHERE m.chunk_id = ANY($1::text[])
            AND e.type <> 'concept'
            AND e.mention_count <= $2
          GROUP BY e.id, e.name, e.mention_count
          ORDER BY hits DESC, e.mention_count ASC
          LIMIT $3`,
        [chunkIds.slice(0, 8), HUB_MENTION_CAP, limit + picked.size + 4],
      )
      .catch(() => []);
    for (const row of rows) {
      if (picked.has(row.id) || isGenericSelfReference(row.name)) continue;
      picked.add(row.id);
      out.push(row.id);
      if (out.length >= limit) break;
    }
  }
  return out;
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

interface GraphNeighborhood {
  relations: PreflightRelation[];
  hop2Paths: PreflightHop2Path[];
}

/** Query-guided 1-hop relation ranking plus 2-hop bridge/chain expansion from matched seed entities. */
async function fetchGraphNeighborhood(
  ctx: AppContext,
  question: string,
  entityIds: string[],
  limit: number,
  opts: { isMultihop?: boolean } = {},
): Promise<GraphNeighborhood> {
  if (!entityIds.length || limit <= 0) return { relations: [], hop2Paths: [] };
  const terms = questionTermsForRanking(question);
  const seedSet = new Set(entityIds);
  const perSeed = Math.max(12, Math.min(20, Math.ceil(Math.max(48, limit * 6) / Math.max(1, entityIds.length))));
  const rows = await ctx.store
    .query<{
      source_id: string;
      source_name: string;
      source_mentions: number;
      source_wiki: string | null;
      type: string;
      description: string | null;
      weight: number | null;
      target_id: string;
      target_name: string;
      target_mentions: number;
      target_wiki: string | null;
    }>(
      `SELECT DISTINCT ON (r.source_id, r.type, r.target_id)
              r.source_id, es.name AS source_name, es.mention_count AS source_mentions, es.wiki_path AS source_wiki,
              r.type, r.description, r.weight,
              r.target_id, et.name AS target_name, et.mention_count AS target_mentions, et.wiki_path AS target_wiki
       FROM unnest($1::text[]) AS seed(entity_id)
       CROSS JOIN LATERAL (
         SELECT r.source_id, r.target_id, r.type, r.description, r.weight, r.created_at
         FROM relations r
         WHERE r.tx_to IS NULL AND r.type <> 'co_occurs'
           AND (r.source_id = seed.entity_id OR r.target_id = seed.entity_id)
         ORDER BY r.weight DESC NULLS LAST, r.created_at DESC NULLS LAST
         LIMIT $2
       ) r
       JOIN entities es ON es.id = r.source_id AND es.tx_to IS NULL
       JOIN entities et ON et.id = r.target_id AND et.tx_to IS NULL
       ORDER BY r.source_id, r.type, r.target_id, r.weight DESC NULLS LAST`,
      [entityIds, perSeed],
    )
    .catch(() => []);

  const scored = rows
    .filter((row) => !isGenericSelfReference(row.source_name) && !isGenericSelfReference(row.target_name))
    .map((row) => {
      const otherMentions = seedSet.has(row.source_id) ? row.target_mentions : row.source_mentions;
      const specificity = 1 / Math.log2(Math.max(2, (Number(otherMentions) || 0) + 2));
      const relText = `${row.source_name} ${row.type.replace(/_/g, ' ')} ${row.description ?? ''} ${row.target_name}`;
      const overlap = claimRelevance(relText, terms);
      const bothSeeds = seedSet.has(row.source_id) && seedSet.has(row.target_id) ? 1.5 : 0;
      const weightBonus = Math.min(1, (Number(row.weight) || 1) / 5) * 0.2;
      const hubPenalty = otherMentions > HUB_MENTION_CAP ? -0.6 : 0;
      return { row, score: overlap * 1.8 + specificity + bothSeeds + weightBonus + hubPenalty };
    })
    .sort((left, right) => right.score - left.score);

  const seen = new Set<string>();
  const relations: PreflightRelation[] = [];
  const hop1Anchor = new Map<string, { viaName: string; viaWiki: string | null; firstEdge: string; seedId: string; score: number }>();
  const perSeedRelations = new Map<string, number>();
  const seedQuota = Math.max(1, Math.min(2, Math.floor(limit / Math.max(1, seedSet.size))));

  // Pass 1: give every seed entity fair representation before global top-up so high-degree hubs cannot starve smaller seeds.
  for (const { row, score } of scored) {
    const ownerSeeds: string[] = [];
    if (seedSet.has(row.source_id)) ownerSeeds.push(row.source_id);
    if (seedSet.has(row.target_id)) ownerSeeds.push(row.target_id);
    const key = `${row.source_name}|${row.type}|${row.target_name}`;
    if (!seen.has(key) && relations.length < limit && ownerSeeds.some((sid) => (perSeedRelations.get(sid) ?? 0) < seedQuota)) {
      seen.add(key);
      relations.push({ source: row.source_name, type: row.type, target: row.target_name });
      for (const sid of ownerSeeds) perSeedRelations.set(sid, (perSeedRelations.get(sid) ?? 0) + 1);
    }
    const srcIsSeed = seedSet.has(row.source_id);
    const dstIsSeed = seedSet.has(row.target_id);
    if (srcIsSeed !== dstIsSeed) {
      const neighborId = srcIsSeed ? row.target_id : row.source_id;
      const neighborMentions = srcIsSeed ? row.target_mentions : row.source_mentions;
      if (neighborMentions <= HUB_MENTION_CAP && !hop1Anchor.has(neighborId)) {
        hop1Anchor.set(neighborId, {
          viaName: srcIsSeed ? row.target_name : row.source_name,
          viaWiki: srcIsSeed ? row.target_wiki : row.source_wiki,
          firstEdge: `${row.source_name} --${row.type}--> ${row.target_name}`,
          seedId: srcIsSeed ? row.source_id : row.target_id,
          score,
        });
      }
    }
  }
  // Pass 2: fill any remaining relation slots by global relevance score.
  for (const { row } of scored) {
    if (relations.length >= limit) break;
    const key = `${row.source_name}|${row.type}|${row.target_name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    relations.push({ source: row.source_name, type: row.type, target: row.target_name });
  }

  const maxHop1 = opts.isMultihop ? 8 : 6;
  const sortedHop1 = [...hop1Anchor.entries()].sort((left, right) => right[1].score - left[1].score);
  const hop1Ids: string[] = [];
  const hop1Picked = new Set<string>();
  const hop1SeedCovered = new Set<string>();
  for (const [id, meta] of sortedHop1) {
    if (hop1Ids.length >= maxHop1) break;
    if (hop1SeedCovered.has(meta.seedId)) continue;
    hop1SeedCovered.add(meta.seedId);
    hop1Picked.add(id);
    hop1Ids.push(id);
  }
  for (const [id] of sortedHop1) {
    if (hop1Ids.length >= maxHop1) break;
    if (hop1Picked.has(id)) continue;
    hop1Picked.add(id);
    hop1Ids.push(id);
  }
  const hop2Paths: PreflightHop2Path[] = [];
  if (hop1Ids.length > 0) {
    const hop2Rows = await ctx.store
      .query<{
        source_id: string;
        source_name: string;
        source_wiki: string | null;
        target_id: string;
        target_name: string;
        target_wiki: string | null;
        type: string;
        description: string | null;
        other_mentions: number;
      }>(
        `SELECT DISTINCT ON (r.source_id, r.type, r.target_id)
                r.source_id, es.name AS source_name, es.wiki_path AS source_wiki,
                r.target_id, et.name AS target_name, et.wiki_path AS target_wiki,
                r.type, r.description,
                CASE WHEN r.source_id = anchor.entity_id THEN et.mention_count ELSE es.mention_count END AS other_mentions
         FROM unnest($1::text[]) AS anchor(entity_id)
         CROSS JOIN LATERAL (
           SELECT r.source_id, r.target_id, r.type, r.description, r.weight, r.created_at
           FROM relations r
           WHERE r.tx_to IS NULL AND r.type <> 'co_occurs'
             AND (r.source_id = anchor.entity_id OR r.target_id = anchor.entity_id)
           ORDER BY r.weight DESC NULLS LAST, r.created_at DESC NULLS LAST
           LIMIT 12
         ) r
         JOIN entities es ON es.id = r.source_id AND es.tx_to IS NULL
         JOIN entities et ON et.id = r.target_id AND et.tx_to IS NULL
         ORDER BY r.source_id, r.type, r.target_id, r.weight DESC NULLS LAST`,
        [hop1Ids],
      )
      .catch(() => []);

    const hop2Candidates: (PreflightHop2Path & { score: number })[] = [];
    const seenChains = new Set<string>();
    const allowChainContinuation = Boolean(opts.isMultihop || seedSet.size <= 2);
    for (const row of hop2Rows) {
      if (isGenericSelfReference(row.source_name) || isGenericSelfReference(row.target_name)) continue;
      const viaId = hop1Anchor.has(row.source_id) ? row.source_id : hop1Anchor.has(row.target_id) ? row.target_id : null;
      if (!viaId) continue;
      const anchor = hop1Anchor.get(viaId)!;
      const farId = viaId === row.source_id ? row.target_id : row.source_id;
      if (farId === anchor.seedId) continue;
      const isBridge = seedSet.has(farId);
      const secondEdge = `${row.source_name} --${row.type}--> ${row.target_name}`;
      const chain = `${anchor.firstEdge} ; ${secondEdge}`;
      if (seenChains.has(chain)) continue;
      seenChains.add(chain);
      const overlap = claimRelevance(`${secondEdge} ${row.description ?? ''}`, terms);
      const otherMentions = Number(row.other_mentions) || 0;
      if (!isBridge && overlap === 0 && (!allowChainContinuation || otherMentions > HUB_MENTION_CAP)) continue;
      const spec = 1 / Math.log2(Math.max(2, otherMentions + 2));
      const targetWikiPath = viaId === row.source_id ? row.target_wiki : row.source_wiki;
      hop2Candidates.push({
        chain,
        via: anchor.viaName,
        viaWikiPath: anchor.viaWiki,
        ...(targetWikiPath ? { targetWikiPath } : {}),
        isBridge,
        score: (isBridge ? 5 : 0) + overlap * 2 + spec + anchor.score * 0.25,
      });
    }
    hop2Candidates.sort((left, right) => right.score - left.score);
    const maxHop2 = opts.isMultihop ? 6 : 4;
    for (const cand of hop2Candidates.slice(0, maxHop2)) {
      const { score: _s, ...clean } = cand;
      hop2Paths.push(clean);
    }
  }
  return { relations, hop2Paths };
}

async function fetchGlobalContext(
  ctx: AppContext,
  question: string,
  entityNames: readonly string[],
): Promise<{ communities: PreflightCommunity[]; corpusDocCount: number } | null> {
  if (!isGlobalOrAggregationQuestion(question)) return null;
  const [countRows, commDocs] = await Promise.all([
    ctx.store
      .query<{ n: number }>(`SELECT count(*)::int AS n FROM documents WHERE root = 'docs' AND status = 'indexed'`)
      .catch(() => []),
    ctx.store
      .query<{ path: string; title: string | null; excerpt?: string | null }>(
        `SELECT d.path, d.title, c.content AS excerpt
         FROM documents d
         LEFT JOIN chunks c ON c.document_id = d.id AND c.seq = 0
         WHERE d.root = 'wiki' AND d.path LIKE 'wiki/communities/%' AND d.path <> 'wiki/communities/index.md' AND d.status = 'indexed'
         ORDER BY d.path LIMIT 40`,
      )
      .catch(() => []),
  ]);
  const corpusDocCount = Number(countRows[0]?.n) || 0;
  const terms = [...questionTermsForRanking(question), ...entityNames.map((n) => n.toLowerCase())];
  const ranked = commDocs
    .map((doc) => ({
      doc: { path: doc.path, title: doc.title },
      score: claimRelevance(`${doc.path} ${doc.title ?? ''}`, terms) * 2 + claimRelevance((doc.excerpt ?? '').slice(0, 1200), terms),
    }))
    .sort((left, right) => right.score - left.score);
  const communities = ranked
    .filter((item) => item.score > 0)
    .slice(0, 4)
    .map((item) => item.doc);
  if (!communities.length && commDocs.length > 0) {
    communities.push({ path: 'wiki/communities/index.md', title: 'Topic Communities Index' });
  }
  return { communities, corpusDocCount };
}

interface FastClaimRow {
  id: string;
  subject_id: string;
  subject: string;
  statement: string;
  attribute: string | null;
  status: string;
  valid_from: Date | string | null;
  valid_to: Date | string | null;
  event_at: Date | string | null;
  observed_at: Date | string | null;
  superseded_by: string | null;
  effective_at: Date | string | null;
  date_source: string | null;
  source_path: string | null;
}

function claimDateOf(row: FastClaimRow): string | null {
  const event = toDateString(row.event_at);
  if (event) return event;
  const valid = toDateString(row.valid_from);
  if (valid) return valid;
  const effective = toDateString(row.effective_at);
  if (effective && row.date_source === 'stated') return effective;
  return toDateString(row.observed_at) ?? effective ?? null;
}

function isRenameHistoryClaim(statement: string, attribute: string | null, hasTemporalBounds: boolean): boolean {
  if (RENAME_HISTORY_RE.test(statement)) return true;
  if (attribute && RENAME_ATTR_RE.test(attribute.trim()) && hasTemporalBounds) return true;
  return false;
}

function normalizeDocLabel(text: string): string {
  return text
    .normalize('NFKC')
    .toLowerCase()
    .replace(/[_-]+/g, ' ')
    .replace(/[^a-z0-9\u4e00-\u9fff\s]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isPrimaryEntityDoc(filePath: string, title: string | null, entities: readonly PackEntity[]): boolean {
  const baseNorm = normalizeDocLabel(path.posix.basename(filePath, path.posix.extname(filePath)));
  const titleNorm = title ? normalizeDocLabel(title) : '';
  for (const entity of entities) {
    if (entity.type === 'concept' || entity.type === 'other') continue;
    const names = [entity.name, ...entity.aliases.slice(0, 4)];
    for (const rawName of names) {
      const norm = normalizeDocLabel(rawName);
      if (norm.length < 3) continue;
      if (baseNorm === norm || titleNorm === norm) return true;
      if (titleNorm.startsWith(`${norm} `) || titleNorm.startsWith(`${norm}:`)) return true;
    }
  }
  return false;
}

function isUnboundedLive(temporal: ResolvedTemporal, filter: ResolvedScopeFilter): boolean {
  return (
    !temporal.txTime &&
    !temporal.validFrom &&
    !temporal.validTo &&
    !filter.kinds &&
    !filter.sources &&
    !filter.trust &&
    !filter.actor
  );
}

async function fetchRelevantClaims(
  ctx: AppContext,
  question: string,
  entities: readonly PackEntity[],
  limit: number,
  temporal: ResolvedTemporal,
  filter: ResolvedScopeFilter,
  claimCounts?: ReadonlyMap<string, number>,
): Promise<{ claims: PreflightClaim[]; total: number }> {
  if (limit <= 0) return { claims: [], total: 0 };
  const terms = questionTermsForRanking(question);
  const prioritized = [...entities].sort((left, right) => left.mentionCount - right.mentionCount);
  const specificNames = prioritized.slice(0, 3).map((entity) => entity.name.toLowerCase());
  const collected: (PreflightClaim & { specificity: number })[] = [];
  const seenIds = new Set<string>();
  let total = 0;

  const topEntities = prioritized.slice(0, 4);
  if (topEntities.length && isUnboundedLive(temporal, filter)) {
    const topIds = topEntities.map((entity) => entity.id);
    const entityById = new Map(topEntities.map((entity) => [entity.id, entity]));
    const rows = await ctx.store
      .query<FastClaimRow>(
        `SELECT cl.id, cl.subject_id, se.name AS subject, cl.statement, cl.attribute, cl.status,
                cl.valid_from, cl.valid_to, cl.event_at, cl.observed_at,
                cl.superseded_by, cl.effective_at, cl.date_source, s.key AS source_path
         FROM unnest($1::text[]) AS target(entity_id)
         JOIN entities se ON se.id = target.entity_id
         CROSS JOIN LATERAL (
           SELECT c.id, c.subject_id, c.statement, c.attribute, c.status, c.valid_from, c.valid_to,
                  c.event_at, c.observed_at, c.superseded_by, c.effective_at, c.date_source,
                  c.primary_scope_id, c.tx_from
           FROM claims c
           WHERE c.subject_id = target.entity_id AND c.tx_to IS NULL AND c.canonical_id IS NULL
           ORDER BY c.valid_from DESC NULLS LAST, c.tx_from DESC
           LIMIT 40
         ) cl
         LEFT JOIN scopes s ON s.id = cl.primary_scope_id`,
        [topIds],
      )
      .catch(() => [] as FastClaimRow[]);
    for (const entity of topEntities) {
      total += claimCounts?.get(entity.id) ?? 0;
    }
    if (!claimCounts) total = rows.length;
    const activeAttrStatements = new Map<string, Set<string>>();
    for (const row of rows) {
      if (row.superseded_by || row.valid_to || !row.attribute) continue;
      const entity = entityById.get(row.subject_id);
      if (!entity || entity.type === 'concept' || entity.type === 'other') continue;
      const attrKey = `${row.subject_id}|${row.attribute.toLowerCase()}`;
      let stmts = activeAttrStatements.get(attrKey);
      if (!stmts) {
        stmts = new Set<string>();
        activeAttrStatements.set(attrKey, stmts);
      }
      stmts.add(row.statement.trim().toLowerCase());
    }
    for (const row of rows) {
      if (seenIds.has(row.id)) continue;
      seenIds.add(row.id);
      const entity = entityById.get(row.subject_id);
      const entitySpecificity = 1 / Math.log2(Math.max(2, (entity?.mentionCount ?? 0) + 2));
      const lowered = row.statement.toLowerCase();
      const coMentionBonus = specificNames.filter((name) => name.length >= 2 && lowered.includes(name)).length;
      const hasConflict =
        !row.superseded_by &&
        !row.valid_to &&
        Boolean(row.attribute) &&
        Boolean(entity && entity.type !== 'concept' && entity.type !== 'other') &&
        (activeAttrStatements.get(`${row.subject_id}|${row.attribute!.toLowerCase()}`)?.size ?? 0) > 1;
      const renameHistory = isRenameHistoryClaim(
        row.statement,
        row.attribute,
        Boolean(row.superseded_by || row.valid_to || row.valid_from),
      );
      collected.push({
        subject: row.subject,
        statement: row.statement,
        date: claimDateOf(row),
        validFrom: toDateString(row.valid_from),
        validTo: toDateString(row.valid_to),
        status: row.status,
        superseded: Boolean(row.superseded_by),
        ...(hasConflict ? { conflict: true } : {}),
        ...(renameHistory ? { renameHistory: true } : {}),
        sourcePath: row.source_path,
        specificity: entitySpecificity + coMentionBonus * 0.5 + (hasConflict ? 0.3 : 0) + (renameHistory ? 0.65 : 0),
      });
    }
  } else {
    for (const entity of topEntities) {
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
        const renameHistory = isRenameHistoryClaim(
          claim.statement,
          null,
          Boolean(claim.superseded || claim.validTo || claim.validFrom),
        );
        collected.push({
          subject: claim.subject,
          statement: claim.statement,
          date: claim.date,
          validFrom: toDateString(claim.validFrom),
          validTo: toDateString(claim.validTo),
          status: claim.status,
          superseded: claim.superseded,
          ...(renameHistory ? { renameHistory: true } : {}),
          sourcePath: claim.sourcePath,
          specificity: entitySpecificity + coMentionBonus * 0.5 + (renameHistory ? 0.65 : 0),
        });
      }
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
  const filter = await resolveQuestionScopeFilter(ctx.store, question, opts.filter);
  const query = stripScopePreamble(question, filter);
  const explicitCodes = extractExplicitSubjectCodes(query);
  const entityLookupLimit = explicitCodes.length > 0 ? Math.max(maxEntities, Math.min(24, explicitCodes.length + 4)) : maxEntities;
  const routed = classifyQuestion(query);
  const isMultihop = routed.kind === 'multihop' || isChainQuestion(query);

  let queryVector: number[] | undefined;
  if (ctx.config.embedding.provider !== 'local' && ctx.embedder.model !== 'local-hash-v1') {
    try {
      queryVector = (await ctx.embedder.embed([query.slice(0, 500)]))[0];
    } catch {
      queryVector = undefined;
    }
  }

  const [rawMatchedEntities, searchHits] = await Promise.all([
    matchEntities(ctx, query, entityLookupLimit, { temporal, filter }).catch(() => [] as PackEntity[]),
    search(ctx.store, ctx.embedder, query, {
      k: Math.max(maxFiles + 6, 14),
      mode: 'sag',
      heat: ctx.config.heat,
      sag: ctx.config.retrieval.sag,
      asOf: temporal.txTime ?? undefined,
      filter,
      queryVector,
      track: false,
    }).catch(() => []),
  ]);

  // Filter generic self-reference hubs ("本行", "the Company") even on pre-existing DBs,
  // and supplement with semantic entity vector fallback for lexical-blind / cross-lingual aliases (e.g. 辉达 ↔ NVIDIA).
  const matchedEntities = rawMatchedEntities.filter((entity) => !isGenericSelfReference(entity.name));
  if (matchedEntities.length < 3 && explicitCodes.length === 0) {
    const existingIds = new Set(matchedEntities.map((entity) => entity.id));
    const semanticHits = await fetchSemanticEntities(ctx, query, existingIds, Math.min(3, maxEntities - matchedEntities.length), queryVector);
    matchedEntities.push(...semanticHits);
  }

  const displayEntities = matchedEntities.slice(0, maxEntities);
  const displayEntityIds = displayEntities.map((entity) => entity.id);
  const subjects = matchedEntities.map((entity) => ({
    id: entity.id,
    ids: [entity.id],
    text: entity.name,
    concept: entity.type === 'concept',
  }));
  if (explicitCodes.length > 0) {
    const coveredLower = new Set<string>();
    for (const entity of matchedEntities) {
      coveredLower.add(entity.name.toLowerCase());
      for (const alias of entity.aliases) coveredLower.add(alias.toLowerCase());
    }
    for (const code of explicitCodes) {
      if (coveredLower.has(code.toLowerCase())) continue;
      subjects.push({ id: `code:${code}`, ids: [], text: code, concept: false });
    }
  }
  const hitPaths = [...new Set(searchHits.map((hit) => hit.path))];

  let walkSeeds = displayEntityIds;
  if (isMultihop && walkSeeds.length === 0 && searchHits.length > 0) {
    const chunkSeeds = await fetchChunkSeedEntityIds(
      ctx,
      searchHits.map((h) => h.chunkId),
      hitPaths,
      new Set(walkSeeds),
      3,
    );
    if (chunkSeeds.length > 0) walkSeeds = [...walkSeeds, ...chunkSeeds];
  }

  const claimCounts = await fetchEntityClaimCounts(ctx, displayEntityIds);
  const [graphBundle, claimBundle, tableBundle, globalContext, walkBundle, secondBundle, coverage, allEscalations] = await Promise.all([
    fetchGraphNeighborhood(ctx, query, walkSeeds, maxRelations, { isMultihop }),
    fetchRelevantClaims(ctx, query, displayEntities, maxClaims, temporal, filter, claimCounts),
    tableFactsForAsk(ctx.store, query, subjects, { embedder: ctx.embedder, paths: hitPaths, sources: filter.sources }).catch(() => null),
    fetchGlobalContext(ctx, query, displayEntities.map((e) => e.name)),
    isMultihop && walkSeeds.length > 0
      ? walkRelations(ctx.store, query, walkSeeds, {
          maxHops: 4,
          queryVector,
          model: ctx.embedder.model,
        }).catch(() => null)
      : Promise.resolve(null),
    isMultihop && searchHits.length > 0
      ? secondRound(ctx.store, query, {
          named: walkSeeds,
          contexts: searchHits,
          facts: [],
          chain: true,
          queryVector,
          model: ctx.embedder.model,
        }).catch(() => null)
      : Promise.resolve(null),
    corpusCoverageSummary(ctx.store).catch(() => null),
    collectEscalations(ctx.store).catch(() => []),
  ]);
  const coverageNote = coverage ? formatCoverageNote(coverage) : null;
  const entityNamesLower = new Set(displayEntities.flatMap((entity) => [entity.name.toLowerCase(), ...entity.aliases.map((a) => a.toLowerCase())]));
  const matchedEscalations = allEscalations.filter((item) => entityNamesLower.has(item.subject.toLowerCase()));
  const pickedEscalations = (matchedEscalations.length > 0 ? matchedEscalations : isGlobalOrAggregationQuestion(query) ? allEscalations : [])
    .slice(0, 3)
    .map((item) => `[${item.kind}] ${item.subject}: ${compactSnippet(item.title, 100)}`);

  const entities: PreflightEntity[] = displayEntities.map((entity) => ({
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
  const bridgeDocs: { hit: (typeof searchHits)[number]; label: string }[] = [];
  if (walkBundle?.bridges?.length) {
    for (const b of walkBundle.bridges) {
      if (pathMatchesSources(b.path, filter.sources)) bridgeDocs.push({ hit: b, label: 'bridge' });
    }
  }
  if (secondBundle?.chunks?.length) {
    for (const c of secondBundle.chunks) {
      if (pathMatchesSources(c.path, filter.sources)) bridgeDocs.push({ hit: c, label: 'hop2' });
    }
  }
  const primarySlots = bridgeDocs.length > 0 ? Math.max(4, maxFiles - Math.min(4, bridgeDocs.length)) : maxFiles;
  const rankedSearchHits = [...searchHits].sort((left, right) => {
    const leftPrimary = isPrimaryEntityDoc(left.path, left.title, displayEntities) ? 1 : 0;
    const rightPrimary = isPrimaryEntityDoc(right.path, right.title, displayEntities) ? 1 : 0;
    if (rightPrimary !== leftPrimary) return rightPrimary - leftPrimary;
    return right.score - left.score;
  });
  for (const hit of rankedSearchHits) {
    const dir = parentDirOf(hit.path);
    dirCounts.set(dir, (dirCounts.get(dir) ?? 0) + 1);
    if (!fileMap.has(hit.path) && fileMap.size < primarySlots) {
      const primary = isPrimaryEntityDoc(hit.path, hit.title, displayEntities);
      const baseChannels = channelLabels(hit.signals);
      fileMap.set(hit.path, {
        path: hit.path,
        title: hit.title,
        score: Number(hit.score.toFixed(4)),
        channels: primary ? ['primary', ...baseChannels.filter((c) => c !== 'primary')] : baseChannels,
        docDate: hit.docDate ?? null,
        snippet: compactSnippet(hit.content, 95),
      });
    }
  }
  for (const { hit, label } of bridgeDocs) {
    if (fileMap.size >= maxFiles) break;
    const dir = parentDirOf(hit.path);
    dirCounts.set(dir, (dirCounts.get(dir) ?? 0) + 1);
    if (!fileMap.has(hit.path)) {
      fileMap.set(hit.path, {
        path: hit.path,
        title: hit.title,
        score: Number((hit.score || 0).toFixed(4)),
        channels: [label, ...channelLabels(hit.signals).filter((c) => c !== 'hybrid')],
        docDate: hit.docDate ?? null,
        snippet: compactSnippet(hit.content, 95),
      });
    }
  }
  for (const hit of rankedSearchHits) {
    if (fileMap.size >= maxFiles) break;
    if (!fileMap.has(hit.path)) {
      const primary = isPrimaryEntityDoc(hit.path, hit.title, displayEntities);
      const baseChannels = channelLabels(hit.signals);
      fileMap.set(hit.path, {
        path: hit.path,
        title: hit.title,
        score: Number(hit.score.toFixed(4)),
        channels: primary ? ['primary', ...baseChannels.filter((c) => c !== 'primary')] : baseChannels,
        docDate: hit.docDate ?? null,
        snippet: compactSnippet(hit.content, 95),
      });
    }
  }

  const walkSteps: PreflightWalkStep[] = (walkBundle?.steps ?? [])
    .filter((step) => !filter.sources?.length || pathMatchesSources(step.path, filter.sources))
    .slice(0, 8)
    .map((step) => ({
      hop: step.hop,
      source: step.source,
      type: step.type,
      target: step.target,
      path: step.path,
    }));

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
  const tableCoverage =
    tableBundle?.coverage && tableBundle.coverage.requestedSubjects > 0
      ? {
          requestedSubjects: tableBundle.coverage.requestedSubjects,
          matchedSubjects: tableBundle.coverage.matchedSubjects,
          missingSubjects: tableBundle.coverage.missingSubjects,
        }
      : undefined;

  return {
    question,
    entities,
    relations: graphBundle.relations,
    ...(graphBundle.hop2Paths.length ? { hop2Paths: graphBundle.hop2Paths } : {}),
    ...(walkSteps.length ? { walkSteps } : {}),
    ...(globalContext?.communities.length ? { communities: globalContext.communities } : {}),
    ...(globalContext?.corpusDocCount ? { corpusDocCount: globalContext.corpusDocCount } : {}),
    ...(coverageNote ? { coverageNote } : {}),
    ...(pickedEscalations.length ? { escalations: pickedEscalations } : {}),
    directories,
    files: [...fileMap.values()],
    claims: claimBundle.claims,
    totalMatchedClaims: claimBundle.total,
    tableFacts,
    ...(tableCoverage ? { tableCoverage } : {}),
    ...(filter.sources?.length ? { scopePrefixes: filter.sources } : {}),
    elapsedMs: Date.now() - started,
  };
}

function trimSection(lines: string[], budget: number): string[] {
  if (lines.length <= 2) return lines;
  const out: string[] = [];
  let used = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const add = line.length + (out.length ? 1 : 0);
    if (i >= 2 && used + add > budget) break;
    out.push(line);
    used += add;
  }
  return out;
}

/** Render a PreflightMap as a compact, char-bounded Markdown guide for Turn 0 prompt injection. */
export function formatPreflightMap(map: PreflightMap, maxChars = DEFAULT_MAX_CHARS): string {
  const effectiveMaxChars =
    maxChars === DEFAULT_MAX_CHARS && ((map.walkSteps?.length ?? 0) > 0 || (map.hop2Paths?.length ?? 0) > 0)
      ? MULTIHOP_MAX_CHARS
      : maxChars;
  const hasContent =
    map.entities.length > 0 ||
    map.files.length > 0 ||
    map.claims.length > 0 ||
    map.tableFacts.length > 0 ||
    (map.walkSteps?.length ?? 0) > 0 ||
    (map.communities?.length ?? 0) > 0;
  if (!hasContent) return '';

  const header: string[] = [
    '## Preflight Knowledge Map (starting index only — not exhaustive)',
    'Starting leads only (Hop 1–2); a look-alike/generic subject can rank #1. Anti-early-stop rule: never stop on a `wiki/` summary or snippet — verify numbers, qualifiers, and chronological/causal order in `[primary]`/`raw/docs/` (check other candidate docs; quote relative dates verbatim without guessing a year; lead with current/standard values over historical ones; for generic subjects like "the storm", grep exact question cues across topic docs). Check `(RENAME/HISTORY)`/`wiki/entities/`. For fan-out/rankings/counts/timelines, start with `knode_query`/`knode_table`/`knode_claims` then verify in `raw/docs/` (timelines: distinct state transitions/milestones only). On global lists, use `wiki/communities/` for thematic skeleton, verify in `raw/docs/`, and synthesize 3–6 high-level findings (never 12–20 fragments). For multi-hop chains, search forward + backward (meet-in-the-middle) via `rg`/`knode_graph_search`/`knode_search`; report verified endpoints + gap if unstated. If absent, state plainly.',
  ];
  if (map.corpusDocCount && map.corpusDocCount > 0) {
    header.push(`_Corpus size: ${map.corpusDocCount} indexed documents. For global counts/lists/absences, use \`knode_query\` / \`knode_claims\` / \`knode_table\` or full-directory \`rg\` rather than only the top files below._`);
  }
  if (map.coverageNote) {
    header.push(`_${map.coverageNote}_`);
  }
  if (map.scopePrefixes && map.scopePrefixes.length > 0) {
    header.push(`_Scoped to: ${map.scopePrefixes.map((prefix) => `\`${prefix}/\``).join(', ')}_`);
  }

  const sections: { key: string; priority: number; budget: number; lines: string[] }[] = [];

  if (map.entities.length > 0) {
    const sec: string[] = ['', '**Entities & Wiki**'];
    for (const entity of map.entities) {
      const aliasPart = entity.aliases.length ? ` (aliases: ${entity.aliases.join(', ')})` : '';
      const wikiPart = entity.wikiPath ? ` -> \`${entity.wikiPath}\`` : '';
      const countPart = entity.claimCount > 0 ? ` [${entity.claimCount} claims]` : '';
      sec.push(`- ${entity.name} [${entity.type}]${aliasPart}${wikiPart}${countPart}`);
    }
    sections.push({ key: 'entities', priority: 1, budget: 750, lines: sec });
  }

  if (map.relations.length > 0) {
    const sec: string[] = [
      '',
      '**Graph Relations (1-hop)**',
      `- ${map.relations.map((rel) => `${rel.source} --${rel.type}--> ${rel.target}`).join('; ')}`,
    ];
    sections.push({ key: 'relations', priority: 3, budget: 480, lines: sec });
  }

  if (map.hop2Paths && map.hop2Paths.length > 0) {
    const sec: string[] = ['', '**Graph Bridges & 2-Hop Leads**'];
    for (const hop of map.hop2Paths) {
      const tag = hop.isBridge ? '[bridge] ' : '';
      const wikis = [hop.viaWikiPath, hop.targetWikiPath].filter((w): w is string => Boolean(w));
      const wiki = wikis.length ? ` (${wikis.map((w) => `\`${w}\``).join(' -> ')})` : '';
      sec.push(`- ${tag}${hop.chain}${wiki}`);
    }
    sections.push({ key: 'hop2', priority: 2, budget: 560, lines: sec });
  }

  if (map.walkSteps && map.walkSteps.length > 0) {
    const sec: string[] = ['', '**Multi-Hop Chain Leads**'];
    for (const step of map.walkSteps) {
      const src = step.path ? ` (\`${step.path}\`)` : '';
      sec.push(`- [hop ${step.hop}] ${step.source} --${step.type}--> ${step.target}${src}`);
    }
    sections.push({ key: 'walk', priority: 1, budget: 620, lines: sec });
  }

  if (map.communities && map.communities.length > 0) {
    const sec: string[] = [
      '',
      '**Topic Communities (Global Overviews)**',
      `- ${map.communities.map((comm) => `\`${comm.path}\`${comm.title ? ` (${comm.title})` : ''}`).join(', ')}`,
    ];
    sections.push({ key: 'communities', priority: 2, budget: 320, lines: sec });
  }

  if (map.escalations && map.escalations.length > 0) {
    const sec: string[] = [
      '',
      '**Escalations & Red Flags (`wiki/escalations.md`)**',
      ...map.escalations.map((line) => `- ${line}`),
    ];
    sections.push({ key: 'escalations', priority: 2, budget: 360, lines: sec });
  }

  if (map.directories.length > 0) {
    const sec: string[] = [
      '',
      '**Candidate Directories**',
      `- ${map.directories.map((entry) => `\`${entry.dir}\` (${entry.hits})`).join(', ')}`,
    ];
    sections.push({ key: 'dirs', priority: 2, budget: 240, lines: sec });
  }

  if (map.files.length > 0) {
    const sec: string[] = ['', '**Top Candidate Files**'];
    for (const file of map.files) {
      const tag = file.channels.join('+');
      const datePart = file.docDate ? ` (${file.docDate})` : '';
      const cleanTitle = file.title?.replace(/\s+/g, ' ').trim();
      const baseName = path.posix.basename(file.path, path.posix.extname(file.path));
      const titlePart = cleanTitle && cleanTitle !== baseName ? ` "${compactSnippet(cleanTitle, 72)}"` : '';
      sec.push(`- \`${file.path}\`${datePart} [${tag}]${titlePart}: ${file.snippet}`);
    }
    sections.push({ key: 'files', priority: 4, budget: 1050, lines: sec });
  }

  if (map.tableFacts.length > 0) {
    const cov = map.tableCoverage;
    const covSuffix =
      cov && cov.missingSubjects.length > 0
        ? ` (PARTIAL: ${cov.matchedSubjects}/${cov.requestedSubjects} subjects matched; missing: ${cov.missingSubjects.slice(0, 8).join(', ')}${cov.missingSubjects.length > 8 ? ` +${cov.missingSubjects.length - 8} more` : ''} — verify in raw/docs/)`
        : '';
    const sec: string[] = ['', `**Matched Table Facts${covSuffix}**`];
    for (const fact of map.tableFacts) {
      const srcPart = fact.sourcePath ? ` (\`${fact.sourcePath}\`)` : '';
      sec.push(`- ${compactSnippet(fact.statement, 140)}${srcPart}`);
    }
    sections.push({ key: 'tables', priority: 1, budget: 850, lines: sec });
  }

  if (map.claims.length > 0) {
    const suffix = map.totalMatchedClaims > map.claims.length ? ` (showing ${map.claims.length} of ${map.totalMatchedClaims} — query \`knode_claims\` for full set)` : '';
    const sec: string[] = ['', `**Key Claims${suffix}**`];
    for (const claim of map.claims) {
      const dateLabel = claim.date ?? (claim.validFrom || claim.validTo ? `${claim.validFrom ?? '?'}..${claim.validTo ?? ''}` : '');
      const datePart = dateLabel ? `[${dateLabel}] ` : '';
      const flags = [
        claim.conflict ? 'CONFLICT' : '',
        claim.renameHistory ? 'RENAME/HISTORY' : '',
        claim.superseded ? 'superseded' : '',
        claim.status !== 'fact' ? claim.status : '',
      ]
        .filter(Boolean)
        .join(',');
      const flagPart = flags ? ` (${flags})` : '';
      const srcPart = claim.sourcePath ? ` — \`${claim.sourcePath}\`` : '';
      sec.push(`- ${datePart}${claim.subject}: ${compactSnippet(claim.statement, 110)}${flagPart}${srcPart}`);
    }
    sections.push({ key: 'claims', priority: 1, budget: 750, lines: sec });
  }

  const full = [...header, ...sections.flatMap((s) => s.lines)].join('\n');
  if (full.length <= effectiveMaxChars) return full;

  if (effectiveMaxChars >= 1200) {
    const scale = Math.max(0.5, (effectiveMaxChars - header.join('\n').length) / 3600);
    const bounded = [
      ...header,
      ...sections.flatMap((sec) => trimSection(sec.lines, Math.max(220, Math.floor(sec.budget * scale)))),
    ].join('\n');
    if (bounded.length <= effectiveMaxChars) return bounded;
    return `${bounded.slice(0, effectiveMaxChars - 24).trimEnd()}\n… (map truncated)`;
  }

  return `${full.slice(0, effectiveMaxChars - 24).trimEnd()}\n… (map truncated)`;
}
