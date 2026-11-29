/**
 * HippoRAG 2-style Personalized PageRank (PPR) over an induced heterogeneous
 * graph of entities, typed relations, and document chunks.
 *
 * Nodes are prefixed (`e:<entityId>`, `c:<chunkId>`). Seed probability mass is
 * placed on query-matched entities and top direct chunks, then propagated via
 * power iteration with teleportation back to the personalization vector.
 * Entity-to-chunk edges are weighted by inverse entity frequency (IDF) so
 * ubiquitous hub entities do not drown out specific multi-hop bridges.
 */

export interface PprGraphInput {
  /** Personalization seed weights for entities (`entityId -> weight`). */
  entitySeeds: ReadonlyMap<string, number>;
  /** Personalization seed weights for chunks (`chunkId -> weight`). */
  chunkSeeds: ReadonlyMap<string, number>;
  /** Bipartite mention edges connecting an entity and a chunk. */
  mentionEdges: readonly { entityId: string; chunkId: string; weight?: number }[];
  /** Typed relation edges connecting two entities. */
  relationEdges?: readonly { sourceId: string; targetId: string; weight?: number }[];
  /** Damping factor (default 0.5, matching HippoRAG 2). */
  damping?: number;
  /** Maximum power-iteration steps (default 15). */
  iterations?: number;
  /** Early-stop L1 convergence tolerance (default 1e-5). */
  tolerance?: number;
}

interface WeightedNeighbor {
  to: string;
  weight: number;
}

/**
 * Run Personalized PageRank and return chunk activation scores (`chunkId -> score`).
 */
export function personalizedPageRank(input: PprGraphInput): Map<string, number> {
  const damping = Math.min(0.95, Math.max(0.05, input.damping ?? 0.5));
  const iterations = Math.max(1, Math.min(50, Math.floor(input.iterations ?? 15)));
  const tolerance = input.tolerance ?? 1e-5;

  const adj = new Map<string, WeightedNeighbor[]>();
  const addEdge = (from: string, to: string, weight: number) => {
    if (!(weight > 0) || from === to) return;
    let list = adj.get(from);
    if (!list) {
      list = [];
      adj.set(from, list);
    }
    list.push({ to, weight });
  };

  for (const edge of input.mentionEdges) {
    const w = edge.weight ?? 1;
    const eNode = `e:${edge.entityId}`;
    const cNode = `c:${edge.chunkId}`;
    addEdge(eNode, cNode, w);
    addEdge(cNode, eNode, w);
  }
  for (const rel of input.relationEdges ?? []) {
    const w = Math.max(0.1, rel.weight ?? 1);
    const srcNode = `e:${rel.sourceId}`;
    const tgtNode = `e:${rel.targetId}`;
    addEdge(srcNode, tgtNode, w);
    addEdge(tgtNode, srcNode, w);
  }

  // Build normalized personalization vector over all seeded nodes
  const personal = new Map<string, number>();
  let seedTotal = 0;
  for (const [id, weight] of input.entitySeeds) {
    if (!(weight > 0)) continue;
    const key = `e:${id}`;
    personal.set(key, (personal.get(key) ?? 0) + weight);
    seedTotal += weight;
  }
  for (const [id, weight] of input.chunkSeeds) {
    if (!(weight > 0)) continue;
    const key = `c:${id}`;
    personal.set(key, (personal.get(key) ?? 0) + weight);
    seedTotal += weight;
  }
  if (seedTotal <= 0 || adj.size === 0) return new Map();

  for (const [node, val] of personal) personal.set(node, val / seedTotal);

  // Precompute out-weight sums for transition normalization
  const outSum = new Map<string, number>();
  for (const [node, neighbors] of adj) {
    let sum = 0;
    for (const neighbor of neighbors) sum += neighbor.weight;
    if (sum > 0) outSum.set(node, sum);
  }

  let rank = new Map<string, number>(personal);
  for (let iter = 0; iter < iterations; iter++) {
    const next = new Map<string, number>();
    let danglingMass = 0;

    for (const [node, score] of rank) {
      const totalOut = outSum.get(node);
      const neighbors = adj.get(node);
      if (!totalOut || !neighbors || neighbors.length === 0) {
        danglingMass += score;
        continue;
      }
      const scaled = (damping * score) / totalOut;
      for (const neighbor of neighbors) {
        next.set(neighbor.to, (next.get(neighbor.to) ?? 0) + scaled * neighbor.weight);
      }
    }

    const teleport = 1 - damping + damping * danglingMass;
    for (const [node, pWeight] of personal) {
      next.set(node, (next.get(node) ?? 0) + teleport * pWeight);
    }

    let diff = 0;
    const allNodes = new Set([...rank.keys(), ...next.keys()]);
    for (const node of allNodes) {
      diff += Math.abs((next.get(node) ?? 0) - (rank.get(node) ?? 0));
    }
    rank = next;
    if (diff < tolerance) break;
  }

  const chunkScores = new Map<string, number>();
  for (const [node, score] of rank) {
    if (node.startsWith('c:') && score > 0) {
      chunkScores.set(node.slice(2), score);
    }
  }
  return chunkScores;
}
