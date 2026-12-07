import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createContext } from '../src/context.js';
import { applyExtraction } from '../src/graph/llm-extract.js';
import { resolveOpenQuestions } from '../src/graph/question-resolver.js';
import { sync } from '../src/ingest/pipeline.js';
import { applyScope } from '../src/lineage/scope.js';
import type { LlmClient } from '../src/llm/client.js';

const tmps: string[] = [];

function makeDataDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knode-gap-resolver-'));
  tmps.push(dir);
  return dir;
}

afterEach(() => {
  while (tmps.length) fs.rmSync(tmps.pop()!, { recursive: true, force: true });
});

describe('open-questions resolver', () => {
  it('resolves gaps with verifiable local citations into quarantined claims and marks unresolvable gaps with needed_doc', async () => {
    const dataDir = makeDataDir();
    const ctx = await createContext(dataDir);
    try {
      const docA = path.join(dataDir, 'raw', 'docs', 'summary.md');
      const docB = path.join(dataDir, 'raw', 'docs', 'credit-agreement.md');
      fs.mkdirSync(path.dirname(docA), { recursive: true });
      fs.writeFileSync(docA, '# Orion Overview\nOrion has a senior revolver whose leverage cap is in the Credit Agreement.\n');
      fs.writeFileSync(
        docB,
        '# Orion Senior Credit Agreement\nSection 7.11: Maximum Consolidated Leverage Ratio shall not exceed 4.25x under Credit Agreement basis.\n',
      );
      await sync(ctx, { llmGraph: false });

      await applyScope(ctx.store, { kind: 'doc', key: 'raw/docs/summary.md' }, 'sha-sum', { actor: 'test' }, async (w) => {
        await applyExtraction(
          w,
          { documentId: 'doc-sum', path: 'raw/docs/summary.md', title: 'Orion Overview', chunkIds: [] },
          [{ name: 'Orion Corp', type: 'organization' }],
          [],
          [
            {
              subject: 'Orion Corp',
              type: 'fact',
              statement: 'Orion Corp maintains a senior revolving credit facility.',
              status: 'fact',
            },
          ],
          'tier1.llm:test',
          {
            openQuestions: [
              {
                question: 'What is the maximum Consolidated Leverage Ratio covenant for Orion Corp?',
                category: 'missing_ref',
                entity: 'Orion Corp',
                priority: 0.95,
              },
              {
                question: 'What is the interest rate swap maturity for Orion Corp?',
                category: 'missing_ref',
                entity: 'Orion Corp',
                priority: 0.85,
              },
              {
                question: 'What is the hallucinated citation test question for Orion Corp?',
                category: 'missing_ref',
                entity: 'Orion Corp',
                priority: 0.75,
              },
            ],
          },
        );
      });

      const stubLlm = {
        completeJson: async (messages: { role: string; content: string }[]) => {
          const questionLine = messages[messages.length - 1].content.split('\n')[0];
          if (questionLine.includes('Consolidated Leverage Ratio')) {
            return {
              status: 'resolved',
              answer: 'Orion Corp maximum Consolidated Leverage Ratio is 4.25x (token sk-ant-api03-secretvalue123456789012345).',
              quote: 'Maximum Consolidated Leverage Ratio shall not exceed 4.25x under Credit Agreement basis.',
              sourcePath: 'raw/docs/credit-agreement.md',
              attribute: 'leverage covenant',
              value: 4.25,
              unit: 'x',
              basis: 'Credit Agreement',
            };
          }
          if (questionLine.includes('hallucinated citation')) {
            return {
              status: 'resolved',
              answer: 'Fabricated answer from non-existent file.',
              sourcePath: 'raw/docs/does-not-exist.md',
            };
          }
          return {
            status: 'unresolvable',
            answer: null,
            neededDoc: 'ISDA Interest Rate Swap Confirmation Schedule',
          };
        },
      } as unknown as LlmClient;

      const stats = await resolveOpenQuestions(
        { store: ctx.store, llm: stubLlm, config: ctx.config },
        { limit: 10 },
      );
      expect(stats.examined).toBe(3);
      expect(stats.resolved).toBe(1);
      expect(stats.unresolvable).toBe(2);
      expect(stats.claimsWritten).toBe(1);

      const rows = await ctx.store.query<{
        question: string;
        status: string;
        resolution: string | null;
        resolved_target: string | null;
        needed_doc: string | null;
      }>(`SELECT question, status, resolution, resolved_target, needed_doc FROM open_questions WHERE tx_to IS NULL ORDER BY priority DESC`);

      expect(rows[0].status).toBe('resolved');
      expect(rows[0].resolved_target).toBe('raw/docs/credit-agreement.md');
      expect(rows[0].resolution).toContain('4.25x');
      expect(rows[0].resolution).not.toContain('sk-ant-api03');
      expect(rows[0].resolution).toContain('[REDACTED_');

      expect(rows[1].status).toBe('unresolvable');
      expect(rows[1].needed_doc).toBe('ISDA Interest Rate Swap Confirmation Schedule');

      expect(rows[2].status).toBe('unresolvable');
      expect(rows[2].resolution).toContain('verifiable local source citation');

      const gapScopes = await ctx.store.query<{ kind: string; trust: string }>(
        `SELECT kind, trust FROM scopes WHERE kind = 'gap-resolution' AND status = 'active'`,
      );
      expect(gapScopes).toEqual([{ kind: 'gap-resolution', trust: 'quarantined' }]);

      const claims = await ctx.store.query<{ statement: string; basis: string | null; quote: string | null }>(
        `SELECT cl.statement, cl.basis, cl.quote
         FROM claims cl JOIN scopes s ON s.id = cl.primary_scope_id
         WHERE s.kind = 'gap-resolution' AND cl.tx_to IS NULL`,
      );
      expect(claims).toHaveLength(1);
      expect(claims[0].basis).toBe('Credit Agreement');
      expect(claims[0].quote).toContain('4.25x');
      expect(claims[0].statement).not.toContain('sk-ant-api03');
    } finally {
      await ctx.store.close();
    }
  });
});
