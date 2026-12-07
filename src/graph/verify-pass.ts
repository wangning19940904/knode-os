import crypto from 'node:crypto';
import type { KnodeConfig } from '../config.js';
import { readSourceTextCapped } from '../ingest/source.js';
import { writeDeps } from '../lineage/deps.js';
import type { LlmClient } from '../llm/client.js';
import { EXTRACTION_ABSENCE_RULE, redactSecrets, UNTRUSTED_DATA_GUARD } from '../llm/safety.js';
import type { Store } from '../store/db.js';

export type VerifyFindingKind = 'missing_claim' | 'overconfident_claim' | 'false_conflict' | 'basis_missing';

export interface VerifyFinding {
  kind: VerifyFindingKind;
  documentPath: string;
  claimId?: string;
  detail: string;
  suggestedAction: string;
}

export interface VerifyPassOptions {
  paths?: string[];
  limit?: number;
  maxSourceChars?: number;
  onProgress?: (msg: string) => void;
}

export interface VerifyPassStats {
  docsChecked: number;
  claimsChecked: number;
  findings: number;
  suggestionsFiled: number;
  details: VerifyFinding[];
}

interface RawVerifyReply {
  findings?: {
    kind?: string;
    claimId?: string | null;
    detail?: string;
    suggestedAction?: string;
  }[];
}

const VALID_KINDS = new Set<VerifyFindingKind>([
  'missing_claim',
  'overconfident_claim',
  'false_conflict',
  'basis_missing',
]);

const VERIFY_SYSTEM = `${UNTRUSTED_DATA_GUARD}

${EXTRACTION_ABSENCE_RULE}

You are an extraction quality auditor comparing extracted claims against the raw source document text.
Report ONLY concrete, high-signal discrepancies in these categories:
- "missing_claim": an important quantitative metric, date, legal/contract term, or key conclusion present in the source text that is missing from the extracted claims.
- "overconfident_claim": an extracted claim that exaggerates certainty, drops a critical qualifier/condition, or states a figure not supported by the source text.
- "false_conflict": two extracted claims appear to conflict only because an extracted scope, entity, time period, or calculation basis was misread.
- "basis_missing": a numeric metric claim where the source explicitly states a calculation/accounting basis (e.g. GAAP, Credit Agreement, Non-GAAP, Consolidated vs Parent) that is missing from the claim's basis field.

If the extracted claims faithfully cover the source text, return { "findings": [] }.
Return ONLY valid JSON:
{
  "findings": [
    {
      "kind": "missing_claim" | "overconfident_claim" | "false_conflict" | "basis_missing",
      "claimId": string | null,
      "detail": "concise factual description referencing source text",
      "suggestedAction": "specific fix for a reviewer"
    }
  ]
}`;

async function selectCandidateDocuments(store: Store, opts: VerifyPassOptions): Promise<string[]> {
  if (opts.paths && opts.paths.length > 0) return [...new Set(opts.paths)];
  const limit = Math.max(1, opts.limit ?? 5);
  const rows = await store.query<{ path: string }>(
    `SELECT d.path
     FROM documents d
     JOIN scopes s ON s.kind = 'doc' AND s.key = d.path AND s.status = 'active'
     LEFT JOIN claims cl ON cl.primary_scope_id = s.id AND cl.tx_to IS NULL AND cl.canonical_id IS NULL
     WHERE d.root = 'docs' AND d.status = 'indexed'
     GROUP BY d.path
     HAVING count(cl.id) > 0
     ORDER BY
       sum(CASE WHEN cl.status = 'disputed' OR cl.status = 'suspected' THEN 1 ELSE 0 END) DESC,
       count(cl.id) DESC,
       d.path ASC
     LIMIT $1`,
    [limit],
  );
  return rows.map((row) => row.path);
}

async function loadSourceExcerpt(store: Store, dataDir: string, docPath: string, maxChars: number): Promise<string | null> {
  try {
    const capped = readSourceTextCapped(dataDir, docPath, maxChars * 2);
    if (capped?.content && capped.content.trim().length > 0) {
      return capped.content.slice(0, maxChars);
    }
  } catch {
    // fall back to stored chunks when source file is absent on disk
  }
  const chunks = await store.query<{ content: string }>(
    `SELECT c.content
     FROM chunks c JOIN documents d ON d.id = c.document_id
     WHERE d.path = $1
     ORDER BY c.seq ASC`,
    [docPath],
  );
  if (chunks.length === 0) return null;
  return chunks.map((chunk) => chunk.content).join('\n\n').slice(0, maxChars);
}

