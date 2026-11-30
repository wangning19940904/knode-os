import fs from 'node:fs';
import path from 'node:path';
import { safePath } from '../fs/files.js';
import { louvain } from '../graph/communities.js';
import { slugify } from '../graph/store.js';
import { applyDocScope } from '../ingest/apply.js';
import { noteOwnWrite } from '../ingest/own-writes.js';
import { toDateString } from '../store/temporal.js';
import type { PagesContext } from './pages.js';

export interface CommunityPassOptions {
  actor?: string;
  maxCommunities?: number;
  minSize?: number;
}

interface EntityNode {
  id: string;
  name: string;
  type: string;
  aliases: unknown;
  wiki_path: string | null;
  mention_count: number;
}

interface RelationEdge {
  source_id: string;
  target_id: string;
  type: string;
  weight: number;
}

interface CommunityClaimRow {
  subject_id: string;
  statement: string;
  valid_from: string | Date | null;
  event_at: string | Date | null;
  source_path: string | null;
}

const MAX_ENTITIES_FOR_CLUSTERING = 1200;
const HUB_DEGREE_CAP = 50;
const DEFAULT_MIN_SIZE = 3;
const DEFAULT_MAX_COMMUNITIES = 24;
const MAX_MEMBERS_RENDERED = 24;
const MAX_CLAIMS_PER_COMMUNITY = 40;

/**
 * Build deterministic cross-document topic/community summary pages under
 * `wiki/communities/` from the entity-relation graph using Louvain clustering.
 * Each page consolidates member entities, aliases, intra-community relations,
 * grounded claims, and covering source paths so global sensemaking queries can
 * inspect an entire topical cluster in a single read.
 */
