import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { AppContext, createContext } from '../src/context.js';
import type { EmbeddingProvider } from '../src/ingest/embeddings.js';
import { sync } from '../src/ingest/sync.js';
import type { LlmClient } from '../src/llm/client.js';
import { ask } from '../src/search/ask.js';
import { queryClaims } from '../src/store/claims.js';
import { knownMetricsInText, labelKey } from '../src/tables/labels.js';
import { subjectNeedleMatches, tableMatrix } from '../src/tables/store.js';
import { tableFactsForAsk } from '../src/search/table-facts.js';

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

  it('returns empty matrix with expected missing entries quickly when subject filter matches no documents', async () => {
    const dir = path.join(tmp, 'ws-subject-miss');
    fs.mkdirSync(dir, { recursive: true });
    writeDoc(
      dir,
      'raw/docs/gamma-2024.md',
      [
        '# 格力电器 2024年一季度报告',
        '',
        '| 科目 | 2024-03-31 |',
        '| --- | --- |',
        '| 营业收入 | 36,364,000,000 |',
      ].join('\n'),
    );
    const ctx = await createContext(dir);
    ctx.config.extraction.tableFacts = { enabled: true };
    opened.push(ctx);
    await sync(ctx, { datasources: false, llmGraph: false });

    const missed = await tableMatrix(ctx.store, {
      metrics: ['营业收入', '净利润'],
      subjects: ['不存在的公司'],
    });
    expect(missed.rows).toEqual([]);
    expect(missed.columns).toEqual([]);
    expect(missed.missing).toEqual([
      { subject: '不存在的公司', metric: '营业收入' },
      { subject: '不存在的公司', metric: '净利润' },
    ]);
  });

  it('preserves exact matched count and truncated flag when queryClaims pushes LIMIT to SQL', async () => {
    const dir = path.join(tmp, 'ws-claims-limit');
    fs.mkdirSync(dir, { recursive: true });
    const ctx = await createContext(dir);
    opened.push(ctx);
    await ctx.store.query(
      `INSERT INTO entities (id, name, type, aliases, description, mention_count)
       VALUES ('ent-limit-1', 'LimitCorp', 'organization', '[]'::jsonb, 'Test corp', 10)`,
    );
    for (let idx = 1; idx <= 5; idx++) {
      await ctx.store.query(
        `INSERT INTO claims (id, subject_id, type, statement, status, kind, valid_from)
         VALUES ($1, 'ent-limit-1', 'fact', $2, 'fact', 'fact', $3::timestamptz)`,
        [`cl-limit-${idx}`, `LimitCorp fact #${idx}`, `2024-0${idx}-01T00:00:00Z`],
      );
    }

    const limited = await queryClaims(ctx.store, { subject: 'ent-limit-1', limit: 2 });
    expect(limited.claims).toHaveLength(2);
    expect(limited.matched).toBe(5);
    expect(limited.entries).toBe(5);
    expect(limited.truncated).toBe(true);

    const full = await queryClaims(ctx.store, { subject: 'ent-limit-1', limit: 10 });
    expect(full.claims).toHaveLength(5);
    expect(full.matched).toBe(5);
    expect(full.truncated).toBe(false);
  });

  it('matches bank 营业支出 via 营业总成本, resolves reverse aliases, enforces short-ticker boundaries, and flags partial coverage', async () => {
    expect(labelKey('营业支出')).toBe('total_operating_cost');
    expect(labelKey('资本充足率')).toBe('capital_adequacy_ratio');
    expect(new Set(knownMetricsInText('按2022年末资本充足率与营业总成本排序'))).toEqual(new Set(['资本充足率', '营业总成本']));
    expect(subjectNeedleMatches('bke annual report market summary', 'ke')).toBe(false);
    expect(subjectNeedleMatches('kimball electronics (ke) 2023 annual report', 'ke')).toBe(true);
    expect(subjectNeedleMatches('raw/docs/600036-2022年年度报告.md', '600036')).toBe(true);

    const dir = path.join(tmp, 'ws-coverage-alias');
    fs.mkdirSync(dir, { recursive: true });
    writeDoc(
      dir,
      'raw/docs/cmb-2022.md',
      [
        '# 招商银行 2022年年度报告',
        '',
        '单位：百万元',
        '',
        '| 项目 | 2022 |',
        '| --- | --- |',
        '| 营业支出 | 180,250 |',
      ].join('\n'),
    );
    writeDoc(
      dir,
      'raw/docs/market-2022.md',
      [
        '# Market Holdings 2022 Annual Report',
        '',
        '| Line Item | 2022 |',
        '| --- | --- |',
        '| Net income | 9,500 |',
      ].join('\n'),
    );
    const ctx = await createContext(dir);
    ctx.config.extraction.tableFacts = { enabled: true };
    opened.push(ctx);
    await sync(ctx, { datasources: false, llmGraph: false });

    await ctx.store.query(
      `INSERT INTO entities (id, name, type, aliases, description, mention_count)
       VALUES ('ent-cmb', '招商银行', 'organization', '["600036"]'::jsonb, 'China Merchants Bank', 5)`,
    );

    // Query by stock code alias '600036' + missing '601398' across 2022 and 2021
    const res = await tableMatrix(ctx.store, {
      metrics: ['营业总成本'],
      subjects: ['600036', '601398'],
      periods: ['2022', '2021'],
    });
    expect(res.rows).toHaveLength(1);
    expect(res.rows[0].subject).toBe('600036');
    expect(res.rows[0].cells['2022']?.value).toBe(180250);
    expect(res.rows[0].cells['2021']).toBeNull();
    expect(res.missing).toEqual([{ subject: '601398', metric: '营业总成本' }]);
    expect(res.coverage).toEqual({
      requestedSubjects: 2,
      matchedSubjects: 1,
      missingSubjects: ['601398'],
      incompleteCells: [{ subject: '600036', metric: '营业总成本', missingPeriods: ['2021'] }],
    });
    expect(res.note).toContain('INCOMPLETE COVERAGE');
    expect(res.note).toContain('601398');
    expect(res.note).toContain('2021');

    // Short ticker 'KE' must NOT falsely match 'Market Holdings'
    const tickerRes = await tableMatrix(ctx.store, {
      metrics: ['net_income'],
      subjects: ['KE'],
      periods: ['2022'],
    });
    expect(tickerRes.rows).toEqual([]);
    expect(tickerRes.coverage?.missingSubjects).toEqual(['KE']);
    expect(tickerRes.note).toContain('INCOMPLETE COVERAGE');
  });

  it('falls back to transposed table_facts when row labels are periods and column headers are metrics', async () => {
    const dir = path.join(tmp, 'transposed');
    fs.mkdirSync(dir, { recursive: true });
    const ctx = await createContext(dir);
    opened.push(ctx);

    const rows = [
      ['doc-q1', 'raw/docs/quarterly/2024-q1.md', '杭州平台组季度复盘 · 2024年第一季度', '2024年第1周', '2024年第1周', '服务可用性', '2024-Q1', 99.9, '99.900%', '%', 17],
      ['doc-q1', 'raw/docs/quarterly/2024-q1.md', '杭州平台组季度复盘 · 2024年第一季度', '2024年第2周', '2024年第2周', '服务可用性', '2024-Q1', 99.92, '99.920%', '%', 18],
      ['doc-q2', 'raw/docs/quarterly/2024-q2.md', '杭州平台组季度复盘 · 2024年第二季度', '2024年第14周', '2024年第14周', '服务可用性', '2024-Q2', 99.94, '99.940%', '%', 17],
    ] as const;
    await ctx.store.exec(`INSERT INTO documents (id, root, path, title, sha256, status) VALUES ('doc-q1', 'docs', 'raw/docs/quarterly/2024-q1.md', 'Q1', 'h1', 'indexed'), ('doc-q2', 'docs', 'raw/docs/quarterly/2024-q2.md', 'Q2', 'h2', 'indexed')`);
    for (const r of rows) {
      await ctx.store.query(
        `INSERT INTO table_facts (scope_id, table_no, table_line, col, parser, tx_from, document_id, source_path, subject, label, label_key, period, doc_period, value_num, value_text, unit, line)
         VALUES ('default', 1, 15, 2, 'markdown', now(), $1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
        [...r],
      );
    }

    const res = await tableFactsForAsk(ctx.store, '杭州平台组在2024年各周服务可用性的平均值是多少？', [
      { id: 'ent-pmo', ids: ['ent-pmo'], text: '项目管理办公室', concept: false },
      { id: 'ent-hz', ids: ['ent-hz'], text: '杭州平台组', concept: false },
    ]);
    expect(res).not.toBeNull();
    expect(res!.facts.length).toBeGreaterThanOrEqual(3);
    expect(res!.facts[0].subject).toBe('杭州平台组');
    expect(res!.facts[0].statement).toContain('computed over 3 table rows across 2 docs');
    expect(res!.facts[0].statement).toContain('mean=99.920000%');
    expect(res!.facts.some((f) => f.statement.includes('2024年第14周: 99.940%'))).toBe(true);
  });
});
