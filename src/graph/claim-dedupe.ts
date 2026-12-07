import crypto from 'node:crypto';
import { KnodeConfig } from '../config.js';
import { EmbeddingProvider } from '../ingest/embeddings.js';
import { writeDeps } from '../lineage/deps.js';
import { jsonFromReply, LlmClient } from '../llm/client.js';
import { breather } from '../pool.js';
import { Store, toVectorLiteral, VECTOR_TYPE } from '../store/db.js';
import { toDateString, toIso } from '../store/temporal.js';
import { directJudge, JudgeCall, JudgeRunner, verdictMayDecide } from '../work/judge.js';
import { applyClaimMerge, reanchorClaimGroups } from './claim-merge.js';
import { pendingRekey, rekeyState, rekeyWeeklyReadings } from './claim-rekey.js';
import { basisKey, isTextKey, sameValue, seriesObject, settleSeriesObjects, statementObject } from './claim-state.js';
import { claimId, readingWeek } from './store.js';
import { packSubjectBatches, SubjectBatch } from './subject-batches.js';
import { alikeWording, Wording, wordingOf, wordingPrefixLength } from './wording.js';

/**
 * Duplicate-claim audit (docs/design/10 §4). A claim's id is its subject plus
 * its statement, so the same fact in other words is another claim; this finds
 * such pairs and merges them (reversibly, graph/claim-merge.ts), files the
 * uncertain ones as suggestions, and turns real disagreements into
 * "contradicting claims" suggestions.
 *
 * Only representative claims of the same canonical subject are compared (plus
 * the swapped subject/object group). Candidates come from three signals —
 * identical once normalized, embedding similarity of "subject: statement",
 * shared key numbers (with real vectors, only where the two statements' cosine
 * still reaches a lower floor) — then deterministic checks settle what they can
 * (different periods), and the Judge stage classifies the rest in batches as
 * same / contains / conflict / different_time / unrelated. Every verdict is
 * remembered in claim_pair_verdicts, so no pair is judged twice. A run judges
 * at most review.claimMergeMaxJudgedPerRun pairs, the most promising first
 * (judgeOrder); the rest have no verdict yet and come up again next time.
 *
 * Runs after every tier-1 pass over the claims that pass wrote, and nightly
 * over everything (with re-anchoring of groups whose representative lost its
 * sources).
 */

export interface ClaimDedupeOptions {
  onProgress?: (msg: string) => void;
  /** Only claims in this set are compared against their subject's claims; absent = every claim (the nightly run). */
  focus?: string[];
  /** Cosine floor for the embedding signal. */
  threshold?: number;
  /** Cosine floor for a pair that shares a key number, when real vectors are in use. */
  numberThreshold?: number;
  /** Pairs per judge call. */
  pairsPerCall?: number;
  /** Cap on judged pairs during focused incremental passes (default 120), preventing N passes × full cap explosions. */
  focusMaxJudged?: number;
  /**
   * The claim-state rules that settle a series without the judge (docs/design/29):
   * on unless false, which reproduces the audit before them — for measuring them.
   */
  stateRules?: boolean;
  /** Claims a batch holds at once (CLAIMS_PER_BATCH); smaller in tests. */
  claimsPerBatch?: number;
  /**
   * Claims a run moves to weekly-reading identity first (src/graph/claim-rekey.ts), a bounded step
   * of a workspace written before it; 0 runs none. Default 2,000.
   */
  rekeyLimit?: number;
}

export interface ClaimDedupeStats {
  candidates: number;
  /** Identical once normalized: merged without a model. */
  identical: number;
  /** Settled as different periods without a model. */
  differentTime: number;
  /** Of those, members of one attribute's series: same subject and attribute, other effective dates (docs/design/29). */
  series: number;
  /** One attribute, one date, one value: merged without a model. */
  sameValue: number;
  /** Pairs of weekly readings of other weeks (keyedWeek): two claims by their identity, never judged or stored. */
  readingsApart: number;
  /** Pairs left alone because a claim of theirs may still change id (pendingRekey). */
  pendingRekey: number;
  judged: number;
  /** Pairs that needed the judge but did not fit under review.claimMergeMaxJudgedPerRun: left for a later run. */
  deferred: number;
  merged: number;
  suggested: number;
  conflicts: number;
  embedded: number;
  reanchored: number;
  /**
   * Confident merges judged by a remote model outside `server.remote.judgeModels`:
   * filed as suggestions instead of merged.
   */
  leftToPerson: number;
}

export type ClaimRelation = 'same' | 'contains' | 'conflict' | 'different_time' | 'unrelated';

interface ClaimLite {
  id: string;
  /** Its own subject (claimId's), before entity merges; `subject` is the canonical one. */
  subject_id: string;
  subject: string;
  object: string | null;
  object_name?: string | null;
  object_type?: string | null;
  subject_name: string;
  statement: string;
  status: string;
  kind: string;
  type: string;
  valid_from: string | Date | null;
  valid_to: string | Date | null;
  event_at: string | Date | null;
  observed_at: string | Date | null;
  evidence_count: number;
  members: number;
  tx_from: string | Date;
  source_path: string | null;
  /** Its chunk, whose text the Judge stage shows as the excerpt (chunkTexts). */
  chunk_id: string | null;
  /** Claim state (docs/design/29): the subject's canonical attribute key, the value and the effective date. */
  date_source: string | null;
  attribute: string | null;
  basis?: string | null;
  value_num: number | null;
  value_text: string | null;
  unit: string | null;
  eff: string | Date | null;
}

interface Pair {
  id: string;
  a: ClaimLite;
  b: ClaimLite;
  /** Signals that brought the pair up. */
  why: string[];
  /** The similarity signal's score: embedding cosine, or wording overlap without real vectors; 0 when it did not bring the pair up. */
  similarity: number;
  /** Embedding cosine of a pair only a shared number brought up (real vectors); 0 otherwise. */
  cosine: number;
  /** Key numbers the two statements share. */
  shared: number;
  /** Guards that keep a judged pair from merging without a person. */
  guards: string[];
}

interface Verdict {
  relation: ClaimRelation;
  keep: 'a' | 'b' | null;
  confidence: number;
  reason: string;
  model: string;
}

/* ------------------------------- text checks ------------------------------- */

export function claimPairId(a: string, b: string): string {
  const [x, y] = [a, b].sort();
  return crypto.createHash('sha256').update(`claim-pair|${x}|${y}`).digest('hex').slice(0, 16);
}

/** Letters and digits only, NFKC-folded and lower-cased: "…增长 20%。" and "…增长20％" meet. */
export function statementKey(s: string): string {
  return s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
}

/**
 * The ISO week a claim is a reading of (readingWeek in src/graph/store.ts),
 * when its id carries it; null for every other claim, a claim written before
 * readings were keyed included. Two readings of other weeks are two claims by
 * construction: the audit never pairs them, so a statement repeated k weeks
 * costs no k(k−1)/2 verdicts, and no rule or judge can merge them.
 */
const keyedWeeks = new WeakMap<object, string | null>();
export function keyedWeek(c: Pick<ClaimLite, 'id' | 'subject_id' | 'statement' | 'event_at' | 'valid_from' | 'valid_to' | 'observed_at'>): string | null {
  const memo = keyedWeeks.get(c);
  if (memo !== undefined) return memo;
  const week = readingWeek({ statement: c.statement, eventAt: c.event_at, validFrom: c.valid_from, validTo: c.valid_to, observedAt: c.observed_at });
  const keyed = week && claimId(c.subject_id, c.statement, week) === c.id ? week : null;
  keyedWeeks.set(c, keyed);
  return keyed;
}

/** Two readings of other weeks: settled apart by their identity (keyedWeek). */
function readingsApart(a: ClaimLite, b: ClaimLite): boolean {
  const wa = keyedWeek(a);
  const wb = keyedWeek(b);
  return Boolean(wa && wb && wa !== wb);
}

const UNIT = '万亿|亿美元|亿港元|亿元|亿|万吨|万元|万|千万|百万|个百分点|pct|bp|%|倍|美元|港元|元|吨|gwh|gw|mwh|mw';
const NUMBER = new RegExp(`(\\d+(?:\\.\\d+)?)\\s*(${UNIT})`, 'gi');

export interface KeyNumber {
  value: number;
  /** Decimal places as written: 36.19 → 2, 36.2 → 1, 15 → 0. */
  decimals: number;
  unit: string;
}

/** Numbers that carry a unit ("6.88亿元", "30%", "2 pct"), normalized: the facts a restatement keeps. */
export function numbersOf(s: string): KeyNumber[] {
  const text = s.normalize('NFKC').replace(/(\d),(?=\d{3})/g, '$1');
  const out: KeyNumber[] = [];
  for (const m of text.matchAll(NUMBER)) {
    const unit = m[2].toLowerCase().replace(/^亿元$/, '亿').replace(/^万元$/, '万').replace(/^个百分点$/, 'pct');
    out.push({ value: Number(m[1]), decimals: m[1].split('.')[1]?.length ?? 0, unit });
  }
  return out;
}

export function keyNumbers(s: string): Set<string> {
  return new Set(numbersOf(s).map((n) => `${n.value}${n.unit}`));
}

/**
 * The same figure, allowing for rounding: compared at the coarser of the two
 * precisions, so 36.19亿 and 36.2亿, 0.45% and 0.5%, 14.9% and 15% agree.
 */
export function sameNumber(a: KeyNumber, b: KeyNumber): boolean {
  if (a.unit !== b.unit) return false;
  const scale = 10 ** Math.min(a.decimals, b.decimals);
  return Math.round(a.value * scale + 1e-9) === Math.round(b.value * scale + 1e-9);
}

