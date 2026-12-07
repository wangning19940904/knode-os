import { describe, expect, it } from 'vitest';
import { parseSystemModels } from '../src/eval/cli.js';
import { AMORTIZE_AT, buildUsdCostOf, renderReport, roiSummaryOf, type ReportData } from '../src/eval/report.js';
import { expandSystems } from '../src/eval/systems/index.js';
import { emptyUsage, type BuildRecord } from '../src/eval/types.js';

function makeBuild(pack: string, system: string, costUsd: number): BuildRecord {
  return {
    key: `${pack}:${system}`,
    pack,
    system,
    ok: true,
    ms: 1000,
    usage: { ...emptyUsage(), costUsd, weightedTokens: 100_000, calls: 10 },
    stages: {},
    bytes: 1024,
    at: '2026-12-07T00:00:00.000Z',
  };
}

describe('cross-model-tier ROI eval arm & USD break-even report', () => {
  it('parses --system-models overrides and expands the roi track', () => {
    expect(parseSystemModels('agent-grep=claude-opus-4-6, agent-knode-full=claude-haiku-4-5')).toEqual({
      'agent-grep': 'claude-opus-4-6',
      'agent-knode-full': 'claude-haiku-4-5',
    });
    expect(parseSystemModels('')).toBeUndefined();
    expect(() => parseSystemModels('agent-grep')).toThrow(/invalid --system-models/);
    expect(expandSystems(['roi'])).toEqual([
      'agent-grep',
      'agent-knode-wiki-sources',
      'agent-knode-full',
      'knode-ask',
    ]);
  });

  it('computes USD break-even, cost ratio, and amortized USD/query across tiers and renders Markdown table', () => {
    const builds: BuildRecord[] = [
      makeBuild('credit-pack', 'knode', 14.0),
      makeBuild('credit-pack', 'knode@01', 2.8),
    ];
    expect(buildUsdCostOf(builds, 'credit-pack', 'knode')).toEqual({
      firstUsd: 14.0,
      updatesUsd: 2.8,
      totalUsd: 16.8,
    });

    const usage: ReportData['usage'] = {
      'credit-pack': {
        'agent-grep': { correctness: { value: 0.72, n: 20 } },
        'agent-knode-full': { correctness: { value: 0.86, n: 20 } },
        'knode-ask': { correctness: { value: 0.80, n: 20 } },
      },
    };
    const perQuery: ReportData['perQuery'] = {
      'credit-pack': {
        'agent-grep': { latencyP50: 12000, toolCalls: 14, weightedTokens: 40000, costUsd: 0.60, n: 20, capped: 0, leaked: 0, errors: 0 },
        'agent-knode-full': { latencyP50: 3000, toolCalls: 4, weightedTokens: 8000, costUsd: 0.04, n: 20, capped: 0, leaked: 0, errors: 0 },
        'knode-ask': { latencyP50: 900, toolCalls: 1, weightedTokens: 2500, costUsd: 0.01, n: 20, capped: 0, leaked: 0, errors: 0 },
      },
    };
    const systemModels = {
      'agent-grep': 'claude-opus-4-6',
      'agent-knode-full': 'claude-haiku-4-5',
      'knode-ask': 'claude-haiku-4-5',
    };

    const roi = roiSummaryOf(usage, perQuery, builds, systemModels);
    const knodeFull = roi['credit-pack']['agent-knode-full'];
    expect(knodeFull.model).toBe('claude-haiku-4-5');
    expect(knodeFull.deltaCorrectness).toBeCloseTo(0.14, 5);
    expect(knodeFull.costRatio).toBeCloseTo(15, 5);
    expect(knodeFull.savingsPerQueryUsd).toBeCloseTo(0.56, 5);
    expect(knodeFull.buildUsd).toBeCloseTo(16.8, 5);
    expect(knodeFull.breakEvenUsdQueries).toBeCloseTo(30, 5);
    for (const q of AMORTIZE_AT) {
      expect(knodeFull.amortizedQueryUsd[String(q)]).toBeCloseTo(0.04 + 16.8 / q, 6);
    }

    const fakeReport: ReportData = {
      run: {
        id: 'roi-run',
        createdAt: '2026-12-07T00:00:00.000Z',
        gitSha: 'abc1234',
        knodeVersion: '0.1.0',
        packs: ['credit-pack'],
        systems: ['agent-grep', 'agent-knode-full', 'knode-ask'],
        suites: ['usage'],
        model: { connection: 'api', label: 'mixed', buildEffort: 'low', answerEffort: 'medium', systemModels },
        judge: { connection: 'claude-cli', label: 'claude' },
        embedding: 'local (384)',
        fraction: 1,
        seed: 0,
        limit: null,
        versions: {},
      },
      packs: ['credit-pack'],
      systems: ['agent-grep', 'agent-knode-full', 'knode-ask'],
      usage,
      retrieval: {},
      emergence: {},
      generation: {},
      perQuery,
      tools: {},
      builds,
      breakEven: {},
      lists: {},
      efficiency: {},
      roi,
      updates: {},
      pooled: [],
      byType: {},
      judgeUsage: { calls: 0, weightedTokens: 0, costUsd: 0 },
    };

    const md = renderReport(fakeReport);
    expect(md).toContain('### Cross-tier ROI & USD break-even');
    expect(md).toContain('claude-haiku-4-5');
    expect(md).toContain('1/15.0×');
    expect(md).toContain('+$0.5600');
    expect(md).toContain('$16.800');
  });
});
