import type { EmbeddingProvider } from '../ingest/embeddings.js';
import type { Store } from '../store/db.js';
import { knownMetricsInText } from '../tables/labels.js';
import { tableMatrix, type TableCell, type TableCoverage, type TableMatrix } from '../tables/store.js';
import type { ClaimItem } from '../types.js';
import { asksForValue, metricTerms } from './rows.js';
import type { Subject } from './subjects.js';

/** Maximum rows rendered into Ask's prompt so wide matrices stay bounded. */
export const ASK_TABLE_ROWS_MAX = 48;

export interface AskTableFactsResult {
  /** Structured rows formatted as ClaimItem-compatible facts for Ask's prompt and citations. */
  facts: (ClaimItem & { chunkId: null; date: string | null })[];
  /** Summary metadata recorded on AskRoute. */
  summary: { metrics: string[]; subjects: number; rows: number; cells: number };
  /** Coverage info when subjects or periods were scoped (surfaces missing subjects/periods). */
  coverage?: TableCoverage;
}

/** Extract explicit years / quarters / dates named in the question (e.g. 2024, 2024-Q1, 2024-03-31). */
export function periodsInQuestion(question: string): string[] {
  const found = new Set<string>();
  for (const match of question.matchAll(/\b(20\d{2}-\d{2}-\d{2}|20\d{2}-Q[1-4]|20\d{2})\b/gi)) {
    found.add(match[1].toUpperCase());
  }
  for (const match of question.matchAll(/(20\d{2})\s*年\s*(?:第?([一二三四1-4])\s*季度|Q([1-4]))/gi)) {
    const quarterMap: Record<string, string> = { '一': '1', '二': '2', '三': '3', '四': '4' };
    const qtr = quarterMap[match[2]] ?? match[2] ?? match[3];
    if (qtr) found.add(`${match[1]}-Q${qtr}`);
  }
  return [...found].slice(0, 8);
}

function formatCell(period: string, cell: TableCell): string {
  const scalePart = cell.scale ? ` (${cell.scale}; scaled=${cell.valueScaled})` : '';
  const unitPart = cell.unit && !cell.text.includes(cell.unit) ? ` ${cell.unit}` : '';
  const labelPart = cell.label ? ` [${cell.label}]` : '';
  return `${period}: ${cell.text}${unitPart}${scalePart}${labelPart} @ ${cell.ref}`;
}

function matrixToFacts(matrix: TableMatrix): { facts: AskTableFactsResult['facts']; cells: number } {
  const facts: AskTableFactsResult['facts'] = [];
  let cells = 0;
  for (const row of matrix.rows.slice(0, ASK_TABLE_ROWS_MAX)) {
    const entries: string[] = [];
    let firstPeriod: string | null = null;
    for (const col of matrix.columns) {
      const cell = row.cells[col];
      if (!cell) continue;
      cells++;
      if (!firstPeriod) firstPeriod = cell.periodKey ?? col;
      entries.push(formatCell(col, cell));
    }
    if (!entries.length) continue;
    facts.push({
      id: `table:${row.path}:${row.metric}`,
      subject: row.subject,
      object: null,
      type: 'table',
      statement: `${row.subject} — ${row.metric}: ${entries.join('; ')}`,
      status: 'fact',
      kind: 'fact',
      startDate: null,
      endDate: null,
      eventDate: null,
      date: firstPeriod,
      path: row.path,
      chunkId: null,
    });
  }
  return { facts, cells };
}

/**
 * Query structured statement table facts (`v_table_facts`) for value,
 * comparison, and aggregation questions in `ask`. Returns null quickly when
 * the workspace has no parsed table facts or the question names no metric.
 */
export async function tableFactsForAsk(
  store: Store,
  question: string,
  subjects: readonly Subject[],
  opts: { embedder?: EmbeddingProvider; paths?: string[] } = {},
): Promise<AskTableFactsResult | null> {
  const knownMetrics = knownMetricsInText(question);
  if (!knownMetrics.length && !asksForValue(question)) return null;
  const countRows = await store.query<{ has_any: boolean }>(`SELECT EXISTS (SELECT 1 FROM table_facts LIMIT 1) AS has_any`).catch(() => []);
  if (!countRows[0]?.has_any) return null;

  const subjectNames = subjects.filter((subj) => !subj.concept).map((subj) => subj.text);
  const combinedMetrics: string[] = [];
  const seenMetricLower = new Set<string>();
  for (const term of [...knownMetrics, ...metricTerms(question, subjectNames)]) {
    const lowered = term.toLowerCase();
    if (seenMetricLower.has(lowered)) continue;
    seenMetricLower.add(lowered);
    combinedMetrics.push(term);
    if (combinedMetrics.length >= 6) break;
  }
  const metrics = combinedMetrics;
  if (!metrics.length) return null;

  const periods = periodsInQuestion(question);
  const querySubjects = subjectNames.length ? subjectNames.slice(0, 40) : undefined;
  const matrix = await tableMatrix(
    store,
    {
      metrics,
      ...(querySubjects ? { subjects: querySubjects } : {}),
      ...(periods.length ? { periods } : {}),
      ...(opts.paths?.length && !querySubjects ? { paths: opts.paths.slice(0, 16) } : {}),
    },
    { embedder: opts.embedder },
  ).catch(() => null);

  if (!matrix || !matrix.rows.length) return null;
  const { facts, cells } = matrixToFacts(matrix);
  if (!facts.length) return null;
  return {
    facts,
    summary: {
      metrics,
      subjects: new Set(matrix.rows.map((r) => r.subject)).size,
      rows: facts.length,
      cells,
    },
    ...(matrix.coverage ? { coverage: matrix.coverage } : {}),
  };
}
