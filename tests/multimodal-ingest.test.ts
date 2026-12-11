import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { afterAll, describe, expect, it } from 'vitest';
import { initDataDir } from '../src/fs/datadir.js';
import { readContent } from '../src/fs/sidecar.js';
import { conversionCacheKey, convertDocumentToMarkdown } from '../src/ingest/convert.js';
import { parseExifBuffer } from '../src/ingest/converters/image.js';
import { inspectPdfPageVisuals } from '../src/ingest/converters/pdf.js';
import type { VisionModel } from '../src/ingest/converters/shared.js';
import {
  collectHostImageContexts,
  extractEmbeddedImageRefs,
  inlineEmbeddedImageSummaries,
} from '../src/ingest/multimodal-context.js';
import { prepareDocs } from '../src/ingest/prepare.js';
import { loadSourceText } from '../src/ingest/source.js';
import { inspectVisualAsset } from '../src/ingest/visual-inspect.js';
import { textPdf } from './helpers/pdf.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'knode-mm-ingest-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

function mixedTextAndVectorPdf(text: string, rectCount = 30): Buffer {
  const escaped = text.replace(/([\\()])/g, '\\$1');
  const rects = Array.from(
    { length: rectCount },
    (_, idx) => `${40 + (idx % 10) * 45} ${200 + Math.floor(idx / 10) * 60} 30 40 re S`,
  ).join('\n');
  const stream = `BT /F1 16 Tf 72 720 Td (${escaped}) Tj ET\n${rects}`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
    `<< /Length ${Buffer.byteLength(stream)} >>\nstream\n${stream}\nendstream`,
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  for (let index = 0; index < objects.length; index++) {
    offsets.push(Buffer.byteLength(pdf));
    pdf += `${index + 1} 0 obj\n${objects[index]}\nendobj\n`;
  }
  const xref = Buffer.byteLength(pdf);
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  for (const offset of offsets.slice(1)) pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}

function buildExifBuffer(opts: {
  endian: 'II' | 'MM';
  make?: string;
  model?: string;
  dateTime?: string;
  dateTimeOriginal?: string;
}): Buffer {
  const little = opts.endian === 'II';
  const chunks: Buffer[] = [];
  const writeU16 = (buf: Buffer, off: number, val: number) => (little ? buf.writeUInt16LE(val, off) : buf.writeUInt16BE(val, off));
  const writeU32 = (buf: Buffer, off: number, val: number) => (little ? buf.writeUInt32LE(val, off) : buf.writeUInt32BE(val, off));

  const header = Buffer.alloc(14);
  header.write('Exif\0\0', 0, 'ascii');
  header.write(opts.endian, 6, 'ascii');
  writeU16(header, 8, 42);
  writeU32(header, 10, 8);

  type Entry = { tag: number; type: number; count: number; value?: Buffer; inlineU32?: number };
  const asciiEntry = (tag: number, value: string): Entry => {
    const raw = Buffer.from(`${value}\0`, 'utf8');
    return { tag, type: 2, count: raw.length, value: raw };
  };

  const ifd0Entries: Entry[] = [];
  if (opts.make) ifd0Entries.push(asciiEntry(0x010f, opts.make));
  if (opts.model) ifd0Entries.push(asciiEntry(0x0110, opts.model));
  if (opts.dateTime) ifd0Entries.push(asciiEntry(0x0132, opts.dateTime));

  const exifEntries: Entry[] = [];
  if (opts.dateTimeOriginal) exifEntries.push(asciiEntry(0x9003, opts.dateTimeOriginal));

  const hasExifIfd = exifEntries.length > 0;
  const ifd0Count = ifd0Entries.length + (hasExifIfd ? 1 : 0);
  const ifd0Size = 2 + ifd0Count * 12 + 4;
  const exifIfdOffset = 8 + ifd0Size;
  const exifIfdSize = hasExifIfd ? 2 + exifEntries.length * 12 + 4 : 0;

  let dataCursor = exifIfdOffset + exifIfdSize;
  const dataBlobs: Buffer[] = [];

  const encodeIfd = (entries: Entry[]): Buffer => {
    const buf = Buffer.alloc(2 + entries.length * 12 + 4);
    writeU16(buf, 0, entries.length);
    entries.forEach((entry, idx) => {
      const off = 2 + idx * 12;
      writeU16(buf, off, entry.tag);
      writeU16(buf, off + 2, entry.type);
      writeU32(buf, off + 4, entry.count);
      if (typeof entry.inlineU32 === 'number') {
        writeU32(buf, off + 8, entry.inlineU32);
      } else if (entry.value) {
        if (entry.value.length <= 4) {
          entry.value.copy(buf, off + 8);
        } else {
          writeU32(buf, off + 8, dataCursor);
          dataBlobs.push(entry.value);
          dataCursor += entry.value.length;
        }
      }
    });
    return buf;
  };

  if (hasExifIfd) {
    ifd0Entries.push({ tag: 0x8769, type: 4, count: 1, inlineU32: exifIfdOffset });
  }
  const ifd0Buf = encodeIfd(ifd0Entries);
  const exifBuf = hasExifIfd ? encodeIfd(exifEntries) : Buffer.alloc(0);

  chunks.push(header, ifd0Buf, exifBuf, ...dataBlobs);
  return Buffer.concat(chunks);
}

