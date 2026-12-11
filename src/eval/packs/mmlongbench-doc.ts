import fs from 'node:fs';
import path from 'node:path';
import { extractPdfPageText } from '../../ingest/converters/pdf.js';
import { seededKey } from '../pack.js';
import type { SourceRecord, Task } from '../types.js';
import { datasetFile, fetchJson } from './fetch.js';
import { registerRecipe, type RecipeContext } from './index.js';
import { finishRealPack, packIdFor, questionCount, sampleByStratum } from './real-docs.js';
import { PackWriter } from './writer.js';

const SAMPLES_URL = 'https://raw.githubusercontent.com/mayubo2333/MMLongBench-Doc/main/data/samples.json';
const PDF_BASE_URL = 'https://huggingface.co/datasets/yubo2333/MMLongBench-Doc/resolve/main/documents';
const LICENSE = 'CC-BY-4.0 / Academic benchmark (MMLongBench-Doc; NeurIPS 2024)';

export interface MmlongBenchSample {
  doc_id: string;
  doc_type: string;
  question: string;
  answer: string;
  evidence_pages: string | number[];
  evidence_sources: string | string[];
  answer_format: string;
}

export function parsePyList(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.map((x) => String(x).trim()).filter(Boolean);
  if (typeof raw !== 'string') return [];
  const trimmed = raw.trim();
  if (!trimmed || trimmed === '[]' || trimmed.toLowerCase() === 'none') return [];
  try {
    const parsed = JSON.parse(trimmed);
    if (Array.isArray(parsed)) return parsed.map((x) => String(x).trim()).filter(Boolean);
  } catch {
    // Python single-quoted list fallback
  }
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return [];
    const items: string[] = [];
    const regex = /'((?:\\'|[^'])*)'|"((?:\\"|[^"])*)"|([^,\s][^,]*)/g;
    for (let m = regex.exec(inner); m !== null; m = regex.exec(inner)) {
      const val = (m[1] ?? m[2] ?? m[3] ?? '').replace(/\\(['"])/g, '$1').trim();
      if (val) items.push(val);
    }
    return items;
  }
  return [trimmed];
}

export function parseEvidencePages(raw: unknown): number[] {
  return [...new Set(
    parsePyList(raw)
      .map((s) => Number(s))
      .filter((n) => Number.isInteger(n) && n > 0),
  )];
}

export function formatMmlongAnswer(answer: string, format: string): { primary: string; aliases: string[] } {
  const trimmed = (answer ?? '').trim();
  if (format === 'List') {
    const items = parsePyList(trimmed);
    if (items.length > 0) {
      const joined = items.join('; ');
      return { primary: joined, aliases: joined === trimmed ? [] : [trimmed] };
    }
  }
  return { primary: trimmed, aliases: [] };
}

function cleanPdfFallbackTitle(docId: string): string {
  const stem = docId.replace(/\.pdf$/i, '');
  if (/^[0-9a-f]{16,}$/i.test(stem) || /(?:lva1-app|phpapp|conversion-gate)\d*/i.test(stem)) {
    return '';
  }
  return stem.replace(/[_]+/g, ' ').replace(/\s+/g, ' ').trim();
}

function isGenericPdfTitle(title: string): boolean {
  const t = title.trim();
  if (t.length < 4 || t.length > 140) return true;
  if (/^(?:untitled|microsoft word|powerpoint|slide\s*\d+|document\s*\d+|acrobat|adobe)/i.test(t)) return true;
  if (/\.(?:docx?|pptx?|xlsx?|indd|pdf)$/i.test(t)) return true;
  if (/^[0-9a-f]{16,}$/i.test(t)) return true;
  if (/^[0-9\s._-]+$/.test(t)) return true;
  return false;
}

export async function inspectPdfMetadata(pdfPath: string, docId: string): Promise<{ title: string; numPages: number }> {
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const data = new Uint8Array(fs.readFileSync(pdfPath));
  const pdf = await pdfjs.getDocument({ data, useSystemFonts: true, isEvalSupported: false }).promise;
  try {
    const numPages = pdf.numPages;
    let metaTitle = '';
    try {
      const meta = await pdf.getMetadata();
      const info = (meta.info ?? {}) as Record<string, unknown>;
      if (typeof info.Title === 'string') metaTitle = info.Title.replace(/\s+/g, ' ').trim();
    } catch {
      // ignore metadata read errors
    }
    if (metaTitle && !isGenericPdfTitle(metaTitle)) {
      return { title: metaTitle, numPages };
    }
    try {
      const page1 = await pdf.getPage(1);
      const text = await extractPdfPageText(page1);
      page1.cleanup();
      const lines = text.split('\n').map((l) => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
      const candidate = lines.find((l) => l.length >= 8 && l.length <= 120 && /[a-zA-Z\u4e00-\u9fff]{3}/.test(l) && !/^\d+$/.test(l));
      if (candidate && !isGenericPdfTitle(candidate)) {
        return { title: candidate, numPages };
      }
    } catch {
      // fall back to filename
    }
    return { title: cleanPdfFallbackTitle(docId), numPages };
  } finally {
    await pdf.destroy();
  }
}

const VISUAL_SOURCES = new Set(['Chart', 'Figure', 'Table', 'Generalized-text (Layout)']);

export function mapMmlongBenchTask(
  sample: MmlongBenchSample,
  index: number,
  docRelPath: string,
  docTitle: string,
): Task | null {
  const rawQuestion = (sample.question ?? '').trim();
  if (!rawQuestion) return null;
  const evidencePages = parseEvidencePages(sample.evidence_pages);
  const evidenceSources = parsePyList(sample.evidence_sources);
  const answerFormat = (sample.answer_format ?? '').trim() || 'Str';
  const rawAnswer = (sample.answer ?? '').trim();
  const unanswerable = answerFormat === 'None' || /^not answerable$/i.test(rawAnswer) || evidencePages.length === 0;

  const isVisual = evidenceSources.some((s) => VISUAL_SOURCES.has(s));
  const isCrossPage = evidencePages.length > 1;
  const taskType: Task['type'] = unanswerable ? 'unanswerable' : isCrossPage ? 'multi-hop' : 'single-hop';
  const stratum = unanswerable
    ? 'unanswerable'
    : isCrossPage
      ? (isVisual ? 'cross-page-visual' : 'cross-page-text')
      : (isVisual ? 'single-page-visual' : 'single-page-text');

  // Disambiguate single-doc prompts ("In this report...", "In figure 1...") for a multi-PDF corpus.
  const hasReadableTitle = Boolean(docTitle && !docTitle.startsWith('docs/'));
  const docTag = hasReadableTitle
    ? `(Document: "${docTitle}", ${docRelPath})`
    : `(Document: ${docRelPath})`;
  const question = rawQuestion.includes(docRelPath)
    ? rawQuestion
    : `${rawQuestion} ${docTag}`;

  const formatted = formatMmlongAnswer(rawAnswer, answerFormat);
  if (!unanswerable && !formatted.primary) return null;

  const safeDoc = sample.doc_id.replace(/\.pdf$/i, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').slice(0, 28);
  const taskId = `mmlb-${safeDoc}-${String(index + 1).padStart(4, '0')}`;

  return {
    id: taskId,
    suite: 'usage',
    type: taskType,
    lang: 'en',
    question,
    ...(unanswerable ? {} : { answer: formatted.primary }),
    ...(formatted.aliases.length ? { answers: formatted.aliases } : {}),
    scoring: unanswerable ? 'abstain' : 'judge',
    evidence: [{ doc: docRelPath }],
    primary: true,
    meta: {
      source: 'mmlongbench-doc',
      docId: sample.doc_id,
      docTitle,
      docType: sample.doc_type,
      evidencePages,
      evidenceSources,
      answerFormat,
      visual: isVisual,
      crossPage: isCrossPage,
      stratum,
    },
  };
}

export function selectMmlongDocIds(
  samples: readonly MmlongBenchSample[],
  maxDocs: number,
  seed: string | number,
): string[] {
  const byDoc = new Map<string, { docId: string; docType: string; total: number; visual: number; cross: number }>();
  for (const s of samples) {
    const cur = byDoc.get(s.doc_id) ?? { docId: s.doc_id, docType: s.doc_type || 'Other', total: 0, visual: 0, cross: 0 };
    cur.total++;
    const srcs = parsePyList(s.evidence_sources);
    if (srcs.some((x) => VISUAL_SOURCES.has(x))) cur.visual++;
    if (parseEvidencePages(s.evidence_pages).length > 1) cur.cross++;
    byDoc.set(s.doc_id, cur);
  }

  // Group by doc_type, prefer documents rich in visual & cross-page questions (with deterministic tie-break)
  const byType = new Map<string, typeof byDoc extends Map<string, infer V> ? V[] : never>();
  for (const info of byDoc.values()) {
    const bucket = byType.get(info.docType) ?? [];
    bucket.push(info);
    byType.set(info.docType, bucket);
  }
  const groups = [...byType.entries()]
    .sort((a, b) => seededKey(seed, a[0]).localeCompare(seededKey(seed, b[0])))
    .map(([, list]) =>
      list.sort((a, b) => {
        const scoreA = a.visual * 3 + a.cross * 2 + a.total;
        const scoreB = b.visual * 3 + b.cross * 2 + b.total;
        if (scoreB !== scoreA) return scoreB - scoreA;
        return seededKey(seed, a.docId).localeCompare(seededKey(seed, b.docId));
      }),
    );

  const picked: string[] = [];
  for (let round = 0; picked.length < maxDocs; round++) {
    let added = false;
    for (const group of groups) {
      if (round < group.length && picked.length < maxDocs) {
        picked.push(group[round].docId);
        added = true;
      }
    }
    if (!added) break;
  }
  return picked;
}

async function buildMmlongBenchDoc(dir: string, ctx: RecipeContext) {
  const from = ctx.options.from ? path.resolve(String(ctx.options.from)) : undefined;
  const want = questionCount(ctx) ?? 100;
  const seed = ctx.seed ?? 0;
  const maxDocs = Math.max(1, Number(ctx.options.maxDocs ?? 20));
  const maxPdfBytes = Math.max(1, Number(ctx.options.maxPdfMb ?? 25)) * 1024 * 1024;

  const sampleAsset = from
    ? await (async () => {
        const got = await datasetFile({
          url: SAMPLES_URL,
          from,
          rel: 'samples.json',
          license: LICENSE,
          name: 'mmlongbench-doc__samples.json',
        });
        return { json: JSON.parse(fs.readFileSync(got.file, 'utf8')) as MmlongBenchSample[], record: got.record };
      })()
    : await fetchJson<MmlongBenchSample[]>(SAMPLES_URL, {
        license: LICENSE,
        name: 'mmlongbench-doc__samples.json',
      });

  const allSamples = sampleAsset.json;
  const selectedDocIds = selectMmlongDocIds(allSamples, maxDocs, seed);

  const sources: SourceRecord[] = [{ ...sampleAsset.record, note: 'MMLongBench-Doc samples.json (1,082 QA rows across 135 PDFs)' }];
  const docsLoaded: { docId: string; docType: string; corpusPath: string; file: string; title: string; numPages: number }[] = [];
  const docById = new Map<string, { corpusPath: string; title: string; numPages: number }>();

  for (const docId of selectedDocIds) {
    const url = `${PDF_BASE_URL}/${encodeURIComponent(docId)}`;
    try {
      const got = await datasetFile({
        url,
        from,
        rel: path.join('documents', docId),
        license: LICENSE,
        name: `mmlongbench-doc__documents__${docId}`,
        maxBytes: maxPdfBytes,
      });
      const head = Buffer.alloc(5);
      const fd = fs.openSync(got.file, 'r');
      try {
        fs.readSync(fd, head, 0, 5, 0);
      } finally {
        fs.closeSync(fd);
      }
      if (head.toString('ascii') !== '%PDF-') {
        ctx.log(`MMLongBench-Doc: skipping ${docId} (not a valid PDF header)`);
        continue;
      }
      const { title, numPages } = await inspectPdfMetadata(got.file, docId);
      const docIndex = docsLoaded.length + 1;
      const corpusPath = `docs/doc-${String(docIndex).padStart(3, '0')}.pdf`;
      const docType = allSamples.find((s) => s.doc_id === docId)?.doc_type ?? 'document';
      const finalTitle = title || `${docType} #${docIndex}`;
      docsLoaded.push({ docId, docType, corpusPath, file: got.file, title: finalTitle, numPages });
      docById.set(docId, { corpusPath, title: finalTitle, numPages });
      sources.push({ ...got.record, note: `${docId} (${numPages} pages, ${docType})` });
    } catch (err) {
      ctx.log(`MMLongBench-Doc: failed to load ${docId}: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  if (docsLoaded.length === 0) {
    throw new Error('MMLongBench-Doc: no PDF documents could be loaded');
  }

  const candidates: Task[] = [];
  allSamples.forEach((sample, idx) => {
    const info = docById.get(sample.doc_id);
    if (!info) return;
    const task = mapMmlongBenchTask(sample, idx, info.corpusPath, info.title);
    if (task) candidates.push(task);
  });

  const selectedTasks = want < candidates.length
    ? sampleByStratum(candidates, want, seed)
    : candidates;

  // Keep only PDFs referenced by selected tasks (or keep all loaded docs as multi-doc distractors!)
  const totalPages = docsLoaded.reduce((sum, d) => sum + d.numPages, 0);
  const byType = (t: Task['type']) => selectedTasks.filter((x) => x.type === t).length;
  const packId = typeof ctx.options.id === 'string' && ctx.options.id.trim()
    ? ctx.options.id.trim()
    : packIdFor('real-mmlongbench-doc', want, candidates.length);

  ctx.log(`MMLongBench-Doc: ${docsLoaded.length} PDFs (${totalPages} pages); ${selectedTasks.length} of ${candidates.length} questions (${byType('single-hop')} single-page, ${byType('multi-hop')} cross-page, ${byType('unanswerable')} unanswerable)`);

  const writer = new PackWriter(dir, {
    id: packId,
    version: 1,
    title: 'MMLongBench-Doc: Long multimodal PDFs with charts, figures, tables, layouts, cross-page multi-hop, and unanswerable QA',
    domain: 'public',
    languages: ['en'],
    description: `${selectedTasks.length} MMLongBench-Doc questions (${byType('single-hop')} single-page, ${byType('multi-hop')} cross-page, ${byType('unanswerable')} unanswerable) over ${docsLoaded.length} real long PDFs (${totalPages} total pages) spanning all 7 document categories.`,
    builder: { recipe: 'real-mmlongbench-doc', options: { questions: want, maxDocs, seed } },
  });
  for (const src of sources) writer.addSource(src);
  for (const doc of docsLoaded) {
    writer.addAssetFile({
      path: doc.corpusPath,
      title: doc.title,
      lang: 'en',
      source: 'mmlongbench-doc',
      kind: doc.docType,
    }, doc.file);
  }
  return finishRealPack(writer, selectedTasks, ctx);
}

export function registerMmlongBenchDocRecipe(): void {
  registerRecipe({
    id: 'real-mmlongbench-doc',
    title: 'MMLongBench-Doc: Long multimodal PDFs (charts, figures, tables, cross-page multi-hop, unanswerable)',
    domain: 'public',
    network: true,
    needsAuthor: false,
    build: buildMmlongBenchDoc,
  });
}
