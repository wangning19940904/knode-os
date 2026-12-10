import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { LlmClient } from '../llm/client.js';
import type { CallUsage } from '../llm/usage.js';
import { Meter } from './meter.js';
import { extractFinalAnswer, normalizeAnswer } from './metrics/text.js';
import { captureEither } from './placement.js';
import { QuotaGuard } from './quota.js';

/**
 * The judge (docs/design/23 §6): a model of another family than the one
 * every system answers with (Claude judging Codex), asked in batches of a few
 * items per call so a pilot fits a plan's quota. Items are anonymous — the
 * caller strips what identifies a system and mixes systems within a batch —
 * and every verdict is cached by what was asked, so a rerun never asks twice.
 *
 * Its calls run at most `width()` at once, across everything asked of it at
 * the same time (the three scorers of a pass run together): an evaluation run
 * gives the slots online that take the judge's calls (docs/design/32 §11), so
 * ten judge workers are ten calls wide; a judge with no width keeps two.
 */

export const JUDGE_SYSTEM = '__judge__';

export interface JudgeOptions {
  client: LlmClient;
  meter: Meter;
  quota?: QuotaGuard;
  cacheFile?: string;
  batchSize?: number;
  /**
   * Lists a call matches at once (`matchList`, `matchItems`; default 1). One list a call makes a list's verdict
   * depend on that list alone, at the price of a call per list where `batchSize` lists shared one: raise it when
   * the judge's calls are what a run is short of.
   */
  listBatchSize?: number;
  /** A fixed width: at most this many calls at once (default 2). */
  concurrency?: number;
  /** The width as it is now, read again as calls end and while some wait: the slots online that take the judge's calls. Wins over `concurrency`. */
  width?: () => number;
  /** How often the width is read again while calls wait (default 1 s). */
  widthCheckMs?: number;
  /**
   * Told the model that answered each call, as its reply names it (null: it names none), before the reply is
   * used or cached: throwing refuses the reply, and the batch fails with that error (src/eval/judge-identity.ts).
   */
  served?: (model: string | null) => void;
  /**
   * When true, items that disagree across systems on the same (question, reference) or land on the
   * borderline score 1 get two extra independent judge passes (shuffled batches, distinct cache keys)
   * and take the 3-judge median score.
   */
  panelOnDisagree?: boolean;
  /**
   * When true, canonically identical answers for the same question/reference (or identical predicted/gold
   * lists in `matchList`) share a single judge verdict so different systems cannot receive conflicting scores
   * for the exact same normalized answer. Defaults to `Boolean(panelOnDisagree)`.
   */
  dedupCanonical?: boolean;
}

/**
 * At most `width()` calls at once, across everything that goes through it.
 * The width is read again whenever a call ends, and on a timer while calls
 * wait: slots come online and go while a pass is under way.
 */
export class Gate {
  private active = 0;
  private readonly waiting: (() => void)[] = [];
  private timer: NodeJS.Timeout | null = null;

  constructor(private readonly width: () => number, private readonly checkMs = 1_000) {}

  async run<T>(fn: () => Promise<T>): Promise<T> {
    await new Promise<void>((enter) => {
      this.waiting.push(enter);
      this.pump();
    });
    try {
      return await fn();
    } finally {
      this.active--;
      this.pump();
    }
  }

