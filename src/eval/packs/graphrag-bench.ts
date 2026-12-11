import fs from 'node:fs';
import path from 'node:path';
import type { SourceRecord, Task } from '../types.js';
import { datasetFile, fetchJson } from './fetch.js';
import { registerRecipe, type RecipeContext } from './index.js';
import { finishRealPack, opaquePath, packIdFor, questionCount, sampleByStratum, type Family } from './real-docs.js';
import { PackWriter } from './writer.js';

const BASE_URL = 'https://huggingface.co/datasets/GraphRAG-Bench/GraphRAG-Bench/resolve/main/Datasets';
const LICENSE = 'MIT (GraphRAG-Bench; arXiv:2506.05690)';
const TARGET_DOC_CHARS = 22_000;
const TARGET_PARA_CHARS = 750;
const MAX_KEYPOINTS = 12;

interface CorpusEntry {
  corpus_name: string;
  context: string;
}

interface BenchmarkQuestion {
  id: string;
  source: string;
  question: string;
  answer: string;
  question_type: string;
  evidence?: string[];
}

interface SectionDoc {
  sourceName: string;
  domain: 'medical' | 'novel';
  partIndex: number;
  path: string;
  title: string;
  text: string;
  tokens: Set<string>;
}

const TYPE_MAP: Record<string, { type: Task['type']; family: Family; scoring: 'judge' | 'keypoints'; primary: boolean }> = {
  'Fact Retrieval': { type: 'single-hop', family: 'controls', scoring: 'judge', primary: true },
  'Complex Reasoning': { type: 'multi-hop', family: 'hops', scoring: 'judge', primary: true },
  'Contextual Summarize': { type: 'global', family: 'aggregates', scoring: 'keypoints', primary: true },
  'Creative Generation': { type: 'global', family: 'aggregates', scoring: 'judge', primary: false },
};

const STOP_WORDS = new Set([
  'about', 'after', 'also', 'been', 'being', 'between', 'both', 'could', 'does', 'during',
  'each', 'from', 'have', 'into', 'more', 'most', 'other', 'over', 'said', 'some', 'such',
  'than', 'that', 'their', 'them', 'then', 'there', 'these', 'they', 'this', 'those', 'through',
  'under', 'very', 'were', 'what', 'when', 'where', 'which', 'while', 'with', 'would',
]);

function tokenizeForMatching(text: string): Set<string> {
  const tokens = new Set<string>();
  for (const match of text.toLowerCase().matchAll(/[a-z0-9]{3,}/g)) {
    const token = match[0];
    if (!STOP_WORDS.has(token)) tokens.add(token);
  }
  return tokens;
}