async function makeTestPng(filePath: string, width = 200, height = 120): Promise<void> {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  await sharp({
    create: { width, height, channels: 4, background: { r: 240, g: 245, b: 255, alpha: 1 } },
  })
    .png()
    .toFile(filePath);
}

describe('parseExifBuffer', () => {
  it('parses little-endian EXIF DateTimeOriginal and camera Make/Model', () => {
    const buf = buildExifBuffer({
      endian: 'II',
      make: 'Apple',
      model: 'iPhone 17 Pro',
      dateTime: '2026:05:15 09:00:00',
      dateTimeOriginal: '2026:05:14 21:18:05',
    });
    expect(parseExifBuffer(buf)).toEqual({
      date: '2026-05-14',
      capturedAt: '2026-05-14T21:18:05',
      camera: 'Apple iPhone 17 Pro',
    });
  });

  it('parses big-endian EXIF without duplicating make already in model', () => {
    const buf = buildExifBuffer({
      endian: 'MM',
      make: 'Canon',
      model: 'Canon EOS R5',
      dateTime: '2026:03:18 14:22:00',
    });
    expect(parseExifBuffer(buf)).toEqual({
      date: '2026-03-18',
      capturedAt: '2026-03-18T14:22:00',
      camera: 'Canon EOS R5',
    });
  });

  it('returns empty metadata on missing or malformed buffers', () => {
    expect(parseExifBuffer(undefined)).toEqual({});
    expect(parseExifBuffer(Buffer.from('not-exif-data'))).toEqual({});
  });
});

describe('PDF mixed-page visual detection and fusion', () => {
  it('detects vector graphics via inspectPdfPageVisuals and fuses Vision supplement into pdf-hybrid', async () => {
    const file = path.join(tmp, 'mixed-chart.pdf');
    fs.writeFileSync(file, mixedTextAndVectorPdf('Quarterly SLA Report: East region improved steadily.', 30));

    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const doc = await pdfjs.getDocument({ data: new Uint8Array(fs.readFileSync(file)), isEvalSupported: false }).promise;
    const page = await doc.getPage(1);
    const stats = await inspectPdfPageVisuals(page, pdfjs.OPS as unknown as Record<string, number>);
    page.cleanup();
    await doc.destroy();
    expect(stats.hasVisuals).toBe(true);
    expect(stats.vectorOps).toBeGreaterThanOrEqual(24);

    let sawVisualSupplementPrompt = false;
    const vision: VisionModel = {
      enabled: true,
      label: 'mock-vision',
      complete: async (messages, opts) => {
        const userText = messages.map((m) => m.content).join('\n');
        sawVisualSupplementPrompt = userText.includes('Extract only the substantive visual elements');
        expect(opts.images?.[0]?.path && fs.existsSync(opts.images[0].path)).toBe(true);
        return '| Region | P99 |\n|---|---|\n| East | 34 ms |';
      },
    };

    const result = await convertDocumentToMarkdown(file, 'raw/docs/mixed-chart.pdf', { vision });
    expect(sawVisualSupplementPrompt).toBe(true);
    expect(result.kind).toBe('pdf-hybrid');
    expect(result.markdown).toContain('Quarterly SLA Report: East region improved steadily.');
    expect(result.markdown).toContain('### Visual Content');
    expect(result.markdown).toContain('| East | 34 ms |');
  });

  it('suppresses decorative-only pages when Vision supplement responds NONE', async () => {
    const file = path.join(tmp, 'decorative.pdf');
    fs.writeFileSync(file, mixedTextAndVectorPdf('Standard policy text with decorative borders only.', 30));

    const vision: VisionModel = {
      enabled: true,
      label: 'mock-vision',
      complete: async () => 'NONE',
    };

    const result = await convertDocumentToMarkdown(file, 'raw/docs/decorative.pdf', { vision });
    expect(result.kind).toBe('pdf-text');
    expect(result.markdown).toContain('Standard policy text with decorative borders only.');
    expect(result.markdown).not.toContain('### Visual Content');
  });

  it('does not invoke Vision on pure text PDFs', async () => {
    const file = path.join(tmp, 'pure-text.pdf');
    fs.writeFileSync(file, textPdf('Pure text report without any embedded charts or images.'));
    let visionCalls = 0;

    const result = await convertDocumentToMarkdown(file, 'raw/docs/pure-text.pdf', {
      vision: {
        enabled: true,
        label: 'mock-vision',
        complete: async () => {
          visionCalls++;
          return 'unexpected';
        },
      },
    });
    expect(visionCalls).toBe(0);
    expect(result.kind).toBe('pdf-text');
  });
});