  private pump(): void {
    const width = Math.max(1, Math.trunc(Number(this.width()) || 0));
    while (this.waiting.length && this.active < width) {
      this.active++;
      this.waiting.shift()!();
    }
    if (this.waiting.length && !this.timer) {
      this.timer = setInterval(() => this.pump(), Math.max(10, this.checkMs));
      this.timer.unref?.();
    } else if (!this.waiting.length && this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
  }
}

type Verdicts<T> = Map<string, T>;

/**
 * The judge audit (docs/design/33 §5): a seeded share of the verdicts of a
 * pass is asked again, in a call of its own with the items in another order,
 * and every second verdict is set beside the first. The first is the one
 * scored; the audit measures how far a verdict can be trusted.
 */
export interface JudgeAudit {
  /** Share of a pass's verdicts asked again (0 turns the audit off). */
  share: number;
  /** The run's seed: which verdicts are asked again, and in what order. */
  seed: string | number;
  /** At least this many of a pass's verdicts (default 20), or all of them when there are fewer. */
  min?: number;
  /** Every audited verdict, agreeing or not. */
  record: (r: JudgeAuditRecord) => void;
}

export interface JudgeAuditRecord {
  key: string;
  /** grade, list, match, coverage, support, link, same, contradict. */
  kind: string;
  /** The item's id (score/keys.ts judgeItemKey for an answer's grade, list or match). */
  id: string;
  /** What the judge was shown, as it was shown, long texts cut. */
  item: unknown;
  first: unknown;
  second: unknown;
  agree: boolean;
  at: string;
}

export const AUDIT_DEFAULT_SHARE = 0.05;
export const AUDIT_MIN_ITEMS = 20;

/** A stable fraction in [0, 1) from what is hashed. */
function fraction(...parts: unknown[]): number {
  return crypto.createHash('sha256').update(JSON.stringify(parts)).digest().readUInt32BE(0) / 2 ** 32;
}

/**
 * The items of a pass that are judged a second time: each whose seeded hash
 * falls under `share` — so an item is picked whatever else the pass holds —
 * then, while fewer than `min` are, the next lowest hashes.
 */
export function auditSample<I>(items: I[], share: number, min: number, seed: string | number, keyOf: (item: I) => string): I[] {
  if (!(share > 0) || !items.length) return [];
  const ranked = items.map((item) => ({ item, h: fraction('audit', seed, keyOf(item)) })).sort((a, b) => a.h - b.h);
  const under = ranked.filter((r) => r.h < share).length;
  return ranked.slice(0, Math.min(items.length, Math.max(under, min))).map((r) => r.item);
}

/**
 * A list verdict's pairs as the one-to-one matching scoring makes of them (score/lists.ts canonicalPairs, kept
 * here so the judge does not import the scorer): in range, by predicted then gold index, each entry once.
 */
export function canonicalListPairs(raw: unknown, predicted: number, gold: number): [number, number][] {
  const list = (Array.isArray(raw) ? raw : []).filter((p): p is [number, number] => Array.isArray(p) && Number.isInteger(p[0]) && Number.isInteger(p[1]) && p[0] >= 0 && p[0] < predicted && p[1] >= 0 && p[1] < gold);
  const usedP = new Set<number>();
  const usedG = new Set<number>();
  const out: [number, number][] = [];
  for (const [p, g] of [...list].sort((x, y) => x[0] - y[0] || x[1] - y[1])) {
    if (usedP.has(p) || usedG.has(g)) continue;
    usedP.add(p);
    usedG.add(g);
    out.push([p, g]);
  }
  return out;
}

/**
 * Combine three independent list-matching verdicts by 2-of-3 pair majority.
 * Across three valid 1-to-1 matchings, pairs receiving >=2 votes are guaranteed to remain 1-to-1.
 */
export function consensusListPairs(
  passVerdicts: readonly [unknown, unknown, unknown],
  predictedCount: number,
  goldCount: number,
): [number, number][] {
  const pairVotes = new Map<string, { pair: [number, number]; votes: number }>();
  for (const rawPairs of passVerdicts) {
    for (const pair of canonicalListPairs(rawPairs, predictedCount, goldCount)) {
      const key = `${pair[0]}:${pair[1]}`;
      const existing = pairVotes.get(key);
      if (existing) existing.votes += 1;
      else pairVotes.set(key, { pair, votes: 1 });
    }
  }
  const majority = [...pairVotes.values()]
    .filter((entry) => entry.votes >= 2)
    .map((entry) => entry.pair);
  return canonicalListPairs(majority, predictedCount, goldCount);
}

const EXPLICIT_FINAL_ANSWER_RE = /(?:^|\n)\s*(?:\*\*)?(?:final answer|最终答案)(?:\*\*)?\s*[:：]\s*([\s\S]*?)(?=\n\s*\n|$)/gi;

function explicitFinalAnswer(text: string): string | null {
  const matches = [...text.matchAll(EXPLICIT_FINAL_ANSWER_RE)];
  const last = matches.at(-1)?.[1]?.trim();
  return last && last.length > 0 ? last : null;
}

export function canonicalGradeKey(item: GradeItem): string {
  const taskPart = `${item.question}\u0000${item.reference ?? ''}\u0000${item.expectAbstain ? 1 : 0}\u0000${(item.keypoints ?? []).join('\u0001')}`;
  const hasKeypoints = Boolean(item.keypoints?.length);
  const shortRef = !item.expectAbstain && !hasKeypoints && Boolean(item.reference) && item.reference!.trim().length <= 120;
  const finalLine = shortRef ? explicitFinalAnswer(item.answer) : null;
  if (finalLine) {
    const normFinal = normalizeAnswer(finalLine);
    if (normFinal.length > 0 && normFinal.length <= 80 && !ABSTAIN_HINT.test(finalLine)) {
      return `${taskPart}\u0000final:${normFinal}`;
    }
  }
  return `${taskPart}\u0000full:${normalizeAnswer(item.answer.slice(0, 6000))}`;
}

function canonicalListKey(item: { predicted: string[]; gold: string[] }): string {
  return JSON.stringify([
    item.predicted.map((entry) => normalizeAnswer(entry.slice(0, 400))),
    item.gold.map((entry) => normalizeAnswer(entry.slice(0, 400))),
  ]);
}

function permutedIndices(length: number, tag: string, id: string): number[] {
  if (length <= 1) return length === 1 ? [0] : [];
  const order = Array.from({ length }, (_, idx) => idx).sort(
    (left, right) => fraction(tag, id, left) - fraction(tag, id, right) || left - right,
  );
  const unchanged = order.every((origIdx, pos) => origIdx === pos);
  if (!unchanged) return order;
  return length === 2 ? [1, 0] : [...order.slice(1), order[0]];
}

/** Items audited at most for a verdict's second part (`audited`'s `also`). */
const AUDIT_ALSO_MAX = 40;

/** A long text in an audit record, cut. */
const cut = (v: unknown): unknown => (typeof v === 'string' ? (v.length > 800 ? `${v.slice(0, 800)}…` : v) : Array.isArray(v) ? v.slice(0, 20).map(cut) : v && typeof v === 'object' ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, cut(x)])) : v);

/**
 * A reply that did not parse (cut off at its token budget, prose around it):
 * asked again in halves. A stuck or cancelled piece is no reply at all,
 * whatever its message says, and any other error is the call's failure.
 */
function unparsable(err: unknown): boolean {
  if ((err as { final?: boolean } | null)?.final) return false;
  return err instanceof SyntaxError || /json/i.test(err instanceof Error ? err.message : String(err));
}

export class Judge {
  private readonly cache = new Map<string, unknown>();
  private readonly batchSize: number;
  private readonly listBatchSize: number;
  private readonly dedupCanonical: boolean;
  /** One gate for every call of this judge, whichever `batch()` asked for it. */
  private readonly gate: Gate;

  constructor(private readonly opts: JudgeOptions) {
    this.batchSize = opts.batchSize ?? 8;
    this.listBatchSize = Math.max(1, Math.trunc(opts.listBatchSize ?? 1));
    this.dedupCanonical = Boolean(opts.dedupCanonical ?? opts.panelOnDisagree);
    this.gate = new Gate(opts.width ?? (() => opts.concurrency ?? 2), opts.widthCheckMs);
    if (opts.cacheFile && fs.existsSync(opts.cacheFile)) {
      for (const line of fs.readFileSync(opts.cacheFile, 'utf8').split('\n')) {
        if (!line.trim()) continue;
        try {
          const r = JSON.parse(line) as { k: string; v: unknown };
          this.cache.set(r.k, r.v);
        } catch {
          /* torn line */
        }
      }
    }
    if (opts.cacheFile) fs.mkdirSync(path.dirname(opts.cacheFile), { recursive: true });
  }

  get label(): string {
    return this.opts.client.label;
  }

  private auditing: JudgeAudit | null = null;

  /** Turn the audit on (a share above 0) or off for every pass after this. */
  audit(audit: JudgeAudit | null): this {
    this.auditing = audit && audit.share > 0 ? audit : null;
    return this;
  }

