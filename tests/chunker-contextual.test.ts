import { describe, expect, it } from 'vitest';
import { chunkText } from '../src/ingest/chunker.js';

describe('contextual chunking', () => {
  it('keeps single-chunk documents verbatim even when context is passed', async () => {
    const chunks = await chunkText('note.md', 'Short paragraph about revenue.', { chunkSize: 500, chunkOverlap: 50 }, {
      context: { title: 'Acme 2024 Report', date: '2024-03-31' },
    });
    expect(chunks).toHaveLength(1);
    expect(chunks[0].content).toBe('Short paragraph about revenue.');
  });

  it('prepends document title, date, and active Markdown heading breadcrumbs to continuation chunks', async () => {
    const doc = [
      '# Financial Overview',
      '',
      '## Balance Sheet',
      '',
      'A'.repeat(220),
      '',
      'B'.repeat(220),
      '',
      '### Liabilities',
      '',
      'C'.repeat(220),
      '',
      'D'.repeat(220),
    ].join('\n');

    const chunks = await chunkText('report.md', doc, { chunkSize: 300, chunkOverlap: 20 }, {
      context: { title: '戴维医疗 2024 Q1 报告', date: '2024-04-25' },
    });

    expect(chunks.length).toBeGreaterThanOrEqual(3);
    const bChunk = chunks.find((c) => c.content.includes('BBBB'));
    const dChunk = chunks.find((c) => c.content.includes('DDDD'));
    expect(bChunk?.content).toContain('[戴维医疗 2024 Q1 报告 | 2024-04-25 | Financial Overview > Balance Sheet]');
    expect(dChunk?.content).toContain('[戴维医疗 2024 Q1 报告 | 2024-04-25 | Financial Overview > Balance Sheet > Liabilities]');
  });

  it('carries over Markdown table headers and scale/unit lines when a table spans multiple chunks', async () => {
    const rows = Array.from({ length: 18 }, (_, i) => `| 项目${i + 1} | ${(i + 1) * 1000}.00 | ${(i + 1) * 900}.00 |`).join('\n');
    const doc = [
      '# 合并资产负债表',
      '',
      '单位：元 币种：人民币',
      '',
      '| 科目 | 2024-03-31 | 2023-12-31 |',
      '| --- | --- | --- |',
      rows,
    ].join('\n');

    const chunks = await chunkText('filing.md', doc, { chunkSize: 350, chunkOverlap: 0 }, {
      context: { title: '海康威视 2024 一季报', date: '2024-04-20' },
    });

    expect(chunks.length).toBeGreaterThanOrEqual(2);
    const laterChunk = chunks[chunks.length - 1];
    expect(laterChunk.content).toContain('海康威视 2024 一季报');
    expect(laterChunk.content).toContain('单位：元');
    expect(laterChunk.content).toContain('| 科目 | 2024-03-31 | 2023-12-31 |');
    expect(laterChunk.content).toContain('| --- | --- | --- |');
  });
});
