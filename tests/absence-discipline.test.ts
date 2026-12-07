import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createContext } from '../src/context.js';
import { buildExtractRequest } from '../src/graph/llm-extract.js';
import { EXTRACTION_ABSENCE_RULE } from '../src/llm/safety.js';
import { formatPreflightMap, type PreflightMap } from '../src/pack/preflight.js';
import { corpusCoverageSummary, formatCoverageNote } from '../src/store/coverage.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'knode-absence-'));
afterAll(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

describe('absence discipline and corpus coverage envelope', () => {
  it('embeds absence discipline in extraction prompts', () => {
    const req = buildExtractRequest({ path: 'raw/docs/a.md', title: 'Doc A' }, 'Sample content');
    expect(req.messages[0].content).toContain(EXTRACTION_ABSENCE_RULE);
  });

  it('reports partial corpus coverage when documents are pending or failed', async () => {
    const dir = path.join(tmpDir, 'kb');
    fs.mkdirSync(dir, { recursive: true });
    const ctx = await createContext(dir);
    try {
      await ctx.store.query(
        `INSERT INTO documents (id, path, root, title, sha256, status)
         VALUES
           ('d1', 'raw/docs/a.md', 'docs', 'A', 'sha1', 'indexed'),
           ('d2', 'raw/docs/b.pdf', 'docs', 'B', 'sha2', 'error'),
           ('d3', 'raw/docs/c.pdf', 'docs', 'C', 'sha3', 'pending')`,
      );
      const coverage = await corpusCoverageSummary(ctx.store);
      expect(coverage.totalDocs).toBe(3);
      expect(coverage.indexedDocs).toBe(1);
      expect(coverage.errorDocs).toBe(1);
      expect(coverage.pendingDocs).toBe(1);
      const note = formatCoverageNote(coverage);
      expect(note).toContain('1/3 source docs indexed');
      expect(note).toContain('1 failed conversion/indexing');
      expect(note).toContain('raw/docs/b.pdf (error)');

      const map: PreflightMap = {
        question: 'how many pdfs mention LoRA?',
        entities: [],
        relations: [],
        directories: [],
        files: [{ path: 'raw/docs/a.md', title: 'A', score: 0.9, channels: ['bm25'], docDate: null, snippet: 'LoRA rank 8' }],
        claims: [],
        totalMatchedClaims: 0,
        tableFacts: [],
        coverageNote: note ?? undefined,
        elapsedMs: 5,
      };
      const rendered = formatPreflightMap(map);
      expect(rendered).toContain('Partial corpus coverage');
    } finally {
      await ctx.store.close();
    }
  });
});