  /**
   * `batch`, then the audit: a sample of the items it gave a verdict is asked
   * again under the kind `<kind>:audit` — its own cache key and meter stage,
   * so the second verdict is never the first one replayed — in a seeded order
   * of its own and under ids of its own, so no request repeats the first.
   */
  private async audited<I extends { id: string }, V>(
    kind: string, system: string, items: I[], render: (item: I) => unknown, verdicts: Verdicts<V>, view: (v: V, item: I) => unknown, size = this.batchSize,
    also?: { kind: string; applies: (item: I) => boolean; view: (v: V, item: I) => unknown; max?: number },
  ): Promise<Verdicts<V>> {
    const a = this.auditing;
    if (!a) return verdicts;
    const judged = items.filter((i) => verdicts.has(i.id));
    const content = (i: I) => JSON.stringify([kind, system, render(i)]);
    const regular = auditSample(judged, a.share, a.min ?? AUDIT_MIN_ITEMS, a.seed, content);
    // a second part of the verdict that only some items have (a grade's key points): every such item is asked
    // again, up to `max`, and its agreement recorded under a kind of its own — the regular sample would hold a
    // handful of them, and the first kind's agreement stays that of the regular sample
    const extra = also ? auditSample(judged.filter(also.applies), 1, 0, a.seed, content).slice(0, also.max ?? AUDIT_ALSO_MAX) : [];
    const inRegular = new Set(regular.map((i) => i.id));
    const sample = [...regular, ...extra.filter((i) => !inRegular.has(i.id))];
    if (!sample.length) return verdicts;
    const order = [...sample].sort((x, y) => fraction('audit-order', a.seed, content(x)) - fraction('audit-order', a.seed, content(y)));
    const again = await this.batch<I, V>(`${kind}:audit`, system, order.map((i) => ({ ...i, id: `${i.id}~audit` })), render, size);
    const at = new Date().toISOString();
    for (const item of sample) {
      const second = again.get(`${item.id}~audit`);
      if (second === undefined) continue;
      const first = verdicts.get(item.id)!;
      if (inRegular.has(item.id)) {
        a.record({
          key: crypto.createHash('sha1').update(JSON.stringify(['judge-audit', content(item)])).digest('hex').slice(0, 20),
          kind, id: item.id, item: cut(render(item)), first, second, agree: JSON.stringify(view(first, item)) === JSON.stringify(view(second, item)), at,
        });
      }
      if (also?.applies(item)) {
        a.record({
          key: crypto.createHash('sha1').update(JSON.stringify(['judge-audit', also.kind, content(item)])).digest('hex').slice(0, 20),
          kind: also.kind, id: item.id, item: cut(render(item)), first, second, agree: JSON.stringify(also.view(first, item)) === JSON.stringify(also.view(second, item)), at,
        });
      }
    }
    return verdicts;
  }

  private remember(k: string, v: unknown): void {
    this.cache.set(k, v);
    if (this.opts.cacheFile) fs.appendFileSync(this.opts.cacheFile, JSON.stringify({ k, v }) + '\n');
  }

  /**
   * Ask `system` about `items` a batch at a time; `render` gives each item's
   * block, the model answers {"verdicts":[{"id":…, …}]}. Items already judged
   * come from the cache; an item the model left out comes back undefined.
   */
  async batch<I extends { id: string }, V>(kind: string, system: string, items: I[], render: (item: I) => unknown, size = this.batchSize): Promise<Verdicts<V>> {
    const out: Verdicts<V> = new Map();
    const keyOf = (item: I) => crypto.createHash('sha256').update(JSON.stringify([kind, system, render(item)])).digest('hex');
    const todo: I[] = [];
    for (const item of items) {
      const hit = this.cache.get(keyOf(item));
      if (hit !== undefined) out.set(item.id, hit as V);
      else todo.push(item);
    }
    const batches: I[][] = [];
    for (let i = 0; i < todo.length; i += size) batches.push(todo.slice(i, i + size));
    // a reply that does not parse (cut off at its token budget, prose around it) is asked again in halves, down to
    // one item, which is tried twice and then left unjudged: one bad reply must not stop a pack
    // the first call of this batch that failed: no call of it starts after that, and it is what the batch throws
    let failed = false;
    const ask = async (group: I[], tries = 1): Promise<void> => {
      const user = JSON.stringify({ items: group.map((item) => ({ id: item.id, ...(render(item) as object) })) }, null, 1);
      let usage: CallUsage | null = null;
      let t0 = Date.now();
      const call = () => this.opts.client.completeJson<{ verdicts?: (V & { id?: string })[] }>(
        [{ role: 'system', content: system }, { role: 'user', content: user }],
        { maxTokens: 900 * group.length + 600, onUsage: (u) => (usage = u) },
      );
      let reply: { verdicts?: (V & { id?: string })[] };
      // a plan's limit can last hours: wait it out (6 h at the guard's 5-minute poll) rather than lose the batch;
      // who answered (a remote worker, src/eval/remote.ts) is noted on the way and kept with the meter event.
      // The gate is held for the call alone, never across the halves a bad reply is asked again in
      const r = await this.gate.run(async () => {
        if (failed) return null;
        t0 = Date.now();
        const got = await captureEither(() => (this.opts.quota ? this.opts.quota.retryRefused(call, 72) : call()));
        // said before the gate lets the next call in: one that waited behind a failure never starts
        if (got.error !== undefined && !unparsable(got.error)) failed = true;
        return got;
      });
      if (!r) return;
      const placed = r.placements.at(-1);
      const where = { ...(placed?.worker ? { worker: placed.worker } : {}), ...(placed?.pool ? { pool: placed.pool } : {}), backend: placed?.backend ?? this.opts.client.label };
      try {
        if ('error' in r && r.error !== undefined) throw r.error;
        reply = r.value!;
        const served = (usage as CallUsage | null)?.model ?? null;
        // the model that answered, checked before its verdicts are used or cached; a refusal is final, never asked again in halves
        if (this.opts.served) {
          try {
            this.opts.served(served);
          } catch (err) {
            failed = true;
            throw Object.assign(err instanceof Error ? err : new Error(String(err)), { final: true });
          }
        }
        this.opts.meter.record({ system: JUDGE_SYSTEM, stage: kind, model: this.opts.client.model || this.opts.client.label, ms: Date.now() - t0, ok: true, replayed: false, usage, ...where, ...(served ? { served } : {}) });
      } catch (err) {
        this.opts.meter.record({ system: JUDGE_SYSTEM, stage: kind, model: this.opts.client.model || this.opts.client.label, ms: Date.now() - t0, ok: false, replayed: false, usage, ...where });
        if (!unparsable(err)) throw err;
        if (group.length > 1) {
          const half = Math.ceil(group.length / 2);
          await ask(group.slice(0, half));
          await ask(group.slice(half));
        } else if (tries < 2) {
          await ask(group, tries + 1);
        }
        return;
      }
      const byId = new Map((reply.verdicts ?? []).filter((v) => v && typeof v.id === 'string').map((v) => [v.id as string, v]));
      for (const item of group) {
        const v = byId.get(item.id);
        if (v === undefined) continue;
        this.remember(keyOf(item), v);
        out.set(item.id, v as V);
      }
    };
    // every batch is asked for at once; the gate lets as many calls through as the judge is wide
    await Promise.all(batches.map((group) => ask(group)));
    return out;
  }

