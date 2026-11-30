import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { loadPack, validatePack } from '../src/eval/pack.js';
import { buildHardKbPack } from '../src/eval/packs/hard-kb.js';
import '../src/eval/packs/recipes.js';
import { recipe } from '../src/eval/packs/index.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'knode-hard-kb-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('hard-kb benchmark pack recipe', () => {
  it('builds cleanly with 0 validation errors and covers all 7 KB-advantage families', async () => {
    const dir = path.join(tmp, 'hard-kb');
    const issues = await buildHardKbPack(dir);
    expect(issues.errors).toEqual([]);
    expect(issues.warnings).toEqual([]);

    const pack = loadPack(dir);
    expect(pack.docs.length).toBeGreaterThanOrEqual(120);
    expect(pack.tasks.length).toBe(35);

    const byFamily = new Map<string, number>();
    for (const task of pack.tasks) {
      const fam = String(task.meta?.family ?? 'unknown');
      byFamily.set(fam, (byFamily.get(fam) ?? 0) + 1);
    }
    expect(Object.fromEntries(byFamily)).toEqual({
      'alias-cross-lingual': 5,
      'lexical-blind-paraphrase': 5,
      'multi-hop-bridge': 5,
      'temporal-supersession': 5,
      'cross-doc-contradiction': 5,
      'corpus-aggregation': 5,
      'absence-lookalike': 5,
    });

    expect(recipe('hard-kb').needsAuthor).toBe(false);
    expect(validatePack(pack).errors).toEqual([]);

    const nvdaMemo = fs.readFileSync(path.join(dir, 'corpus/procurement/2025-q3-gpu-allocation.md'), 'utf8');
    expect(nvdaMemo).not.toContain('辉达');
    expect(nvdaMemo).not.toContain('英伟达');
    expect(nvdaMemo).toContain('NVDA');
  });
});