/** Every number of `x` has a counterpart in `y`. */
function numbersWithin(x: KeyNumber[], y: KeyNumber[]): boolean {
  return x.every((n) => y.some((m) => sameNumber(n, m)));
}

const CN_QUARTER: Record<string, number> = { 一: 1, 二: 2, 三: 3, 四: 4, '1': 1, '2': 2, '3': 3, '4': 4 };

function yearOf(y: string): number {
  return y.length === 2 ? 2000 + Number(y) : Number(y);
}

/**
 * The periods a statement names, as [first month, last month] (months counted
 * from year 0): years, quarters, halves and months with a year attached
 * ("2025年四季度", "25Q4", "Q4 2025", "4Q25", "2025年上半年", "1H25", "2025年3月",
 * "2025年"). Periods without a year ("四季度", "去年") are left out.
 */
export function periodsOf(s: string): [number, number][] {
  let text = s.normalize('NFKC').toLowerCase();
  const out: [number, number][] = [];
  const take = (re: RegExp, fn: (m: RegExpMatchArray) => [number, number] | null) => {
    text = text.replace(re, (...args) => {
      const m = args.slice(0, -2) as unknown as RegExpMatchArray;
      const p = fn(m);
      if (p) out.push(p);
      return ' ';
    });
  };
  const quarter = (y: number, q: number): [number, number] => [y * 12 + (q - 1) * 3, y * 12 + q * 3 - 1];
  const half = (y: number, h: number): [number, number] => [y * 12 + (h - 1) * 6, y * 12 + h * 6 - 1];
  take(/(?<![\d.])(20\d{2}|\d{2})\s*年?\s*(?:第\s*)?([一二三四1-4])\s*季度?/g, (m) => quarter(yearOf(m[1]), CN_QUARTER[m[2]]));
  take(/(?<![\d.])(20\d{2}|\d{2})\s*年?\s*q([1-4])(?!\d)/g, (m) => quarter(yearOf(m[1]), Number(m[2])));
  take(/q([1-4])\s*(20\d{2})(?!\d)/g, (m) => quarter(yearOf(m[2]), Number(m[1])));
  take(/(?<![\d.])([1-4])q(\d{2})(?!\d)/g, (m) => quarter(yearOf(m[2]), Number(m[1])));
  take(/(?<![\d.])(20\d{2}|\d{2})\s*年?\s*(上半年|下半年|h1|h2)/g, (m) => half(yearOf(m[1]), m[2] === '上半年' || m[2] === 'h1' ? 1 : 2));
  take(/(?<![\d.])([12])h(\d{2})(?!\d)/g, (m) => half(yearOf(m[2]), Number(m[1])));
  take(/(?<![\d.])(20\d{2})\s*年\s*(\d{1,2})\s*月/g, (m) => {
    const month = Number(m[2]);
    return month >= 1 && month <= 12 ? [Number(m[1]) * 12 + month - 1, Number(m[1]) * 12 + month - 1] : null;
  });
  // a year only where the text marks it as one — a bare 2000 may well be an amount
  take(/(?<![\d.])(?:fy\s*(20\d{2})|(20\d{2})\s*(?:年|财年|e\b))/g, (m) => {
    const y = Number(m[1] ?? m[2]);
    return [y * 12, y * 12 + 11];
  });
  return out;
}

/** Both name periods and none of A's overlaps any of B's. */
export function periodsDisjoint(a: [number, number][], b: [number, number][]): boolean {
  if (a.length === 0 || b.length === 0) return false;
  return !a.some(([s1, e1]) => b.some(([s2, e2]) => s1 <= e2 && s2 <= e1));
}

const NEGATION = /未|没有|没能|否认|并非|并未|不会|不再|不是|无法|尚未|\bnot\b|\bno\b|\bnever\b|n't/i;

export function negated(s: string): boolean {
  return NEGATION.test(s.normalize('NFKC'));
}

/* ----------------------------- candidate lookup ----------------------------- */

/** `fn` of a claim's statement, worked out once per statement. */
function perStatement<T>(fn: (s: string) => T): (c: ClaimLite) => T {
  const memo = new Map<string, T>();
  return (c) => {
    let v = memo.get(c.statement);
    if (v === undefined) memo.set(c.statement, (v = fn(c.statement)));
    return v;
  };
}

/** What the text checks read from a statement. */
interface Readings {
  key: (c: ClaimLite) => string;
  numbers: (c: ClaimLite) => KeyNumber[];
  wording: (c: ClaimLite) => Wording;
}

/** A figure rounded to `p` decimal places, as sameNumber rounds it. */
function figure(n: KeyNumber, p: number): string {
  return `${n.unit}|${p}|${Math.round(n.value * 10 ** p + 1e-9)}`;
}

/**
 * sameNumber compares two figures at the coarser of their precisions, so a
 * number is filed under its figure at every precision up to its own ("≥p":
 * written with p decimals or more) and at exactly its own ("=p"). The numbers
 * that match `n` are then those under n's own figure among the "≥", and under
 * its figure at each coarser precision q among the "=" (`figureProbes`).
 */
function figureKeys(n: KeyNumber): string[] {
  const keys = [`=${figure(n, n.decimals)}`];
  for (let p = 0; p <= n.decimals; p++) keys.push(`≥${figure(n, p)}`);
  return keys;
}

function figureProbes(n: KeyNumber): string[] {
  const keys = [`≥${figure(n, n.decimals)}`];
  for (let q = 0; q < n.decimals; q++) keys.push(`=${figure(n, q)}`);
  return keys;
}

/**
 * One block (a subject's claims, or a swapped subject/object group) indexed by
 * what a text candidate shares with its claim: the normalized statement, a key
 * number or — for the wording overlap, without real vectors — a word. The
 * lookup gives the positions of the claims that share any of them with `f`, in
 * block order: the only ones the text checks can bring up.
 *
 * Words are also filed by prefix (wordingPrefixLength): a statement's rarest
 * words in the block, of which the shorter of two statements worded alike
 * shares at least one with the other. Looked up by every word, CJK bigrams such
 * as 公司 or 同比 put nearly every Chinese claim of a block in reach of every
 * other: for 3,000 of finance's claims (2026-11-04) that gave 3.7 million claims
 * to check, the prefixes 34,378, and the whole-clause words before bigrams 67,035.
 */
function indexBlock(block: ClaimLite[], read: Readings, words: boolean): (f: ClaimLite) => number[] {
  const byKey = new Map<string, number[]>();
  const byNumber = new Map<string, number[]>();
  const byWord = words ? new Map<string, number[]>() : null;
  const byPrefix = words ? new Map<string, number[]>() : null;
  const file = (map: Map<string, number[]>, k: string, i: number) => {
    const at = map.get(k);
    if (!at) map.set(k, [i]);
    else if (at[at.length - 1] !== i) at.push(i);
  };
  // the claims of the block that use each word: rarer words lead, then by spelling
  const uses = new Map<string, number>();
  if (words) for (const c of block) for (const w of read.wording(c).words) uses.set(w, (uses.get(w) ?? 0) + 1);
  const prefix = (w: Wording): string[] =>
    [...w.words].sort((x, y) => (uses.get(x) ?? 0) - (uses.get(y) ?? 0) || (x < y ? -1 : x > y ? 1 : 0)).slice(0, wordingPrefixLength(w));
  block.forEach((c, i) => {
    file(byKey, read.key(c), i);
    for (const n of read.numbers(c)) for (const k of figureKeys(n)) file(byNumber, k, i);
    if (byWord && byPrefix) {
      const w = read.wording(c);
      for (const x of w.words) file(byWord, x, i);
      for (const x of prefix(w)) file(byPrefix, x, i);
    }
  });
  return (f) => {
    const at = new Set(byKey.get(read.key(f)));
    for (const n of read.numbers(f)) for (const k of figureProbes(n)) for (const i of byNumber.get(k) ?? []) at.add(i);
    if (byWord && byPrefix) {
      // a shorter claim's prefix holds one of f's words; a longer one holds a word of f's prefix
      const w = read.wording(f);
      for (const x of w.words) for (const i of byPrefix.get(x) ?? []) at.add(i);
      for (const x of prefix(w)) for (const i of byWord.get(x) ?? []) at.add(i);
    }
    return [...at].sort((x, y) => x - y);
  };
}

type Propose = (a: ClaimLite, b: ClaimLite, why: string, score?: { similarity?: number; shared?: number }) => void;

/**
 * Candidates from text alone: each focus claim against the claims of its
 * blocks that are identical to it once normalized, share a key number with it
 * or — with `words`, when there are no real vectors — overlap its wording.
 * Each statement is read once, and a claim meets only the claims it shares
 * something with (indexBlock), in block order, so the pairs come up as a
 * comparison with every claim of the block would bring them. That comparison,
 * normalizing both statements again for each pair, held finance's server for
 * more than an hour a night (2026-10-26: 499,865 claims, 541 million pairs; A股
 * alone has 10,171 claims). The readings and indexes go with the step: on a
 * nightly run they cover every statement.
 */