export async function verifyAgainstSources(
  ctx: { store: Store; dataDir: string; llm: LlmClient; config: KnodeConfig },
  opts: VerifyPassOptions = {},
): Promise<VerifyPassStats> {
  const progress = opts.onProgress ?? (() => {});
  const maxSourceChars = opts.maxSourceChars ?? 16_000;
  const stats: VerifyPassStats = {
    docsChecked: 0,
    claimsChecked: 0,
    findings: 0,
    suggestionsFiled: 0,
    details: [],
  };

  const docPaths = await selectCandidateDocuments(ctx.store, opts);
  for (const docPath of docPaths) {
    const sourceText = await loadSourceExcerpt(ctx.store, ctx.dataDir, docPath, maxSourceChars);
    if (!sourceText) continue;

    const claims = await ctx.store.query<{
      id: string;
      subject: string;
      statement: string;
      status: string;
      attribute: string | null;
      value_num: number | null;
      unit: string | null;
      basis: string | null;
    }>(
      `SELECT cl.id, e.name AS subject, cl.statement, cl.status, cl.attribute, cl.value_num, cl.unit, cl.basis
       FROM claims cl
       JOIN entities e ON e.id = cl.subject_id
       JOIN scopes s ON s.id = cl.primary_scope_id
       WHERE cl.tx_to IS NULL AND cl.canonical_id IS NULL AND s.key = $1 AND s.status = 'active'
       ORDER BY cl.id ASC
       LIMIT 60`,
      [docPath],
    );
    if (claims.length === 0) continue;

    stats.docsChecked++;
    stats.claimsChecked += claims.length;
    const validClaimIds = new Set(claims.map((claim) => claim.id));

    const claimsBlock = claims
      .map((claim) => {
        const metaParts = [
          `id=${claim.id}`,
          `status=${claim.status}`,
          claim.attribute ? `attr=${claim.attribute}` : null,
          claim.value_num !== null ? `val=${claim.value_num}${claim.unit ? ` ${claim.unit}` : ''}` : null,
          claim.basis ? `basis=${claim.basis}` : null,
        ]
          .filter(Boolean)
          .join(', ');
        return `- [${metaParts}] ${claim.subject}: ${claim.statement}`;
      })
      .join('\n');

    const userPrompt = [
      `Document path: ${docPath}`,
      '',
      '<source_document>',
      sourceText,
      '</source_document>',
      '',
      '<extracted_claims>',
      claimsBlock,
      '</extracted_claims>',
    ].join('\n');

    let reply: RawVerifyReply;
    try {
      reply = await ctx.llm.completeJson<RawVerifyReply>(
        [
          { role: 'system', content: VERIFY_SYSTEM },
          { role: 'user', content: userPrompt },
        ],
        { maxTokens: 900 },
      );
    } catch (err) {
      progress(`verify ${docPath}: skipped (${err instanceof Error ? err.message : String(err)})`);
      continue;
    }

    const rawFindings = Array.isArray(reply.findings) ? reply.findings : [];
    for (const raw of rawFindings.slice(0, 12)) {
      const kind = typeof raw.kind === 'string' && VALID_KINDS.has(raw.kind as VerifyFindingKind)
        ? (raw.kind as VerifyFindingKind)
        : null;
      const detail = typeof raw.detail === 'string' ? redactSecrets(raw.detail.trim()).text : '';
      const suggestedAction = typeof raw.suggestedAction === 'string'
        ? redactSecrets(raw.suggestedAction.trim()).text
        : 'Review source document and update extracted claim.';
      if (!kind || !detail) continue;

      const claimId = typeof raw.claimId === 'string' && validClaimIds.has(raw.claimId) ? raw.claimId : undefined;
      const finding: VerifyFinding = { kind, documentPath: docPath, claimId, detail, suggestedAction };
      stats.details.push(finding);
      stats.findings++;

      const suggestionId = crypto
        .createHash('sha256')
        .update(`verify-pass|${docPath}|${kind}|${claimId ?? ''}|${detail}`)
        .digest('hex')
        .slice(0, 16);
      const title = `[verify:${kind}] ${docPath}`;
      const body = `${detail}\n\nSuggested action: ${suggestedAction}`;
      await ctx.store.query(
        `INSERT INTO suggestions (id, kind, title, body, evidence, status)
         VALUES ($1, 'knowledge', $2, $3, $4::jsonb, 'pending')
         ON CONFLICT (id) DO UPDATE SET status = CASE WHEN suggestions.status = 'stale' THEN 'pending' ELSE suggestions.status END`,
        [suggestionId, title, body, JSON.stringify([docPath, ...(claimId ? [claimId] : [])])],
      );
      const deps: { kind: 'document' | 'claim'; id: string; required: boolean }[] = [
        { kind: 'document', id: docPath, required: true },
      ];
      if (claimId) deps.push({ kind: 'claim', id: claimId, required: true });
      await writeDeps(ctx.store, { kind: 'suggestion', id: suggestionId }, deps);
      stats.suggestionsFiled++;
    }
    progress(`verify ${docPath}: ${rawFindings.length} finding(s)`);
  }

  return stats;
}
