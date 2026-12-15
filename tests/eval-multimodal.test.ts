import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { agentArgs, closingArgs } from '../src/eval/agent.js';
import { Meter } from '../src/eval/meter.js';
import { isBinaryAssetPath, loadPack, validatePack } from '../src/eval/pack.js';
import { recipe } from '../src/eval/packs/index.js';
import {
  formatMmlongAnswer,
  inspectPdfMetadata,
  mapMmlongBenchTask,
  parseEvidencePages,
  parsePyList,
  selectMmlongDocIds,
  type MmlongBenchSample,
} from '../src/eval/packs/mmlongbench-doc.js';
import '../src/eval/packs/recipes.js';
import { PackWriter } from '../src/eval/packs/writer.js';
import { taskPrompt } from '../src/eval/prompts.js';
import { type ChatBackend, type ChatRequest, extractContentImages, startShim } from '../src/eval/shim.js';
import { hasVisualAssets } from '../src/eval/systems/agents.js';
import { DEFAULT_SYSTEMS, DIAGNOSTIC_SYSTEMS, makeSystems, SYSTEM_TRACKS, SYSTEMS } from '../src/eval/systems/index.js';
import { inspectVisualAsset } from '../src/ingest/visual-inspect.js';
import { CODEX_SERVICES_OFF } from '../src/llm/cli.js';
import { textPdf } from './helpers/pdf.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'knode-eval-mm-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

const PNG_A = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  'base64',
);
const PNG_B = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

describe('eval shim multimodal image forwarding and cache isolation', () => {
  it('extracts data-URL images from image_url and input_image content parts', () => {
    const imgs = extractContentImages([
      { type: 'text', text: 'Describe both images.' },
      { type: 'image_url', image_url: { url: `data:image/png;base64,${PNG_A.toString('base64')}` } },
      { type: 'input_image', image_url: `data:image/png;base64,${PNG_B.toString('base64')}` },
    ]);
    expect(imgs).toHaveLength(2);
    expect(imgs[0].mimeType).toBe('image/png');
    expect(imgs[0].sha256).not.toBe(imgs[1].sha256);
  });

  it('forwards images to ChatBackend and isolates reply cache by image digest', async () => {
    const seen: ChatRequest[] = [];
    const backend: ChatBackend = {
      label: 'mock-vision',
      async complete(req) {
        seen.push(req);
        const digest = req.images?.[0]?.sha256.slice(0, 8) ?? 'none';
        return {
          text: `seen:${digest}`,
          model: 'mock-vision',
          usage: { inputTokens: 10, outputTokens: 4, cachedInputTokens: 0 },
        };
      },
    };
    const cacheDir = path.join(tmp, 'shim-cache');
    fs.mkdirSync(cacheDir, { recursive: true });
    const shim = await startShim({
      backend,
      meter: new Meter(),
      cacheDir,
    });

    try {
      const call = async (png: Buffer) => {
        const resp = await fetch(`${shim.url}/v1/chat/completions`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            authorization: 'Bearer agent-knode-full|mcp-vision|task-1',
          },
          body: JSON.stringify({
            model: 'mock-vision',
            messages: [
              {
                role: 'user',
                content: [
                  { type: 'text', text: 'Read the chart value.' },
                  { type: 'image_url', image_url: { url: `data:image/png;base64,${png.toString('base64')}` } },
                ],
              },
            ],
          }),
        });
        expect(resp.status).toBe(200);
        const data = (await resp.json()) as { choices?: { message: { content: string } }[]; error?: { message: string } };
        expect(data.error).toBeUndefined();
        return data.choices![0].message.content;
      };

      const firstA = await call(PNG_A);
      const secondA = await call(PNG_A);
      const firstB = await call(PNG_B);

      expect(firstA).toBe(secondA);
      expect(firstB).not.toBe(firstA);
      expect(seen).toHaveLength(2);
      expect(seen[0].images).toHaveLength(1);
      expect(seen[1].images).toHaveLength(1);
      expect(seen[0].images?.[0]?.sha256).not.toBe(seen[1].images?.[0]?.sha256);
    } finally {
      await shim.close();
    }
  });
});