async function textCandidates(
  focus: ClaimLite[],
  blocksOf: (f: ClaimLite) => ClaimLite[][],
  propose: Propose,
  opts: { words: boolean; pause: () => Promise<void> },
): Promise<void> {
  const read: Readings = { key: perStatement(statementKey), numbers: perStatement(numbersOf), wording: perStatement(wordingOf) };
  const indexes = new Map<ClaimLite[], (f: ClaimLite) => number[]>();
  for (const f of focus) {
    const fKey = read.key(f);
    const fNums = read.numbers(f);
    for (const block of blocksOf(f)) {
      const sharing = indexes.get(block) ?? indexes.set(block, indexBlock(block, read, opts.words)).get(block)!;
      for (const i of sharing(f)) {
        const c = block[i];
        if (c.id === f.id || readingsApart(f, c)) continue;
        if (read.key(c) === fKey) {
          propose(f, c, 'identical');
          continue;
        }
        const shared = read.numbers(c).filter((n) => fNums.some((m) => sameNumber(n, m)));
        if (shared.length > 0) propose(f, c, `数字相同 ${shared.slice(0, 3).map((n) => `${n.value}${n.unit}`).join('、')}`, { shared: shared.length });
        else if (opts.words) {
          const alike = alikeWording(read.wording(f), read.wording(c));
          if (alike !== null) propose(f, c, '措辞重叠', { similarity: alike });
        }
      }
    }
    await opts.pause();
  }
}

/** A claim near another by embedding, and their cosine. */
interface Near {
  claim_id: string;
  sim: number;
}

/**
 * What one similarity query weighs: at most this many pairs (claims × the
 * claims each is compared with; with 1024 dimensions up to 0.15 s on PGlite,
 * which answers on the event loop, and 0.03 s on Postgres), and at most this
 * many claims to compare with, whose vectors (up to 3072 dimensions) then stay
 * within work_mem's default 4 MB.
 */
const NEAR_PAIRS_PER_QUERY = 25_000;
const NEAR_ROWS_PER_QUERY = 400;

/**
 * Each focus claim's five nearest claims by embedding among the claims of its
 * blocks (blocksOf), those at `threshold` or above, nearest first.
 *
 * One query per claim, binding the claim's whole block as an id array, made
 * finance's nightly run (2026-10-26) send 485,512 queries and 547 million ids,
 * and fetch both vectors of every comparison out of line (TOAST) twice. Here
 * claims are compared in batches with a slice of their block: its ids bound
 * and its vectors read once per query, each distance worked out once, small
 * blocks sharing a query. A claim's nearest in each slice of its block, and in
 * its swapped group (a block of its own), are then merged.
 *
 * Equal distances go to the lower claim id; the per-claim query left them to
 * its sort, over rows in the order of its plan (on Postgres, for a big block, a
 * parallel scan).
 */
async function nearClaims(
  store: Store,
  focus: ClaimLite[],
  blocksOf: (f: ClaimLite) => ClaimLite[][],
  opts: { threshold: number; pause: () => Promise<void> },
): Promise<Map<ClaimLite, Near[]>> {
  // the focus claims of each block. A swapped group shares no claim with the
  // subject's block, or lies within it when subject and object are one entity.
  const members = new Map<ClaimLite[], ClaimLite[]>();
  for (const f of focus) {
    const [own, swapped] = blocksOf(f);
    for (const block of swapped && f.object !== f.subject ? [own, swapped] : [own]) {
      (members.get(block) ?? members.set(block, []).get(block)!).push(f);
    }
  }

  const near = new Map<ClaimLite, Near[]>();
  // a query compares each of its claims with the claims of its piece: a slice of a block
  let batch = { claims: [] as ClaimLite[], pieces: [] as number[], keys: [] as string[], ids: [] as string[], idPieces: [] as number[], idKeys: [] as string[], next: 0 };
  const keyOf = perStatement(statementKey);
  const flush = async () => {
    await opts.pause();
    const rows = await store.query<{ ord: number; claim_id: string; sim: number }>(
      // the vectors are read once (subvector copies one whole; the stored ones are
      // kept out of line), OFFSET 0 keeps each distance a column computed once, and
      // only the nearest at the threshold come back (a NaN cosine never reaches it)
      `WITH focus AS MATERIALIZED (
         SELECT f.ord, f.piece, f.id, f.k, subvector(e.embedding, 1, $5::int) AS v
         FROM unnest($1::text[], $2::int[], $7::text[]) WITH ORDINALITY AS f(id, piece, k, ord)
         JOIN claim_embeddings e ON e.claim_id = f.id
       ), block AS MATERIALIZED (
         SELECT x.piece, x.k, e.claim_id, subvector(e.embedding, 1, $5::int) AS v
         FROM unnest($3::text[], $4::int[], $8::text[]) AS x(id, piece, k)
         JOIN claim_embeddings e ON e.claim_id = x.id
       )
       SELECT a.ord::int AS ord, n.claim_id, n.sim
       FROM focus a CROSS JOIN LATERAL (
         SELECT s.claim_id, s.d, (1 - s.d)::float AS sim
         FROM (SELECT b.claim_id, a.v <=> b.v AS d FROM block b WHERE b.piece = a.piece AND b.claim_id <> a.id AND b.k <> a.k OFFSET 0) s
         ORDER BY s.d, s.claim_id COLLATE "C" LIMIT 5
       ) n
       WHERE n.sim >= $6::float8 AND n.sim <> 'NaN'
       ORDER BY a.ord, n.d, n.claim_id COLLATE "C"`,
      [batch.claims.map((c) => c.id), batch.pieces, batch.ids, batch.idPieces, store.embeddingDim, opts.threshold, batch.keys, batch.idKeys],
    );
    for (const r of rows) {
      const f = batch.claims[r.ord - 1];
      (near.get(f) ?? near.set(f, []).get(f)!).push({ claim_id: r.claim_id, sim: r.sim });
    }
    batch = { claims: [], pieces: [], keys: [], ids: [], idPieces: [], idKeys: [], next: 0 };
  };
  for (const [whole, claims] of members) {
    if (whole.length === 1 && claims[0] === whole[0]) continue;
    // one claim per wording: a statement repeated k times (a reading's weekly twins, at cosine 1)
    // would fill a claim's five places and keep its real neighbours away. A claim never meets its
    // own wording here; the text candidates bring identical statements up.
    const seen = new Set<string>();
    const block = whole.filter((c) => !seen.has(keyOf(c)) && Boolean(seen.add(keyOf(c))));
    for (let j = 0; j < block.length; j += NEAR_ROWS_PER_QUERY) {
      const slice = block.slice(j, j + NEAR_ROWS_PER_QUERY);
      const per = Math.max(1, Math.floor(NEAR_PAIRS_PER_QUERY / slice.length));
      for (let i = 0; i < claims.length; i += per) {
        const part = claims.slice(i, i + per);
        const ids = batch.ids.length + slice.length;
        if (batch.claims.length > 0 && ((batch.claims.length + part.length) * ids > NEAR_PAIRS_PER_QUERY || ids > NEAR_ROWS_PER_QUERY)) await flush();
        const piece = batch.next++;
        for (const f of part) {
          batch.claims.push(f);
          batch.pieces.push(piece);
          batch.keys.push(keyOf(f));
        }
        for (const c of slice) {
          batch.ids.push(c.id);
          batch.idPieces.push(piece);
          batch.idKeys.push(keyOf(c));
        }
      }
    }
  }
  if (batch.claims.length > 0) await flush();

  // a claim compared in several pieces keeps the five nearest of them all, ordered as the queries order them
  for (const list of near.values()) {
    if (list.length < 2) continue;
    list.sort((x, y) => y.sim - x.sim || (x.claim_id < y.claim_id ? -1 : x.claim_id > y.claim_id ? 1 : 0));
    list.length = Math.min(list.length, 5);
  }
  return near;
}

const DAY_MS = 86_400_000;

/**
 * The last instant an event date may stand for. Only an event's start is
 * stored (dateStart: "2025-W37" → Monday 8 September, "2025-09" → the 1st,
 * "2025Q3" → 1 July, "2025" → 1 January), so it is read as the coarsest period
 * that starts there: 1 January or 1 July a year (or its second half), 1 April
 * or 1 October a quarter, another 1st a month, a Monday its week, else its day.
 * Wider than the source meant at worst — two such spans that miss each other
 * missed whatever precision the source wrote.
 */
export function eventSpanEnd(start: string): string {
  const d = new Date(start);
  const y = d.getUTCFullYear();
  const m = d.getUTCMonth();
  const midnight = d.getUTCHours() === 0 && d.getUTCMinutes() === 0 && d.getUTCSeconds() === 0 && d.getUTCMilliseconds() === 0;
  const endOf = (next: number) => new Date(next - 1).toISOString();
  if (midnight && d.getUTCDate() === 1) {
    if (m === 0 || m === 6) return endOf(Date.UTC(y + 1, 0, 1));
    if (m === 3 || m === 9) return endOf(Date.UTC(y, m + 3, 1));
    return endOf(Date.UTC(y, m + 1, 1));
  }
  const day = Date.UTC(y, m, d.getUTCDate());
  if (midnight && d.getUTCDay() === 1) return endOf(day + 7 * DAY_MS);
  return endOf(day + DAY_MS);
}

/** What a claim says of its own time: its validity window (open-ended without an end), else its event's span (eventSpanEnd), else nothing. */
export function ownSpan(c: Pick<ClaimLite, 'valid_from' | 'valid_to' | 'event_at'>): [string, string | null] | null {
  const from = toIso(c.valid_from);
  if (from) return [from, toIso(c.valid_to)];
  const event = toIso(c.event_at);
  return event ? [event, eventSpanEnd(event)] : null;
}

/**
 * The times the two claims state of themselves are both known and do not
 * meet: a validity window, or an event read as wide as its date allows
 * (ownSpan). A date only the document gives is not the claim's own and
 * settles nothing here (reportedApart reads those), and two single days side
 * by side are left to the judge. Exported for tests.
 */
