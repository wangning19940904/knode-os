import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { AppContext, createContext } from '../src/context.js';
import { runDream } from '../src/dream/dream.js';
import { sync } from '../src/ingest/sync.js';
import { matchingMethodHints, METHODS_BEGIN, METHODS_END } from '../src/learn/methods.js';
import type { LlmClient } from '../src/llm/client.js';
import { ask } from '../src/search/ask.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'knode-learn-ask-'));
const opened: AppContext[] = [];

afterAll(async () => {
  for (const ctx of opened) {
    await ctx.datasources.closeAll();
    await ctx.store.close();
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('Module 6: learned method hints in ask() and dream consolidation', () => {
  it('matches bilingual learned reading methods and injects them into ask() prompt', async () => {
    const dir = path.join(tmp, 'ask-hints');
    fs.mkdirSync(path.join(dir, 'raw', 'docs'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'playbooks', 'packs'), { recursive: true });

    fs.writeFileSync(
      path.join(dir, 'raw', 'docs', 'beta-2024.md'),
      [
        '# Beta Corp 2024 Annual Report',
        '',
        '## Income Statement',
        'Amounts in thousands',
        '| Line Item | 2024 |',
        '| --- | --- |',
        '| Operating revenue | 88,500 |',
      ].join('\n'),
    );

    fs.writeFileSync(
      path.join(dir, 'playbooks', 'packs', 'organization.md'),
      [
        '---',
        'appliesTo: organization',
        '---',
        '# organization context playbook',
        '',
        METHODS_BEGIN,
        '## 取数方法（从逐行校验过的答案学到）',
        '',
        '- **营业收入**（年度报告）：「利润表」一节，行「营业收入」，列「本报告期」；数值按「单位：万元」读。已在 3 篇文档上逐行校验：raw/docs/a.md#L10',
        METHODS_END,
      ].join('\n'),
    );

    const directHints = matchingMethodHints(dir, 'What was Beta Corp revenue in 2024?', ['revenue']);
    expect(directHints).toHaveLength(1);
    expect(directHints[0]).toContain('营业收入');

    const ctx = await createContext(dir);
    opened.push(ctx);
    await sync(ctx, { datasources: false, llmGraph: false });

    let seenUserPrompt = '';
    const mockLlm = {
      enabled: true,
      complete: async (messages: { role: string; content: string }[]) => {
        seenUserPrompt = messages.find((m) => m.role === 'user')?.content ?? '';
        return 'Beta Corp revenue was 88,500 thousand [1].\n{"citations":[1],"gaps":[]}';
      },
    } as unknown as LlmClient;

    const res = await ask(ctx.store, ctx.config, ctx.embedder, mockLlm, 'What was Beta Corp revenue in 2024?', { mode: 'keyword', track: false });
    expect(res.route.methodHints).toBe(1);
    expect(seenUserPrompt).toContain('# Learned reading methods');
    expect(seenUserPrompt).toContain('营业收入');
  });

  it('refreshes entity-type method playbooks during runDream()', async () => {
    const dir = path.join(tmp, 'dream-methods');
    fs.mkdirSync(path.join(dir, 'raw', 'docs'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'wiki', 'questions', 'learned'), { recursive: true });

    const docA = 'raw/docs/a-q1.md';
    const docB = 'raw/docs/b-q1.md';
    for (const [rel, title, val] of [
      [docA, 'Alpha 第一季度报告', '1,200'],
      [docB, 'Beta 第一季度报告', '2,400'],
    ] as const) {
      fs.writeFileSync(
        path.join(dir, rel),
        [
          `# ${title}`,
          '',
          '## 合并利润表',
          '单位：万元',
          '| 项目 | 本报告期 |',
          '| --- | --- |',
          `| 营业收入 | ${val} |`,
        ].join('\n'),
      );
    }

    const ctx = await createContext(dir);
    ctx.config.learn = { enabled: true, autoAccept: true, ask: true, facts: true, factSink: 'page-claims', methods: true };
    opened.push(ctx);
    await sync(ctx, { datasources: false, llmGraph: false });

    fs.writeFileSync(
      path.join(dir, 'wiki', 'questions', 'learned', 'q1.md'),
      [
        '---',
        'title: Q1 Revenue',
        'facts:',
        `  - subject: Alpha`,
        `    attribute: 营业收入`,
        `    source: ${docA}#L7`,
        `    display: "1,200"`,
        `    scale: 10000`,
        `  - subject: Beta`,
        `    attribute: 营业收入`,
        `    source: ${docB}#L7`,
        `    display: "2,400"`,
        `    scale: 10000`,
        '---',
        'Verified Q1 revenue.',
      ].join('\n'),
    );

    const offlineLlm = { enabled: false } as unknown as LlmClient;
    await runDream(ctx.store, ctx.config, offlineLlm, { syncTraces: false, embedder: ctx.embedder });

    const playbookPath = path.join(dir, 'playbooks', 'packs', 'default.md');
    expect(fs.existsSync(playbookPath)).toBe(true);
    const playbook = fs.readFileSync(playbookPath, 'utf8');
    expect(playbook).toContain(METHODS_BEGIN);
    expect(playbook).toContain('营业收入');
  });
});