describe('host-context extraction, cache key stability, and two-phase prepareDocs', () => {
  it('extracts markdown, wikilink, and HTML image embeds while ignoring remote URLs', () => {
    const allRaw = new Set([
      'raw/docs/notes/incident.md',
      'raw/docs/diagrams/escalation.png',
      'raw/docs/scans/report.png',
      'raw/docs/charts/q2.png',
    ]);
    const md = [
      '---',
      'title: Incident Runbook',
      'date: "2026-02-01"',
      '---',
      '# Incident Runbook',
      '## Escalation Path',
      'Follow the chart ![Escalation Flow](../diagrams/escalation.png) for P0 outages.',
      'See also ![[report.png|Checkup Scan]] and <img src="../charts/q2.png" alt="Q2 KPI">.',
      'Ignore remote ![logo](https://example.com/logo.png).',
    ].join('\n');

    const refs = extractEmbeddedImageRefs('raw/docs/notes/incident.md', md, allRaw);
    expect(refs.map((r) => r.imageRel)).toEqual([
      'raw/docs/diagrams/escalation.png',
      'raw/docs/scans/report.png',
      'raw/docs/charts/q2.png',
    ]);
    expect(refs[0]).toMatchObject({
      alt: 'Escalation Flow',
      hostTitle: 'Incident Runbook',
      hostDate: '2026-02-01T00:00:00.000Z',
      sectionHeading: 'Escalation Path',
    });
  });

  it('preserves legacy conversionCacheKey without hostContext and isolates key with hostContext', async () => {
    const pngPath = path.join(tmp, 'key-check.png');
    await makeTestPng(pngPath);
    const vision: VisionModel = { enabled: true, label: 'gpt-vision', complete: async () => 'ok' };

    const keyWithoutCtx = conversionCacheKey({ vision }, 'raw/docs/key-check.png');
    const keyWithCtx = conversionCacheKey({ vision, hostContext: 'Host doc: Runbook' }, 'raw/docs/key-check.png');
    expect(keyWithoutCtx).not.toContain('ctx:');
    expect(keyWithCtx).toContain('ctx:');
    expect(keyWithCtx).not.toBe(keyWithoutCtx);
  });

  it('prepares embedded images before host Markdown docs, passes hostContext to Vision, and inlines sidecar summary in readSource', async () => {
    const dataDir = path.join(tmp, 'two-phase-workspace');
    initDataDir(dataDir);

    const imgPath = path.join(dataDir, 'raw/docs/diagrams/flow.png');
    await makeTestPng(imgPath);
    const hostMdPath = path.join(dataDir, 'raw/docs/notes/runbook.md');
    fs.mkdirSync(path.dirname(hostMdPath), { recursive: true });
    fs.writeFileSync(
      hostMdPath,
      [
        '---',
        'title: Core Incident SOP',
        'date: "2026-02-10"',
        '---',
        '',
        '# Core Incident SOP',
        '',
        '## P0 Escalation',
        'Refer to ![P0 Flow](../diagrams/flow.png) before approving rollback.',
        '',
      ].join('\n'),
    );

    const contexts = collectHostImageContexts(dataDir, ['raw/docs/notes/runbook.md', 'raw/docs/diagrams/flow.png']);
    expect(contexts.get('raw/docs/diagrams/flow.png')).toContain('Core Incident SOP');
    expect(contexts.get('raw/docs/diagrams/flow.png')).toContain('P0 Escalation');

    let visionPrompt = '';
    const vision: VisionModel = {
      enabled: true,
      label: 'mock-vision',
      complete: async (messages) => {
        visionPrompt = messages.map((m) => m.content).join('\n');
        return [
          '```mermaid',
          'flowchart TD',
          '  A[P0 Outage] -->|over 15m| B[Reliability Director]',
          '```',
          '',
          '### Nodes & Directed Edges',
          '| From | Condition | To |',
          '|---|---|---|',
          '| P0 Outage | >15m | Reliability Director |',
        ].join('\n');
      },
    };

    const prep1 = await prepareDocs(dataDir, { vision });
    expect(prep1.stats.prepared).toBe(2);
    expect(visionPrompt).toContain('Core Incident SOP');
    expect(visionPrompt).toContain('P0 Escalation');

    const imgSidecar = readContent(dataDir, 'raw/docs/diagrams/flow.png');
    expect(imgSidecar).toContain('Reliability Director');

    const hostSource = loadSourceText(dataDir, 'raw/docs/notes/runbook.md', 'docs');
    expect(hostSource).not.toBeNull();
    expect(hostSource!.text).toContain('> [Embedded visual: raw/docs/diagrams/flow.png]');
    expect(hostSource!.text).toContain('Reliability Director');

    expect(inlineEmbeddedImageSummaries(dataDir, 'raw/docs/notes/runbook.md', hostSource!.text)).toBe(hostSource!.text);

    const prep2 = await prepareDocs(dataDir, { vision });
    expect(prep2.stats.prepared).toBe(0);
    expect(prep2.stats.unchanged).toBe(2);
  });
});