export function datesApart(a: Pick<ClaimLite, 'valid_from' | 'valid_to' | 'event_at'>, b: Pick<ClaimLite, 'valid_from' | 'valid_to' | 'event_at'>): boolean {
  const sa = ownSpan(a);
  const sb = ownSpan(b);
  if (!sa || !sb) return false;
  const [first, second] = sa[0] <= sb[0] ? [sa, sb] : [sb, sa];
  if (!first[1] || first[1] >= second[0]) return false;
  // two single days side by side are how two sources date one figure (published on the 8th,
  // reported on the 9th): too near to call two times without the judge
  const days = (x: [string, string | null]) => (Date.parse(x[1] ?? x[0]) - Date.parse(x[0])) / DAY_MS;
  const gap = (Date.parse(second[0]) - Date.parse(first[1])) / DAY_MS;
  return !(gap < 1 && days(first) < 1 && days(second) < 1);
}

/** A year a statement names, which periodsOf reads instead. */
const NAMED_YEAR = /(?<![\d.])(?:20\d{2}|\d{2}\s*年)|fy\s*\d{2}|\d[qh]\d{2}/i;
const MONTH = /(?<![\d.])(\d{1,2})\s*月/g;
/** A tenor or a span of months, which is no time at all: 3月期 Shibor, 6个月期, 3个月内. */
const MONTH_SPAN = /(?<![\d.])\d{1,2}\s*个?\s*月\s*期|(?<![\d.])\d{1,2}\s*个\s*月/g;
/** The month of the document that reports the fact: 5月月报, 4月份周报, 10月报告. */
const REPORT_MONTH = /(?<![\d.])(\d{1,2})\s*月份?\s*(?:月报|周报|报告|简报|报)/g;
/** A time besides months: a quarter, a half, a numbered or relative week, a relative year. */
const OTHER_TIME = /[一二三四1-4]\s*季度|[上下本]季度|\bq[1-4]|[1-4]\s*q\b|\bh[12]\b|[上下]半年|第\s*\d{1,3}\s*周|\bw\d{1,2}\b|[上下本]周|周[前后]|[去今明前]年/i;

/**
 * The months of the year a statement names as the time of its fact, without a
 * year ("8月五部平台组在岗人数为6人", "4月上线"); empty when it names a year (periodsOf
 * reads those). A tenor (3月期) is no time. The month of the report that states
 * the fact (5月月报) is the fact's time only for a measured state (`measure`: the
 * claim gives an attribute's value) whose statement names no other time:
 * "4月月报列示在岗人数为7人" is April's headcount, but "5月月报列示Orion已于第18周上线"
 * and "4月月报列示一季度营收为3亿元" speak of week 18 and of Q1, whichever report says so.
 * Exported for tests.
 */
export function yearlessMonthsOf(s: string, measure = false): Set<number> {
  const text = s.normalize('NFKC').replace(MONTH_SPAN, ' ');
  if (NAMED_YEAR.test(text)) return new Set();
  const out = new Set<number>();
  const add = (m: string) => {
    const n = Number(m);
    if (n >= 1 && n <= 12) out.add(n);
  };
  const reports = [...text.matchAll(REPORT_MONTH)].map((m) => m[1]);
  const rest = text.replace(REPORT_MONTH, ' ');
  if (OTHER_TIME.test(rest)) return new Set();
  for (const m of rest.matchAll(MONTH)) add(m[1]);
  if (out.size === 0 && measure) for (const m of reports) add(m);
  return out;
}

/** Words of a plan or a target, whose month is the one aimed at. */
const PLAN = /计划|预计|预期|目标|拟于|拟在|将于|将在|定于|推迟|延期|延后|顺延|提前|改期|调整至|调整为|有望|\bplan|\bexpect|\btarget|\bdelay|\bpostpone|\bscheduled\b/i;

/** The month of the year a claim's own window lies in, when it lies in one. */
function windowMonth(c: Pick<ClaimLite, 'valid_from' | 'valid_to'>): Set<number> {
  const from = toIso(c.valid_from);
  const to = toIso(c.valid_to);
  return from && to && from.slice(0, 7) === to.slice(0, 7) ? new Set([Number(from.slice(5, 7))]) : new Set();
}

/**
 * Two claims whose months of the year miss each other, at least one of them
 * named in the statement without a year (yearlessMonthsOf): an April and an
 * October are two times whatever their years. The other side may give its
 * month by a window inside one month. Where a month is only a report's, the
 * two must give other figures (the same figure in two monthly reports may be
 * one fact restated). A forecast is left out: its time is the
 * one it foresees, which its statement's month need not be. `monthsOf` reads a
 * statement once per audit (a memo of yearlessMonthsOf). Exported for tests.
 */
export function monthsApart(
  a: Pick<ClaimLite, 'statement' | 'kind' | 'valid_from' | 'valid_to' | 'attribute'>,
  b: Pick<ClaimLite, 'statement' | 'kind' | 'valid_from' | 'valid_to' | 'attribute'>,
  monthsOf: (statement: string, measure: boolean) => Set<number> = yearlessMonthsOf,
): boolean {
  if (a.kind === 'prediction' || b.kind === 'prediction') return false;
  // a plan or target names the time it aims at, which moves when the plan does: 计划6月上线 / 推迟至8月
  // is a change of plan, the judge's to see, not two times
  if (PLAN.test(a.statement) || PLAN.test(b.statement)) return false;
  const na = monthsOf(a.statement, Boolean(a.attribute));
  const nb = monthsOf(b.statement, Boolean(b.attribute));
  if (na.size === 0 && nb.size === 0) return false;
  // a month that only a report gives ("4月月报列示注册资本为5000万元") says when the report was, not when
  // the figure held: with the same figures on both sides, the two reports may well state one fact
  const fromReport = (s: string) => monthsOf(s, false).size === 0;
  const figures = (s: string) => (s.normalize('NFKC').replace(REPORT_MONTH, ' ').match(/\d+(?:\.\d+)?/g) ?? []).join('|');
  if ((fromReport(a.statement) || fromReport(b.statement)) && figures(a.statement) === figures(b.statement)) return false;
  const ma = na.size ? na : windowMonth(a);
  const mb = nb.size ? nb : windowMonth(b);
  if (ma.size === 0 || mb.size === 0) return false;
  for (const m of ma) if (mb.has(m)) return false;
  return true;
}

/**
 * A pair's relation by claim state alone, or null when the state does not
 * settle it: same subject, attribute, object and kind on other effective
 * days → different_time (a series); on one day with the same value → same.
 * One day with two values is a real disagreement or a misreading: the judge's.
 */
export function seriesRelation(
  a: Pick<ClaimLite, 'subject' | 'object' | 'kind' | 'attribute' | 'value_num' | 'value_text' | 'unit' | 'eff'> & Partial<Pick<ClaimLite, 'object_name' | 'object_type' | 'statement' | 'subject_name' | 'basis'>>,
  b: Pick<ClaimLite, 'subject' | 'object' | 'kind' | 'attribute' | 'value_num' | 'value_text' | 'unit' | 'eff'> & Partial<Pick<ClaimLite, 'object_name' | 'object_type' | 'statement' | 'subject_name' | 'basis'>>,
): 'different_time' | 'same' | null {
  if (!a.attribute || a.attribute !== b.attribute || a.subject !== b.subject || a.kind !== b.kind) return null;
  if (basisKey(a.basis) !== basisKey(b.basis)) return null;
  // each one's object, else what its statement is about, settled against the other's (settleSeriesObjects)
  const read = [a, b].map((c) => {
    const object = seriesObject(c.attribute, { id: c.object, name: c.object_name, type: c.object_type }, c.value_text);
    const about = object || !c.statement ? '' : statementObject(c.statement, c.attribute, c.subject_name ? [c.subject_name] : [], c.value_text);
    return { statement: c.statement ?? '', object, about, name: c.object_name };
  });
  const objects = read.flatMap((r) => (r.object && r.name ? [{ key: r.object, names: [r.name] }] : []));
  const [ka, kb] = isTextKey(a.attribute) ? settleSeriesObjects(read, objects) : read.map((r) => r.object);
  if (ka !== kb) return null;
  const da = toDateString(a.eff);
  const db = toDateString(b.eff);
  if (!da || !db) return null;
  if (da !== db) return 'different_time';
  // one claim reworded only toward one object: two objects' claims are never merged by rule
  if ((a.object ?? '') !== (b.object ?? '')) return null;
  const va = { valueNum: a.value_num, valueText: a.value_text, unit: a.unit };
  const vb = { valueNum: b.value_num, valueText: b.value_text, unit: b.unit };
  return sameValue(va, vb) ? 'same' : null;
}

/** A bare figure: "第7批", "3 次", "7 人" — a number with a unit or a counter, or alone. */
const FIGURE = /\d+(?:\.\d+)?/g;

/**
 * Two claims only their documents date (none states a date or names a
 * period), from days apart, whose figures differ: a weekly report's "陈伟迁移
 * 历史数据第7批" and "…第2批" are two weeks' work, not one claim twice.
 * Exported for tests.
 */
export function reportedApart(
  a: Pick<ClaimLite, 'statement' | 'date_source' | 'eff'>,
  b: Pick<ClaimLite, 'statement' | 'date_source' | 'eff'>,
  na: KeyNumber[] = numbersOf(a.statement),
  nb: KeyNumber[] = numbersOf(b.statement),
  pa: [number, number][] = periodsOf(a.statement),
  pb: [number, number][] = periodsOf(b.statement),
): boolean {
  if (a.date_source !== 'document' || b.date_source !== 'document') return false;
  const da = toDateString(a.eff);
  const db = toDateString(b.eff);
  if (!da || !db || da === db || pa.length > 0 || pb.length > 0) return false;
  if (na.length > 0 && nb.length > 0) return !numbersWithin(na, nb) || !numbersWithin(nb, na);
  const fa = a.statement.normalize('NFKC').match(FIGURE) ?? [];
  const fb = b.statement.normalize('NFKC').match(FIGURE) ?? [];
  return fa.length > 0 && fb.length > 0 && fa.join('|') !== fb.join('|');
}