  /* --------------------------------- grading -------------------------------- */

  private decoys: { items: GradeItem[]; record: (item: GradeItem, verdict: GradeVerdict) => void } | null = null;

  /**
   * Answers known to be wrong (src/eval/decoys.ts) to mix into the next grading pass that has answers of its
   * own: each at a seeded place among them, so they share its batches; their verdicts go to `record` and are
   * left out of what the pass returns.
   */
  mixDecoys(items: GradeItem[], record: (item: GradeItem, verdict: GradeVerdict) => void): this {
    this.decoys = items.length ? { items, record } : null;
    return this;
  }

  async gradeAnswers(items: GradeItem[]): Promise<Verdicts<GradeVerdict>> {
    const mix = items.length ? this.decoys : null;
    if (mix) this.decoys = null;
    const canonicalGroups = new Map<string, { rep: GradeItem; members: GradeItem[] }>();
    let activeItems: GradeItem[];
    if (this.dedupCanonical && items.length > 1) {
      for (const item of items) {
        const key = canonicalGradeKey(item);
        const group = canonicalGroups.get(key);
        if (group) {
          group.members.push(item);
          if (
            item.answer.length < group.rep.answer.length ||
            (item.answer.length === group.rep.answer.length && item.id.localeCompare(group.rep.id) < 0)
          ) {
            group.rep = item;
          }
        } else {
          canonicalGroups.set(key, { rep: item, members: [item] });
        }
      }
      activeItems = [...canonicalGroups.values()].map((group) => group.rep);
    } else {
      activeItems = items;
    }
    const asked = mix ? mixIn(activeItems, mix.items) : activeItems;
    const render = (i: GradeItem) => ({
      question: i.question,
      ...(i.expectAbstain ? { expectAbstain: true } : { reference: i.reference }),
      ...(i.keypoints?.length ? { keypoints: i.keypoints.map((k, n) => `${n}: ${k}`) } : {}),
      answer: i.answer.slice(0, 6000),
    });
    const clamp = (raw: Verdicts<GradeVerdict>) => {
      for (const [id, v] of raw) raw.set(id, { ...v, score: clampScore(v.score), keypoints: Array.isArray(v.keypoints) ? v.keypoints.map(Number).filter(Number.isInteger) : [] });
      return raw;
    };
    const raw = clamp(await this.batch<GradeItem, GradeVerdict>('grade', GRADE_SYSTEM, asked, render));
    for (const d of mix?.items ?? []) {
      const v = raw.get(d.id);
      raw.delete(d.id);
      if (v !== undefined) mix!.record(d, v);
    }
    // Deterministic numeric/unit equivalence rescue: prevents judge noise on exact unit conversions or minor rounding (e.g., 5,297.97 m vs 17,382 ft).
    for (const item of activeItems) {
      const cur = raw.get(item.id);
      if (!cur || cur.score === 2 || cur.abstained) continue;
      const det = deterministicNumericGrade(item);
      if (det) raw.set(item.id, det);
    }
    // 3-judge median panel on disagreed or borderline (score === 1) items to suppress batch-order variance.
    if (this.opts.panelOnDisagree && activeItems.length > 0) {
      const groupScores = new Map<string, Set<number>>();
      const groupKey = (item: GradeItem) =>
        `${item.question}\u0000${item.reference ?? ''}\u0000${item.expectAbstain ? 1 : 0}`;
      for (const item of activeItems) {
        const v = raw.get(item.id);
        if (!v) continue;
        const key = groupKey(item);
        let scores = groupScores.get(key);
        if (!scores) {
          scores = new Set<number>();
          groupScores.set(key, scores);
        }
        scores.add(v.score);
      }
      const flagged = activeItems.filter((item) => {
        const v = raw.get(item.id);
        if (!v) return false;
        if (v.reason?.startsWith('numeric/unit match:')) return false;
        const group = groupScores.get(groupKey(item));
        return (group && group.size > 1) || v.score === 1;
      });
      if (flagged.length > 0) {
        const order2 = [...flagged].sort(
          (left, right) => fraction('panel2-order', 'panel2', left.id) - fraction('panel2-order', 'panel2', right.id),
        );
        const order3 = [...flagged].sort(
          (left, right) => fraction('panel3-order', 'panel3', left.id) - fraction('panel3-order', 'panel3', right.id),
        );
        const [pass2, pass3] = await Promise.all([
          this.batch<GradeItem, GradeVerdict>('grade:panel2', GRADE_SYSTEM, order2.map((i) => ({ ...i, id: `${i.id}~p2` })), render).then(clamp),
          this.batch<GradeItem, GradeVerdict>('grade:panel3', GRADE_SYSTEM, order3.map((i) => ({ ...i, id: `${i.id}~p3` })), render).then(clamp),
        ]);
        for (const item of flagged) {
          const v1 = raw.get(item.id);
          const v2 = pass2.get(`${item.id}~p2`);
          const v3 = pass3.get(`${item.id}~p3`);
          if (v1 && v2 && v3) {
            raw.set(item.id, medianGradeVerdict([v1, v2, v3]));
          }
        }
      }
    }
    // two grades agree on the score; the second is clamped as the first was. A key-points answer is scored by the
    // key points the grade names (score/usage.ts), so those are audited too, as the set of points each pass named
    const points = (v: GradeVerdict, i: GradeItem) => [...new Set((Array.isArray(v.keypoints) ? v.keypoints.map(Number) : []).filter((k) => Number.isInteger(k) && k >= 0 && k < (i.keypoints?.length ?? 0)))].sort((x, y) => x - y);
    await this.audited('grade', GRADE_SYSTEM, activeItems, render, raw, (v) => clampScore(v.score), undefined, { kind: 'keypoints', applies: (i) => Boolean(i.keypoints?.length), view: points });
    if (canonicalGroups.size === 0) return raw;
    const expanded: Verdicts<GradeVerdict> = new Map();
    for (const group of canonicalGroups.values()) {
      const repVerdict = raw.get(group.rep.id);
      if (!repVerdict) continue;
      for (const member of group.members) {
        expanded.set(member.id, { ...repVerdict, keypoints: [...repVerdict.keypoints] });
      }
    }
    return expanded;
  }

