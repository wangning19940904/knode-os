import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { AppContext, createContext } from '../src/context.js';
import { auditDuplicateClaims } from '../src/graph/claim-dedupe.js';
import { supersedeSemanticUpdates } from '../src/graph/claim-state-store.js';
import { auditDuplicateEntities } from '../src/graph/dedupe.js';
import type { EmbeddingProvider } from '../src/ingest/embeddings.js';
import { applyScope } from '../src/lineage/scope.js';
import type { LlmClient } from '../src/llm/client.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'knode-dedupe-batch-'));
const opened: AppContext[] = [];

afterAll(async () => {
  for (const ctx of opened) {
    await ctx.datasources.closeAll();
    await ctx.store.close();
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

async function makeCtx(name: string): Promise<AppContext> {
  const dir = path.join(tmp, name);
  fs.mkdirSync(dir, { recursive: true });
  const ctx = await createContext(dir);
  opened.push(ctx);
  return ctx;
}

describe('Module 4: batched kb-judge, deterministic fast-path claim merge, and semantic supersession', () => {
  it('batches multiple duplicate entity candidate pairs into a single judge LLM call', async () => {
    const ctx = await makeCtx('entity-batch');
    ctx.config.embedding.provider = 'openai';
    ctx.config.review.llmJudge = 'suggest';
    ctx.config.review.llmMinConfidence = 0.6;
    ctx.config.review.maxJudgedPerRun = 20;
    const now = new Date().toISOString();
    const pairs = [
      ['e1', 'Acme Corp', 'e2', 'Acme Corporation'],
      ['e3', 'Beta Labs', 'e4', 'Beta Laboratory'],
      ['e5', 'Gamma Inc', 'e6', 'Gamma Incorporated'],
    ];
    for (const [idA, nameA, idB, nameB] of pairs) {
      await ctx.store.query(
        `INSERT INTO entities (id, name, type, description, aliases, created_at, updated_at)
         VALUES ($1, $2, 'organization', $3, '[]'::jsonb, $5, $5),
                ($4, $6, 'organization', $7, '[]'::jsonb, $5, $5)`,
        [idA, nameA, `${nameA} software company`, idB, now, nameB, `${nameB} software company`],
      );
    }

    const dims = ctx.embedder.dimensions;
    const basis = (idx: number) => Array.from({ length: dims }, (_, pos) => (pos === idx ? 1 : 0));
    const mockEmbedder: EmbeddingProvider = {
      provider: 'local',
      model: 'mock-embed',
      dimensions: dims,
      embed: async (texts) =>
        texts.map((text) => {
          if (text.includes('Acme')) return basis(0);
          if (text.includes('Beta')) return basis(1);
          return basis(2);
        }),
    };

    let llmCalls = 0;
    const llm = {
      enabled: true,
      label: 'mock-judge',
      model: 'mock-judge',
      complete: async () => {
        llmCalls++;
        return JSON.stringify({
          verdicts: [
            { index: 1, same: true, confidence: 0.98, reason: 'Same company' },
            { index: 2, same: true, confidence: 0.97, reason: 'Same lab' },
            { index: 3, same: false, confidence: 0.9, reason: 'Different entities' },
          ],
        });
      },
    } as unknown as LlmClient;

    const stats = await auditDuplicateEntities(
      { store: ctx.store, embedder: mockEmbedder, config: ctx.config, llm },
      {
        pairsPerCall: 10,
        threshold: 0.85,
      },
    );

    expect(llmCalls).toBe(1);
    expect(stats.judged).toBe(3);
    expect(stats.llmRejected).toBe(1);
    expect(stats.suggested).toBe(2);
  });

  it('auto-merges near-identical claims on the deterministic fast path without calling the judge LLM', async () => {
    const ctx = await makeCtx('claim-fastpath');
    ctx.config.embedding.provider = 'openai';
    ctx.config.review.claimMerge = 'auto';
    ctx.config.review.claimMergeMinConfidence = 0.9;
    await applyScope(ctx.store, { kind: 'extract', key: 'raw/docs/a.md' }, 'sha-a', { actor: 'test' }, async (writer) => {
      const entityId = await writer.entity({ name: 'Alpha Corp', type: 'organization', description: '' }, { extractor: 'test' });
      await writer.claim(entityId, { type: 'fact', status: 'fact', statement: 'Alpha Corp reached 500 enterprise customers in 2025.', validFrom: '2025-06-01', extractor: 'test' });
    });
    await applyScope(ctx.store, { kind: 'extract', key: 'raw/docs/b.md' }, 'sha-b', { actor: 'test' }, async (writer) => {
      const entityId = await writer.entity({ name: 'Alpha Corp', type: 'organization', description: '' }, { extractor: 'test' });
      await writer.claim(entityId, { type: 'fact', status: 'fact', statement: 'Alpha Corp achieved 500 enterprise customers during 2025.', validFrom: '2025-06-01', extractor: 'test' });
    });

    let llmCalls = 0;
    const llm = {
      enabled: true,
      label: 'mock-judge',
      model: 'mock-judge',
      complete: async () => {
        llmCalls++;
        return JSON.stringify({ verdicts: [] });
      },
    } as unknown as LlmClient;

    const dims = ctx.embedder.dimensions;
    const vec = Array.from({ length: dims }, (_, idx) => (idx === 0 ? 1 : 0));
    const embedder: EmbeddingProvider = {
      provider: 'local',
      model: 'mock-embed',
      dimensions: dims,
      embed: async (texts) => texts.map(() => vec),
    };

    const stats = await auditDuplicateClaims({ store: ctx.store, embedder, config: ctx.config, llm });

    expect(llmCalls).toBe(0);
    expect(stats.merged).toBe(1);
    const live = await ctx.store.query<{ id: string }>(`SELECT id FROM v_claims`);
    expect(live).toHaveLength(1);
  });

  it('supersedes older attribute-less dated state claims with matching wording', async () => {
    const ctx = await makeCtx('semantic-supersede');
    const now = new Date().toISOString();
    await ctx.store.query(
      `INSERT INTO entities (id, name, type, description, aliases, created_at, updated_at)
       VALUES ('ent-s', 'Apollo Service', 'project', '', '[]'::jsonb, $1, $1)`,
      [now],
    );
    await ctx.store.query(
      `INSERT INTO claims (id, subject_id, type, statement, status, kind, effective_at, created_at)
       VALUES ('old-c', 'ent-s', 'fact', 'Apollo Service deployment rollout status is currently staged in canary region with 10% traffic', 'fact', 'fact', '2025-01-10', $1),
              ('new-c', 'ent-s', 'fact', 'Apollo Service deployment rollout status is currently staged in canary region with 50% traffic', 'fact', 'fact', '2025-02-15', $1)`,
      [now],
    );

    const updated = await supersedeSemanticUpdates(ctx.store, { subjects: ['ent-s'] });
    expect(updated).toBe(1);

    const rows = await ctx.store.query<{ id: string; superseded_by: string | null }>(
      `SELECT id, superseded_by FROM claims WHERE subject_id = 'ent-s' ORDER BY id`,
    );
    expect(rows).toEqual([
      { id: 'new-c', superseded_by: null },
      { id: 'old-c', superseded_by: 'new-c' },
    ]);
  });
});