/* --------------------------------- the audit -------------------------------- */

/**
 * Claims one batch of the audit holds at once: whole subjects (a subject with
 * more is a batch of its own) and the swapped groups their claims name.
 *
 * The audit used to read every representative claim into one array, in a
 * nightly run and in a review after extraction alike — the review needs a few
 * hundred claims' subjects — and keep it, with the readings and indexes over
 * it, until the judge had answered (up to server.remote.callDeadlineMinutes a
 * call). On finance (2026-11-13: 1,105,684 such claims) a review held 1 GB of
 * heap that way and a nightly run 3.4 GB; the nightly run started beside a
 * review that was waiting for its judge, and the server died at its 4 GB heap
 * limit (03:25). Claims are only ever compared within a subject, so a batch of
 * subjects is audited and let go before the next is read, and only the pairs
 * the judge will be shown wait for it: 0.1 GB for that review, 0.4 GB at night.
 */
export const CLAIMS_PER_BATCH = 40_000;

/** Every representative claim that takes part, with its canonical subject / object; narrowed by the caller. */
const CLAIM_SELECT = `SELECT c.id, c.subject_id, COALESCE(se.canonical_id, c.subject_id) AS subject, COALESCE(oe.canonical_id, c.object_id) AS object,
            oe.name AS object_name, oe.type AS object_type, se.name AS subject_name, c.statement, c.status, c.kind, c.type, c.valid_from, c.valid_to, c.event_at, c.observed_at,
            c.evidence_count, (SELECT count(*)::int FROM claims m WHERE m.canonical_id = c.id) AS members,
            c.tx_from, s.key AS source_path, c.chunk_id,
           COALESCE(ak.canonical, c.attribute) AS attribute, c.basis, c.value_num, c.value_text, c.unit,
            COALESCE(c.effective_at, c.event_at, c.valid_from, c.observed_at) AS eff,
            COALESCE(c.date_source, CASE WHEN c.event_at IS NOT NULL OR c.valid_from IS NOT NULL THEN 'stated' WHEN c.observed_at IS NOT NULL THEN 'document' END) AS date_source
     FROM claims c
     JOIN entities se ON se.id = c.subject_id
     LEFT JOIN entities oe ON oe.id = c.object_id
     LEFT JOIN scopes s ON s.id = c.primary_scope_id
     LEFT JOIN claim_attribute_keys ak ON ak.subject_id = c.subject_id AND ak.attribute = c.attribute
     WHERE c.tx_to IS NULL AND c.canonical_id IS NULL AND c.status <> 'absent'`;

/**
 * The canonical subjects of the representative claims — every one, or with
 * `focus` those of the focus claims — packed in id order into batches of at
 * most `size` claims; a subject with more claims than that is a batch alone.
 * Read as one row per subject: ids and a count, never the claims.
 */
export async function claimSubjectBatches(store: Store, opts: { focus?: string[]; size?: number } = {}): Promise<SubjectBatch[]> {
  const size = opts.size ?? CLAIMS_PER_BATCH;
  const live = `c.tx_to IS NULL AND c.canonical_id IS NULL AND c.status <> 'absent'`;
  let rows: { subject_id: string; subject: string; n: number }[];
  if (opts.focus) {
    const subjects = (await store.query<{ subject: string }>(
      `SELECT DISTINCT COALESCE(se.canonical_id, c.subject_id) AS subject
       FROM claims c JOIN entities se ON se.id = c.subject_id
       WHERE c.id = ANY($1::text[]) AND ${live}`,
      [[...new Set(opts.focus)]],
    )).map((r) => r.subject);
    if (subjects.length === 0) return [];
    // through the entities that stand for those subjects, so the claims come by their subject index
    const wanted = new Set(subjects);
    rows = (await store.query<{ subject_id: string; subject: string; n: number }>(
      `SELECT c.subject_id, COALESCE(se.canonical_id, se.id) AS subject, count(*)::int AS n
       FROM entities se JOIN claims c ON c.subject_id = se.id
       WHERE (se.id = ANY($1::text[]) OR se.canonical_id = ANY($1::text[])) AND ${live}
       GROUP BY 1, 2`,
      [subjects],
    )).filter((r) => wanted.has(r.subject));
  } else {
    rows = await store.query<{ subject_id: string; subject: string; n: number }>(
      `SELECT c.subject_id, COALESCE(se.canonical_id, c.subject_id) AS subject, count(*)::int AS n
       FROM claims c JOIN entities se ON se.id = c.subject_id
       WHERE ${live}
       GROUP BY 1, 2`,
    );
  }
  return packSubjectBatches(rows, size);
}

/**
 * A batch's claims: `own`, every claim of its subjects, and `swapped`, the
 * claims of other subjects that mirror one of its claims in focus (subject and
 * object the other way round) — the second group such a claim is compared in.
 */
async function loadClaimBatch(store: Store, batch: SubjectBatch, focusIds: Set<string> | null): Promise<{ own: ClaimLite[]; swapped: ClaimLite[] }> {
  const own = await store.query<ClaimLite>(`${CLAIM_SELECT} AND c.subject_id = ANY($1::text[])`, [batch.subjectIds]);
  // a mirror inside the batch is among `own` already
  const mirrors = new Map<string, [subject: string, object: string]>();
  for (const c of own) {
    if (!c.object || batch.subjects.has(c.object) || (focusIds && !focusIds.has(c.id))) continue;
    mirrors.set(`${c.object}|${c.subject}`, [c.object, c.subject]);
  }
  if (mirrors.size === 0) return { own, swapped: [] };
  const pairs = [...mirrors.values()];
  const swapped = await store.query<ClaimLite>(
    // by the entities that stand for either side, so the claims come by their object and subject indexes
    `${CLAIM_SELECT}
       AND c.object_id IN (SELECT id FROM entities WHERE id = ANY($1::text[]) OR canonical_id = ANY($1::text[]))
       AND c.subject_id IN (SELECT id FROM entities WHERE id = ANY($2::text[]) OR canonical_id = ANY($2::text[]))
       AND (COALESCE(se.canonical_id, c.subject_id), COALESCE(oe.canonical_id, c.object_id)) IN (SELECT m.s, m.o FROM unnest($3::text[], $4::text[]) AS m(s, o))`,
    [[...batch.subjects], [...new Set(pairs.map(([s]) => s))], pairs.map(([s]) => s), pairs.map(([, o]) => o)],
  );
  return { own, swapped };
}

function statementBigramJaccard(left: string, right: string): number {
  const norm = (text: string) => text.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '');
  const leftNorm = norm(left);
  const rightNorm = norm(right);
  if (!leftNorm || !rightNorm) return 0;
  if (leftNorm === rightNorm) return 1;
  if (leftNorm.length < 2 || rightNorm.length < 2) return 0;
  const bigrams = (text: string) => {
    const set = new Set<string>();
    for (let idx = 0; idx < text.length - 1; idx++) set.add(text.slice(idx, idx + 2));
    return set;
  };
  const setA = bigrams(leftNorm);
  const setB = bigrams(rightNorm);
  let overlap = 0;
  for (const gram of setA) if (setB.has(gram)) overlap++;
  const union = setA.size + setB.size - overlap;
  return union > 0 ? overlap / union : 0;
}

function rawDigitSignature(statement: string): string {
  return (statement.normalize('NFKC').match(/\d+(?:\.\d+)?/g) ?? []).join('|');
}