describe('inspectVisualAsset on-demand inspection', () => {
  it('inspects an image directly with Vision and returns cleaned response', async () => {
    const imgPath = path.join(tmp, 'inspect-target.png');
    await makeTestPng(imgPath, 320, 180);

    let capturedQuestion = '';
    let receivedImageCount = 0;
    const res = await inspectVisualAsset({
      absPath: imgPath,
      rel: 'raw/docs/charts/inspect-target.png',
      question: 'What is the East region P99 latency in 2026-Q2?',
      vision: {
        enabled: true,
        label: 'inspect-vision',
        complete: async (messages, opts) => {
          capturedQuestion = messages[1]?.content ?? '';
          receivedImageCount = opts.images?.length ?? 0;
          return '```\nEast region 2026-Q2 P99 latency is 34 ms.\n```';
        },
      },
    });

    expect(res.kind).toBe('image');
    expect(res.model).toBe('inspect-vision');
    expect(res.answer).toBe('East region 2026-Q2 P99 latency is 34 ms.');
    expect(capturedQuestion).toContain('East region P99 latency');
    expect(receivedImageCount).toBe(1);
  });

  it('renders requested PDF pages and rejects out-of-range pages', async () => {
    const pdfPath = path.join(tmp, 'inspect-doc.pdf');
    fs.writeFileSync(pdfPath, textPdf('Figure 2: Annual throughput reached 912 ops/s.'));

    const vision: VisionModel = {
      enabled: true,
      label: 'inspect-vision',
      complete: async (messages, opts) => {
        expect(opts.images?.length).toBe(1);
        expect(messages[1]?.content).toContain('912 ops/s');
        return '912 ops/s';
      },
    };

    const ok = await inspectVisualAsset({
      absPath: pdfPath,
      rel: 'raw/docs/papers/inspect-doc.pdf',
      question: 'What throughput is shown on page 1?',
      pages: [1],
      vision,
    });
    expect(ok.kind).toBe('pdf');
    expect(ok.pages).toEqual([1]);
    expect(ok.totalPages).toBe(1);
    expect(ok.answer).toBe('912 ops/s');

    await expect(
      inspectVisualAsset({
        absPath: pdfPath,
        rel: 'raw/docs/papers/inspect-doc.pdf',
        question: 'Page 5?',
        pages: [5],
        vision,
      }),
    ).rejects.toThrow(/out of range/i);
  });
});
