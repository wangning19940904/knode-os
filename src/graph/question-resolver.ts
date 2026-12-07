import crypto from 'node:crypto';
import type { KnodeConfig } from '../config.js';
import type { EmbeddingProvider } from '../ingest/embeddings.js';
import { applyScope } from '../lineage/scope.js';
import type { TrustTier } from '../lineage/trust.js';
import type { LlmClient } from '../llm/client.js';
import { QUERY_ABSENCE_RULE, redactSecrets, UNTRUSTED_DATA_GUARD } from '../llm/safety.js';
import { search } from '../search/search.js';
import type { Store } from '../store/db.js';
import { toDateString } from '../store/temporal.js';
import { normalizeBasis } from './claim-state.js';
import { applyExtraction } from './llm-extract.js';

export interface OpenQuestionRow {
  id: string;
  source_path: string;
  entity_id: string | null;
  entity_name: string | null;
  question: string;
  category: string;
  priority: number;
  status: string;
  needed_doc: string | null;
}

export interface ResolveQuestionsOptions {
  limit?: number;
  entityName?: string;
  writeClaims?: boolean;
  trust?: TrustTier;
  onProgress?: (msg: string) => void;
}

export interface ResolveQuestionsStats {
  examined: number;
  resolved: number;
  unresolvable: number;
  skipped: number;
  claimsWritten: number;
}

interface ResolverReply {
  status?: string;
  answer?: string | null;
  quote?: string | null;
  sourcePath?: string | null;
  attribute?: string | null;
  value?: number | string | null;
  unit?: string | null;
  basis?: string | null;
  neededDoc?: string | null;
}

const RESOLVER_SYSTEM = `${UNTRUSTED_DATA_GUARD}

${QUERY_ABSENCE_RULE}

You are a targeted gap-resolution verifier for a local knowledge base.
Given one open question and evidence retrieved strictly from the local corpus (existing claims, table facts, and raw document excerpts), determine whether the question is directly answered by the supplied evidence.

Rules:
- Only return status "resolved" if the supplied evidence explicitly answers the question with a concrete sourcePath copied verbatim from the evidence list.
- Never infer, extrapolate, or use outside knowledge. If the supplied local evidence does not answer the question, return status "unresolvable" and specify what document or record would be needed in "neededDoc".
- Keep "answer" concise and factual, preserving exact figures, dates, and definitions.
- Keep "quote" <= 240 characters, copied verbatim from the cited evidence when helpful.
- If a specific calculation or accounting basis is explicitly named (e.g. GAAP, Credit Agreement, Non-GAAP), set "basis".
- Return ONLY valid JSON matching:
{
  "status": "resolved" | "unresolvable",
  "answer": string | null,
  "quote": string | null,
  "sourcePath": string | null,
  "attribute": string | null,
  "value": number | string | null,
  "unit": string | null,
  "basis": string | null,
  "neededDoc": string | null
}`;

function extractKeywords(text: string): string[] {
  const tokens = text
    .toLowerCase()
    .match(/[a-z0-9_.-]{3,}|[\u4e00-\u9fff]{2,}/g) ?? [];
  const stop = new Set(['what', 'does', 'when', 'where', 'which', 'with', 'from', 'that', 'this', 'have', 'been', 'were', 'about', 'into', 'under', 'their', 'there']);
  return [...new Set(tokens.filter((tok) => !stop.has(tok)))].slice(0, 6);
}

