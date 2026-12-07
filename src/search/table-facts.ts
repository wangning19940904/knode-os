import type { EmbeddingProvider } from '../ingest/embeddings.js';
import type { Store } from '../store/db.js';
import { knownMetricsInText } from '../tables/labels.js';
import { tableMatrix, type TableCell, type TableCoverage, type TableMatrix } from '../tables/store.js';
import type { ClaimItem } from '../types.js';
import { asksForValue, metricTerms } from './rows.js';
import { pathMatchesSources } from './scope-prefix.js';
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
  opts: { embedder?: EmbeddingProvider; paths?: string[]; sources?: string[] | null } = {},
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

  if (matrix && matrix.rows.length) {
    const scopedMatrix: TableMatrix = opts.sources?.length
      ? { ...matrix, rows: matrix.rows.filter((row) => pathMatchesSources(row.path, opts.sources)) }
      : matrix;
    const { facts, cells } = matrixToFacts(scopedMatrix);
    if (facts.length) {
      return {
        facts,
        summary: {
          metrics,
          subjects: new Set(scopedMatrix.rows.map((r) => r.subject)).size,
          rows: facts.length,
          cells,
        },
        ...(matrix.coverage ? { coverage: matrix.coverage } : {}),
      };
    }
  }

  // Fallback for transposed tables where row labels are time periods (e.g. "2024年第1周")
  // and column headers (`period`) hold the metric names (e.g. "服务可用性", "支付成功率").
  return queryTransposedTableFacts(store, metrics, querySubjects, periods, opts.paths, opts.sources);
}

const TRANSPOSED_ROWS_MAX = 120;

function escapeLike(raw: string): string {
  return `%${raw.replace(/[%_\\]/g, (ch) => `\\${ch}`)}%`;
}