export async function auditDuplicateClaims(
  /** `judge`: where the judge calls go (src/work/judge.ts); absent, the Judge route `llm`, one call at a time. */
  ctx: { store: Store; embedder: EmbeddingProvider; config: KnodeConfig; llm?: LlmClient; judge?: JudgeRunner },
  opts: ClaimDedupeOptions = {},
): Promise<ClaimDedupeStats> {
  const { store, config } = ctx;
  const progress = opts.onProgress ?? (() => {});
  const stats: ClaimDedupeStats = { candidates: 0, identical: 0, differentTime: 0, series: 0, sameValue: 0, readingsApart: 0, pendingRekey: 0, judged: 0, deferred: 0, merged: 0, suggested: 0, conflicts: 0, embedded: 0, reanchored: 0, leftToPerson: 0 };
  const mode = config.review?.claimMerge ?? 'auto';
  if (mode === 'off') return stats;
  const minConfidence = config.review?.claimMergeMinConfidence ?? 0.9;
  const baseMaxJudged = Math.max(0, config.review?.claimMergeMaxJudgedPerRun ?? 1200);
  const maxJudged = opts.focus?.length
    ? Math.min(baseMaxJudged, Math.max(0, opts.focusMaxJudged ?? 120))
    : baseMaxJudged;
  const llmMin = config.review?.llmMinConfidence ?? 0.6;
  const threshold = opts.threshold ?? 0.85;
  const numberThreshold = opts.numberThreshold ?? 0.7;

  // a workspace written before weekly readings had ids of their own moves a step at a time, and
  // until a claim has moved no rule or judge decides about it: a new week's reading must not be
  // merged into an old claim that still holds that week
  if ((opts.rekeyLimit ?? 2000) > 0) await rekeyWeeklyReadings(store, { limit: opts.rekeyLimit ?? 2000, onProgress: progress });
  const rekey = await rekeyState(store);
  if (!opts.focus) stats.reanchored = await reanchorClaimGroups(store, { onProgress: progress });

  // the subjects to audit, a batch at a time (CLAIMS_PER_BATCH): every one at night, the focus claims' otherwise
  const batches = await claimSubjectBatches(store, { focus: opts.focus, size: opts.claimsPerBatch });
  if (batches.length === 0) return stats;
  const focusIds = opts.focus ? new Set(opts.focus) : null;
  // the nightly run covers every claim: its long loops let the server answer in between (with
  // PGlite, which answers queries on the event loop, a run of queries holds it as well)
  const pause = breather();
  const realVectors = config.embedding.provider !== 'local' && ctx.embedder.model !== 'local-hash-v1';
  const judge = ctx.judge ?? (ctx.llm ? directJudge(ctx.llm, config.review?.directConcurrency ?? 1) : null);
  const judging = Boolean(judge?.enabled);

  /* what outlives a batch: the merges made so far, and the pairs waiting for the judge */
  const repOf = new Map<string, string>();
  const reps = new Map<string, ClaimLite>();
  // at most maxJudged of them are sent, so no more than a few times that many are kept
  let waiting = new Map<string, Pair>();
  // a pair of two subjects comes up in both their batches: counted once
  const mirrored = new Set<string>();
  /** Pairs only the judge can settle, whether or not they were kept for it. */
  let forJudge = 0;
  let embedding = true;

  /** A claim merged earlier in this run answers through its representative. */
  const current = (c: ClaimLite): ClaimLite => {
    let id = c.id;
    while (repOf.has(id)) id = repOf.get(id)!;
    return id === c.id ? c : reps.get(id) ?? c;
  };

  /** Act on verdicts: remember each, merge, suggest or flag. */
  const act = async (outcomes: { pair: Pair; verdict: Verdict }[]): Promise<void> => {
    for (const { pair, verdict } of outcomes) {
      await pause();
      await rememberVerdict(store, pair, verdict);
      const { relation, confidence } = verdict;
      if (relation === 'same' || relation === 'contains') {
        const identical = verdict.model === 'rule';
        const a = current(pair.a);
        const b = current(pair.b);
        if (a.id === b.id) continue;
        const [keep, fold] = representative({ ...pair, a, b }, verdict);
        // a remote model outside server.remote.judgeModels advises; a person decides
        const confident = mode === 'auto' && confidence >= minConfidence && pair.guards.length === 0;
        const decides = verdictMayDecide(config, verdict.model);
        if (confident && !decides && !identical) stats.leftToPerson++;
        const auto = identical || (confident && decides);
        if (auto) {
          try {
            await applyClaimMerge(store, {
              claimId: fold.id,
              canonicalId: keep.id,
              kind: relation === 'contains' ? 'contains' : 'same_as',
              reason: identical ? '规范化后逐字相同' : `judge ${confidence.toFixed(2)}: ${verdict.reason}`,
              confidence,
              actor: identical ? 'claim-dedupe' : 'llm-judge',
            });
            repOf.set(fold.id, keep.id);
            reps.set(keep.id, keep);
            keep.members += fold.members + 1;
            fold.members = 0;
            stats.merged++;
            continue;
          } catch (err) {
            progress(`claims: merge failed for ${fold.id}: ${err instanceof Error ? err.message : err}`);
          }
        }
        if (confidence >= llmMin) {
          await fileMergeSuggestion(store, pair, verdict, keep, fold);
          stats.suggested++;
        }
      } else if (relation === 'conflict' && confidence >= llmMin) {
        // filed between representatives: two wordings of one side are one contradiction
        const a = current(pair.a);
        const b = current(pair.b);
        if (a.id !== b.id && (await fileConflict(store, { ...pair, a, b }, verdict))) stats.conflicts++;
      }
    }
  };

  for (const batch of batches) {
    await pause();
    const { own, swapped } = await loadClaimBatch(store, batch, focusIds);
    const focus = focusIds ? own.filter((c) => focusIds.has(c.id)) : own;
    if (focus.length === 0) continue;
    const byId = new Map<string, ClaimLite>();
    for (const c of swapped) byId.set(c.id, c);
    for (const c of own) byId.set(c.id, c);
    const bySubject = new Map<string, ClaimLite[]>();
    const bySwapped = new Map<string, ClaimLite[]>();
    for (const c of own) (bySubject.get(c.subject) ?? bySubject.set(c.subject, []).get(c.subject)!).push(c);
    for (const c of byId.values()) {
      if (!c.object) continue;
      const k = `${c.object}|${c.subject}`;
      (bySwapped.get(k) ?? bySwapped.set(k, []).get(k)!).push(c);
    }
    /** The groups a claim is compared within: its subject's claims, and the claims with subject and object swapped. */
    const blocksOf = (f: ClaimLite): ClaimLite[][] => {
      const mirror = f.object ? bySwapped.get(`${f.subject}|${f.object}`) : undefined;
      return mirror ? [bySubject.get(f.subject)!, mirror] : [bySubject.get(f.subject)!];
    };

    /* candidates from text alone */
    const pairs = new Map<string, Pair>();
    const propose: Propose = (a, b, why, score = {}) => {
      const id = claimPairId(a.id, b.id);
      const pair = pairs.get(id) ?? pairs.set(id, { id, a, b, why: [], similarity: 0, cosine: 0, shared: 0, guards: [] }).get(id)!;
      if (!pair.why.includes(why)) pair.why.push(why);
      pair.similarity = Math.max(pair.similarity, score.similarity ?? 0);
      pair.shared = Math.max(pair.shared, score.shared ?? 0);
    };
    await textCandidates(focus, blocksOf, propose, { words: !realVectors, pause });

    /* candidates from embeddings: nearest claims of the same subject */
    if (realVectors) {
      // a block's claims once, however many of them are in focus
      const needed = new Set<string>();
      const listed = new Set<ClaimLite[]>();
      for (const f of focus) {
        const blocks = blocksOf(f);
        if (!blocks.some((b) => b.some((c) => c.id !== f.id))) continue;
        needed.add(f.id);
        for (const b of blocks) {
          if (listed.has(b)) continue;
          listed.add(b);
          for (const c of b) needed.add(c.id);
        }
      }
      // an embedder that failed is not asked again this run: the claims without a vector wait for the next
      if (embedding) {
        const made = await ensureClaimEmbeddings(store, ctx.embedder, [...needed].map((id) => byId.get(id)!).filter(Boolean), progress);
        stats.embedded += made.embedded;
        if (made.failed) embedding = false;
      }
      const near = await nearClaims(store, focus, blocksOf, { threshold, pause });
      for (const f of focus) {
        await pause();
        for (const r of near.get(f) ?? []) {
          const other = byId.get(r.claim_id);
          if (other) propose(f, other, `语义相似度 ${r.sim.toFixed(2)}`, { similarity: r.sim });
        }
      }

      // A shared number lowers the cosine bar instead of replacing it: on finance's judged
      // pairs (2026-10-19), those it alone brought up gave 3 merges, suggestions or
      // contradictions in 8,527 below cosine 0.70, and 137 in 7,304 from 0.70 to 0.85.
      // A claim with no vector yet (its embedding failed) waits for one.
      const numberOnly = [...pairs.values()].filter((p) => p.similarity === 0 && !p.why.includes('identical'));
      for (let i = 0; i < numberOnly.length; i += 5000) {
        const slice = numberOnly.slice(i, i + 5000);
        const rows = await store.query<{ a: string; b: string; sim: number }>(
          `SELECT x.a, x.b, (1 - (ea.embedding <=> eb.embedding))::float AS sim
           FROM unnest($1::text[], $2::text[]) AS x(a, b)
           JOIN claim_embeddings ea ON ea.claim_id = x.a JOIN claim_embeddings eb ON eb.claim_id = x.b`,
          [slice.map((p) => p.a.id), slice.map((p) => p.b.id)],
        );
        for (const r of rows) pairs.get(claimPairId(r.a, r.b))!.cosine = r.sim;
      }
      for (const p of numberOnly) if (p.cosine < numberThreshold) pairs.delete(p.id);
    }
    const again = new Set<string>();
    for (const p of pairs.values()) {
      if (swapped.length > 0 && p.a.subject !== p.b.subject) {
        if (mirrored.has(p.id)) {
          again.add(p.id);
          continue;
        }
        mirrored.add(p.id);
      }
      stats.candidates++;
    }
    if (pairs.size === 0) continue;

    /* pairs already decided: a remembered verdict, or a person's answer to a suggestion */
    // one array parameter: a nightly run brings up more pairs than a statement can bind (65,535)
    const ids = [...pairs.keys()];
    const decided = new Set([
      ...(await store.query<{ pair_id: string }>(`SELECT pair_id FROM claim_pair_verdicts WHERE pair_id = ANY($1::text[])`, [ids])).map((r) => r.pair_id),
      ...(await store.query<{ id: string }>(`SELECT id FROM suggestions WHERE id = ANY($1::text[]) AND status IN ('accepted', 'rejected')`, [ids])).map((r) => r.id),
    ]);

    const outcomes: { pair: Pair; verdict: Verdict }[] = [];
    const numbersIn = perStatement(numbersOf);
    const periodsIn = perStatement(periodsOf);
    const negatedIn = perStatement(negated);
    const monthMemo = new Map<string, Set<number>>();
    const monthsIn = (statement: string, measure: boolean): Set<number> => {
      const k = `${measure ? 1 : 0}${statement}`;
      let v = monthMemo.get(k);
      if (!v) monthMemo.set(k, (v = yearlessMonthsOf(statement, measure)));
      return v;
    };
    for (const pair of pairs.values()) {
      await pause();
      if (decided.has(pair.id)) continue;
      const { a, b } = pair;
      if (pendingRekey(rekey, a, Boolean(keyedWeek(a))) || pendingRekey(rekey, b, Boolean(keyedWeek(b)))) {
        stats.pendingRekey++;
        continue;
      }
      // readings of other weeks are two claims by construction, however they came up (keyedWeek)
      if (readingsApart(a, b)) {
        stats.readingsApart++;
        continue;
      }
      // one wording is one claim only where neither side is a weekly reading: a reading and an
      // older claim of the same words (several weeks folded, or dated otherwise) go to the rules below
      if (pair.why.includes('identical') && (opts.stateRules === false || (!keyedWeek(a) && !keyedWeek(b)))) {
        if (opts.stateRules !== false && datesApart(a, b)) {
          outcomes.push({ pair, verdict: { relation: 'different_time', keep: null, confidence: 1, reason: '同一说法、不同时点', model: 'rule' } });
          stats.differentTime++;
          continue;
        }
        outcomes.push({ pair, verdict: { relation: 'same', keep: null, confidence: 1, reason: '规范化后逐字相同', model: 'rule' } });
        stats.identical++;
        continue;
      }
      // claim state settles a series without a model: one subject's attribute on other dates is
      // its history, not a duplicate; on one date with one value it is the same claim reworded
      const series = opts.stateRules === false ? null : seriesRelation(a, b);
      if (series === 'different_time') {
        outcomes.push({ pair, verdict: { relation: 'different_time', keep: null, confidence: 1, reason: '同一属性的不同时点', model: 'rule' } });
        stats.differentTime++;
        stats.series++;
        continue;
      }
      if (series === 'same') {
        outcomes.push({ pair, verdict: { relation: 'same', keep: null, confidence: 1, reason: '同一属性、同一日期、同一数值', model: 'rule' } });
        stats.sameValue++;
        continue;
      }
      // two reports of other days giving other figures, neither naming its period: readings at two times
      if (opts.stateRules !== false && reportedApart(a, b, numbersIn(a), numbersIn(b), periodsIn(a), periodsIn(b))) {
        outcomes.push({ pair, verdict: { relation: 'different_time', keep: null, confidence: 1, reason: '不同日期的报告、数字不同', model: 'rule' } });
        stats.differentTime++;
        stats.series++;
        continue;
      }
      if (datesApart(a, b) || periodsDisjoint(periodsIn(a), periodsIn(b)) || (opts.stateRules !== false && monthsApart(a, b, monthsIn))) {
        outcomes.push({ pair, verdict: { relation: 'different_time', keep: null, confidence: 1, reason: '时期不同', model: 'rule' } });
        stats.differentTime++;
        continue;
      }
      const na = numbersIn(a);
      const nb = numbersIn(b);
      const numbersMatch = (na.length === 0 && nb.length === 0) || (na.length > 0 && nb.length > 0 && numbersWithin(na, nb) && numbersWithin(nb, na));
      const digitsMatch = rawDigitSignature(a.statement) === rawDigitSignature(b.statement);
      // Mem0-style deterministic write-time consolidation: ultra-high cosine with identical polarity, kind, status and numbers merges without burning a judge call
      if (
        realVectors &&
        opts.stateRules !== false &&
        Math.max(pair.similarity, pair.cosine) >= 0.96 &&
        statementBigramJaccard(a.statement, b.statement) >= 0.65 &&
        a.kind === b.kind &&
        a.status === b.status &&
        negatedIn(a) === negatedIn(b) &&
        numbersMatch &&
        digitsMatch
      ) {
        outcomes.push({ pair, verdict: { relation: 'same', keep: null, confidence: 0.98, reason: '语义极高相似且数值/否定一致', model: 'rule' } });
        stats.identical++;
        continue;
      }
      // the judge's: kept only while there is a judge to show it to
      if (!judging) continue;
      if (!again.has(pair.id)) forJudge++;
      if (na.length > 0 && nb.length > 0 && !numbersWithin(na, nb) && !numbersWithin(nb, na)) pair.guards.push('数字不一致');
      if (negatedIn(a) !== negatedIn(b)) pair.guards.push('否定不一致');
      if ((a.status === 'fact' && b.status === 'disputed') || (a.status === 'disputed' && b.status === 'fact')) pair.guards.push('状态冲突');
      // a forecast and the result it foresaw, or a view and the fact it is about, are not one claim
      if (a.kind !== b.kind) pair.guards.push('性质不同');
      const seen = waiting.get(pair.id);
      if (seen) {
        // the same pair from its other subject's batch: what either side brought up counts
        for (const w of pair.why) if (!seen.why.includes(w)) seen.why.push(w);
        seen.similarity = Math.max(seen.similarity, pair.similarity);
        seen.cosine = Math.max(seen.cosine, pair.cosine);
        seen.shared = Math.max(seen.shared, pair.shared);
      } else waiting.set(pair.id, pair);
    }

    /* what the rules settled is acted on before the batch is let go; a claim merged here answers through its representative later */
    await act(outcomes);

    // judgeOrder is a total order: the first maxJudged of all pairs are among the first maxJudged so far
    if (waiting.size > Math.max(4 * maxJudged, 1000)) {
      waiting = new Map(judgeOrder([...waiting.values()]).slice(0, maxJudged).map((p) => [p.id, p]));
    }
  }

  /* the Judge stage, in batches, most promising first: at most claimMergeMaxJudgedPerRun pairs a run (the
     rule-settled ones above never wait), every batch offered at once (src/work/judge.ts) */
  if (forJudge > 0 && judge?.enabled) {
    const per = Math.max(1, opts.pairsPerCall ?? 12);
    const sent = judgeOrder([...waiting.values()]).slice(0, maxJudged);
    stats.deferred = forJudge - sent.length;
    waiting = new Map();
    const calls: Pair[][] = [];
    for (let i = 0; i < sent.length; i += per) calls.push(sent.slice(i, i + per));
    const excerpts = await chunkTexts(store, sent.flatMap((p) => [p.a.chunk_id, p.b.chunk_id]));
    const answers = calls.length ? await judge.run(calls.map((call) => judgeCall(call, excerpts))) : [];
    const outcomes: { pair: Pair; verdict: Verdict }[] = [];
    answers.forEach((answer, i) => {
      const call = calls[i];
      try {
        if (!answer.ok) throw new Error(answer.error);
        for (const [k, v] of verdictsOf(answer.text, answer.model, call)) {
          outcomes.push({ pair: call[k], verdict: v });
          stats.judged++;
        }
      } catch (err) {
        progress(`claims: judge failed for a batch of ${call.length}: ${err instanceof Error ? err.message : err}`);
      }
    });
    await act(outcomes);
  }

  if (stats.merged || stats.suggested || stats.conflicts || stats.deferred) {
    progress(`claims: ${stats.merged} merged, ${stats.suggested} merge suggestions, ${stats.conflicts} contradictions (${stats.candidates} pairs, ${stats.judged} judged${stats.deferred ? `, ${stats.deferred} left for later` : ''})`);
  }
  return stats;
}

