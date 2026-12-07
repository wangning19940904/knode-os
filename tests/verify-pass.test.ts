import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createContext } from '../src/context.js';
import { applyExtraction } from '../src/graph/llm-extract.js';
import { verifyAgainstSources } from '../src/graph/verify-pass.js';
import { sync } from '../src/ingest/pipeline.js';
import { applyScope } from '../src/lineage/scope.js';
import type { LlmClient } from '../src/llm/client.js';

const tmps: string[] = [];

function makeDataDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knode-verify-pass-'));
  tmps.push(dir);
  return dir;
}

afterEach(() => {
  while (tmps.length) fs.rmSync(tmps.pop()!, { recursive: true, force: true });
});

describe('source-verify Analyzer pass', () => {
  it('compares extracted claims against raw source text and files review suggestions without mutating the graph', async () => {
    const dataDir = makeDataDir();
    const ctx = await createContext(dataDir);
    try {
      const docPath = path.join(dataDir, 'raw', 'docs', 'earnings.md');
      fs.mkdirSync(path.dirname(docPath), { recursive: true });
      fs.writeFileSync(
        docPath,
        '# Zenith Q3 Earnings\nZenith Non-GAAP Adjusted EBITDA was $95M. Free cash flow was $42M subject to working-capital timing.\n',
      );
      await sync(ctx, { llmGraph: false });

      await applyScope(ctx.store, { kind: 'doc', key: 'raw/docs/earnings.md' }, 'sha-earn', { actor: 'test' }, async (w) => {
        await applyExtraction(
          w,
          { documentId: 'doc-earn', path: 'raw/docs/earnings.md', title: 'Zenith Q3 Earnings', chunkIds: [] },
          [{ name: 'Zenith Inc', type: 'organization' }],
          [],
          [
            {
              subject: 'Zenith Inc',
              type: 'metric',
              attribute: 'ebitda',
              value: 95,
              unit: 'USD M',
              statement: 'Zenith Adjusted EBITDA was $95M.',
              status: 'fact',
            },
          ],
          'tier1.llm:test',
        );
      });

      const [claim] = await ctx.store.query<{ id: string }>(`SELECT id FROM claims WHERE tx_to IS NULL LIMIT 1`);
      expect(claim).toBeTruthy();

      const stubLlm = {
        completeJson: async () => ({
          findings: [
            {
              kind: 'basis_missing',
              claimId: claim.id,
              detail: 'Source explicitly labels EBITDA as Non-GAAP Adjusted EBITDA (ref ghp_1234567890abcdef1234567890abcdef1234).',
              suggestedAction: 'Set basis="Non-GAAP" on the EBITDA claim.',
            },
            {
              kind: 'missing_claim',
              claimId: 'non-existent-id',
              detail: 'Free cash flow of $42M (subject to working-capital timing) was omitted.',
              suggestedAction: 'Extract the free cash flow metric with its qualifier.',
            },
          ],
        }),
      } as unknown as LlmClient;

      const stats = await verifyAgainstSources(
        { store: ctx.store, dataDir, llm: stubLlm, config: ctx.config },
        { limit: 5 },
      );

      expect(stats.docsChecked).toBe(1);
      expect(stats.claimsChecked).toBe(1);
      expect(stats.findings).toBe(2);
      expect(stats.suggestionsFiled).toBe(2);
      expect(stats.details[0].claimId).toBe(claim.id);
      expect(stats.details[1].claimId).toBeUndefined();
      expect(stats.details[0].detail).not.toContain('ghp_1234567890');
      expect(stats.details[0].detail).toContain('[REDACTED_');

      const suggestions = await ctx.store.query<{ kind: string; title: string; body: string; status: string }>(
        `SELECT kind, title, body, status FROM suggestions ORDER BY title`,
      );
      expect(suggestions).toHaveLength(2);
      expect(suggestions.every((row) => row.kind === 'knowledge' && row.status === 'pending')).toBe(true);
      expect(suggestions.some((row) => row.title.includes('verify:basis_missing'))).toBe(true);
      expect(suggestions.some((row) => row.title.includes('verify:missing_claim'))).toBe(true);
    } finally {
      await ctx.store.close();
    }
  });
});