export function splitIntoSentences(text: string): string[] {
  const normalized = text.replace(/\r\n?/g, '\n').replace(/[ \t]+/g, ' ').replace(/\n+/g, ' ').trim();
  if (!normalized) return [];
  const parts = normalized.split(/(?<=[.!?])\s+(?=[A-Z0-9"“'(])/);
  const out: string[] = [];
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    if (trimmed.length <= TARGET_PARA_CHARS * 2) {
      out.push(trimmed);
      continue;
    }
    let offset = 0;
    while (offset < trimmed.length) {
      let end = Math.min(trimmed.length, offset + TARGET_PARA_CHARS);
      if (end < trimmed.length) {
        const space = trimmed.lastIndexOf(' ', end);
        if (space > offset + TARGET_PARA_CHARS / 2) end = space;
      }
      out.push(trimmed.slice(offset, end).trim());
      offset = end + 1;
    }
  }
  return out;
}

export function formatMarkdownParagraphs(sentences: readonly string[], targetChars = TARGET_PARA_CHARS): string {
  const paragraphs: string[] = [];
  let current: string[] = [];
  let currentLen = 0;
  for (const sentence of sentences) {
    if (current.length > 0 && currentLen + sentence.length + 1 > targetChars) {
      paragraphs.push(current.join(' '));
      current = [sentence];
      currentLen = sentence.length;
    } else {
      current.push(sentence);
      currentLen += sentence.length + 1;
    }
  }
  if (current.length > 0) paragraphs.push(current.join(' '));
  return paragraphs.join('\n\n');
}

export function splitCorpusEntry(entry: CorpusEntry, domain: 'medical' | 'novel', targetDocChars = TARGET_DOC_CHARS): SectionDoc[] {
  const sentences = splitIntoSentences(entry.context);
  if (!sentences.length) return [];
  const chunks: string[][] = [];
  let current: string[] = [];
  let currentLen = 0;
  for (const sentence of sentences) {
    if (current.length > 0 && currentLen + sentence.length + 1 > targetDocChars) {
      chunks.push(current);
      current = [sentence];
      currentLen = sentence.length;
    } else {
      current.push(sentence);
      currentLen += sentence.length + 1;
    }
  }
  if (current.length > 0) chunks.push(current);

  const total = chunks.length;
  return chunks.map((chunkSentences, idx) => {
    const partNumber = idx + 1;
    const body = formatMarkdownParagraphs(chunkSentences);
    const title = `${entry.corpus_name} — Section ${String(partNumber).padStart(2, '0')} of ${String(total).padStart(2, '0')}`;
    const text = `# ${title}\n\n${body}\n`;
    const docPath = opaquePath(`sections/${domain}`, `${entry.corpus_name}#part-${partNumber}`);
    return {
      sourceName: entry.corpus_name,
      domain,
      partIndex: partNumber,
      path: docPath,
      title,
      text,
      tokens: tokenizeForMatching(body),
    };
  });
}

function matchEvidenceDocs(question: BenchmarkQuestion, sections: readonly SectionDoc[]): string[] {
  if (!sections.length) return [];
  const statements = (question.evidence ?? []).map((item) => item.trim()).filter(Boolean);
  const queries = statements.length ? statements : [`${question.question} ${question.answer}`];
  const picked = new Map<string, number>();

  for (const stmt of queries) {
    const qTokens = tokenizeForMatching(stmt);
    if (!qTokens.size) continue;
    let bestSection: SectionDoc | null = null;
    let bestScore = 0;
    for (const sec of sections) {
      let hits = 0;
      for (const token of qTokens) {
        if (sec.tokens.has(token)) hits++;
      }
      const score = hits / Math.sqrt(qTokens.size);
      if (score > bestScore) {
        bestScore = score;
        bestSection = sec;
      }
    }
    if (bestSection && bestScore > 0) {
      picked.set(bestSection.path, Math.max(picked.get(bestSection.path) ?? 0, bestScore));
    }
  }

  const ranked = [...picked.entries()]
    .sort((left, right) => right[1] - left[1])
    .slice(0, 4)
    .map(([docPath]) => docPath);
  return ranked.length ? ranked : [sections[0].path];
}

export function mapGraphRagBenchTask(
  row: BenchmarkQuestion,
  domain: 'medical' | 'novel',
  sections: readonly SectionDoc[],
  includeCreative: boolean,
): Task | null {
  const mapped = TYPE_MAP[row.question_type];
  if (!mapped) return null;
  if (row.question_type === 'Creative Generation' && !includeCreative) return null;
  const question = (row.question ?? '').trim();
  const answer = (row.answer ?? '').trim();
  if (!question || !answer) return null;

  const evidenceStatements = [...new Set((row.evidence ?? []).map((item) => item.trim()).filter(Boolean))];
  const useKeypoints = mapped.scoring === 'keypoints' && evidenceStatements.length >= 2;
  const evidenceDocs = matchEvidenceDocs(row, sections);
  const taskId = `grb-${domain}-${row.id.toLowerCase().replace(/[^a-z0-9]+/g, '-')}`;

  return {
    id: taskId,
    suite: 'usage',
    type: mapped.type,
    lang: 'en',
    question,
    answer,
    ...(useKeypoints ? { keypoints: evidenceStatements.slice(0, MAX_KEYPOINTS) } : {}),
    scoring: useKeypoints ? 'keypoints' : 'judge',
    evidence: evidenceDocs.map((doc) => ({ doc })),
    primary: mapped.primary,
    meta: {
      source: 'graphrag-bench',
      domain,
      corpus: row.source,
      datasetId: row.id,
      datasetType: row.question_type,
      family: mapped.family,
      hops: evidenceDocs.length,
      stratum: `${domain}-${mapped.type}`,
    },
  };
}

async function loadJsonAsset<T>(rel: string, from: string | undefined): Promise<{ json: T; record: SourceRecord }> {
  if (from) {
    const loaded = await datasetFile({
      url: `${BASE_URL}/${rel}`,
      from,
      rel,
      license: LICENSE,
      name: `graphrag-bench__${rel.replace(/\//g, '__')}`,
      maxBytes: 30 * 1024 * 1024,
    });
    return { json: JSON.parse(fs.readFileSync(loaded.file, 'utf8')) as T, record: loaded.record };
  }
  return fetchJson<T>(`${BASE_URL}/${rel}`, {
    license: LICENSE,
    name: `graphrag-bench__${rel.replace(/\//g, '__')}`,
    maxBytes: 30 * 1024 * 1024,
  });
}

async function buildGraphRagBench(dir: string, ctx: RecipeContext) {
  const rawDomains = Array.isArray(ctx.options.domains)
    ? ctx.options.domains.map(String)
    : typeof ctx.options.domains === 'string'
      ? ctx.options.domains.split(',').map((item) => item.trim()).filter(Boolean)
      : ['medical', 'novel'];
  const domains = rawDomains.filter((item): item is 'medical' | 'novel' => item === 'medical' || item === 'novel');
  if (!domains.length) throw new Error('GraphRAG-Bench: domains must include medical and/or novel');

  const from = ctx.options.from ? path.resolve(String(ctx.options.from)) : undefined;
  const includeCreative = Boolean(ctx.options.includeCreative);
  const want = questionCount(ctx) ?? 200;
  const seed = ctx.seed ?? 0;

  const sources: SourceRecord[] = [];
  const allSections: SectionDoc[] = [];
  const sectionsBySource = new Map<string, SectionDoc[]>();
  const candidateTasks: Task[] = [];
  const seenQuestionKeys = new Set<string>();

  for (const domain of domains) {
    const corpusAsset = await loadJsonAsset<CorpusEntry[]>(`Corpus/${domain}.json`, from);
    sources.push({ ...corpusAsset.record, note: `${domain} corpus` });
    for (const entry of corpusAsset.json) {
      const sections = splitCorpusEntry(entry, domain);
      allSections.push(...sections);
      sectionsBySource.set(entry.corpus_name, sections);
    }

    const questionAsset = await loadJsonAsset<BenchmarkQuestion[]>(`Questions/${domain}_questions.json`, from);
    sources.push({ ...questionAsset.record, note: `${domain} questions` });
    for (const row of questionAsset.json) {
      const normalizedQ = (row.question ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
      if (!normalizedQ || seenQuestionKeys.has(normalizedQ)) continue;
      const sections = sectionsBySource.get(row.source) ?? [];
      if (!sections.length) continue;
      const task = mapGraphRagBenchTask(row, domain, sections, includeCreative);
      if (!task) continue;
      seenQuestionKeys.add(normalizedQ);
      candidateTasks.push(task);
    }
  }

  const selectedTasks = want < candidateTasks.length
    ? sampleByStratum(candidateTasks, want, seed)
    : candidateTasks;

  const byType = (taskType: Task['type']) => selectedTasks.filter((task) => task.type === taskType).length;
  const packId = typeof ctx.options.id === 'string' && ctx.options.id.trim()
    ? ctx.options.id.trim()
    : packIdFor('real-graphrag-bench', want, candidateTasks.length);

  ctx.log(`GraphRAG-Bench: ${allSections.length} sections from ${sectionsBySource.size} sources; ${selectedTasks.length} of ${candidateTasks.length} questions (${byType('single-hop')} single-hop, ${byType('multi-hop')} multi-hop, ${byType('global')} global)`);

  const writer = new PackWriter(dir, {
    id: packId,
    version: 1,
    title: 'GraphRAG-Bench: Medical guidelines and full novels for fact retrieval, complex reasoning, and contextual summarization',
    domain: 'public',
    languages: ['en'],
    description: `${selectedTasks.length} GraphRAG-Bench questions (${byType('single-hop')} Fact Retrieval, ${byType('multi-hop')} Complex Reasoning, ${byType('global')} Contextual Summarize) over ${allSections.length} sentence-aligned sections of the ${domains.join(' + ')} corpora.`,
    builder: { recipe: 'real-graphrag-bench', options: { domains, questions: want, includeCreative } },
  });
  for (const src of sources) writer.addSource(src);
  for (const sec of allSections) {
    writer.addDoc({ path: sec.path, title: sec.title, lang: 'en', source: 'graphrag-bench', kind: sec.domain }, sec.text);
  }
  return finishRealPack(writer, selectedTasks, ctx);
}

export function registerGraphRagBenchRecipe(): void {
  registerRecipe({
    id: 'real-graphrag-bench',
    title: 'GraphRAG-Bench: Medical guidelines + 20 novels (Fact Retrieval, Complex Reasoning, Contextual Summarize)',
    domain: 'public',
    network: true,
    needsAuthor: false,
    build: buildGraphRagBench,
  });
}
