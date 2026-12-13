import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  canonicalGradeKey,
  consensusListPairs,
  deterministicNumericGrade,
  Judge,
  medianGradeVerdict,
  type GradeItem,
  type GradeVerdict,
} from '../src/eval/judge.js';
import { Meter } from '../src/eval/meter.js';
import type { ChatMessage, LlmClient } from '../src/llm/client.js';

let tmp: string;
beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'knode-judge-panel-'));
});
afterEach(() => {
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('deterministicNumericGrade', () => {
  it('rescues exact unit conversions and dual-unit answers within tolerance', () => {
    const metresVsFeet = deterministicNumericGrade({
      id: 'q1',
      question: 'How tall is the mountain?',
      reference: '17382 ft.',
      answer: 'Final answer: 5,297.97 metres',
    });
    expect(metresVsFeet?.score).toBe(2);
    expect(metresVsFeet?.reason).toContain('numeric/unit match:');

    const dualUnit = deterministicNumericGrade({
      id: 'q2',
      question: 'How deep is the trench?',
      reference: '29,988 ft',
      answer: 'Final answer: 9,140 m (29,988 ft)',
    });
    expect(dualUnit?.score).toBe(2);

    const scaleCn = deterministicNumericGrade({
      id: 'q3',
      question: 'What is the headcount?',
      reference: '12,000',
      answer: 'Final answer: 1.2万',
    });
    expect(scaleCn?.score).toBe(2);

    const pctRound = deterministicNumericGrade({
      id: 'q4',
      question: 'What is the margin?',
      reference: '42.3%',
      answer: 'Final answer: 42.34%',
    });
    expect(pctRound?.score).toBe(2);
  });

  it('rejects calendar-year / integer off-by-one, mismatched units, out-of-tolerance values, and abstentions', () => {
    expect(
      deterministicNumericGrade({
        id: 'y1',
        question: 'When did the treaty take effect?',
        reference: '1981',
        answer: 'Final answer: 1982',
      }),
    ).toBeNull();

    expect(
      deterministicNumericGrade({
        id: 'c1',
        question: 'How many offices are listed?',
        reference: '205',
        answer: 'Final answer: 206',
      }),
    ).toBeNull();

    expect(
      deterministicNumericGrade({
        id: 'u1',
        question: 'How tall is the tower?',
        reference: '100 m',
        answer: 'Final answer: 100 kg',
      }),
    ).toBeNull();

    expect(
      deterministicNumericGrade({
        id: 'o1',
        question: 'How tall is the mountain?',
        reference: '17382 ft.',
        answer: 'Final answer: 5000 metres',
      }),
    ).toBeNull();

    expect(
      deterministicNumericGrade({
        id: 'a1',
        question: 'How tall is the mountain?',
        reference: '17382 ft.',
        answer: 'Final answer: Not recorded in the documents (expected 17382 ft).',
      }),
    ).toBeNull();
  });
});

describe('medianGradeVerdict and 3-judge disagreement panel', () => {
  it('computes median score and majority flags across three verdicts', () => {
    const v = medianGradeVerdict([
      { score: 0, keypoints: [0], abstained: false, hallucinated: true, reason: 'miss' },
      { score: 2, keypoints: [0, 1], abstained: false, hallucinated: false, reason: 'matches ref' },
      { score: 2, keypoints: [0, 1], abstained: false, hallucinated: false, reason: 'exact' },
    ]);
    expect(v.score).toBe(2);
    expect(v.hallucinated).toBe(false);
    expect(v.keypoints).toEqual([0, 1]);
    expect(v.reason).toContain('[panel 3: 0/2/2]');
  });

  it('runs 2 extra panel passes only on disagreed or score-1 items and skips unanimous/deterministic items', async () => {
    const calls: string[][] = [];
    const scripted: Record<string, number> = {
      'sysA:q-unanimous': 2,
      'sysB:q-unanimous': 2,
      'sysA:q-disagree': 0,
      'sysB:q-disagree': 2,
      'sysA:q-disagree~p2': 2,
      'sysA:q-disagree~p3': 2,
      'sysB:q-disagree~p2': 2,
      'sysB:q-disagree~p3': 2,
      'sysA:q-borderline': 1,
      'sysA:q-borderline~p2': 2,
      'sysA:q-borderline~p3': 2,
      'sysA:q-numeric': 0,
      'sysB:q-numeric': 2,
    };

    const client = {
      label: 'mock-judge',
      async complete(): Promise<string> {
        throw new Error('unused');
      },
      async completeJson<T>(messages: ChatMessage[]): Promise<T> {
        const userMsg = messages.find((m) => m.role === 'user')?.content ?? '';
        const ids = [...userMsg.matchAll(/"id"\s*:\s*"([^"]+)"/g)].map((m) => m[1]);
        calls.push(ids);
        const verdicts = ids.map((id) => {
          const score = scripted[id] ?? 0;
          const verdict: GradeVerdict & { id: string } = {
            id,
            score,
            keypoints: [],
            abstained: false,
            hallucinated: score === 0,
            reason: `scripted ${score}`,
          };
          return verdict;
        });
        return { verdicts } as T;
      },
    } as unknown as LlmClient;

    const items: GradeItem[] = [
      { id: 'sysA:q-unanimous', question: 'Capital of France?', reference: 'Paris', answer: 'Final answer: Paris' },
      { id: 'sysB:q-unanimous', question: 'Capital of France?', reference: 'Paris', answer: 'Final answer: Paris' },
      { id: 'sysA:q-disagree', question: 'Who won in 1932?', reference: 'R. B. Bennett', answer: 'Final answer: R. B. Bennett' },
      { id: 'sysB:q-disagree', question: 'Who won in 1932?', reference: 'R. B. Bennett', answer: 'Final answer: Richard Bedford Bennett' },
      { id: 'sysA:q-borderline', question: 'Primary city?', reference: 'Hangzhou', answer: 'Final answer: Hangzhou, Zhejiang' },
      { id: 'sysA:q-numeric', question: 'Mountain height?', reference: '17382 ft.', answer: 'Final answer: 5,297.97 metres' },
      { id: 'sysB:q-numeric', question: 'Mountain height?', reference: '17382 ft.', answer: 'Final answer: 17,382 ft' },
    ];

    const judge = new Judge({
      client,
      meter: new Meter(),
      cacheFile: path.join(tmp, 'judge.jsonl'),
      panelOnDisagree: true,
      auditFraction: 0,
    });

    const out = await judge.gradeAnswers(items);
    expect(out.get('sysA:q-unanimous')?.score).toBe(2);
    expect(out.get('sysA:q-disagree')?.score).toBe(2);
    expect(out.get('sysA:q-disagree')?.reason).toContain('[panel 3: 0/2/2]');
    expect(out.get('sysA:q-borderline')?.score).toBe(2);
    expect(out.get('sysA:q-numeric')?.score).toBe(2);
    expect(out.get('sysA:q-numeric')?.reason).toContain('numeric/unit match:');

    const panelIds = calls.slice(1).flat();
    expect(panelIds).toContain('sysA:q-disagree~p2');
    expect(panelIds).toContain('sysA:q-disagree~p3');
    expect(panelIds).toContain('sysA:q-borderline~p2');
    expect(panelIds).not.toContain('sysA:q-unanimous~p2');
    expect(panelIds).not.toContain('sysA:q-numeric~p2');
    expect(panelIds).not.toContain('sysB:q-numeric~p2');
  });

  it('deduplicates canonically identical Final answer lines across systems so they share one verdict', async () => {
    const seenBatches: { id: string; answer: string }[][] = [];
    const client = {
      label: 'mock-dedup-judge',
      async complete(): Promise<string> {
        throw new Error('unused');
      },
      async completeJson<T>(messages: ChatMessage[]): Promise<T> {
        const userMsg = messages.find((m) => m.role === 'user')?.content ?? '';
        const parsed = JSON.parse(userMsg) as { items: { id: string; answer: string }[] };
        seenBatches.push(parsed.items);
        return {
          verdicts: parsed.items.map((entry) => ({
            id: entry.id,
            score: 2,
            keypoints: [0],
            abstained: false,
            hallucinated: false,
            reason: 'matched',
          })),
        } as T;
      },
    } as unknown as LlmClient;

    const items: GradeItem[] = [
      {
        id: 'sysA:q1',
        question: 'Which country is it?',
        reference: 'Paraguay',
        answer: 'Longer explanation citing doc A.\nFinal answer: Paraguay.',
      },
      {
        id: 'sysB:q1',
        question: 'Which country is it?',
        reference: 'Paraguay',
        answer: 'Short note.\nFinal answer: Paraguay',
      },
      {
        id: 'sysA:q2',
        question: 'What was 2023 FCF?',
        reference: '$0.389 billion',
        answer: 'Computed from table.\nFinal answer: $0.389 billion',
      },
      {
        id: 'sysB:q2',
        question: 'What was 2023 FCF?',
        reference: '$0.389 billion',
        answer: 'Final answer: 0.389 billion',
      },
      {
        id: 'sysA:kp',
        question: 'Summarize findings',
        reference: 'A and B',
        keypoints: ['point A', 'point B'],
        answer: 'Only mentions point A.\nFinal answer: Summary',
      },
      {
        id: 'sysB:kp',
        question: 'Summarize findings',
        reference: 'A and B',
        keypoints: ['point A', 'point B'],
        answer: 'Mentions point A and point B.\nFinal answer: Summary',
      },
    ];

    expect(canonicalGradeKey(items[0])).toBe(canonicalGradeKey(items[1]));
    expect(canonicalGradeKey(items[2])).toBe(canonicalGradeKey(items[3]));
    expect(canonicalGradeKey(items[4])).not.toBe(canonicalGradeKey(items[5]));

    const judge = new Judge({
      client,
      meter: new Meter(),
      cacheFile: path.join(tmp, 'judge-dedup.jsonl'),
      dedupCanonical: true,
    });
    const out = await judge.gradeAnswers(items);
    expect(out.size).toBe(6);
    expect(out.get('sysA:q1')?.score).toBe(2);
    expect(out.get('sysB:q1')?.score).toBe(2);
    expect(out.get('sysA:q2')?.score).toBe(2);
    expect(out.get('sysB:q2')?.score).toBe(2);

    const judgedIds = seenBatches.flat().map((entry) => entry.id);
    expect(judgedIds).toEqual(expect.arrayContaining(['sysB:q1', 'sysB:q2', 'sysA:kp', 'sysB:kp']));
    expect(judgedIds).not.toContain('sysA:q1');
    expect(judgedIds).not.toContain('sysA:q2');
  });
});

describe('consensusListPairs and matchList 3-judge panel', () => {
  it('keeps pairs with >=2 votes across three matchings and preserves 1-to-1 validity', () => {
    const consensus = consensusListPairs(
      [
        [[0, 0], [1, 2]],
        [[0, 0], [1, 1]],
        [[0, 0], [1, 1], [2, 2]],
      ],
      3,
      3,
    );
    expect(consensus).toEqual([[0, 0], [1, 1]]);
  });

  it('deduplicates identical lists and runs a 3-judge permuted panel on disagreed/partial matchList items', async () => {
    const seenOrders: Record<string, string[]> = {};
    const client = {
      label: 'mock-list-judge',
      async complete(): Promise<string> {
        throw new Error('unused');
      },
      async completeJson<T>(messages: ChatMessage[]): Promise<T> {
        const userMsg = messages.find((m) => m.role === 'user')?.content ?? '';
        const parsed = JSON.parse(userMsg) as { items: { id: string; predicted: string[]; gold: string[] }[] };
        const verdicts = parsed.items.map((item) => {
          seenOrders[item.id] = item.predicted;
          const pairs: [number, number][] = [];
          for (let predIdx = 0; predIdx < item.predicted.length; predIdx++) {
            const predText = item.predicted[predIdx];
            for (let goldIdx = 0; goldIdx < item.gold.length; goldIdx++) {
              const goldText = item.gold[goldIdx];
              const predBody = predText.replace(/^\d+:\s*/, '');
              const goldBody = goldText.replace(/^\d+:\s*/, '');
              if (predBody === goldBody) {
                // Pass 1 simulates a harsh judge dropping "Beta" on sysA:t1; panel2 & panel3 match it
                if (item.id === 'sysA:t1' && predBody === 'Beta') continue;
                pairs.push([predIdx, goldIdx]);
              }
            }
          }
          return { id: item.id, pairs };
        });
        return { verdicts } as T;
      },
    } as unknown as LlmClient;

    const judge = new Judge({
      client,
      meter: new Meter(),
      cacheFile: path.join(tmp, 'judge-list.jsonl'),
      panelOnDisagree: true,
    });

    const out = await judge.matchList([
      { id: 'sysA:t1', predicted: ['Alpha', 'Beta', 'Gamma'], gold: ['Alpha', 'Beta'] },
      { id: 'sysB:t1', predicted: ['Alpha', 'Beta', 'Gamma'], gold: ['Alpha', 'Beta'] },
      { id: 'sysA:t2', predicted: ['OnlyOne'], gold: ['OnlyOne'] },
    ]);

    expect(out.get('sysA:t1')?.pairs).toEqual([[0, 0], [1, 1]]);
    expect(out.get('sysB:t1')?.pairs).toEqual([[0, 0], [1, 1]]);
    expect(out.get('sysA:t2')?.pairs).toEqual([[0, 0]]);
    expect(seenOrders['sysB:t1']).toBeUndefined();
    expect(seenOrders['sysA:t1~p2']).toBeDefined();
    expect(seenOrders['sysA:t1~p3']).toBeDefined();
    expect(seenOrders['sysA:t1~p2']).not.toEqual(seenOrders['sysA:t1']);
    expect(seenOrders['sysA:t2~p2']).toBeUndefined();
  });
});