export async function ensureCommunityPages(
  ctx: PagesContext,
  opts: CommunityPassOptions = {},
): Promise<string[]> {
  const actor = opts.actor ?? 'wiki';
  const minSize = opts.minSize ?? DEFAULT_MIN_SIZE;
  const maxCommunities = opts.maxCommunities ?? DEFAULT_MAX_COMMUNITIES;

  const entities = await ctx.store
    .query<EntityNode>(
      `SELECT id, name, type, aliases, wiki_path, mention_count
       FROM entities
       WHERE tx_to IS NULL AND canonical_id IS NULL AND type <> 'concept'
       ORDER BY mention_count DESC, id
       LIMIT $1`,
      [MAX_ENTITIES_FOR_CLUSTERING],
    )
    .catch(() => [] as EntityNode[]);
  if (entities.length < minSize) return [];

  const entityIds = entities.map((e) => e.id);
  const indexById = new Map(entities.map((e, i) => [e.id, i]));
  const rawEdges = await ctx.store
    .query<RelationEdge>(
      `SELECT source_id, target_id, type, COALESCE(weight, 1)::float AS weight
       FROM relations
       WHERE tx_to IS NULL AND type <> 'co_occurs'
         AND source_id = ANY($1::text[]) AND target_id = ANY($1::text[])`,
      [entityIds],
    )
    .catch(() => [] as RelationEdge[]);
  if (!rawEdges.length) return [];

  const degree = new Map<string, number>();
  for (const edge of rawEdges) {
    if (edge.source_id === edge.target_id) continue;
    degree.set(edge.source_id, (degree.get(edge.source_id) ?? 0) + 1);
    degree.set(edge.target_id, (degree.get(edge.target_id) ?? 0) + 1);
  }

  const links: { a: number; b: number; weight: number }[] = [];
  for (const edge of rawEdges) {
    if (edge.source_id === edge.target_id) continue;
    if ((degree.get(edge.source_id) ?? 0) > HUB_DEGREE_CAP || (degree.get(edge.target_id) ?? 0) > HUB_DEGREE_CAP) continue;
    const a = indexById.get(edge.source_id);
    const b = indexById.get(edge.target_id);
    if (a === undefined || b === undefined) continue;
    links.push({ a, b, weight: Math.max(0.1, Number(edge.weight) || 1) });
  }
  if (!links.length) return [];

  const labels = louvain(entities.length, links);
  const groups = new Map<number, EntityNode[]>();
  for (let i = 0; i < entities.length; i++) {
    const id = entities[i].id;
    if ((degree.get(id) ?? 0) === 0 || (degree.get(id) ?? 0) > HUB_DEGREE_CAP) continue;
    const comm = labels[i];
    const bucket = groups.get(comm);
    if (bucket) bucket.push(entities[i]);
    else groups.set(comm, [entities[i]]);
  }

  const communities = [...groups.values()]
    .filter((members) => members.length >= minSize)
    .map((members) => {
      const sorted = [...members].sort(
        (left, right) => (degree.get(right.id) ?? 0) - (degree.get(left.id) ?? 0) || right.mention_count - left.mention_count,
      );
      const score = sorted.reduce((acc, ent) => acc + ent.mention_count, 0);
      return { hub: sorted[0], members: sorted, score };
    })
    .sort((left, right) => right.members.length - left.members.length || right.score - left.score)
    .slice(0, maxCommunities);

  if (!communities.length) return [];

  const written: string[] = [];
  const indexLines: string[] = [
    '---',
    'title: Topic Communities',
    'kind: community_index',
    '---',
    '',
    '# Topic Communities',
    '',
    'Cross-document entity clusters generated from the relation graph. Read a community page for an exhaustive overview of related entities, claims, and source files.',
    '',
  ];
  const usedSlugs = new Set<string>();

  const writeIfChanged = async (relPath: string, content: string): Promise<boolean> => {
    const abs = safePath(ctx.dataDir, relPath);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    if (fs.existsSync(abs) && fs.readFileSync(abs, 'utf8') === content) return false;
    fs.writeFileSync(abs, content, 'utf8');
    const indexed = await applyDocScope(ctx, relPath, 'wiki', { queueTier1: false, actor });
    if (indexed.sha) noteOwnWrite(ctx.dataDir, relPath, 'wiki', indexed.sha);
    return true;
  };

  for (const comm of communities) {
    let slug = slugify(comm.hub.name) || slugify(comm.hub.id) || 'community';
    let suffix = 2;
    while (usedSlugs.has(slug)) {
      slug = `${slugify(comm.hub.name) || 'community'}-${suffix++}`;
    }
    usedSlugs.add(slug);
    const memberIds = comm.members.map((m) => m.id);
    const memberSet = new Set(memberIds);
    const nameById = new Map(comm.members.map((m) => [m.id, m.name]));

    const claims = await ctx.store
      .query<CommunityClaimRow>(
        `SELECT c.subject_id, c.statement, c.valid_from, c.event_at, s.key AS source_path
         FROM claims c
         LEFT JOIN scopes s ON s.id = c.primary_scope_id
         WHERE c.tx_to IS NULL AND c.canonical_id IS NULL AND c.superseded_by IS NULL
           AND c.subject_id = ANY($1::text[])
         ORDER BY c.valid_from DESC NULLS LAST, c.tx_from DESC
         LIMIT $2`,
        [memberIds, MAX_CLAIMS_PER_COMMUNITY * 2],
      )
      .catch(() => [] as CommunityClaimRow[]);

    const intraEdges = rawEdges
      .filter((e) => memberSet.has(e.source_id) && memberSet.has(e.target_id) && e.source_id !== e.target_id)
      .sort((a, b) => b.weight - a.weight)
      .slice(0, 24);

    const dedupedClaims: CommunityClaimRow[] = [];
    const seenStmts = new Set<string>();
    const sourcePaths = new Set<string>();
    for (const claim of claims) {
      const norm = claim.statement.trim().toLowerCase();
      if (seenStmts.has(norm)) continue;
      seenStmts.add(norm);
      dedupedClaims.push(claim);
      if (claim.source_path) sourcePaths.add(claim.source_path);
      if (dedupedClaims.length >= MAX_CLAIMS_PER_COMMUNITY) break;
    }

    const topNames = comm.members.slice(0, 5).map((m) => m.name).join(', ');
    const title = `${comm.hub.name} Cluster`;
    const lines: string[] = [
      '---',
      `title: ${JSON.stringify(title)}`,
      'kind: community',
      `members: ${comm.members.length}`,
      '---',
      '',
      `# ${title}`,
      '',
      `Cluster of **${comm.members.length}** closely linked entities centered on **${comm.hub.name}** (${topNames}${comm.members.length > 5 ? ', …' : ''}).`,
      '',
      '## Member Entities',
      '',
    ];
    for (const member of comm.members.slice(0, MAX_MEMBERS_RENDERED)) {
      const aliases = Array.isArray(member.aliases)
        ? (member.aliases as unknown[]).filter((a): a is string => typeof a === 'string' && a.trim().length > 0).slice(0, 5)
        : [];
      const aliasPart = aliases.length ? ` (aliases: ${aliases.join(', ')})` : '';
      const wikiPart = member.wiki_path ? ` → \`${member.wiki_path}\`` : '';
      lines.push(`- **${member.name}** [${member.type}]${aliasPart}${wikiPart}`);
    }
    if (comm.members.length > MAX_MEMBERS_RENDERED) {
      lines.push(`- _… and ${comm.members.length - MAX_MEMBERS_RENDERED} more entities_`);
    }

    if (intraEdges.length > 0) {
      lines.push('', '## Key Relations', '');
      for (const edge of intraEdges) {
        const src = nameById.get(edge.source_id) ?? edge.source_id;
        const dst = nameById.get(edge.target_id) ?? edge.target_id;
        lines.push(`- ${src} --${edge.type}--> ${dst}`);
      }
    }

    if (dedupedClaims.length > 0) {
      lines.push('', '## Key Facts & Claims', '');
      for (const claim of dedupedClaims) {
        const subj = nameById.get(claim.subject_id) ?? claim.subject_id;
        const date = toDateString(claim.event_at) ?? toDateString(claim.valid_from);
        const datePart = date ? `[${date}] ` : '';
        const srcPart = claim.source_path ? ` — \`${claim.source_path}\`` : '';
        lines.push(`- ${datePart}**${subj}**: ${claim.statement}${srcPart}`);
      }
    }

    if (sourcePaths.size > 0) {
      lines.push('', '## Covering Sources', '');
      for (const srcPath of [...sourcePaths].sort().slice(0, 30)) {
        lines.push(`- \`${srcPath}\``);
      }
    }

    const relPath = `wiki/communities/${slug}.md`;
    if (await writeIfChanged(relPath, `${lines.join('\n')}\n`)) written.push(relPath);
    indexLines.push(`- [${title}](${slug}.md) — ${comm.members.length} entities, ${dedupedClaims.length} claims (${topNames})`);
  }

  if (await writeIfChanged('wiki/communities/index.md', `${indexLines.join('\n')}\n`)) {
    written.push('wiki/communities/index.md');
  }
  return written;
}