/**
 * Pairs in the order the Judge stage takes them, so that a capped run spends
 * its calls where a verdict changes something: pairs the similarity signal
 * brought up before pairs that only share a number; then pairs no guard holds
 * back (only they can merge on the verdict); then the higher similarity (the
 * higher cosine, among pairs that only share a number), the more shared key
 * numbers, the newer claim; the pair id settles the rest. Ranking finance's
 * 28,974 judged pairs (2026-10-19) this way puts 681 of the 1,628 verdicts that
 * merged, suggested or flagged anything among the first 1,200; in the order
 * they were judged there were 141. Among the 7,304 that only shared a number
 * at cosine 0.70 or more, the first 500 by cosine hold 41 of their 137 such
 * verdicts; by shared numbers and age, 14.
 */
function judgeOrder(pairs: Pair[]): Pair[] {
  const newest = new Map(pairs.map((p) => {
    const a = toIso(p.a.tx_from) ?? '';
    const b = toIso(p.b.tx_from) ?? '';
    return [p.id, a > b ? a : b];
  }));
  const text = (x: string, y: string) => (x < y ? -1 : x > y ? 1 : 0);
  return [...pairs].sort((x, y) =>
    Number(y.similarity > 0) - Number(x.similarity > 0)
    || Number(x.guards.length > 0) - Number(y.guards.length > 0)
    || y.similarity - x.similarity
    || y.cosine - x.cosine
    || y.shared - x.shared
    || text(newest.get(y.id)!, newest.get(x.id)!)
    || text(x.id, y.id));
}

/** The representative of a pair: an established group keeps its own; else the judge's pick, more evidence, earlier. */
function representative(pair: Pair, verdict: Verdict): [keep: ClaimLite, fold: ClaimLite] {
  const { a, b } = pair;
  if (a.members !== b.members && (a.members > 0 || b.members > 0)) return a.members > b.members ? [a, b] : [b, a];
  if (verdict.keep === 'a') return [a, b];
  if (verdict.keep === 'b') return [b, a];
  if (a.evidence_count !== b.evidence_count) return a.evidence_count > b.evidence_count ? [a, b] : [b, a];
  const ta = toIso(a.tx_from) ?? '';
  const tb = toIso(b.tx_from) ?? '';
  return ta <= tb ? [a, b] : [b, a];
}

