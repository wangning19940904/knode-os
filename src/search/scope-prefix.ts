import { Store } from '../store/db.js';
import { NO_FILTER, ResolvedScopeFilter, resolveScopeFilter } from '../store/resolver.js';

const MAX_PREFIX_CANDIDATES = 8;
const SEGMENT_RE = '[A-Za-z0-9_\\-\\u4e00-\\u9fff][A-Za-z0-9_.\\-\\u4e00-\\u9fff]*';
const TRAILING_SLASH_RE = new RegExp(
  `(?:^|[\\s"'\`(\\[（【：:，,。；;])((?:\\.\\/)?${SEGMENT_RE}(?:\\/${SEGMENT_RE})*\\/)(?=$|[\\s"'\`)\\]）】.,;:!?，。；：！？])`,
  'g',
);
const CUE_PATH_RE = new RegExp(
  `(?:(?:the\\s+)?(?:folder|directory|dir|subfolder|subdirectory|path)|under|文件夹|目录|路径)\\s*[:：]?\\s*["'\`]?((?:\\.\\/)?${SEGMENT_RE}(?:\\/${SEGMENT_RE})+\\/?)(?=$|[\\s"'\`)\\]）】.,;:!?，。；：！？])`,
  'gi',
);
const FOLDER_SINGLE_SEG_RE = new RegExp(
  `(?:(?:the\\s+)?(?:folder|directory|dir|subfolder|subdirectory)|文件夹|目录)\\s*[:：]?\\s*["'\`]?((?:\\.\\/)?${SEGMENT_RE}\\/?)(?=$|[\\s"'\`)\\]）】.,;:!?，。；：！？])`,
  'gi',
);

function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (ch) => `\\${ch}`);
}

function normalizeCandidate(raw: string): string | null {
  const cleaned = raw
    .trim()
    .replace(/^["'`]+|["'`]+$/g, '')
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/^\/+/, '')
    .replace(/\/+$/, '')
    .replace(/\/{2,}/g, '/');
  if (!cleaned || cleaned.length < 2) return null;
  if (cleaned.includes('..') || cleaned.includes('://')) return null;
  if (/^\d+(?:\/\d+)*$/.test(cleaned)) return null;
  const parts = cleaned.split('/');
  if (parts.length > 8) return null;
  if (parts.some((part) => !part || part === '.' || part === '..')) return null;
  return cleaned;
}

/**
 * Extract explicit directory/path prefixes mentioned in a question, such as
 * `histories/u-075748f1/`, `chats/c01/`, `raw/docs/reports/`, or `under reports/q4`.
 * Ignores URLs and numeric/date ratios like `2023/05/20` or `1/18`.
 */
export function extractExplicitPathPrefixes(question: string): string[] {
  const withoutUrls = question.replace(/[a-z][a-z0-9+.-]*:\/\/\S+/gi, ' ');
  const out: string[] = [];
  const seen = new Set<string>();
  const add = (raw: string) => {
    const norm = normalizeCandidate(raw);
    if (!norm || seen.has(norm)) return;
    seen.add(norm);
    out.push(norm);
  };

  for (const re of [TRAILING_SLASH_RE, CUE_PATH_RE, FOLDER_SINGLE_SEG_RE]) {
    re.lastIndex = 0;
    let match: RegExpExecArray | null;
    while ((match = re.exec(withoutUrls)) !== null) {
      if (match[1]) add(match[1]);
      if (out.length >= MAX_PREFIX_CANDIDATES) return out;
    }
  }
  return out;
}

function probePathsFor(prefix: string): string[] {
  if (/^(?:raw|wiki|skills|traces)(?:\/|$)/.test(prefix)) return [prefix];
  if (prefix === 'codebase' || prefix.startsWith('codebase/')) {
    return [`raw/${prefix}`, prefix, `raw/docs/${prefix}`];
  }
  return [`raw/docs/${prefix}`, prefix];
}

/**
 * Resolve explicit folder prefixes mentioned in `question` against live indexed
 * documents in `store`. Only prefixes matching at least one indexed document
 * activate a scope filter, preventing false positives on ordinary prose.
 * Preserves any caller-supplied `existing.sources` without overriding them.
 */
export async function resolveQuestionScopeFilter(
  store: Store,
  question: string,
  existing?: ResolvedScopeFilter,
): Promise<ResolvedScopeFilter> {
  const base = existing ?? NO_FILTER;
  if (base.sources && base.sources.length > 0) return base;

  const extracted = extractExplicitPathPrefixes(question);
  if (extracted.length === 0) return base;

  const probeGroups = extracted.map((raw) => ({ raw, probes: probePathsFor(raw) }));
  const allProbes: string[] = [];
  const seenProbes = new Set<string>();
  for (const group of probeGroups) {
    for (const probe of group.probes) {
      if (seenProbes.has(probe)) continue;
      seenProbes.add(probe);
      allProbes.push(probe);
    }
  }
  if (allProbes.length === 0) return base;

  const likePatterns = allProbes.map((probe) => `${escapeLike(probe)}/%`);
  const matchedRows = await store
    .query<{ candidate: string }>(
      `SELECT c.candidate
       FROM unnest($1::text[], $2::text[]) WITH ORDINALITY AS c(candidate, under_like, ord)
       WHERE EXISTS (
         SELECT 1 FROM documents d
         WHERE d.status = 'indexed'
           AND (d.path = c.candidate OR d.path LIKE c.under_like ESCAPE '\\')
       )
       ORDER BY c.ord`,
      [allProbes, likePatterns],
    )
    .catch(() => []);
  if (matchedRows.length === 0) return base;

  const valid = new Set(matchedRows.map((row) => row.candidate));
  const resolved: string[] = [];
  for (const group of probeGroups) {
    const hit = group.probes.find((probe) => valid.has(probe));
    if (hit && !resolved.includes(hit)) resolved.push(hit);
  }
  if (resolved.length === 0) return base;

  return resolveScopeFilter({
    kinds: base.kinds,
    sources: resolved,
    trust: base.trust,
    actor: base.actor,
  });
}

/** In-memory prefix check mirroring `pathPrefixSql` for table/claim path filtering. */
export function pathMatchesSources(path: string | null | undefined, sources: string[] | null | undefined): boolean {
  if (!sources || sources.length === 0) return true;
  if (!path) return false;
  return sources.some((prefix) => path === prefix || path.startsWith(`${prefix}/`));
}

/**
 * When a multi-paragraph question starts with a folder-scoping preamble whose
 * path prefix has already been resolved into `filter.sources`, return the body
 * after that preamble for retrieval so boilerplate framing words do not dilute
 * embeddings or BM25 terms. The answering model still receives the full prompt.
 */
export function stripScopePreamble(question: string, filter: ResolvedScopeFilter): string {
  if (!filter.sources || filter.sources.length === 0) return question;
  const parts = question
    .split(/\n\s*\n/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (parts.length < 2) return question;
  const leadPrefixes = extractExplicitPathPrefixes(parts[0]);
  if (leadPrefixes.length === 0) return question;
  const matchesResolved = leadPrefixes.some((raw) =>
    probePathsFor(raw).some((probe) => filter.sources!.includes(probe)),
  );
  if (!matchesResolved) return question;
  const rest = parts.slice(1).join('\n\n').trim();
  return rest.length >= 8 ? rest : question;
}
