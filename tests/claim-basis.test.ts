import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createContext } from '../src/context.js';
import { seriesRelation } from '../src/graph/claim-dedupe.js';
import { basisKey, detectBasisFromText, normalizeBasis } from '../src/graph/claim-state.js';
import { supersedeByAttribute } from '../src/graph/claim-state-store.js';
import { applyExtraction } from '../src/graph/llm-extract.js';
import { applyScope } from '../src/lineage/scope.js';
import { parseTables } from '../src/tables/parse.js';
import { regeneratePage } from '../src/wiki/pages.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'knode-basis-'));
afterAll(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

describe('explicit metric basis & non-supersession across bases', () => {
  it('normalizes and detects basis annotations consistently', () => {
    expect(normalizeBasis('Credit Agreement basis')).toBe('Credit Agreement');
    expect(basisKey('Non-GAAP')).toBe('non-gaap');
    expect(basisKey('非公认会计准则口径')).toBe('non-gaap');
    expect(detectBasisFromText('Consolidated Adjusted EBITDA (Credit Agreement)')).toBe('Credit Agreement');
    expect(detectBasisFromText('母公司利润表')).toBe('母公司');
  });

  it('keeps claims on different bases in separate series so they never supersede or merge', async () => {
    const dir = path.join(tmpDir, 'kb');
    fs.mkdirSync(dir, { recursive: true });
    const ctx = await createContext(dir);
    try {
      await applyScope(ctx.store, { kind: 'doc', key: 'raw/docs/10k.md' }, 'sha1', { actor: 'test' }, async (w) => {
        await applyExtraction(
          w,
          { documentId: 'd1', path: 'raw/docs/10k.md', title: 'FY2023 10-K', chunkIds: [] },
          [{ name: 'Squarespace', type: 'organization' }],
          [],
          [
            {
              subject: 'Squarespace',
              type: 'metric',
              statement: 'Squarespace FY2023 Adjusted EBITDA was $235.4M (GAAP reported).',
              status: 'fact',
              attribute: 'EBITDA',
              value: 235.4,
              unit: 'M USD',
              basis: 'GAAP',
              eventDate: '2024-02-28',
            },
          ],
          'tier1.llm:test',
          { docDate: '2024-02-28' },
        );
      });

      await applyScope(ctx.store, { kind: 'doc', key: 'raw/docs/note.md' }, 'sha2', { actor: 'test' }, async (w) => {
        await applyExtraction(
          w,
          { documentId: 'd2', path: 'raw/docs/note.md', title: 'Analyst Note', chunkIds: [] },
          [{ name: 'Squarespace', type: 'organization' }],
          [],
          [
            {
              subject: 'Squarespace',
              type: 'metric',
              statement: 'Squarespace FY2023 EBITDA was $252M under Credit Agreement definition.',
              status: 'fact',
              attribute: 'EBITDA',
              value: 252,
              unit: 'M USD',
              basis: 'Credit Agreement',
              eventDate: '2024-05-01',
            },
          ],
          'tier1.llm:test',
          { docDate: '2024-05-01' },
        );
      });

      await supersedeByAttribute(ctx.store);

      const rows = await ctx.store.query<{ basis: string | null; superseded_by: string | null; value_num: number | null }>(
        `SELECT basis, superseded_by, value_num FROM v_claims ORDER BY value_num`,
      );
      expect(rows).toHaveLength(2);
      expect(rows.every((r) => r.superseded_by === null)).toBe(true);
      expect(rows.map((r) => r.basis)).toEqual(['GAAP', 'Credit Agreement']);

      await regeneratePage(
        { store: ctx.store, dataDir: ctx.dataDir, config: ctx.config, llm: ctx.llm, embedder: ctx.embedder },
        'wiki/entities/squarespace.md',
        'entity_stub',
      );
      const body = fs.readFileSync(path.join(ctx.dataDir, 'wiki/entities/squarespace.md'), 'utf8');
      expect(body).toContain('**ebitda** [GAAP]');
      expect(body).toContain('**ebitda** [Credit Agreement]');
    } finally {
      await ctx.store.close();
    }
  });

  it('prevents seriesRelation from merging same-day claims on different bases', () => {
    const base = {
      subject: 's1',
      object: null,
      kind: 'fact',
      attribute: 'EBITDA',
      value_num: 235.4,
      value_text: null,
      unit: 'M',
      eff: '2024-03-01',
    };
    expect(seriesRelation({ ...base, basis: 'GAAP' }, { ...base, basis: 'Credit Agreement' })).toBeNull();
    expect(seriesRelation({ ...base, basis: 'GAAP' }, { ...base, basis: 'GAAP' })).toBe('same');
  });

  it('detects basis on parsed pipe tables', () => {
    const md = [
      '### Non-GAAP Adjusted Reconciliation',
      '| Metric | FY2023 |',
      '| --- | --- |',
      '| Adjusted EBITDA | 235.4 |',
    ].join('\n');
    const parsed = parseTables(md, { title: 'FY2023 Earnings' });
    expect(parsed.facts.length).toBeGreaterThan(0);
    expect(parsed.facts[0].basis).toBe('Non-GAAP');
  });
});
