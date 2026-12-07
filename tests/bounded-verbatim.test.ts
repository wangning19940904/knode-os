import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createContext } from '../src/context.js';
import { applyExtraction, parseExtractReply } from '../src/graph/llm-extract.js';
import { applyScope } from '../src/lineage/scope.js';
import { regeneratePage } from '../src/wiki/pages.js';

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'knode-verbatim-'));
afterAll(() => fs.rmSync(tmpDir, { recursive: true, force: true }));

describe('bounded verbatim quotes and cross-entity comparison placement', () => {
  it('parses quote, relatedEntities, and openQuestions from extraction replies', () => {
    const parsed = parseExtractReply(
      {
        entities: [
          { name: 'native-kev', type: 'project' },
          { name: 'vllm-jev-cache', type: 'project' },
        ],
        relations: [],
        claims: [
          {
            subject: 'vllm-jev-cache',
            type: 'metric',
            statement: 'vllm-jev-cache outperforms native-kev past default cache capacity.',
            status: 'fact',
            quote: 'vllm-jev-cache is 4.4x to 6.1x faster than native-kev once cache overflows',
            relatedEntities: ['native-kev'],
          },
        ],
        openQuestions: [
          {
            question: 'What exact eviction policy does native-kev use past default cache size?',
            entity: 'native-kev',
            category: 'missing_ref',
            priority: 0.9,
            neededDoc: 'native-kev-design.md',
          },
        ],
      },
      { withClaims: true, askSubject: false },
    );

    expect(parsed.claims[0].quote).toContain('4.4x to 6.1x faster');
    expect(parsed.claims[0].relatedEntities).toEqual(['native-kev']);
    expect(parsed.openQuestions).toHaveLength(1);
    expect(parsed.openQuestions?.[0].category).toBe('missing_ref');
  });

  it('places coupled comparison facts with verbatim quotes onto both entities pages and persists open_questions', async () => {
    const dir = path.join(tmpDir, 'kb');
    fs.mkdirSync(dir, { recursive: true });
    const ctx = await createContext(dir);
    try {
      await applyScope(ctx.store, { kind: 'doc', key: 'raw/docs/bench.md' }, 'sha1', { actor: 'test' }, async (w) => {
        await applyExtraction(
          w,
          { documentId: 'd1', path: 'raw/docs/bench.md', title: 'Cache Bench', chunkIds: [] },
          [
            { name: 'native-kev', type: 'project' },
            { name: 'vllm-jev-cache', type: 'project' },
          ],
          [],
          [
            {
              subject: 'vllm-jev-cache',
              type: 'metric',
              statement: 'vllm-jev-cache delivers higher throughput than native-kev after cache saturation.',
              status: 'fact',
              quote: '此时另一个方案 vllm-jev-cache 快 4.4 到 6.1 倍',
              relatedEntities: ['native-kev'],
            },
          ],
          'tier1.llm:test',
          {
            docDate: '2026-11-20',
            openQuestions: [
              {
                question: 'Which benchmark workload measured the 4.4x-6.1x ratio?',
                entity: 'native-kev',
                category: 'missing_ref',
                priority: 0.85,
                neededDoc: 'bench-appendix.md',
              },
            ],
          },
        );
      });

      await regeneratePage(
        { store: ctx.store, dataDir: ctx.dataDir, config: ctx.config, llm: ctx.llm, embedder: ctx.embedder },
        'wiki/entities/native-kev.md',
        'entity_stub',
      );
      const body = fs.readFileSync(path.join(ctx.dataDir, 'wiki/entities/native-kev.md'), 'utf8');
      expect(body).toContain('## Comparisons & cross-entity terms');
      expect(body).toContain('4.4 到 6.1 倍');
      expect(body).toContain('vllm-jev-cache');

      const questions = await ctx.store.query<{ question: string; category: string; status: string }>(
        `SELECT question, category, status FROM v_open_questions`,
      );
      expect(questions).toHaveLength(1);
      expect(questions[0].status).toBe('open');
      expect(questions[0].category).toBe('missing_ref');
    } finally {
      await ctx.store.close();
    }
  });
});