async function gatherEvidence(
  store: Store,
  embedder: EmbeddingProvider | undefined,
  config: KnodeConfig,
  item: OpenQuestionRow,
): Promise<{ text: string; candidatePaths: Set<string>; subjectName: string | null; subjectType: string }> {
  const candidatePaths = new Set<string>();
  const sections: string[] = [];
  let subjectName = item.entity_name;
  let subjectType = 'organization';

  if (item.entity_id) {
    const [entity] = await store.query<{ name: string; type: string }>(
      `SELECT name, type FROM entities WHERE id = $1 AND tx_to IS NULL`,
      [item.entity_id],
    );
    if (entity) {
      subjectName = entity.name;
      subjectType = entity.type;
    }
    const claims = await store.query<{
      statement: string;
      source_path: string | null;
      basis: string | null;
      effective_at: string | Date | null;
    }>(
      `SELECT statement, source_path, basis, effective_at
       FROM v_claims
       WHERE subject_id = $1 AND superseded_by IS NULL
       ORDER BY effective_at DESC NULLS LAST, id
       LIMIT 12`,
      [item.entity_id],
    );
    if (claims.length > 0) {
      const lines = claims.map((claim) => {
        if (claim.source_path) candidatePaths.add(claim.source_path);
        const basisPart = claim.basis ? ` [${claim.basis}]` : '';
        const datePart = claim.effective_at ? ` (${toDateString(claim.effective_at)})` : '';
        return `- ${claim.statement}${basisPart}${datePart} [source: ${claim.source_path ?? 'unknown'}]`;
      });
      sections.push(`Existing claims for ${subjectName ?? 'entity'}:\n${lines.join('\n')}`);
    }
  }

  if (subjectName) {
    const tableRows = await store.query<{
      source_path: string;
      label: string;
      period: string | null;
      value_text: string | null;
      value_num: number | null;
      unit: string | null;
      basis: string | null;
    }>(
      `SELECT source_path, label, period, value_text, value_num, unit, basis
       FROM v_table_facts
       WHERE lower(subject) = lower($1)
       ORDER BY line
       LIMIT 8`,
      [subjectName],
    );
    if (tableRows.length > 0) {
      const lines = tableRows.map((row) => {
        candidatePaths.add(row.source_path);
        const val = row.value_text ?? (row.value_num !== null ? `${row.value_num}${row.unit ? ` ${row.unit}` : ''}` : '');
        const basisPart = row.basis ? ` [${row.basis}]` : '';
        return `- ${row.label}${row.period ? ` (${row.period})` : ''}: ${val}${basisPart} [source: ${row.source_path}]`;
      });
      sections.push(`Table facts for ${subjectName}:\n${lines.join('\n')}`);
    }
  }

  const queryText = [subjectName, item.question, item.needed_doc].filter(Boolean).join(' ');
  const excerpts: { path: string; content: string }[] = [];

  if (embedder) {
    const hits = await search(store, embedder, queryText, {
      k: 6,
      mode: 'sag',
      heat: config.heat,
      sag: config.retrieval.sag,
      track: false,
    }).catch(() => []);
    for (const hit of hits) {
      candidatePaths.add(hit.path);
      excerpts.push({ path: hit.path, content: hit.content.slice(0, 900) });
    }
  }

  if (excerpts.length === 0) {
    const keywords = extractKeywords(queryText);
    if (keywords.length > 0) {
      const clauses = keywords.map((_, idx) => `c.content ILIKE $${idx + 1}`).join(' OR ');
      const params = keywords.map((kw) => `%${kw}%`);
      const rows = await store.query<{ path: string; content: string }>(
        `SELECT d.path, c.content
         FROM chunks c JOIN documents d ON d.id = c.document_id
         WHERE d.status = 'indexed' AND (${clauses})
         ORDER BY d.path, c.seq
         LIMIT 6`,
        params,
      );
      for (const row of rows) {
        candidatePaths.add(row.path);
        excerpts.push({ path: row.path, content: row.content.slice(0, 900) });
      }
    }
  }

  if (excerpts.length > 0) {
    const blocks = excerpts.map(
      (ex, idx) => `[Excerpt ${idx + 1} | sourcePath: ${ex.path}]\n${ex.content}`,
    );
    sections.push(`Raw corpus excerpts:\n${blocks.join('\n\n')}`);
  }

  const text = sections.length > 0
    ? sections.join('\n\n')
    : '(No matching claims, table facts, or document excerpts found in the local corpus.)';

  return { text, candidatePaths, subjectName, subjectType };
}

