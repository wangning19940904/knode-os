import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createEmbeddingProvider } from '../src/ingest/embeddings.js';
import { buildFixturePack } from '../src/eval/packs/fixture.js';
import { loadPack, validatePack } from '../src/eval/pack.js';
import { taskPrompt } from '../src/eval/prompts.js';
import { runEval } from '../src/eval/run.js';
import { readWorkspacePointer } from '../src/eval/root.js';
import { RunStore } from '../src/eval/runstore.js';
import { ladderBriefs, VARIANT_ARMS, variantBriefs } from '../src/eval/systems/briefs.js';
import { DEFAULT_SYSTEMS, expandSystems, makeSystems } from '../src/eval/systems/index.js';
import { KNODE_FULL_TOOLS, KNODE_TABLE_TOOLS, TABLE_FACTS_RECORD } from '../src/eval/systems/knode.js';
import { ScriptedBackend, scriptedJudge } from './helpers/eval-scripted.js';

/**
 * `agent-knode-tables` (docs/design/38 §5.2 item 1): arm D with `knode_table`, on the knode build the other arms
 * share. The build's table facts are read without a model before its first answer, into the build's own index; the
 * workspace's config keeps the switch off, so arm D beside it is offered the six tools it always had.
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'eval-table-arm-'));
const packDir = path.join(tmp, 'pack');
const embedder = createEmbeddingProvider({ provider: 'local', baseUrl: '', apiKey: '', model: '', dimensions: 384, batchSize: 64, sendDimensions: false });
const toolsLog = path.join(tmp, 'tools.log');
const promptLog = path.join(tmp, 'prompts.jsonl');
const tableLog = path.join(tmp, 'table.jsonl');
const oldPath = process.env.PATH;

/** A report with a statement table, as a filing in a finance pack has: a unit line and two period columns. */
const REPORT = `# 澜舟科技 2025 年度报告摘要

本摘要来自年度报告全文。

## 合并利润表

单位：万元

|项目|2025年|2024年|
|---|---|---|
|营业收入|1,234.50|1,000.00|
|营业成本|800.00|650.00|
|净利润|210.00|(35.00)|
`;

