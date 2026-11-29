import { describe, expect, it } from 'vitest';
import { personalizedPageRank } from '../src/search/ppr.js';
import { adaptiveFusionWeights, FUSION_WEIGHTS } from '../src/search/search.js';

describe('HippoRAG 2-style Personalized PageRank and adaptive fusion', () => {
  it('propagates activation across multi-hop entity relations and down-weights hub entities', () => {
    const scores = personalizedPageRank({
      entitySeeds: new Map([['e-query', 2.0]]),
      chunkSeeds: new Map([['c-seed', 1.0]]),
      mentionEdges: [
        { entityId: 'e-query', chunkId: 'c-seed', weight: 2.0 },
        { entityId: 'e-bridge', chunkId: 'c-target', weight: 3.0 },
        // Generic hub connected to many distractor chunks
        { entityId: 'e-hub', chunkId: 'c-seed', weight: 0.4 },
        { entityId: 'e-hub', chunkId: 'c-noise-1', weight: 0.4 },
        { entityId: 'e-hub', chunkId: 'c-noise-2', weight: 0.4 },
        { entityId: 'e-hub', chunkId: 'c-noise-3', weight: 0.4 },
        { entityId: 'e-hub', chunkId: 'c-noise-4', weight: 0.4 },
      ],
      relationEdges: [
        { sourceId: 'e-query', targetId: 'e-bridge', weight: 2.5 },
      ],
    });

    const targetScore = scores.get('c-target') ?? 0;
    const noiseScore = scores.get('c-noise-1') ?? 0;
    expect(targetScore).toBeGreaterThan(0);
    expect(targetScore).toBeGreaterThan(noiseScore);
  });

  it('adapts hybrid fusion weights for exact identifiers vs relational queries', () => {
    const codeQuery = adaptiveFusionWeights('INC-2048 事故根因是什么');
    expect(codeQuery.keyword).toBeGreaterThan(FUSION_WEIGHTS.keyword);

    const relQuery = adaptiveFusionWeights('平台组和支付组的关系与历史演进变化');
    expect(relQuery.graph).toBeGreaterThan(FUSION_WEIGHTS.graph);

    const plainQuery = adaptiveFusionWeights('how does caching work');
    expect(plainQuery).toEqual(FUSION_WEIGHTS);
  });
});