export async function resolveOpenQuestions(
  ctx: { store: Store; llm: LlmClient; embedder?: EmbeddingProvider; config: KnodeConfig },
  opts: ResolveQuestionsOptions = {},
): Promise<ResolveQuestionsStats> {
  const limit = Math.max(1, opts.limit ?? ctx.config.review?.resolveLimit ?? 10);
  const progress = opts.onProgress ?? (() => {});
  const stats: ResolveQuestionsStats = {
    examined: 0,
    resolved: 0,
    unresolvable: 0,
    skipped: 0,
    claimsWritten: 0,
  };

  const params: unknown[] = [limit];
  const entityFilter = opts.entityName
    ? `AND lower(COALESCE(e.name, q.entity_name, '')) = lower($2)`
    : '';
  if (opts.entityName) params.push(opts.entityName);

  const questions = await ctx.store.query<OpenQuestionRow>(
    `SELECT q.id, q.source_path, q.entity_id, COALESCE(e.name, q.entity_name) AS entity_name,
            q.question, q.category, q.priority, q.status, q.needed_doc
     FROM open_questions q
     LEFT JOIN entities e ON e.id = q.entity_id AND e.tx_to IS NULL
     WHERE q.tx_to IS NULL AND q.status = 'open' ${entityFilter}
     ORDER BY q.priority DESC, q.tx_from ASC, q.id ASC
     LIMIT $1`,
    params,
  );

  if (questions.length === 0) return stats;

  for (const item of questions) {
    stats.examined++;
    const evidence = await gatherEvidence(ctx.store, ctx.embedder, ctx.config, item);

    if (evidence.candidatePaths.size === 0) {
      const needed = item.needed_doc ?? 'Additional primary source document not present in local corpus';
      await ctx.store.query(
        `UPDATE open_questions
         SET status = 'unresolvable', resolution = $2, needed_doc = COALESCE(needed_doc, $3)
         WHERE id = $1 AND tx_to IS NULL`,
        [item.id, 'No relevant local evidence found in corpus.', needed],
      );
      stats.unresolvable++;
      progress(`gap ${item.id}: unresolvable (no local evidence)`);
      continue;
    }

    const userPrompt = [
      `Open question (${item.category}, priority ${item.priority.toFixed(2)}): ${item.question}`,
      `Origin document: ${item.source_path}`,
      evidence.subjectName ? `Entity: ${evidence.subjectName}` : null,
      item.needed_doc ? `Previously suspected needed doc: ${item.needed_doc}` : null,
      '',
      '<evidence>',
      evidence.text,
      '</evidence>',
    ]
      .filter((line): line is string => line !== null)
      .join('\n');

    let reply: ResolverReply;
    try {
      reply = await ctx.llm.completeJson<ResolverReply>(
        [
          { role: 'system', content: RESOLVER_SYSTEM },
          { role: 'user', content: userPrompt },
        ],
        { maxTokens: 500 },
      );
    } catch (err) {
      stats.skipped++;
      progress(`gap ${item.id}: skipped (${err instanceof Error ? err.message : String(err)})`);
      continue;
    }

    const answerText = typeof reply.answer === 'string' ? redactSecrets(reply.answer.trim()).text : '';
    const citedPath = typeof reply.sourcePath === 'string' ? reply.sourcePath.trim() : '';
    const validCitation = citedPath.length > 0 && evidence.candidatePaths.has(citedPath);

    if (reply.status === 'resolved' && answerText.length > 0 && validCitation) {
      await ctx.store.query(
        `UPDATE open_questions
         SET status = 'resolved', resolution = $2, resolved_target = $3
         WHERE id = $1 AND tx_to IS NULL`,
        [item.id, answerText, citedPath],
      );
      stats.resolved++;

      if (opts.writeClaims !== false && evidence.subjectName) {
        const quote = typeof reply.quote === 'string' ? redactSecrets(reply.quote.trim()).text.slice(0, 240) : undefined;
        const basis = normalizeBasis(reply.basis) ?? undefined;
        const scopeSha = crypto
          .createHash('sha256')
          .update(`${item.id}|${answerText}|${citedPath}`)
          .digest('hex')
          .slice(0, 16);
        const [docRow] = await ctx.store.query<{ id: string; title: string | null }>(
          `SELECT id, title FROM documents WHERE path = $1 LIMIT 1`,
          [citedPath],
        );
        await applyScope(
          ctx.store,
          { kind: 'gap-resolution', key: `gap:${item.id}` },
          scopeSha,
          { actor: 'agent:gap-resolver', trust: opts.trust ?? 'quarantined' },
          async (writer) => {
            await applyExtraction(
              writer,
              {
                documentId: docRow?.id ?? `gap:${item.id}`,
                path: citedPath,
                title: docRow?.title ?? citedPath,
                chunkIds: [],
              },
              [{ name: evidence.subjectName!, type: evidence.subjectType }],
              [],
              [
                {
                  subject: evidence.subjectName!,
                  type: reply.attribute ? 'metric' : 'fact',
                  statement: answerText,
                  status: 'fact',
                  attribute: typeof reply.attribute === 'string' ? reply.attribute : undefined,
                  value: reply.value ?? undefined,
                  unit: typeof reply.unit === 'string' ? reply.unit : undefined,
                  basis,
                  quote,
                },
              ],
              'gap-resolver',
            );
          },
        );
        stats.claimsWritten++;
      }
      progress(`gap ${item.id}: resolved via ${citedPath}`);
    } else {
      const neededDoc =
        typeof reply.neededDoc === 'string' && reply.neededDoc.trim().length > 0
          ? redactSecrets(reply.neededDoc.trim()).text
          : item.needed_doc;
      const reason =
        reply.status === 'resolved' && !validCitation
          ? 'Model answer lacked a verifiable local source citation.'
          : answerText || 'Confirmed unresolvable from current local corpus.';
      await ctx.store.query(
        `UPDATE open_questions
         SET status = 'unresolvable', resolution = $2, needed_doc = COALESCE($3, needed_doc)
         WHERE id = $1 AND tx_to IS NULL`,
        [item.id, reason, neededDoc],
      );
      stats.unresolvable++;
      progress(`gap ${item.id}: unresolvable${neededDoc ? ` (needs: ${neededDoc})` : ''}`);
    }
  }

  return stats;
}