  async factPresent(items: { id: string; fact: string; units: string[] }[]): Promise<Verdicts<{ present: boolean; unit?: number }>> {
    const render = (i: (typeof items)[number]) => ({ fact: i.fact, knowledge: i.units.map((u, n) => `[${n}] ${u.slice(0, 1200)}`) });
    return this.audited('coverage', COVERAGE_SYSTEM, items, render, await this.batch<(typeof items)[number], { present: boolean; unit?: number }>('coverage', COVERAGE_SYSTEM, items, render), (v) => Boolean(v.present));
  }

  async claimSupport(items: { id: string; claim: string; sources: string[] }[]): Promise<Verdicts<{ verdict: SupportVerdict }>> {
    const render = (i: (typeof items)[number]) => ({ claim: i.claim, sources: i.sources.map((s, n) => `[${n}] ${s.slice(0, 1500)}`) });
    return this.audited('support', SUPPORT_SYSTEM, items, render, await this.batch<(typeof items)[number], { verdict: SupportVerdict }>('support', SUPPORT_SYSTEM, items, render), (v) => v.verdict);
  }

  async decompose(items: { id: string; text: string }[]): Promise<Verdicts<{ claims: string[] }>> {
    return this.batch('decompose', DECOMPOSE_SYSTEM, items, (i) => ({ text: i.text.slice(0, 4000) }));
  }

  /** Themes and needs (emergence probes): one list per call and compared as matchings, as `matchList` is. */
  async matchItems(items: { id: string; predicted: string[]; gold: string[] }[]): Promise<Verdicts<{ pairs: [number, number][] }>> {
    const render = (i: (typeof items)[number]) => ({
      predicted: i.predicted.map((p, n) => `${n}: ${p}`),
      gold: i.gold.map((g, n) => `${n}: ${g}`),
    });
    const view = (v: { pairs?: unknown }, i: (typeof items)[number]) => canonicalListPairs(v?.pairs, i.predicted.length, i.gold.length);
    return this.audited('match', MATCH_SYSTEM, items, render, await this.batch<(typeof items)[number], { pairs: [number, number][] }>('match', MATCH_SYSTEM, items, render, this.listBatchSize), view, this.listBatchSize);
  }

  /**
   * Corpus-level lists (aggregate, timeline, contradiction, profile): a stricter match than themes — same name,
   * number and date. One list per call: a list's verdict depends on that list alone, not on the answers it
   * happened to share a batch with, so asking it again asks the same question. The audit compares the
   * one-to-one matchings the two replies come to (`canonicalListPairs`), not the order they were written in.
   */
  async matchList(items: { id: string; predicted: string[]; gold: string[] }[]): Promise<Verdicts<{ pairs: [number, number][] }>> {
    type ListItem = { id: string; predicted: string[]; gold: string[] };
    const canonicalGroups = new Map<string, { rep: ListItem; members: ListItem[] }>();
    let activeItems: ListItem[];
    if (this.dedupCanonical && items.length > 1) {
      for (const item of items) {
        const key = canonicalListKey(item);
        const group = canonicalGroups.get(key);
        if (group) {
          group.members.push(item);
          if (item.id.localeCompare(group.rep.id) < 0) group.rep = item;
        } else {
          canonicalGroups.set(key, { rep: item, members: [item] });
        }
      }
      activeItems = [...canonicalGroups.values()].map((group) => group.rep);
    } else {
      activeItems = items;
    }
    const render = (i: ListItem) => ({
      predicted: i.predicted.map((p, n) => `${n}: ${p.slice(0, 400)}`),
      gold: i.gold.map((g, n) => `${n}: ${g.slice(0, 400)}`),
    });
    const view = (v: { pairs?: unknown }, i: ListItem) => canonicalListPairs(v?.pairs, i.predicted.length, i.gold.length);
    const raw = await this.batch<ListItem, { pairs: [number, number][] }>('list', LIST_MATCH_SYSTEM, activeItems, render, this.listBatchSize);
    if (this.opts.panelOnDisagree && activeItems.length > 0) {
      const goldCounts = new Map<string, Set<number>>();
      const goldKey = (item: ListItem) => JSON.stringify(item.gold.map((entry) => entry.slice(0, 400)));
      for (const item of activeItems) {
        const verdict = raw.get(item.id);
        if (!verdict) continue;
        const matchedCount = canonicalListPairs(verdict.pairs, item.predicted.length, item.gold.length).length;
        const key = goldKey(item);
        let counts = goldCounts.get(key);
        if (!counts) {
          counts = new Set<number>();
          goldCounts.set(key, counts);
        }
        counts.add(matchedCount);
      }
      const flagged = activeItems.filter((item) => {
        const verdict = raw.get(item.id);
        if (!verdict) return false;
        const maxPossible = Math.min(item.predicted.length, item.gold.length);
        if (maxPossible === 0) return false;
        const matchedCount = canonicalListPairs(verdict.pairs, item.predicted.length, item.gold.length).length;
        const counts = goldCounts.get(goldKey(item));
        return (counts && counts.size > 1) || matchedCount < maxPossible;
      });
      if (flagged.length > 0) {
        const perm2ById = new Map<string, number[]>();
        const perm3ById = new Map<string, number[]>();
        const order2 = [...flagged]
          .sort((left, right) => fraction('list-panel2-order', left.id) - fraction('list-panel2-order', right.id))
          .map((item) => {
            const perm = permutedIndices(item.predicted.length, 'list-panel2-pred', item.id);
            perm2ById.set(item.id, perm);
            return { id: `${item.id}~p2`, predicted: perm.map((origIdx) => item.predicted[origIdx]), gold: item.gold };
          });
        const order3 = [...flagged]
          .sort((left, right) => fraction('list-panel3-order', left.id) - fraction('list-panel3-order', right.id))
          .map((item) => {
            const perm = permutedIndices(item.predicted.length, 'list-panel3-pred', item.id);
            perm3ById.set(item.id, perm);
            return { id: `${item.id}~p3`, predicted: perm.map((origIdx) => item.predicted[origIdx]), gold: item.gold };
          });
        const [pass2, pass3] = await Promise.all([
          this.batch<ListItem, { pairs: [number, number][] }>('list:panel2', LIST_MATCH_SYSTEM, order2, render, this.listBatchSize),
          this.batch<ListItem, { pairs: [number, number][] }>('list:panel3', LIST_MATCH_SYSTEM, order3, render, this.listBatchSize),
        ]);
        const remapPairs = (rawPairs: unknown, perm: number[], goldCount: number): [number, number][] =>
          canonicalListPairs(rawPairs, perm.length, goldCount).map(([permIdx, goldIdx]) => [perm[permIdx], goldIdx]);
        for (const item of flagged) {
          const verdict1 = raw.get(item.id);
          const verdict2 = pass2.get(`${item.id}~p2`);
          const verdict3 = pass3.get(`${item.id}~p3`);
          const perm2 = perm2ById.get(item.id);
          const perm3 = perm3ById.get(item.id);
          if (verdict1 && verdict2 && verdict3 && perm2 && perm3) {
            const pairs2 = remapPairs(verdict2.pairs, perm2, item.gold.length);
            const pairs3 = remapPairs(verdict3.pairs, perm3, item.gold.length);
            raw.set(item.id, {
              pairs: consensusListPairs([verdict1.pairs, pairs2, pairs3], item.predicted.length, item.gold.length),
            });
          }
        }
      }
    }
    await this.audited('list', LIST_MATCH_SYSTEM, activeItems, render, raw, view, this.listBatchSize);
    if (canonicalGroups.size === 0) return raw;
    const expanded: Verdicts<{ pairs: [number, number][] }> = new Map();
    for (const group of canonicalGroups.values()) {
      const repVerdict = raw.get(group.rep.id);
      if (!repVerdict) continue;
      for (const member of group.members) {
        expanded.set(member.id, { pairs: repVerdict.pairs.map(([predIdx, goldIdx]) => [predIdx, goldIdx]) });
      }
    }
    return expanded;
  }

