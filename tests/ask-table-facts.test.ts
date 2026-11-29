import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { AppContext, createContext } from '../src/context.js';
import type { EmbeddingProvider } from '../src/ingest/embeddings.js';
import { sync } from '../src/ingest/sync.js';
import type { LlmClient } from '../src/llm/client.js';
import { ask } from '../src/search/ask.js';
import { labelKey } from '../src/tables/labels.js';
import { tableMatrix } from '../src/tables/store.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'knode-ask-table-'));
const opened: AppContext[] = [];

afterAll(async () => {
  for (const ctx of opened) {
    await ctx.datasources.closeAll();
    await ctx.store.close();
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

function writeDoc(root: string, rel: string, content: string): void {
  const abs = path.join(root, rel);
  fs.mkdirSync(path.dirname(abs), { recursive: true });
  fs.writeFileSync(abs, content);
}

describe('table facts bilingual aliases, semantic fallback, and Ask integration', () => {
  it('normalizes financial aliases including CapEx, operating cash flow, and current portion of non-current liabilities', () => {
    expect(labelKey('一年内到期的非流动负债')).toBe('current_portion_non_current_liabilities');
    expect(labelKey('Current portion of long-term debt')).toBe('current_portion_non_current_liabilities');
    expect(labelKey('Net Cash Flow from Operating Activities')).toBe('operating_cash_flow');
    expect(labelKey('经营活动产生的现金流量净额')).toBe('operating_cash_flow');
    expect(labelKey('Capital expenditures')).toBe('capex');
    expect(labelKey('购建固定资产、无形资产和其他长期资产支付的现金')).toBe('capex');
  });

  it('uses semantic fallback matching when exact and substring label lookup misses', async () => {
    const dir = path.join(tmp, 'semantic');
    fs.mkdirSync(dir, { recursive: true });
    writeDoc(
      dir,
      'raw/docs/alpha-2024.md',
      [
        '# Alpha Corp 2024 Annual Report',
        '',
        'Amounts in thousands',
        '',
        '| Line Item | 2024 | 2023 |',
        '| --- | --- | --- |',
        '| Cloud infrastructure outlays | 42,500 | 31,200 |',
        '| Office rent | 1,200 | 1,100 |',
      ].join('\n'),
    );
    const ctx = await createContext(dir);
    ctx.config.extraction.tableFacts = { enabled: true };
    opened.push(ctx);
    await sync(ctx, { datasources: false, llmGraph: false });

    const fakeEmbedder: EmbeddingProvider = {
      model: 'mock-embed',
      dimensions: 2,
      async embed(texts: string[]): Promise<number[][]> {
        return texts.map((text) => {
          const lower = text.toLowerCase();
          if (lower.includes('datacenter spend') || lower.includes('cloud infrastructure')) return [1, 0];
          return [0, 1];
        });
      },
    };

    const exactOnly = await tableMatrix(ctx.store, { metrics: ['datacenter spend'] });
    expect(exactOnly.rows).toHaveLength(0);

    const withSemantic = await tableMatrix(ctx.store, { metrics: ['datacenter spend'] }, { embedder: fakeEmbedder, semanticThreshold: 0.7 });
    expect(withSemantic.rows).toHaveLength(1);
    expect(withSemantic.rows[0].cells['2024']?.value).toBe(42500);
    expect(withSemantic.rows[0].cells['2024']?.valueScaled).toBe(42_500_000);
  });

  it('injects parsed table facts with scale and line refs into Ask prompts and route metadata', async () => {
    const dir = path.join(tmp, 'ask-integration');
    fs.mkdirSync(dir, { recursive: true });
    writeDoc(
      dir,
      'raw/docs/beta-2024.md',
      [
        '# 戴维医疗 2024年一季度报告',
        '',
        '单位：万元',
        '',
        '| 科目 | 2024-03-31 | 2023-12-31 |',
        '| --- | --- | --- |',
        '| 其他应付款 | 1,234.50 | 980.00 |',
      ].join('\n'),
    );
    const ctx = await createContext(dir);
    ctx.config.extraction.tableFacts = { enabled: true };
    opened.push(ctx);
    await sync(ctx, { datasources: false, llmGraph: false });

    const capturedPrompts: string[] = [];
    const stubLlm = {
      enabled: true,
      async complete(messages: { role: string; content: string }[]) {
        capturedPrompts.push(messages.map((m) => m.content).join('\n---\n'));
        return '戴维医疗2024年3月31日的其他应付款为1,234.50万元 [1]。\n{"citations":[1],"gaps":[]}';
      },
    } as unknown as LlmClient;

    const res = await ask(ctx.store, ctx.config, ctx.embedder, stubLlm, '戴维医疗2024年的‘其他应付款’是多少？', { mode: 'keyword', track: false });
    expect(res.route.tableFacts).toBeDefined();
    expect(res.route.tableFacts?.rows).toBeGreaterThanOrEqual(1);
    expect(res.facts.some((f) => f.type === 'table' && f.statement.includes('1,234.50'))).toBe(true);
    expect(capturedPrompts[0]).toContain('raw/docs/beta-2024.md#L');
    expect(capturedPrompts[0]).toContain('单位：万元');
  });
});