describe('multimodal systems, PackWriter binary assets, and tracks', () => {
  it('registers agent-grep-vision and exposes SYSTEM_TRACKS.multimodal', () => {
    expect(DIAGNOSTIC_SYSTEMS).toContain('agent-grep-vision');
    expect(SYSTEM_TRACKS.multimodal).toEqual(['agent-grep', 'agent-grep-vision', 'agent-knode-full']);
    expect(Object.keys(SYSTEMS)).toContain('agent-grep-vision');
    expect(hasVisualAssets([{ path: 'notes/a.md' }, { path: 'notes/b.txt' }])).toBe(false);
    expect(hasVisualAssets([{ path: 'notes/a.md' }, { path: 'scans/report.png' }])).toBe(true);
    expect(hasVisualAssets([{ path: 'docs/paper.pdf' }])).toBe(true);
    expect(isBinaryAssetPath('scans/report.png')).toBe(true);
    expect(isBinaryAssetPath('notes/a.md')).toBe(false);
  });

  it('writes and validates binary assets cleanly with PackWriter.addAsset', () => {
    const dir = path.join(tmp, 'mini-mm-pack');
    const writer = new PackWriter(dir, {
      id: 'mini-mm-pack',
      version: 1,
      title: 'Mini multimodal pack',
      domain: 'fixture',
      languages: ['en'],
      description: 'Fixture verifying binary asset validation.',
      builder: { recipe: 'fixture' },
    });
    writer.addDoc({ path: 'notes/summary.md', title: 'Summary', lang: 'en' }, '# Summary\n\nSee image.');
    writer.addAsset({ path: 'scans/img.png', title: 'Scan', lang: 'en', kind: 'scan' }, PNG_A);
    writer.addTask({
      id: 'mm-1',
      suite: 'usage',
      type: 'single-hop',
      lang: 'en',
      question: 'What is in scans/img.png?',
      answer: 'A single pixel',
      scoring: 'judge',
      evidence: [{ doc: 'scans/img.png' }],
      primary: true,
    });
    const issues = writer.finish();
    expect(issues.errors).toEqual([]);
  });
});

describe('MMLongBench-Doc recipe helpers', () => {
  it('parses Python-style lists, page lists, and answer formats cleanly', () => {
    expect(parsePyList("['Chart', 'Generalized-text (Layout)']")).toEqual(['Chart', 'Generalized-text (Layout)']);
    expect(parseEvidencePages('[1, 4, 1, 7]')).toEqual([1, 4, 7]);
    expect(formatMmlongAnswer("['East', 'North']", 'List')).toEqual({
      primary: 'East; North',
      aliases: ["['East', 'North']"],
    });
    expect(formatMmlongAnswer('42.5%', 'Float')).toEqual({ primary: '42.5%', aliases: [] });
  });

  it('maps single-page visual, cross-page multi-hop, and unanswerable samples accurately', () => {
    const visualSample: MmlongBenchSample = {
      doc_id: 'report_2025.pdf',
      doc_type: 'Financial Report',
      question: 'According to Figure 2, what was Q4 revenue?',
      answer: '$18.4M',
      evidence_pages: '[5]',
      evidence_sources: "['Chart']",
      answer_format: 'Str',
    };
    const t1 = mapMmlongBenchTask(visualSample, 0, 'pdfs/report_2025.pdf', 'Acme 2025 Annual Report');
    expect(t1).not.toBeNull();
    expect(t1?.type).toBe('single-hop');
    expect(t1?.scoring).toBe('judge');
    expect(t1?.question).toContain('Acme 2025 Annual Report');
    expect(t1?.meta).toMatchObject({ stratum: 'single-page-visual', visual: true, crossPage: false });

    const crossSample: MmlongBenchSample = {
      ...visualSample,
      question: 'Compare Q1 and Q4 operating margin across the report.',
      evidence_pages: '[2, 9]',
      evidence_sources: "['Table', 'Pure-text (Plain-text)']",
    };
    const t2 = mapMmlongBenchTask(crossSample, 1, 'pdfs/report_2025.pdf', 'Acme 2025 Annual Report');
    expect(t2?.type).toBe('multi-hop');
    expect(t2?.meta).toMatchObject({ stratum: 'cross-page-visual', crossPage: true });

    const abstainSample: MmlongBenchSample = {
      ...visualSample,
      question: 'What was the CEO bonus in 2020?',
      answer: 'Not answerable',
      evidence_pages: '[]',
      evidence_sources: '[]',
      answer_format: 'None',
    };
    const t3 = mapMmlongBenchTask(abstainSample, 2, 'pdfs/report_2025.pdf', 'Acme 2025 Annual Report');
    expect(t3?.type).toBe('unanswerable');
    expect(t3?.scoring).toBe('abstain');
    expect(t3?.answer).toBeUndefined();
  });

  it('stratifies doc selection across doc types and inspects PDF metadata', async () => {
    const samples: MmlongBenchSample[] = [
      { doc_id: 'a.pdf', doc_type: 'Research', question: 'q1', answer: 'a', evidence_pages: '[1,2]', evidence_sources: "['Chart']", answer_format: 'Str' },
      { doc_id: 'b.pdf', doc_type: 'Finance', question: 'q2', answer: 'b', evidence_pages: '[3]', evidence_sources: "['Table']", answer_format: 'Str' },
      { doc_id: 'c.pdf', doc_type: 'Guide', question: 'q3', answer: 'c', evidence_pages: '[1]', evidence_sources: "['Figure']", answer_format: 'Str' },
    ];
    const picked = selectMmlongDocIds(samples, 2, 'seed-1');
    expect(picked).toHaveLength(2);
    expect(new Set(picked).size).toBe(2);

    const pdfPath = path.join(tmp, 'meta-test.pdf');
    fs.writeFileSync(pdfPath, textPdf('Annual Solar Efficiency Outlook 2026'));
    const meta = await inspectPdfMetadata(pdfPath, 'solar_2026.pdf');
    expect(meta.numPages).toBe(1);
    expect(meta.title.length).toBeGreaterThan(0);
  });
});