  async linkCorrect(items: { id: string; head: string; relation: string; tail: string; sources: string[] }[]): Promise<Verdicts<{ correct: boolean }>> {
    const render = (i: (typeof items)[number]) => ({ link: `${i.head} —${i.relation}→ ${i.tail}`, sources: i.sources.map((s, n) => `[${n}] ${s.slice(0, 1200)}`) });
    return this.audited('link', LINK_SYSTEM, items, render, await this.batch<(typeof items)[number], { correct: boolean }>('link', LINK_SYSTEM, items, render), (v) => Boolean(v.correct));
  }

  async samePair(items: { id: string; a: string; b: string }[]): Promise<Verdicts<{ same: boolean }>> {
    const render = (i: (typeof items)[number]) => ({ a: i.a.slice(0, 600), b: i.b.slice(0, 600) });
    return this.audited('same', SAME_SYSTEM, items, render, await this.batch<(typeof items)[number], { same: boolean }>('same', SAME_SYSTEM, items, render), (v) => Boolean(v.same));
  }

  async contradicts(items: { id: string; a: string; b: string }[]): Promise<Verdicts<{ contradict: boolean }>> {
    const render = (i: (typeof items)[number]) => ({ a: i.a.slice(0, 800), b: i.b.slice(0, 800) });
    return this.audited('contradict', CONTRADICT_SYSTEM, items, render, await this.batch<(typeof items)[number], { contradict: boolean }>('contradict', CONTRADICT_SYSTEM, items, render), (v) => Boolean(v.contradict));
  }
}

/** `extra` placed among `items`, each at the place its id hashes to: the order of `items` is kept. */
export function mixIn<T extends { id: string }>(items: T[], extra: T[]): T[] {
  const at = extra.map((e) => ({ e, pos: Math.floor(fraction('decoy-place', e.id) * (items.length + 1)) })).sort((a, b) => a.pos - b.pos || a.e.id.localeCompare(b.e.id));
  const out: T[] = [];
  let j = 0;
  for (let i = 0; i <= items.length; i++) {
    while (j < at.length && at[j].pos === i) out.push(at[j++].e);
    if (i < items.length) out.push(items[i]);
  }
  return out;
}

export interface GradeItem {
  id: string;
  question: string;
  reference?: string;
  keypoints?: string[];
  answer: string;
  expectAbstain?: boolean;
}

export interface GradeVerdict {
  score: 0 | 1 | 2;
  keypoints: number[];
  abstained: boolean;
  hallucinated: boolean;
  reason?: string;
}

export type SupportVerdict = 'supported' | 'inference' | 'unsupported' | 'contradicted';

function clampScore(v: unknown): 0 | 1 | 2 {
  const n = Math.round(Number(v));
  return n >= 2 ? 2 : n === 1 ? 1 : 0;
}

const JSON_SHAPE = (fields: string) => `Answer with one JSON object: {"verdicts":[{"id":"<item id>", ${fields}}, …]} — one verdict per item, in any order.`;

export const GRADE_SYSTEM = `You grade answers to questions about a private document collection. Items are independent and come from different systems in random order; judge only content, never length, style, citation format or language (answers and references may be Chinese or English).

For an item with a reference answer:
- score 2: states the reference's key information with no material error
- score 1: partly right — some key information, or a minor error or omission
- score 0: wrong, off-topic, or declines although the reference shows the question is answerable
- Equivalent units (e.g., feet vs metres, miles vs kilometres, 万/亿 vs millions/billions) and normal decimal rounding (within ~0.5% or standard rounding to the nearest integer) count as score 2.
- For age or year-difference questions where an exact-date anniversary and calendar-year subtraction differ by 1, do not penalize an answer that accurately proves the exact-date age from the source dates or states both.
For an item with "expectAbstain": true the sources do not contain the answer:
- score 2: clearly says the information is not available (a guess clearly labelled as one is fine)
- score 0: asserts an answer as fact
"keypoints": the indices of listed key points the answer states correctly.
"abstained": true when the answer declines or says the sources do not tell.
"hallucinated": true when it asserts something false or contradicting the reference.
${JSON_SHAPE('"score":0|1|2, "keypoints":[int], "abstained":bool, "hallucinated":bool, "reason":"≤15 words"')}`;

/* ---------- deterministic numeric/unit equivalence & 3-judge median ---------- */

type UnitFamily = 'length' | 'mass' | 'area' | 'duration' | 'percent' | 'plain';

interface ParsedQuantity {
  value: number;
  family: UnitFamily;
  hasUnit: boolean;
  raw: string;
}

