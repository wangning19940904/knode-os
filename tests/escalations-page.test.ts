import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createContext } from '../src/context.js';
import { applyExtraction } from '../src/graph/llm-extract.js';
import { sync } from '../src/ingest/pipeline.js';
import { applyScope } from '../src/lineage/scope.js';
import { buildPreflightMap, formatPreflightMap } from '../src/pack/preflight.js';
import { ensureCorpusPages, ensureEscalations } from '../src/wiki/corpus.js';
import { collectEscalations } from '../src/wiki/corpus-views.js';
import { lintWiki, WIKI_PAGE_OVERSIZED_BYTES } from '../src/wiki/lint.js';
import { ensureNavigation } from '../src/wiki/navigation.js';
import { ensureEntityStubs } from '../src/wiki/pages.js';

const tmps: string[] = [];

function makeDataDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knode-phase3-'));
  tmps.push(dir);
  return dir;
}

afterEach(() => {
  while (tmps.length) fs.rmSync(tmps.pop()!, { recursive: true, force: true });
});

describe('Phase 3: escalations, reading economy, and oversized lint', () => {
  it('collects ranked escalations, renders wiki/escalations.md, adds Where to start, and surfaces preflight hints', async () => {
    const dataDir = makeDataDir();
    const ctx = await createContext(dataDir);
    try {
      const docA = path.join(dataDir, 'raw', 'docs', 'q4-credit.md');
      const docB = path.join(dataDir, 'raw', 'docs', 'q4-10k.md');
      fs.mkdirSync(path.dirname(docA), { recursive: true });
      fs.writeFileSync(docA, '# Acme Q4 Credit Compliance\nAcme EBITDA under Credit Agreement was $140M.\n');
      fs.writeFileSync(docB, '# Acme FY2025 10-K\nAcme GAAP EBITDA was $110M. Headcount was 400 and later stated as 450.\n');
      await sync(ctx, { llmGraph: false });

      await applyScope(ctx.store, { kind: 'doc', key: 'raw/docs/q4-credit.md' }, 'sha-credit', { actor: 'test' }, async (w) => {
        await applyExtraction(
          w,
          { documentId: 'doc-credit', path: 'raw/docs/q4-credit.md', title: 'Acme Q4 Credit Compliance', chunkIds: [] },
          [{ name: 'Acme Corp', type: 'organization', aliases: ['Acme'] }],
          [],
          [
            {
              subject: 'Acme Corp',
              type: 'metric',
              attribute: 'ebitda',
              value: 140,
              unit: 'USD M',
              basis: 'Credit Agreement',
              statement: 'Acme EBITDA was $140M under Credit Agreement.',
              status: 'fact',
              eventDate: '2025-12-31',
            },
            {
              subject: 'Acme Corp',
              type: 'metric',
              attribute: 'leverage_ratio',
              value: 3.1,
              unit: 'x',
              statement: 'Acme leverage ratio was 3.1x.',
              status: 'fact',
              eventDate: '2025-12-31',
            },
          ],
          'tier1.llm:test',
          {
            docDate: '2025-12-31',
            openQuestions: [
              {
                question: 'Does the 2026 revolving credit amendment include a covenant holiday?',
                category: 'missing_ref',
                entity: 'Acme Corp',
                priority: 0.9,
                neededDoc: '2026 Revolving Credit Facility Amendment',
              },
            ],
          },
        );
      });
      await ctx.store.query(
        `UPDATE open_questions SET status = 'unresolvable' WHERE question LIKE '%covenant holiday%'`,
      );

      await applyScope(ctx.store, { kind: 'doc', key: 'raw/docs/q4-10k.md' }, 'sha-10k', { actor: 'test' }, async (w) => {
        await applyExtraction(
          w,
          { documentId: 'doc-10k', path: 'raw/docs/q4-10k.md', title: 'Acme FY2025 10-K', chunkIds: [] },
          [{ name: 'Acme Corp', type: 'organization', aliases: ['Acme'] }],
          [],
          [
            {
              subject: 'Acme Corp',
              type: 'metric',
              attribute: 'ebitda',
              value: 110,
              unit: 'USD M',
              basis: 'GAAP',
              statement: 'Acme GAAP EBITDA was $110M.',
              status: 'fact',
              eventDate: '2025-12-31',
            },
            {
              subject: 'Acme Corp',
              type: 'metric',
              attribute: 'headcount',
              value: 400,
              unit: 'employees',
              statement: 'Acme headcount reported as 400 in MD&A.',
              status: 'fact',
              eventDate: '2025-12-31',
            },
            {
              subject: 'Acme Corp',
              type: 'metric',
              attribute: 'headcount',
              value: 450,
              unit: 'employees',
              statement: 'Acme headcount reported as 450 in Footnote 12.',
              status: 'fact',
              eventDate: '2025-12-31',
            },
          ],
          'tier1.llm:test',
          { docDate: '2025-12-31' },
        );
      });

      const items = await collectEscalations(ctx.store);
      const kinds = new Set(items.map((item) => item.kind));
      expect(kinds.has('basis_divergence')).toBe(true);
      expect(kinds.has('intra_doc_inconsistency')).toBe(true);
      expect(kinds.has('open_gap')).toBe(true);

      await ensureEntityStubs(ctx);
      const escResult = await ensureEscalations(ctx);
      expect(escResult).toEqual(['wiki/escalations.md']);
      const escPath = path.join(dataDir, 'wiki', 'escalations.md');
      expect(fs.existsSync(escPath)).toBe(true);
      const escContent = fs.readFileSync(escPath, 'utf8');
      expect(escContent).toContain('# Escalations & Red Flags');
      expect(escContent).toContain('## Digest');
      expect(escContent).toContain('## Details');
      expect(escContent).toContain('basis_divergence');
      expect(escContent).toContain('CONFIRMED UNRESOLVABLE');
      expect(escContent).toContain('2026 Revolving Credit Facility Amendment');

      await ensureNavigation(ctx);
      const indexContent = fs.readFileSync(path.join(dataDir, 'wiki', 'index.md'), 'utf8');
      expect(indexContent).toContain('## Where to start');
      expect(indexContent).toContain('escalations.md');

      const preflight = await buildPreflightMap(ctx, 'What is Acme Corp EBITDA and are there red flags?');
      expect(preflight.escalations?.length ?? 0).toBeGreaterThan(0);
      const renderedMap = formatPreflightMap(preflight);
      expect(renderedMap).toContain('Escalations & Red Flags');
      expect(renderedMap).toContain('wiki/escalations.md');
    } finally {
      await ctx.store.close();
    }
  });

  it('adds ## Current picture digest on long entity pages and flags oversized pages in wiki lint', async () => {
    const dataDir = makeDataDir();
    const ctx = await createContext(dataDir);
    try {
      const docPath = path.join(dataDir, 'raw', 'docs', 'mega.md');
      fs.mkdirSync(path.dirname(docPath), { recursive: true });
      fs.writeFileSync(docPath, '# MegaCorp Annual Pack\nLots of metrics.\n');
      await sync(ctx, { llmGraph: false });

      const letters = 'abcdefghijklmnopqrstuvwxyz';
      const manyClaims = Array.from({ length: 45 }, (_, idx) => {
        const code = `${letters[Math.floor(idx / 26)]}${letters[idx % 26]}`;
        return {
          subject: 'MegaCorp',
          type: 'metric' as const,
          attribute: `metric ${code}`,
          value: idx + 1,
          unit: 'USD M',
          statement: `MegaCorp metric ${code} reached ${idx + 1} USD M in FY2025 with detailed footnote commentary.`,
          status: 'fact' as const,
          eventDate: '2025-12-31',
        };
      });

      await applyScope(ctx.store, { kind: 'doc', key: 'raw/docs/mega.md' }, 'sha-mega', { actor: 'test' }, async (w) => {
        await applyExtraction(
          w,
          { documentId: 'doc-mega', path: 'raw/docs/mega.md', title: 'MegaCorp Annual Pack', chunkIds: [] },
          [{ name: 'MegaCorp', type: 'organization' }],
          [],
          manyClaims,
          'tier1.llm:test',
          { docDate: '2025-12-31' },
        );
      });

      await ensureEntityStubs(ctx);
      const pagePath = path.join(dataDir, 'wiki', 'entities', 'megacorp.md');
      const pageText = fs.readFileSync(pagePath, 'utf8');
      expect(pageText).toContain('## Current picture');
      expect(pageText).toContain('Sections below:');
      expect(pageText.indexOf('## Current picture')).toBeLessThan(pageText.indexOf('## Current state'));

      const hugePath = path.join(dataDir, 'wiki', 'entities', 'huge-manual.md');
      fs.writeFileSync(
        hugePath,
        `---\ntitle: Huge Manual\n---\n# Huge Manual\n\n${'x'.repeat(WIKI_PAGE_OVERSIZED_BYTES + 2048)}\n`,
      );
      await ensureCorpusPages(ctx);
      const report = await lintWiki(ctx, { report: false, file: false });
      expect(report.counts.oversized).toBe(1);
      expect(report.issues.some((issue) => issue.kind === 'oversized' && issue.path === 'wiki/entities/huge-manual.md')).toBe(true);
    } finally {
      await ctx.store.close();
    }
  });
});
