import type { Store } from './db.js';

export interface CorpusCoverage {
  totalDocs: number;
  indexedDocs: number;
  pendingDocs: number;
  errorDocs: number;
  extractedDocs: number;
  unextractedDocs: number;
  sampleIncomplete: string[];
}

export async function corpusCoverageSummary(store: Store): Promise<CorpusCoverage> {
  const [counts] = await store.query<{
    total_docs: string | number;
    indexed_docs: string | number;
    pending_docs: string | number;
    error_docs: string | number;
  }>(
    `SELECT
       COUNT(*) AS total_docs,
       COUNT(*) FILTER (WHERE status = 'indexed') AS indexed_docs,
       COUNT(*) FILTER (WHERE status = 'pending') AS pending_docs,
       COUNT(*) FILTER (WHERE status = 'error') AS error_docs
     FROM documents
     WHERE root = 'docs'`,
  );

  const [ext] = await store.query<{ extracted_docs: string | number }>(
    `SELECT COUNT(DISTINCT d.id) AS extracted_docs
     FROM documents d
     JOIN scopes s ON s.key = d.path AND s.kind = 'doc' AND s.status <> 'disposed'
     JOIN scopes child ON child.parent_id = s.id AND child.kind = 'tier1' AND child.status <> 'disposed'
     WHERE d.root = 'docs' AND d.status = 'indexed'`,
  );

  const totalDocs = Number(counts?.total_docs ?? 0);
  const indexedDocs = Number(counts?.indexed_docs ?? 0);
  const pendingDocs = Number(counts?.pending_docs ?? 0);
  const errorDocs = Number(counts?.error_docs ?? 0);
  const extractedDocs = Number(ext?.extracted_docs ?? 0);
  const unextractedDocs = Math.max(0, indexedDocs - extractedDocs);

  let sampleIncomplete: string[] = [];
  if (pendingDocs > 0 || errorDocs > 0) {
    const rows = await store.query<{ path: string; status: string }>(
      `SELECT path, status
       FROM documents
       WHERE root = 'docs' AND status IN ('pending', 'error')
       ORDER BY path
       LIMIT 5`,
    );
    sampleIncomplete = rows.map((row) => `${row.path} (${row.status})`);
  }

  return {
    totalDocs,
    indexedDocs,
    pendingDocs,
    errorDocs,
    extractedDocs,
    unextractedDocs,
    sampleIncomplete,
  };
}

export function formatCoverageNote(coverage: CorpusCoverage): string | null {
  if (coverage.totalDocs === 0) return null;
  const parts: string[] = [];
  if (coverage.errorDocs > 0) parts.push(`${coverage.errorDocs} failed conversion/indexing`);
  if (coverage.pendingDocs > 0) parts.push(`${coverage.pendingDocs} pending`);
  if (coverage.unextractedDocs > 0 && coverage.extractedDocs > 0) {
    parts.push(`${coverage.unextractedDocs}/${coverage.indexedDocs} indexed docs not yet extracted into claims`);
  }
  if (parts.length === 0) return null;
  const samples = coverage.sampleIncomplete.length > 0 ? ` (e.g. ${coverage.sampleIncomplete.join(', ')})` : '';
  return `Partial corpus coverage: ${coverage.indexedDocs}/${coverage.totalDocs} source docs indexed; ${parts.join('; ')}${samples}. Treat absence or counts as bounded to the covered documents.`;
}