async function queryTransposedTableFacts(
  store: Store,
  metrics: readonly string[],
  subjects: readonly string[] | undefined,
  periods: readonly string[],
  paths: readonly string[] | undefined,
  sources?: readonly string[] | null,
): Promise<AskTableFactsResult | null> {
  const metricPatterns = metrics
    .map((m) => m.trim())
    .filter((m) => m.length >= 2)
    .map(escapeLike);
  if (!metricPatterns.length) return null;

  const metricLowerSet = new Set(metrics.map((m) => m.toLowerCase()));
  const filteredSubjects = (subjects ?? []).filter((s) => {
    const low = s.toLowerCase();
    return low.length >= 2 && !metricLowerSet.has(low);
  });

  const params: unknown[] = [metricPatterns];
  const where: string[] = [`tf.period ILIKE ANY($1::text[])`];

  if (filteredSubjects.length > 0) {
    params.push(filteredSubjects.map(escapeLike));
    where.push(`tf.subject ILIKE ANY($${params.length}::text[])`);
  } else if (paths?.length) {
    params.push(paths.slice(0, 16));
    where.push(`tf.source_path = ANY($${params.length}::text[])`);
  }

  if (periods.length > 0) {
    const periodPatterns = periods.map(escapeLike);
    params.push(periodPatterns);
    const idx = params.length;
    where.push(`(tf.label ILIKE ANY($${idx}::text[]) OR tf.doc_period ILIKE ANY($${idx}::text[]) OR tf.source_path ILIKE ANY($${idx}::text[]))`);
  }

  params.push(TRANSPOSED_ROWS_MAX);
  type TransposedTableRow = {
    subject: string;
    label: string;
    period: string;
    value_num: number | null;
    value_text: string;
    unit: string | null;
    source_path: string;
    line: number | null;
  };
  const rawRows = await store
    .query<TransposedTableRow>(
      `SELECT tf.subject, tf.label, tf.period, tf.value_num, tf.value_text, tf.unit, tf.source_path, tf.line
         FROM table_facts tf
        WHERE ${where.join(' AND ')}
        ORDER BY tf.period, tf.source_path, tf.line NULLS LAST, tf.label
        LIMIT $${params.length}`,
      params,
    )
    .catch((): TransposedTableRow[] => []);
  const rows = sources?.length ? rawRows.filter((row) => pathMatchesSources(row.source_path, sources as string[])) : rawRows;

  if (!rows.length) return null;

  const byMetricAndPath = new Map<string, TransposedTableRow[]>();
  const byMetricNumeric = new Map<string, { nums: number[]; unit: string | null; subject: string; paths: Set<string> }>();
  for (const row of rows) {
    const groupKey = `${row.period}\0${row.source_path}`;
    const bucket = byMetricAndPath.get(groupKey);
    if (bucket) bucket.push(row);
    else byMetricAndPath.set(groupKey, [row]);

    if (row.value_num !== null && Number.isFinite(Number(row.value_num))) {
      const numVal = Number(row.value_num);
      const rowSubjLower = row.subject.toLowerCase();
      const matchedSubj = filteredSubjects.find((subj) => {
        const low = subj.toLowerCase();
        return rowSubjLower.includes(low) || low.includes(rowSubjLower);
      });
      const entry = byMetricNumeric.get(row.period) ?? {
        nums: [],
        unit: row.unit,
        subject: matchedSubj ?? row.subject,
        paths: new Set<string>(),
      };
      entry.nums.push(numVal);
      entry.paths.add(row.source_path);
      byMetricNumeric.set(row.period, entry);
    }
  }

  const facts: AskTableFactsResult['facts'] = [];
  for (const [metricName, agg] of byMetricNumeric) {
    if (agg.nums.length < 2) continue;
    const sum = agg.nums.reduce((acc, v) => acc + v, 0);
    const mean = sum / agg.nums.length;
    const min = Math.min(...agg.nums);
    const max = Math.max(...agg.nums);
    const unitSuffix = agg.unit ? agg.unit : '';
    const periodNote = periods.length ? ` (${periods.join(', ')})` : '';
    facts.push({
      id: `table-transposed-agg:${agg.subject}:${metricName}`,
      subject: agg.subject,
      object: null,
      type: 'table',
      statement: `${agg.subject} — ${metricName}${periodNote} [computed over ${agg.nums.length} table rows across ${agg.paths.size} docs]: mean=${mean.toFixed(6)}${unitSuffix}, sum=${sum.toFixed(6)}${unitSuffix}, min=${min}${unitSuffix}, max=${max}${unitSuffix}`,
      status: 'fact',
      kind: 'fact',
      startDate: null,
      endDate: null,
      eventDate: null,
      date: periods[0] ?? null,
      path: [...agg.paths][0] ?? null,
      chunkId: null,
    });
  }

  let cells = 0;
  for (const [, groupRows] of byMetricAndPath) {
    if (facts.length >= ASK_TABLE_ROWS_MAX) break;
    const first = groupRows[0];
    const entries = groupRows.map((row) => {
      cells += 1;
      const ref = row.line ? `${row.source_path}#L${row.line}` : row.source_path;
      const unitPart = row.unit && !row.value_text.includes(row.unit) ? ` ${row.unit}` : '';
      return `${row.label}: ${row.value_text}${unitPart} @ ${ref}`;
    });
    facts.push({
      id: `table-transposed:${first.source_path}:${first.period}`,
      subject: first.subject,
      object: null,
      type: 'table',
      statement: `${first.subject} — ${first.period}: ${entries.join('; ')}`,
      status: 'fact',
      kind: 'fact',
      startDate: null,
      endDate: null,
      eventDate: null,
      date: periods[0] ?? null,
      path: first.source_path,
      chunkId: null,
    });
  }

  if (!facts.length) return null;
  return {
    facts,
    summary: {
      metrics: [...new Set(rows.map((r) => r.period))],
      subjects: new Set(rows.map((r) => r.subject)).size,
      rows: facts.length,
      cells,
    },
  };
}