async function ensureClaimEmbeddings(store: Store, embedder: EmbeddingProvider, claims: ClaimLite[], progress: (msg: string) => void): Promise<{ embedded: number; failed: boolean }> {
  if (claims.length === 0) return { embedded: 0, failed: false };
  const have = new Set<string>();
  for (let i = 0; i < claims.length; i += 500) {
    const slice = claims.slice(i, i + 500);
    const ph = slice.map((_, k) => `$${k + 2}`).join(',');
    for (const r of await store.query<{ claim_id: string }>(`SELECT claim_id FROM claim_embeddings WHERE model = $1 AND claim_id IN (${ph})`, [embedder.model, ...slice.map((c) => c.id)])) {
      have.add(r.claim_id);
    }
  }
  const missing = claims.filter((c) => !have.has(c.id));
  let embedded = 0;
  for (let i = 0; i < missing.length; i += 32) {
    const batch = missing.slice(i, i + 32);
    try {
      const vecs = await embedder.embed(batch.map((c) => `${c.subject_name}：${c.statement}`.slice(0, 500)));
      for (let k = 0; k < batch.length; k++) {
        await store.query(
          `INSERT INTO claim_embeddings (claim_id, model, embedding) VALUES ($1, $2, $3::${VECTOR_TYPE})
           ON CONFLICT (claim_id) DO UPDATE SET model = EXCLUDED.model, embedding = EXCLUDED.embedding`,
          [batch[k].id, embedder.model, toVectorLiteral(vecs[k])],
        );
        embedded++;
      }
    } catch (err) {
      progress(`claims: embedding batch failed: ${err instanceof Error ? err.message : err}`);
      return { embedded, failed: true };
    }
  }
  return { embedded, failed: false };
}

const JUDGE_SYSTEM = `You compare pairs of factual claims from a knowledge base. Both claims of a pair are about the same subject. For each pair, say how claim A relates to claim B:
- same: they assert the same facts, for the same period, with the same numbers — only the wording differs.
- contains: one asserts everything the other does and more (same period; the numbers they share agree). keep = the fuller one.
- conflict: the same fact for the same period, but the numbers or the conclusion disagree.
- different_time: the same kind of fact or measure for different periods (quarters, years, an actual result vs a forecast).
- unrelated: anything else, including partial overlaps where each states something the other does not.
Judge only from the statements, their dates and the excerpts. Figures that agree after rounding (36.19 and 36.2, 0.45% and 0.5%, 14.9% and 15%) are the same figure; figures that differ beyond rounding are never same. When unsure, answer unrelated with a low confidence.
For same, keep is the clearer and more complete claim ("a" or "b"). confidence is 0–1. reason: one sentence in the claims' language.
Respond with JSON only: {"verdicts":[{"pair":1,"relation":"same|contains|conflict|different_time|unrelated","keep":"a|b","confidence":0.0,"reason":"…"}]}`;

/**
 * The text of these chunks: the Judge stage's excerpts, read for the claims it
 * is shown alone. Read with every claim they held 0.9 GB through the whole
 * nightly audit (finance, 2026-10-26: 466 million characters for 499,865
 * claims), for at most 2 × claimMergeMaxJudgedPerRun claims shown 300
 * characters each.
 */
async function chunkTexts(store: Store, ids: (string | null)[]): Promise<Map<string, string>> {
  const wanted = [...new Set(ids.filter((id): id is string => Boolean(id)))];
  if (wanted.length === 0) return new Map();
  const rows = await store.query<{ id: string; content: string }>(`SELECT id, content FROM chunks WHERE id = ANY($1::text[])`, [wanted]);
  return new Map(rows.map((r) => [r.id, r.content]));
}

function describeClaim(label: string, c: ClaimLite, excerpts: Map<string, string>): string {
  const when = [toDateString(c.event_at) && `event ${toDateString(c.event_at)}`, toDateString(c.valid_from) && `holds ${toDateString(c.valid_from)} ~ ${toDateString(c.valid_to) ?? ''}`]
    .filter(Boolean).join('; ');
  const excerpt = c.chunk_id ? excerpts.get(c.chunk_id) : undefined;
  return [
    `${label}: "${c.statement}"`,
    `   type: ${c.type}; kind: ${c.kind}; status: ${c.status}${when ? `; ${when}` : ''}; source: ${c.source_path ?? 'unknown'}`,
    excerpt ? `   excerpt: ${excerpt.replace(/\s+/g, ' ').slice(0, 300)}` : null,
  ].filter(Boolean).join('\n');
}

/** The Judge stage's call for one batch of pairs; `excerpts` by chunk id (chunkTexts). */
function judgeCall(batch: Pair[], excerpts: Map<string, string>): JudgeCall {
  const user = batch.map((p, i) => `Pair ${i + 1} — subject: ${p.a.subject_name}\n${describeClaim('A', p.a, excerpts)}\n${describeClaim('B', p.b, excerpts)}`).join('\n\n');
  return {
    label: `${batch.length} claim pair${batch.length === 1 ? '' : 's'} of ${batch[0].a.subject_name}`,
    messages: [{ role: 'system', content: JUDGE_SYSTEM }, { role: 'user', content: user }],
    maxTokens: 400 + 220 * batch.length,
  };
}

/** The verdicts in a judge's answer to one batch, by the pair's index in it. */
function verdictsOf(text: string, model: string, batch: Pair[]): Map<number, Verdict> {
  const raw = jsonFromReply<{ verdicts?: { pair?: unknown; relation?: unknown; keep?: unknown; confidence?: unknown; reason?: unknown }[] }>(text);
  const out = new Map<number, Verdict>();
  const relations: ClaimRelation[] = ['same', 'contains', 'conflict', 'different_time', 'unrelated'];
  for (const v of raw.verdicts ?? []) {
    const k = Number(v.pair) - 1;
    if (!Number.isInteger(k) || k < 0 || k >= batch.length || out.has(k)) continue;
    const relation = relations.includes(v.relation as ClaimRelation) ? (v.relation as ClaimRelation) : 'unrelated';
    out.set(k, {
      relation,
      keep: v.keep === 'a' || v.keep === 'b' ? v.keep : null,
      confidence: Math.max(0, Math.min(1, Number(v.confidence) || 0)),
      reason: String(v.reason ?? '').slice(0, 400),
      model,
    });
  }
  return out;
}

async function rememberVerdict(store: Store, pair: Pair, v: Verdict): Promise<void> {
  await store.query(
    `INSERT INTO claim_pair_verdicts (pair_id, a_id, b_id, relation, confidence, reason, model, judged_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, now())
     ON CONFLICT (pair_id) DO UPDATE SET relation = EXCLUDED.relation, confidence = EXCLUDED.confidence,
       reason = EXCLUDED.reason, model = EXCLUDED.model, judged_at = EXCLUDED.judged_at`,
    [pair.id, pair.a.id, pair.b.id, v.relation, v.confidence, v.reason, v.model],
  );
}

function sourceLine(c: ClaimLite): string {
  return `${c.statement}（${c.source_path ?? '?'}${c.evidence_count > 1 ? `，${c.evidence_count} 个来源` : ''}）`;
}

async function fileMergeSuggestion(store: Store, pair: Pair, v: Verdict, keep: ClaimLite, fold: ClaimLite): Promise<void> {
  const body = [
    `- 保留：${sourceLine(keep)}`,
    `- 并入：${sourceLine(fold)}`,
    `- 判断：${v.relation === 'contains' ? '前者包含后者' : '同一事实'}（置信 ${v.confidence.toFixed(2)}，${v.model}）：${v.reason}`,
    pair.guards.length ? `- 需要人看：${pair.guards.join('、')}` : null,
    `接受后两条合为一条、来源合并计数；可撤销：knode-os claim unmerge ${fold.id}`,
  ].filter(Boolean).join('\n');
  await store.query(
    `INSERT INTO suggestions (id, kind, title, body, evidence, status, payload)
     VALUES ($1, 'claim-merge', $2, $3, $4::jsonb, 'pending', $5::jsonb)
     ON CONFLICT (id) DO UPDATE SET title = EXCLUDED.title, body = EXCLUDED.body, evidence = EXCLUDED.evidence, payload = EXCLUDED.payload,
       status = CASE WHEN suggestions.status = 'stale' THEN 'pending' ELSE suggestions.status END`,
    [
      pair.id,
      `合并重复断言: ${keep.subject_name}`,
      body,
      JSON.stringify([keep.statement, fold.statement]),
      JSON.stringify({ claimId: fold.id, canonicalId: keep.id, kind: v.relation === 'contains' ? 'contains' : 'same_as', confidence: v.confidence, reason: v.reason }),
    ],
  );
  await writeDeps(store, { kind: 'suggestion', id: pair.id }, [{ kind: 'claim', id: keep.id, required: true }, { kind: 'claim', id: fold.id, required: true }]);
}

/** File a "contradicting claims" suggestion; false when that pair already has one. */
async function fileConflict(store: Store, pair: Pair, v: Verdict): Promise<boolean> {
  const id = crypto.createHash('sha256').update(`claim-conflict|${claimPairId(pair.a.id, pair.b.id)}`).digest('hex').slice(0, 16);
  const body = [
    `- A：${sourceLine(pair.a)}`,
    `- B：${sourceLine(pair.b)}`,
    `- 判断：同一事实、同一时期，但说法不一致（置信 ${v.confidence.toFixed(2)}，${v.model}）：${v.reason}`,
    '建议人工核实哪条为准，或保留两条并在 wiki 里注明分歧。',
  ].join('\n');
  const inserted = await store.query<{ id: string }>(
    `INSERT INTO suggestions (id, kind, title, body, evidence, status, payload)
     VALUES ($1, 'knowledge', $2, $3, $4::jsonb, 'pending', $5::jsonb) ON CONFLICT (id) DO NOTHING RETURNING id`,
    [id, `矛盾的断言: ${pair.a.subject_name}`, body, JSON.stringify([pair.a.statement, pair.b.statement]), JSON.stringify({ kind: 'claim-conflict', a: pair.a.id, b: pair.b.id, verdict: v })],
  );
  if (inserted.length === 0) return false;
  await writeDeps(store, { kind: 'suggestion', id }, [{ kind: 'claim', id: pair.a.id, required: true }, { kind: 'claim', id: pair.b.id, required: true }]);
  return true;
}