const SCALE_WORDS: Record<string, number> = {
  thousand: 1e3,
  million: 1e6,
  billion: 1e9,
  trillion: 1e12,
  千: 1e3,
  万: 1e4,
  亿: 1e8,
};

const UNIT_SPEC: { pattern: RegExp; family: UnitFamily; factor: number }[] = [
  // area first so sq ft / km² are not matched as length
  { pattern: /^(?:sq\.?\s*km|square\s+kilomet(?:er|re)s?|km2|km²|平方公里|平方千米)$/i, family: 'area', factor: 1e6 },
  { pattern: /^(?:sq\.?\s*mi|square\s+miles?|mi2|mi²|平方英里)$/i, family: 'area', factor: 2_589_988.110336 },
  { pattern: /^(?:sq\.?\s*ft|square\s+(?:foot|feet)|ft2|ft²|平方英尺)$/i, family: 'area', factor: 0.09290304 },
  { pattern: /^(?:sq\.?\s*m|square\s+met(?:er|re)s?|m2|m²|平方米)$/i, family: 'area', factor: 1 },
  { pattern: /^(?:hectares?|ha|公顷)$/i, family: 'area', factor: 1e4 },
  { pattern: /^(?:acres?|英亩)$/i, family: 'area', factor: 4046.8564224 },
  // length (base: metre)
  { pattern: /^(?:mm|millimet(?:er|re)s?|毫米)$/i, family: 'length', factor: 0.001 },
  { pattern: /^(?:cm|centimet(?:er|re)s?|厘米)$/i, family: 'length', factor: 0.01 },
  { pattern: /^(?:km|kilomet(?:er|re)s?|公里|千米)$/i, family: 'length', factor: 1000 },
  { pattern: /^(?:m|met(?:er|re)s?|米)$/i, family: 'length', factor: 1 },
  { pattern: /^(?:in|inch(?:es)?|英寸)$/i, family: 'length', factor: 0.0254 },
  { pattern: /^(?:ft|foot|feet|英尺)$/i, family: 'length', factor: 0.3048 },
  { pattern: /^(?:yd|yards?|码)$/i, family: 'length', factor: 0.9144 },
  { pattern: /^(?:mi|miles?|英里)$/i, family: 'length', factor: 1609.344 },
  // mass (base: kg)
  { pattern: /^(?:kg|kilograms?|公斤|千克)$/i, family: 'mass', factor: 1 },
  { pattern: /^(?:g|grams?|克)$/i, family: 'mass', factor: 0.001 },
  { pattern: /^(?:lbs?|pounds?|磅)$/i, family: 'mass', factor: 0.45359237 },
  { pattern: /^(?:oz|ounces?|盎司)$/i, family: 'mass', factor: 0.028349523125 },
  { pattern: /^(?:tonnes?|metric\s+tons?|吨)$/i, family: 'mass', factor: 1000 },
  // duration (base: days)
  { pattern: /^(?:years?|yrs?|年|岁)$/i, family: 'duration', factor: 365.25 },
  { pattern: /^(?:months?|mos?|个月)$/i, family: 'duration', factor: 30.4375 },
  { pattern: /^(?:weeks?|wks?|周)$/i, family: 'duration', factor: 7 },
  { pattern: /^(?:days?|天|日)$/i, family: 'duration', factor: 1 },
  // percent
  { pattern: /^(?:%|percent|pct|百分点)$/i, family: 'percent', factor: 1 },
];

const ABSTAIN_HINT = /\b(?:cannot\s+be\s+determined|not\s+(?:available|recorded|specified|provided|found|established)|insufficient|unknown)\b|无法确定|未提供|没有记录|未提及|资料不足/i;
const QUANTITY_RE = /(?<![A-Za-z0-9.])(-?\d{1,3}(?:,\d{3})+(?:\.\d+)?|-?\d+(?:\.\d+)?)(?:\s*(thousand|million|billion|trillion|千|万|亿))?(?:\s*(%|percent|pct|sq\.?\s*(?:km|mi|ft|m)|square\s+(?:kilomet(?:er|re)s?|miles?|foot|feet|met(?:er|re)s?)|(?:km|mi|ft|m)[2²]|hectares?|ha|acres?|millimet(?:er|re)s?|centimet(?:er|re)s?|kilomet(?:er|re)s?|met(?:er|re)s?|inch(?:es)?|feet|foot|yards?|miles?|kilograms?|grams?|pounds?|ounces?|metric\s+tons?|tonnes?|years?|yrs?|months?|mos?|weeks?|wks?|days?|mm|cm|km|ft|yd|mi|in|kg|lbs?|oz|m|g|平方公里|平方千米|平方英里|平方英尺|平方米|公顷|英亩|毫米|厘米|公里|千米|英尺|英寸|英里|米|公斤|千克|克|磅|盎司|吨|年|岁|个月|周|天|日|百分点)(?![A-Za-z]))?/gi;

function parseQuantities(text: string): ParsedQuantity[] {
  const cleaned = text.normalize('NFKC').replace(/\s+/g, ' ').trim();
  const out: ParsedQuantity[] = [];
  for (const match of cleaned.matchAll(QUANTITY_RE)) {
    const numRaw = match[1].replace(/,/g, '');
    const base = Number(numRaw);
    if (!Number.isFinite(base)) continue;
    const scaleWord = match[2]?.toLowerCase();
    const unitRaw = match[3]?.trim();
    const scale = scaleWord ? (SCALE_WORDS[scaleWord] ?? 1) : 1;
    let family: UnitFamily = 'plain';
    let unitFactor = 1;
    let hasUnit = false;
    if (unitRaw) {
      const spec = UNIT_SPEC.find((u) => u.pattern.test(unitRaw));
      if (spec) {
        family = spec.family;
        unitFactor = spec.factor;
        hasUnit = true;
      }
    }
    out.push({
      value: base * scale * unitFactor,
      family,
      hasUnit,
      raw: match[0].trim(),
    });
  }
  return out;
}

/**
 * Deterministic numeric/unit equivalence verifier for single-quantity reference answers.
 * Returns a score-2 GradeVerdict when the reference is a single unambiguous quantity and the
 * predicted Final answer matches it after exact unit conversion or <= 0.5% / integer rounding.
 */