beforeAll(() => {
  buildFixturePack(packDir);
  // one document more, with a table: the fixture's own hold none
  fs.mkdirSync(path.join(packDir, 'corpus', 'reports'), { recursive: true });
  fs.writeFileSync(path.join(packDir, 'corpus', 'reports', 'lanzhou-2025.md'), REPORT);
  fs.appendFileSync(path.join(packDir, 'corpus.jsonl'), `${JSON.stringify({ path: 'reports/lanzhou-2025.md', date: '2026-03-20', lang: 'zh', kind: 'report' })}\n`);
  const bin = path.join(tmp, 'bin');
  fs.mkdirSync(bin, { recursive: true });
  fs.writeFileSync(path.join(bin, 'codex'), `#!/bin/sh\nexec node "${path.resolve('tests/helpers/fake-codex.mjs')}" "$@"\n`, { mode: 0o755 });
  process.env.PATH = `${bin}:${oldPath}`;
  process.env.FAKE_CODEX_TOOLS_LOG = toolsLog;
  process.env.FAKE_CODEX_PROMPT_LOG = promptLog;
  process.env.FAKE_CODEX_TABLE_LOG = tableLog;
});
afterAll(() => {
  process.env.PATH = oldPath;
  delete process.env.FAKE_CODEX_TOOLS_LOG;
  delete process.env.FAKE_CODEX_PROMPT_LOG;
  delete process.env.FAKE_CODEX_TABLE_LOG;
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('agent-knode-tables', () => {
  it('is arm D with one tool more, run only when named', () => {
    expect(KNODE_TABLE_TOOLS).toEqual([...KNODE_FULL_TOOLS, 'knode_table']);
    expect(VARIANT_ARMS).toContain('agent-knode-tables');
    expect(DEFAULT_SYSTEMS).not.toContain('agent-knode-tables');
    expect(expandSystems(['ladder'])).not.toContain('agent-knode-tables');
    expect(makeSystems(['agent-knode-tables']).map((s) => [s.id, s.group, s.kind])).toEqual([['agent-knode-tables', 'knode', 'agent']]);
    const d = ladderBriefs()['agent-knode-full'];
    const t = variantBriefs()['agent-knode-tables'];
    expect(t.of).toBe('agent-knode-full');
    // the sentence of what it has: arm D's, with knode_table at the end of the tools it names
    expect(t.has).toBe(d.has.replace('knode_survey.', 'knode_survey, knode_table.'));
    expect(d.has).not.toContain('knode_table');
    // the guide: arm D's, one line for figures in tables before the lines that send a number to grep, and the view's columns
    const added = t.guide!.split('\n').filter((line) => !d.guide!.split('\n').includes(line));
    expect(added.length).toBe(2);
    expect(added[0]).toMatch(/^- A figure that stands in a table of the documents .*knode_table metrics=/);
    expect(added[1]).toMatch(/^- v_table_facts\(/);
    expect(d.guide).not.toContain('knode_table');
    expect(d.guide).not.toContain('v_table_facts');
    expect(t.guide!.indexOf('knode_table metrics=')).toBeLessThan(t.guide!.indexOf('An exact string, ID, name or number'));
    expect(t.guide!.split('\n').filter((line) => d.guide!.split('\n').includes(line)).length).toBe(d.guide!.split('\n').length);
  });

  it('reads the build\'s table facts without a model and answers with knode_table, while arm D on the same build is unchanged', async () => {
    expect(validatePack(loadPack(packDir)).errors).toEqual([]);
    const progress: string[] = [];
    const res = await runEval({
      packs: [packDir], systems: ['agent-knode-full', 'agent-knode-tables'], runDir: path.join(tmp, 'runs', 'tables'), quota: false, suites: ['usage'], judgeAudit: 0,
      overrides: { chat: new ScriptedBackend(), judge: scriptedJudge(), embedder },
      onProgress: (m) => void progress.push(m),
    });
    const store = new RunStore(res.runDir);
    expect(store.allAnswers().filter((a) => a.error).map((a) => `${a.system} ${a.taskId}: ${a.error}`)).toEqual([]);
    // one build, shared
    expect(store.allBuilds().filter((b) => !b.system.includes('@')).map((b) => [b.system, b.ok])).toEqual([['knode', true]]);
    const full = store.allAnswers().filter((a) => a.system === 'agent-knode-full');
    const tables = store.allAnswers().filter((a) => a.system === 'agent-knode-tables');
    expect(tables.length).toBeGreaterThan(0);
    expect(tables.length).toBe(full.length);

    // every session's prompt is its arm's brief, then the question
    const briefs = { 'agent-knode-full': ladderBriefs()['agent-knode-full'].text, 'agent-knode-tables': variantBriefs()['agent-knode-tables'].text };
    const questions = new Set(loadPack(packDir).tasks.map((t) => taskPrompt(t)));
    const prompts = fs.readFileSync(promptLog, 'utf8').trim().split('\n').map((l) => JSON.parse(l) as string);
    const byArm = { 'agent-knode-full': 0, 'agent-knode-tables': 0 };
    for (const p of prompts) {
      const arm = (Object.keys(briefs) as (keyof typeof briefs)[]).find((a) => p.startsWith(`${briefs[a]}\n\n`) && questions.has(p.slice(briefs[a].length + 2)));
      expect(arm, p.slice(0, 200)).toBeDefined();
      byArm[arm!]++;
    }
    expect(byArm).toEqual({ 'agent-knode-full': full.length, 'agent-knode-tables': tables.length });

    // the tools each session's server offered: arm D its six, the tables arm those and knode_table
    const offered = fs.readFileSync(toolsLog, 'utf8').trim().split('\n');
    const six = [...KNODE_FULL_TOOLS].sort().join(',');
    const seven = [...KNODE_TABLE_TOOLS].sort().join(',');
    expect(new Set(offered)).toEqual(new Set([six, seven]));
    expect(offered.filter((o) => o === seven).length).toBe(tables.length);
    expect(offered.filter((o) => o === six).length).toBe(full.length);

    // the call reached the facts read from the report's table: the value as written, its unit and scale, and its line
    expect(tables[0].commands!.some((c) => c.startsWith('mcp:knode.knode_table '))).toBe(true);
    expect(full.every((a) => !a.commands!.some((c) => c.includes('knode_table')))).toBe(true);
    const returned = fs.readFileSync(tableLog, 'utf8').trim().split('\n').map((l) => JSON.parse(JSON.parse(l) as string) as { rows: { subject: string; metric: string; cells: Record<string, { value: number; scale?: string | null; scaleFactor?: number | null; valueScaled?: number | null; ref: string } | null> }[]; missing?: unknown[] });
    expect(returned.length).toBe(tables.length);
    const text = JSON.stringify(returned[0]);
    expect(text).toContain('raw/docs/reports/lanzhou-2025.md#L');
    expect(text).toContain('1234.5');
    expect(text).toContain('万元');
    // the bracketed figure is a loss
    expect(text).toContain('-35');

    // read once, without a model, and recorded beside the build; the workspace's own config keeps the switch off
    const logged = progress.filter((m) => m.includes('knode table facts:'));
    expect(logged.length).toBe(1);
    // the report's three rows in two periods; every document of the build was looked at, none left for later
    expect(logged[0]).toMatch(/knode table facts: 6 facts from \d+ document\(s\) parsed, 0 unchanged, 0 skipped/);
    const meter = fs.readFileSync(path.join(res.runDir, 'meter.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { system?: string; stage?: string });
    expect(meter.filter((m) => /table/i.test(m.stage ?? ''))).toEqual([]);
    const ws = readWorkspacePointer(path.join(res.runDir, 'work', 'fixture-life', 'knode'))?.dir ?? path.join(res.runDir, 'work', 'fixture-life', 'knode', 'ws');
    const config = JSON.parse(fs.readFileSync(path.join(ws, 'knode.config.json'), 'utf8')) as { extraction: { tableFacts?: { enabled?: boolean } } };
    expect(config.extraction.tableFacts?.enabled ?? false).toBe(false);
    const record = fs.readFileSync(path.join(ws, '.knode', TABLE_FACTS_RECORD), 'utf8').trim().split('\n').map((l) => JSON.parse(l) as { parsed: number; facts: number; skipped: number });
    expect(record.length).toBe(1);
    expect(record[0].parsed).toBeGreaterThanOrEqual(8);
    expect([record[0].facts, record[0].skipped]).toEqual([6, 0]);
  }, 240_000);
});
