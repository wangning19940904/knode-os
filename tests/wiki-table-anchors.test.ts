import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { AppContext, createContext } from '../src/context.js';
import { sameFamilyJudgeWarning } from '../src/eval/report.js';
import { DIAGNOSTIC_SYSTEMS, SYSTEMS } from '../src/eval/systems/index.js';
import { evalWorkspaceConfig, KNODE_DELEGATE_TOOLS, KNODE_FULL_TOOLS } from '../src/eval/systems/knode.js';
import { sync } from '../src/ingest/sync.js';
import type { LlmClient } from '../src/llm/client.js';
import { writeSourceSummaryPage } from '../src/wiki/pages.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'knode-wiki-anchors-'));
const opened: AppContext[] = [];

afterAll(async () => {
  for (const ctx of opened) {
    await ctx.datasources.closeAll();
    await ctx.store.close();
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('Module 4 & 5: wiki table anchors, eval defaults, delegate arm, and same-family judge warning', () => {
  it('renders deterministic Statement tables line anchors on source summary pages', async () => {
    const dir = path.join(tmp, 'anchors');
    fs.mkdirSync(path.join(dir, 'raw', 'docs'), { recursive: true });
    const docRel = 'raw/docs/acme-q1.md';
    fs.writeFileSync(
      path.join(dir, docRel),
      [
        '# Acme Corp Q1 2024 Report',
        '',
        'This quarterly filing covers revenue, operating margins, balance sheet positions, and liquidity across all business segments for the period ended March 31, 2024. '.repeat(6),
        '',
        '## Consolidated Balance Sheet',
        '',
        'Amounts in thousands',
        '',
        '| Line Item | 2024-03-31 | 2023-12-31 |',
        '| --- | --- | --- |',
        '| Cash and cash equivalents | 12,400 | 10,800 |',
        '| Accounts payable | 3,150 | 2,900 |',
        '| Total assets | 95,000 | 91,200 |',
      ].join('\n'),
    );
    const ctx = await createContext(dir);
    ctx.config.extraction.tableFacts = { enabled: true };
    ctx.config.extraction.summaryMinChars = 0;
    opened.push(ctx);
    await sync(ctx, { datasources: false, llmGraph: false });

    const fakeLlm = {
      enabled: true,
      complete: async () => 'Acme Corp reported strong Q1 2024 liquidity and balance sheet stability.',
    } as unknown as LlmClient;
    const docRow = (await ctx.store.query<any>(`SELECT * FROM documents WHERE path = $1 LIMIT 1`, [docRel]))[0];
    expect(docRow).toBeTruthy();
    const pageCtx = {
      store: ctx.store,
      dataDir: dir,
      config: ctx.config,
      llm: fakeLlm,
      summaryLlm: fakeLlm,
      embedder: ctx.embedder,
    };
    const res = await writeSourceSummaryPage(pageCtx, docRow);
    expect(res.path).toBeTruthy();
    const md = fs.readFileSync(path.join(dir, res.path), 'utf8');
    expect(md).toContain('## Statement tables');
    expect(md).toContain(`${docRel}#L`);
    expect(md).toContain('rows');
  });

  it('enables deterministic tableFacts and disables suggest-only entity llmJudge in evalWorkspaceConfig', () => {
    const env = { shim: { baseUrl: 'http://127.0.0.1:9', embedder: null }, pack: {} } as unknown as Parameters<typeof evalWorkspaceConfig>[0];
    const cfg = evalWorkspaceConfig(env);
    expect(cfg.extraction.tableFacts?.enabled).toBe(true);
    expect(cfg.extraction.tableFacts?.llmTables).toBe(false);
    expect(cfg.review.llmJudge).toBe('off');
  });

  it('registers agent-knode-delegate as a diagnostic arm with knode_ask and knode_table', () => {
    expect(KNODE_FULL_TOOLS).toContain('knode_table');
    expect(KNODE_DELEGATE_TOOLS).toContain('knode_ask');
    expect(KNODE_DELEGATE_TOOLS).toContain('knode_table');
    expect(SYSTEMS['agent-knode-delegate']).toBeTypeOf('function');
    expect(DIAGNOSTIC_SYSTEMS).toContain('agent-knode-delegate');
  });

  it('flags same-family answering and judge models while staying silent for cross-family judges', () => {
    const baseRun = {
      id: 'run-1',
      startedAt: '2026-11-28T00:00:00Z',
      embedding: 'local',
      fraction: 1,
      seed: 1,
      model: { label: 'codex:gpt-5.3-codex', buildEffort: 'low', answerEffort: 'medium' },
      judge: { label: 'codex:gpt-5.3-codex', served: 'gpt-5.3-codex' },
    };
    const sameWarn = sameFamilyJudgeWarning(baseRun as unknown as Parameters<typeof sameFamilyJudgeWarning>[0]);
    expect(sameWarn).toContain('same model family (openai)');

    const crossWarn = sameFamilyJudgeWarning({
      ...baseRun,
      judge: { label: 'claude-sonnet-4-6', served: 'claude-sonnet-4-6' },
    } as unknown as Parameters<typeof sameFamilyJudgeWarning>[0]);
    expect(crossWarn).toBeNull();
  });
});
