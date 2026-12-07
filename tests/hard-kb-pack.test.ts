import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { listFiles, loadPack, LoadedPack, validatePack } from '../src/eval/pack.js';
import { buildHardKbPack, SUBSIDIARIES } from '../src/eval/packs/hard-kb.js';
import '../src/eval/packs/recipes.js';
import { recipe } from '../src/eval/packs/index.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'knode-hard-kb-'));
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

/** A word of a question that is in a document answering it must also be in at least this many documents that do not. */
const MIN_OTHER_DOCS = 5;

/** What `rg` could be given from a question: every stretch of two or more Han characters, and every Latin or numeric token. */
function terms(question: string): string[] {
  const out = new Set<string>();
  for (const run of question.match(/[㐀-鿿]+/g) ?? []) {
    for (let i = 0; i < run.length; i++) for (let j = i + 2; j <= run.length; j++) out.add(run.slice(i, j));
  }
  for (const token of question.match(/[A-Za-z0-9][A-Za-z0-9.:+-]*[A-Za-z0-9]/g) ?? []) out.add(token);
  return [...out];
}

/** The section of a bulletin (from one `## ` heading to the next) that holds a quote. */
function sectionOf(text: string, quote: string): string {
  const section = text.split(/^## /m).find((s) => s.includes(quote));
  if (!section) throw new Error(`no section holds "${quote}"`);
  return section;
}

describe('hard-kb benchmark pack recipe', () => {
  const dir = path.join(tmp, 'hard-kb');
  let pack: LoadedPack;
  let texts: Map<string, string>;
  const docCount = new Map<string, number>();
  const docsWith = (term: string): number => {
    let n = docCount.get(term);
    if (n === undefined) {
      n = [...texts.values()].filter((t) => t.includes(term)).length;
      docCount.set(term, n);
    }
    return n;
  };

  beforeAll(async () => {
    const issues = await buildHardKbPack(dir);
    expect(issues.errors).toEqual([]);
    expect(issues.warnings).toEqual([]);
    pack = loadPack(dir);
    texts = new Map(pack.docs.map((d) => [d.path, fs.readFileSync(path.join(dir, 'corpus', d.path), 'utf8')]));
  });

  it('builds cleanly and covers all 7 families with 5 tasks each', () => {
    expect(pack.docs.length).toBe(142);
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
  });

  it('gives a document nothing to be found by but its text: opaque paths, issue-number titles', () => {
    for (const d of pack.docs) {
      expect(d.path).toMatch(/^archive\/s[1-4]\/doc-\d{3}\.md$/);
      expect(d.title).toMatch(/^集团综合简报 \d{4}年第\d{3}期$/);
    }
    expect(new Set(pack.docs.map((d) => d.title)).size).toBe(pack.docs.length);
    // a family's documents are not neighbours: the 24 subsidiary tables lie in all four shards
    const shards = new Set(pack.tasks.find((t) => t.id === 'agg-high-margin-count')!.evidence.map((e) => e.doc.split('/')[1]));
    expect(shards.size).toBe(4);
  });

  it('is too large to dump: every bulletin is over 10 KB, the corpus over 1.5 MB', () => {
    const sizes = [...texts.values()].map((t) => Buffer.byteLength(t));
    expect(Math.min(...sizes)).toBeGreaterThan(10_000);
    expect(sizes.reduce((a, b) => a + b, 0)).toBeGreaterThan(1_500_000);
  });

  it('is the same corpus and the same tasks on every build', async () => {
    const digest = (root: string) => {
      const h = crypto.createHash('sha256');
      for (const f of [...listFiles(path.join(root, 'corpus')).map((f) => `corpus/${f}`), 'tasks/usage.jsonl', 'gold/links.jsonl']) h.update(f).update(fs.readFileSync(path.join(root, f)));
      return h.digest('hex');
    };
    const again = path.join(tmp, 'hard-kb-again');
    await buildHardKbPack(again);
    expect(digest(again)).toBe(digest(dir));
  });

  it('leaves no word of a question that finds its answer alone', () => {
    const anchors: string[] = [];
    for (const t of pack.tasks) {
      // a stale task's old document is meant to be found; the one that answers it is the last
      const answering = t.type === 'stale' ? t.evidence.slice(-1) : t.evidence;
      for (const term of terms(t.question)) {
        const inAnswer = new Set(answering.filter((e) => texts.get(e.doc)!.includes(term)).map((e) => e.doc)).size;
        const elsewhere = docsWith(term) - inAnswer;
        if (inAnswer && elsewhere < MIN_OTHER_DOCS) anchors.push(`${t.id}: "${term}" is in ${inAnswer} answering documents and ${elsewhere} others`);
      }
    }
    expect(anchors).toEqual([]);
  });

  it('never writes the name an alias question asks by in the section that answers it', () => {
    const alias = pack.tasks.filter((t) => t.meta?.family === 'alias-cross-lingual');
    expect(alias.length).toBe(5);
    for (const t of alias) {
      const asked = String(t.meta!.asked);
      expect(t.question).toContain(asked);
      const { doc, quote } = t.evidence[0];
      expect(sectionOf(texts.get(doc)!, quote!)).not.toContain(asked);
      // the corpus does say who it is, in many places
      expect(docsWith(asked)).toBeGreaterThan(MIN_OTHER_DOCS);
    }
  });

  it('keeps what an unanswerable question asks about out of the corpus', () => {
    for (const term of ['CloudBridge Gov', '政务专享版', '西北区']) expect(docsWith(term)).toBe(0);
    const pump = [...texts.values()].filter((t) => /亦庄[^\n]*(冷却泵|循环泵)[^\n]*告警/.test(t));
    expect(pump).toEqual([]);
  });

  it('states each superseding value once, under the Chinese name, and the old ones under the English name', () => {
    for (const t of pack.tasks.filter((x) => x.type === 'stale')) {
      const [old, current] = t.evidence;
      expect(texts.get(old.doc)!).toContain(old.quote!);
      const section = sectionOf(texts.get(current.doc)!, current.quote!);
      expect(section).not.toMatch(/CoreGateway|PayBus/);
      expect([...texts.values()].filter((x) => x.includes(current.quote!)).length).toBe(1);
    }
  });

  it('holds the aggregation gold in the 2025 Q3 column of 24 tables, and a different answer in the column beside it', () => {
    const rows = SUBSIDIARIES.map((sub) => {
      const text = [...texts.values()].find((t) => t.includes(`编码 ${sub.code}，`))!;
      const cells = (label: string) => text.split('\n').find((l) => l.startsWith(`| ${label} |`))!.split('|').map((c) => parseFloat(c));
      const header = text.split('\n').find((l) => l.startsWith('| 指标 |') && text.indexOf(l) > text.indexOf(`编码 ${sub.code}，`) - 400)!;
      expect(header).toBe('| 指标 | 2024年Q4 | 2025年Q2 | 2025年Q3 | 单位 |');
      return { margin: cells('毛利率'), rd: cells('研发投入') };
    });
    const count = (col: number) => rows.filter((r) => r.margin[col] < 25 && r.rd[col] > 10).length;
    const gold = Number(pack.tasks.find((t) => t.id === 'agg-low-margin-high-rd-count')!.answer);
    expect(count(4)).toBe(gold);
    expect(count(3)).not.toBe(gold);
    expect(rows.filter((r) => r.margin[4] >= 30).length).toBe(Number(pack.tasks.find((t) => t.id === 'agg-high-margin-count')!.answer));
  });
});