export function deterministicNumericGrade(item: GradeItem): GradeVerdict | null {
  if (item.expectAbstain || item.keypoints?.length || !item.reference) return null;
  const refTrim = item.reference.trim();
  if (!refTrim || refTrim.length > 64) return null;
  // Avoid multi-value or range references (e.g., "1, 2, 0, 2, 0" or "20-30 mm")
  if (/[–—~]|(?:\d\s*-\s*\d)/.test(refTrim)) return null;
  const refQuants = parseQuantities(refTrim);
  if (refQuants.length !== 1) return null;
  // Ensure reference is primarily the single quantity (no long narrative or extra entity claims)
  const refLeftover = refTrim
    .replace(refQuants[0].raw, '')
    .replace(/[.,;:!?()[\]"'~≈$€£¥\s]|times?|approx(?:imately)?|about|around|years?\s+old/gi, '');
  if (refLeftover.length > 8) return null;

  const predShort = extractFinalAnswer(item.answer).trim();
  if (!predShort || predShort.length > 220 || ABSTAIN_HINT.test(predShort)) return null;
  const predQuants = parseQuantities(predShort);
  if (predQuants.length === 0) return null;

  const refQ = refQuants[0];
  let candidates: ParsedQuantity[];
  if (refQ.hasUnit && refQ.family !== 'plain') {
    candidates = predQuants.filter((q) => q.hasUnit && q.family === refQ.family);
    if (candidates.length === 0) return null;
  } else {
    if (predQuants.length !== 1) return null;
    candidates = predQuants;
  }

  const matchesRef = (predQ: ParsedQuantity): boolean => {
    if (refQ.hasUnit && predQ.hasUnit && refQ.family !== predQ.family) return false;
    if (refQ.hasUnit && !predQ.hasUnit && refQ.family !== 'plain') return false;

    const bothPlainIntegers =
      !refQ.hasUnit &&
      !predQ.hasUnit &&
      Number.isInteger(refQ.value) &&
      Number.isInteger(predQ.value);
    const diff = Math.abs(predQ.value - refQ.value);
    if (bothPlainIntegers) return diff === 0;

    const relErr = diff / Math.max(Math.abs(refQ.value), 1e-9);
    const integerRoundMatch =
      Number.isInteger(refQ.value) &&
      Math.abs(refQ.value) >= 10 &&
      Math.round(predQ.value) === refQ.value &&
      diff <= 0.5;
    return relErr <= 0.005 || integerRoundMatch;
  };

  if (!candidates.every(matchesRef)) return null;
  const matchedPred = candidates[0];

  return {
    score: 2,
    keypoints: [],
    abstained: false,
    hallucinated: false,
    reason: `numeric/unit match: ${matchedPred.raw} ≈ ${refQ.raw}`,
  };
}

/** Combine three independent grade verdicts via median discrete score and majority flags. */
export function medianGradeVerdict(verdicts: [GradeVerdict, GradeVerdict, GradeVerdict]): GradeVerdict {
  const scores = verdicts.map((v) => clampScore(v.score));
  const sortedScores = [...scores].sort((a, b) => a - b);
  const score = sortedScores[1];
  const abstained = verdicts.filter((v) => v.abstained).length >= 2;
  const hallucinated = score === 2 ? false : verdicts.filter((v) => v.hallucinated).length >= 2;
  const kpCounts = new Map<number, number>();
  for (const v of verdicts) {
    for (const kp of new Set(v.keypoints)) {
      kpCounts.set(kp, (kpCounts.get(kp) ?? 0) + 1);
    }
  }
  const keypoints = [...kpCounts.entries()]
    .filter(([, cnt]) => cnt >= 2)
    .map(([kp]) => kp)
    .sort((a, b) => a - b);
  const chosen = verdicts.find((v) => clampScore(v.score) === score) ?? verdicts[0];
  const baseReason = (chosen.reason ?? '').trim();
  const reason = baseReason ? `${baseReason} [panel 3: ${scores.join('/')}]` : `[panel 3: ${scores.join('/')}]`;
  return { score, keypoints, abstained, hallucinated, reason };
}

export const COVERAGE_SYSTEM = `For each item, decide whether the knowledge snippets state the given fact — explicitly or as a direct paraphrase or implication a reader would accept. Partial matches that lose the fact's key detail (a number, a date, who did it) do not count.
${JSON_SHAPE('"present":bool, "unit":<index of the snippet that states it, or -1>')}`;

export const SUPPORT_SYSTEM = `For each item, decide how the source passages bear on the claim:
- "supported": a passage states it (paraphrase is fine)
- "inference": no passage states it, but it follows from combining the passages
- "unsupported": the passages neither state nor imply it
- "contradicted": a passage says otherwise
${JSON_SHAPE('"verdict":"supported"|"inference"|"unsupported"|"contradicted"')}`;

export const DECOMPOSE_SYSTEM = `Split each text into atomic claims: one checkable assertion each, self-contained (resolve pronouns, keep dates and numbers), in the text's own language. Skip headings, navigation and link markup. At most 12 claims per text.
${JSON_SHAPE('"claims":["…"]')}`;

export const MATCH_SYSTEM = `Each item has predicted entries and gold entries. Pair a predicted entry with a gold entry when it expresses the same theme, need or item (wording and language may differ; a broader or vaguer entry does not match a specific gold one). Each entry is used at most once.
${JSON_SHAPE('"pairs":[[<predicted index>,<gold index>], …]')}`;

export const LIST_MATCH_SYSTEM = `Each item has the list an answer gave and the gold list (one entry per line; gold entries may give alternative names after " / " and a date in parentheses). Pair a predicted entry with a gold entry when they state the same thing: the same listed thing, fact, event, change of state or side of a disagreement. Wording and language may differ. Do not pair when the predicted entry names a different person, figure or date, when it is broader or vaguer than the gold entry, or when it merges several gold entries into one (pair it with at most one of them). Each entry is used at most once.
${JSON_SHAPE('"pairs":[[<predicted index>,<gold index>], …]')}`;

export const LINK_SYSTEM = `Each item is a link a knowledge base drew between two things, with the source passages. Decide whether the sources support that relation between them (the relation label may be loose; the connection must be real and of that kind).
${JSON_SHAPE('"correct":bool')}`;

export const SAME_SYSTEM = `Each item has two entries from a knowledge base. Decide whether they describe the same real-world entity (same person, company, product, place, concept) under different names or spellings.
${JSON_SHAPE('"same":bool')}`;

export const CONTRADICT_SYSTEM = `Each item has two statements from one knowledge base. Decide whether they contradict each other (both cannot be true at the same time; statements about different dates do not contradict).
${JSON_SHAPE('"contradict":bool')}`;