describe('hard-mm-kb benchmark pack recipe', () => {
  it('builds a deterministic, validated pack with 180 text docs, 24 valid PNGs, and 36 tasks across 6 families', async () => {
    const outDir = path.join(tmp, 'hard-mm-kb');
    const issues = await recipe('hard-mm-kb').build(outDir, { log: () => {}, options: {} });
    expect(issues.errors).toEqual([]);

    const pack = loadPack(outDir);
    const validated = validatePack(pack);
    expect(validated.errors).toEqual([]);
    const mdDocs = pack.docs.filter((d) => d.path.endsWith('.md'));
    const pngDocs = pack.docs.filter((d) => d.path.endsWith('.png'));
    expect(mdDocs).toHaveLength(180);
    expect(pngDocs).toHaveLength(24);

    for (const png of pngDocs) {
      const buf = fs.readFileSync(path.join(outDir, 'corpus', png.path));
      // Valid PNG magic header + non-trivial rendered content
      expect(buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe(true);
      expect(buf.length).toBeGreaterThan(5_000);
    }

    expect(pack.tasks).toHaveLength(36);
    const byFamily = new Map<string, number>();
    for (const task of pack.tasks) {
      const fam = String(task.meta?.family ?? 'unknown');
      byFamily.set(fam, (byFamily.get(fam) ?? 0) + 1);
    }
    expect(Object.fromEntries(byFamily)).toEqual({
      'cross-modal-hop': 6,
      'cross-modal-stale': 6,
      'cross-modal-conflict': 6,
      'visual-agg': 6,
      'opaque-visual': 6,
      'cross-modal-abstain': 6,
    });
  });
});

describe('multimodal & eval isolation hardening', () => {
  it('disables host skill discovery in CODEX_SERVICES_OFF', () => {
    expect(CODEX_SERVICES_OFF).toContain('features.skip_host_skill_discovery=true');
    expect(CODEX_SERVICES_OFF).toContain('suppress_unstable_features_warning=true');
  });

  it('emits features.view_image=false in agentArgs and closingArgs only when disableViewImage is true', () => {
    const base = { cwd: tmp, sandbox: 'read-only' as const, prompt: 'test', model: 'gpt-6.2-sol' };
    expect(agentArgs(base, '/tmp/out.txt')).not.toContain('features.view_image=false');
    expect(closingArgs(base, 'thread-1', '/tmp/out.txt')).not.toContain('features.view_image=false');

    const noVision = { ...base, disableViewImage: true };
    expect(agentArgs(noVision, '/tmp/out.txt')).toContain('features.view_image=false');
    expect(closingArgs(noVision, 'thread-1', '/tmp/out.txt')).toContain('features.view_image=false');
  });

  it('enforces premise-consistency abstention rules in shared prompt and visual inspection system prompt', async () => {
    const rendered = taskPrompt({
      id: 'abstain-1',
      type: 'unanswerable',
      question: 'What is the redacted value on page 3?',
      answer: 'Not answerable',
      evidence: [],
    });
    expect(rendered).toContain('never silently substitute');

    const imgPath = path.join(tmp, 'inspect-check.png');
    fs.writeFileSync(imgPath, PNG_A);
    let seenSystem = '';
    await inspectVisualAsset({
      absPath: imgPath,
      rel: 'inspect-check.png',
      question: 'Is there a pie chart?',
      vision: {
        enabled: true,
        label: 'stub-vision',
        complete: async (messages) => {
          seenSystem = messages.find((m) => m.role === 'system')?.content ?? '';
          return 'PREMISE NOT MET: solid pixel only';
        },
      },
    });
    expect(seenSystem).toContain('PREMISE NOT MET:');
  });

  it('registers fine-grained ablation arms as diagnostic systems without altering default systems', () => {
    const ablations = ['agent-knode-no-preflight', 'agent-knode-search-only', 'agent-knode-mm-no-inspect'] as const;
    for (const id of ablations) {
      expect(SYSTEMS[id]).toBeTypeOf('function');
      expect(DIAGNOSTIC_SYSTEMS).toContain(id);
      expect(DEFAULT_SYSTEMS).not.toContain(id);
    }
    const built = makeSystems([...ablations]);
    expect(built.map((s) => s.id)).toEqual([...ablations]);
    expect(built.every((s) => s.group === 'knode' && s.kind === 'agent')).toBe(true);
  });
});
