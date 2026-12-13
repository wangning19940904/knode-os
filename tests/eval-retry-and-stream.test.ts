import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createEmbeddingProvider } from '../src/ingest/embeddings.js';
import { classifyFailure } from '../src/labeling/failures.js';
import { evalSessionFailure } from '../src/work/eval.js';
import { buildFixturePack } from '../src/eval/packs/fixture.js';
import { runEval } from '../src/eval/run.js';
import { RunStore } from '../src/eval/runstore.js';
import type { ChatBackend, ChatRequest, ChatResult } from '../src/eval/shim.js';
import { ScriptedBackend, scriptedJudge } from './helpers/eval-scripted.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'knode-eval-retry-stream-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('worker failure classification', () => {
  it('classifies upstream LiteLLM/Volcengine reasoning-item 400 errors as transient', () => {
    const err = `codex exec exited with 1: {"error":{"message":"SpaceX-AIOPS llm-router: litellm.BadRequestError: VolcengineException - Item 'fc_123' of type 'function_call' was provided without its required 'reasoning' item: 'rs_456'."}}`;
    expect(classifyFailure(err)).toBe('transient');
    expect(evalSessionFailure({ exitCode: 1, stdout: '', stderr: err, capped: false })).toEqual({
      kind: 'transient',
      message: expect.stringContaining("without its required 'reasoning' item"),
    });
  });
});

describe('answer retry and streaming scoring', () => {
  const packDir = path.join(tmp, 'pack');
  buildFixturePack(packDir);
  const embedder = createEmbeddingProvider({ provider: 'local', baseUrl: '', apiKey: '', model: '', dimensions: 384, batchSize: 64, sendDimensions: false });

  it('automatically retries a failed answer and records a clean result', async () => {
    const inner = new ScriptedBackend();
    const seenPrompts = new Map<string, number>();
    const flaky: ChatBackend = {
      label: 'flaky-scripted',
      async complete(req: ChatRequest): Promise<ChatResult> {
        const key = req.messages.map((m) => m.content).join('\n');
        const count = (seenPrompts.get(key) ?? 0) + 1;
        seenPrompts.set(key, count);
        if (count === 1) throw new Error('simulated transient worker error');
        return inner.complete(req);
      },
    };
    const runDir = path.join(tmp, 'run-retry');
    await runEval({
      packs: [packDir],
      systems: ['closed-book'],
      runDir,
      quota: false,
      suites: ['usage'],
      types: ['single-hop'],
      limit: 2,
      skipScoring: true,
      answerRetries: 2,
      answerRetryDelayMs: 0,
      overrides: { chat: flaky, judge: scriptedJudge(), embedder },
    });
    const store = new RunStore(runDir);
    const answers = store.allAnswers();
    expect(answers.length).toBeGreaterThan(0);
    expect(answers.filter((a) => a.error)).toEqual([]);
    const events = fs.readFileSync(path.join(runDir, 'events.jsonl'), 'utf8');
    expect(events).toContain('"event":"answer retry"');
  }, 60_000);

  it('automatically retries an uncapped empty answer and keeps the non-empty retry', async () => {
    const inner = new ScriptedBackend();
    const seenPrompts = new Map<string, number>();
    const emptyOnce: ChatBackend = {
      label: 'empty-once-scripted',
      async complete(req: ChatRequest): Promise<ChatResult> {
        const key = req.messages.map((m) => m.content).join('\n');
        const count = (seenPrompts.get(key) ?? 0) + 1;
        seenPrompts.set(key, count);
        if (count === 1) return { text: '   ', usage: null };
        return inner.complete(req);
      },
    };
    const runDir = path.join(tmp, 'run-empty-retry');
    await runEval({
      packs: [packDir],
      systems: ['closed-book'],
      runDir,
      quota: false,
      suites: ['usage'],
      types: ['single-hop'],
      limit: 1,
      skipScoring: true,
      answerRetries: 2,
      answerRetryDelayMs: 0,
      overrides: { chat: emptyOnce, judge: scriptedJudge(), embedder },
    });
    const store = new RunStore(runDir);
    const answers = store.allAnswers();
    expect(answers).toHaveLength(1);
    expect(answers[0].error).toBeUndefined();
    expect(answers[0].text.trim().length).toBeGreaterThan(0);
    const events = fs.readFileSync(path.join(runDir, 'events.jsonl'), 'utf8');
    expect(events).toContain('empty answer');
  }, 60_000);

  it('runs independent groups in parallel and streams scoring when audit and decoys are off', async () => {
    const inner = new ScriptedBackend();
    const logLines: string[] = [];
    const runDir = path.join(tmp, 'run-stream');
    await runEval({
      packs: [packDir],
      systems: ['closed-book', 'knode-ask'],
      runDir,
      quota: false,
      suites: ['usage'],
      types: ['single-hop'],
      limit: 2,
      judgeAudit: 0,
      judgeDecoys: 0,
      answerRetries: 1,
      answerRetryDelayMs: 0,
      onProgress: (m) => logLines.push(m),
      overrides: { chat: inner, judge: scriptedJudge(), embedder },
    });
    const store = new RunStore(runDir);
    const answers = store.allAnswers();
    const scores = store.allScores();
    expect(new Set(answers.map((a) => a.system))).toEqual(new Set(['closed-book', 'knode-ask']));
    expect(answers.filter((a) => a.error)).toEqual([]);
    // every answer has its latency_ms score recorded, and streaming kicked off scoring before the end
    expect(scores.filter((s) => s.metric === 'latency_ms').length).toBe(answers.length);
    expect(logLines.some((l) => /^scoring \d+ answers$/.test(l))).toBe(true);
  }, 120_000);
});
