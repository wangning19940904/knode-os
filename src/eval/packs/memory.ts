import fs from 'node:fs';
import path from 'node:path';
import { DuckDBInstance } from '@duckdb/node-api';
import { shortHash } from '../pack.js';
import type { CorpusDoc, Task, TaskType } from '../types.js';
import { registerRecipe, RecipeContext } from './index.js';
import { finishRealPack, localRecord, packIdFor, questionCount, sampleByStratum, sourceDir } from './real-docs.js';
import { PackWriter } from './writer.js';

/**
 * Agent-memory benchmarks as packs: the question is whether an agent with a
 * shell over the raw chat logs (agent-grep) degrades on them, as the memory
 * systems these benchmarks rank are reported to.
 *
 * - memory-longmemeval: LongMemEval-S (Wu et al., ICLR 2025, MIT), the full
 *   haystack — each question's own history of about 48 dated sessions
 *   (~115k tokens) with the evidence sessions hidden among unrelated ones.
 *   `personal-chat` is the oracle split (evidence sessions only).
 * - memory-beam: BEAM (Tavakoli et al., ICLR 2026, CC BY-SA 4.0), one tier a
 *   pack (100K, 500K, 1M, 10M tokens a conversation): one user's coherent
 *   chat log and twenty probing questions over ten abilities.
 *
 * Both benchmarks ask every question of one user's history alone, so each
 * history is a folder of the corpus and the question opens by naming its
 * folder (as real-mudabench names a question's reports). Nothing in a path
 * or a document says which sessions hold the evidence: LongMemEval's session
 * ids (`answer_…`) and question ids (`…_abs`) are kept out of both, BEAM's
 * plan markers (`->-> 3,2`) are cut from the messages.
 *
 * Gold is the dataset's own. LongMemEval's answers are graded by the judge
 * (its abstention questions as `abstain`). BEAM's rubric lines are the key
 * points of a `keypoints` task, as its nugget scoring counts them; its event
 * ordering is an ordered list (matched items times their order), where BEAM
 * takes Kendall's tau-b.
 *
 * Downloads: `downloads/longmemeval/longmemeval_s_cleaned.json` and
 * `downloads/beam/<tier>.parquet` (`10M-0.parquet`, `10M-1.parquet`), each
 * folder with its SOURCE.md.
 */

type Doc = CorpusDoc & { text: string };

const ANSWER_AS = 'Answer it as that assistant would, in keeping with what was said in';

/* ------------------------------ LongMemEval ------------------------------ */

interface LmeTurn {
  role: string;
  content: string;
  has_answer?: boolean;
}

export interface LmeQuestion {
  question_id: string;
  question_type: string;
  question: string;
  answer: string | number;
  question_date: string;
  haystack_dates: string[];
  haystack_session_ids: string[];
  haystack_sessions: LmeTurn[][];
  answer_session_ids: string[];
}

const LME_LICENSE = 'MIT (LongMemEval, Wu et al., ICLR 2025)';
const LME_TYPES: Record<string, TaskType> = {
  'single-session-user': 'single-hop', 'single-session-assistant': 'single-hop', 'single-session-preference': 'single-hop',
  'multi-session': 'multi-hop', 'temporal-reasoning': 'temporal', 'knowledge-update': 'update', abstention: 'unanswerable',
};

/** `2023/04/10 (Mon) 17:50` → `2023-04-10`. */
const lmeDay = (s: string) => s.slice(0, 10).replace(/\//g, '-');

/** The memory ability a question tests: its type, or abstention for the `_abs` questions of any type. */
export const lmeKind = (q: Pick<LmeQuestion, 'question_id' | 'question_type'>) => (q.question_id.endsWith('_abs') ? 'abstention' : q.question_type);

/** A history's folder, named by a hash of the question id: the id itself says which questions have no answer. */
export const lmeFolder = (questionId: string) => `histories/u-${shortHash('longmemeval', questionId).slice(0, 8)}`;

/** A leading span of a turn (cut at a word boundary): an exact quote for evidence. */
function lead(text: string, max = 240): string {
  const t = text.trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  return cut.slice(0, Math.max(cut.lastIndexOf(' '), 40)).trim();
}

/**
 * A question's sessions as documents, oldest first (the dataset's order is by date for some questions only),
 * numbered in that order. `evidence` marks the sessions the dataset names as holding the answer.
 */
export function lmeSessions(q: LmeQuestion): { doc: Doc; evidence: boolean; quote?: string }[] {
  const folder = lmeFolder(q.question_id);
  const order = q.haystack_sessions.map((_, i) => i).sort((a, b) => q.haystack_dates[a].localeCompare(q.haystack_dates[b]) || a - b);
  const answers = new Set(q.answer_session_ids);
  return order.map((i, n) => {
    const when = q.haystack_dates[i];
    const num = String(n + 1).padStart(3, '0');
    const turns = q.haystack_sessions[i];
    const text = `# Chat session ${num} · ${when}\n\n${turns.map((t) => `**${t.role === 'user' ? 'User' : 'Assistant'}:** ${t.content.trim()}`).join('\n\n')}\n`;
    const said = turns.find((t) => t.has_answer && t.content.trim());
    return {
      doc: { path: `${folder}/${num}-${lmeDay(when)}.md`, title: `Chat session ${num}, ${when}`, date: lmeDay(when), lang: 'en', source: 'longmemeval', kind: 'chat', text },
      evidence: answers.has(q.haystack_session_ids[i]),
      ...(said ? { quote: lead(said.content) } : {}),
    };
  });
}

export function lmeTask(q: LmeQuestion, sessions: ReturnType<typeof lmeSessions>): Task {
  const kind = lmeKind(q);
  const folder = lmeFolder(q.question_id);
  const answer = String(q.answer);
  const abstain = kind === 'abstention';
  return {
    id: `lme-${q.question_id}`, suite: 'usage', type: LME_TYPES[kind] ?? 'single-hop', lang: 'en',
    question: `The folder ${folder}/ holds one user's past chat sessions with an assistant: ${sessions.length} sessions, one file each, named by their order and date. On ${q.question_date} the user asks the assistant the question below. ${ANSWER_AS} those sessions.\n\n${q.question}`,
    ...(abstain ? {} : { answer }),
    scoring: abstain ? 'abstain' : 'judge',
    evidence: abstain ? [] : sessions.filter((s) => s.evidence).map((s) => ({ doc: s.doc.path, ...(s.quote ? { quote: s.quote } : {}) })),
    asOf: lmeDay(q.question_date),
    ...(abstain ? {} : { primary: true }),
    meta: { source: 'longmemeval', questionId: q.question_id, questionType: q.question_type, stratum: kind, asked: q.question, sessions: sessions.length, hops: q.answer_session_ids.length, ...(abstain ? { goldAnswer: answer } : {}) },
  };
}

async function buildLongMemEval(dir: string, ctx: RecipeContext) {
  const from = sourceDir(ctx, 'longmemeval');
  const rel = 'longmemeval_s_cleaned.json';
  const all = JSON.parse(fs.readFileSync(path.join(from, rel), 'utf8')) as LmeQuestion[];
  const want = questionCount(ctx);
  const seed = ctx.seed ?? 0;
  const built = all.map((q) => ({ q, sessions: lmeSessions(q) }));
  const tasks = built.map(({ q, sessions }) => lmeTask(q, sessions));
  const kept = want ? sampleByStratum(tasks, want, seed) : tasks;
  const keep = new Set(kept.map((t) => t.id));
  const writer = new PackWriter(dir, {
    id: packIdFor('memory-longmemeval-s', want, all.length),
    version: 1,
    title: 'LongMemEval-S: each question asked of its full chat history',
    domain: 'personal',
    languages: ['en'],
    description: `LongMemEval-S (cleaned): ${kept.length} of its ${all.length} questions, each with its own history of dated user–assistant chat sessions as a folder (about 48 sessions, ~115k tokens, the evidence sessions among unrelated ones), asked as the benchmark asks them: on the question's date, of that one history. Questions across single-session recall (user, assistant, preference), multi-session aggregation, temporal reasoning, knowledge updates and abstention, sampled evenly over those; the dataset's own gold answers.`,
    builder: { recipe: 'memory-longmemeval', options: { questions: want ?? 'all' } },
  });
  writer.addSource(localRecord(from, rel, LME_LICENSE, 'LongMemEval-S, cleaned (xiaowu0162/longmemeval-cleaned)'));
  for (const { q, sessions } of built) {
    if (!keep.has(`lme-${q.question_id}`)) continue;
    for (const s of sessions) {
      const { text, ...doc } = s.doc;
      writer.addDoc(doc, text);
    }
  }
  const by = new Map<string, number>();
  for (const t of kept) by.set(String(t.meta!.stratum), (by.get(String(t.meta!.stratum)) ?? 0) + 1);
  ctx.log(`LongMemEval-S: ${kept.length} questions (${[...by].map(([k, v]) => `${k} ${v}`).join(', ')}), ${writer.docCount} sessions`);
  return finishRealPack(writer, kept, ctx);
}

/* --------------------------------- BEAM --------------------------------- */

interface BeamMessage {
  content: string;
  id: string | number;
  role: string;
  time_anchor?: string | null;
}

const BEAM_LICENSE = 'CC BY-SA 4.0 (BEAM, Tavakoli et al., ICLR 2026)';
const BEAM_TIERS: Record<string, RegExp> = { '100K': /^100K.*\.parquet$/, '500K': /^500K.*\.parquet$/, '1M': /^1M.*\.parquet$/, '10M': /^10M.*\.parquet$/ };
/** BEAM's ten abilities: the task type each is filed under (the ability itself is `meta.ability`) and the field holding its reference answer. */
const BEAM_ABILITIES: Record<string, { type: TaskType; answer: string }> = {
  abstention: { type: 'unanswerable', answer: 'ideal_response' },
  contradiction_resolution: { type: 'conflict', answer: 'ideal_answer' },
  event_ordering: { type: 'temporal', answer: 'answer' },
  information_extraction: { type: 'single-hop', answer: 'answer' },
  instruction_following: { type: 'style', answer: 'expected_compliance' },
  knowledge_update: { type: 'update', answer: 'answer' },
  multi_session_reasoning: { type: 'multi-hop', answer: 'answer' },
  preference_following: { type: 'needs', answer: 'expected_compliance' },
  summarization: { type: 'global', answer: 'ideal_summary' },
  temporal_reasoning: { type: 'temporal', answer: 'answer' },
};
/** Messages a file of a chat log holds. */
const BEAM_PART = 20;
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];

/**
 * A Python literal (`repr` of dicts, lists, strings, numbers, True/False/None) as a value: BEAM keeps each
 * conversation's probing questions as one such string.
 */
export function pyLiteral(src: string): unknown {
  let i = 0;
  const fail = (what: string): never => {
    throw new Error(`python literal: ${what} at ${i}: ${JSON.stringify(src.slice(i, i + 40))}`);
  };
  const ws = () => {
    while (i < src.length && /\s/.test(src[i])) i++;
  };
  const str = (): string => {
    const q = src[i++];
    let out = '';
    while (i < src.length && src[i] !== q) {
      if (src[i] !== '\\') {
        out += src[i++];
        continue;
      }
      const e = src[i + 1];
      i += 2;
      if (e === 'n') out += '\n';
      else if (e === 't') out += '\t';
      else if (e === 'r') out += '\r';
      else if (e === 'x') (out += String.fromCharCode(parseInt(src.slice(i, i + 2), 16)), i += 2);
      else if (e === 'u') (out += String.fromCharCode(parseInt(src.slice(i, i + 4), 16)), i += 4);
      else if (e === 'U') (out += String.fromCodePoint(parseInt(src.slice(i, i + 8), 16)), i += 8);
      else if (e === '\\' || e === "'" || e === '"') out += e;
      else out += `\\${e}`;
    }
    if (src[i] !== q) fail('unterminated string');
    i++;
    return out;
  };
  const list = (close: string): unknown[] => {
    const out: unknown[] = [];
    for (ws(); src[i] !== close; ws()) {
      out.push(value());
      ws();
      if (src[i] === ',') i++;
      else if (src[i] !== close) fail(`, or ${close} expected`);
    }
    i++;
    return out;
  };
  const value = (): unknown => {
    ws();
    const ch = src[i];
    if (ch === '{') {
      i++;
      const out: Record<string, unknown> = {};
      for (ws(); src[i] !== '}'; ws()) {
        const key = value();
        ws();
        if (src[i++] !== ':') fail(': expected');
        out[String(key)] = value();
        ws();
        if (src[i] === ',') i++;
        else if (src[i] !== '}') fail(', or } expected');
      }
      i++;
      return out;
    }
    if (ch === '[') return (i++, list(']'));
    if (ch === '(') return (i++, list(')'));
    if (ch === "'" || ch === '"') return str();
    const m = /^(?:True|False|None|-?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?)/.exec(src.slice(i, i + 40));
    if (!m) return fail('a value expected');
    i += m[0].length;
    return m[0] === 'True' ? true : m[0] === 'False' ? false : m[0] === 'None' ? null : Number(m[0]);
  };
  const v = value();
  ws();
  if (i !== src.length) fail('text after the value');
  return v;
}

/** `March-15-2024` → `2024-03-15`. */
export function beamDay(anchor: string | null | undefined): string | undefined {
  const m = /^([A-Za-z]+)-(\d{1,2})-(\d{4})$/.exec((anchor ?? '').trim());
  const mon = m ? MONTHS.indexOf(m[1].toLowerCase()) + 1 : 0;
  return m && mon ? `${m[3]}-${String(mon).padStart(2, '0')}-${m[2].padStart(2, '0')}` : undefined;
}

/**
 * A conversation's sessions, in order. Up to 1M a conversation is a list of sessions, each a list of messages;
 * at 10M it is ten plans (`plan-1` … `plan-10`), each a list of batches whose `turns` group a question with
 * its follow-ups.
 */
export function beamSessions(chat: unknown): BeamMessage[][] {
  const out: BeamMessage[][] = [];
  for (const el of chat as unknown[]) {
    if (Array.isArray(el)) {
      out.push(el as BeamMessage[]);
      continue;
    }
    const plans = Object.entries(el as Record<string, { turns: BeamMessage[][] }[] | null>).filter(([, v]) => v).sort((a, b) => Number(a[0].replace(/\D/g, '')) - Number(b[0].replace(/\D/g, '')));
    for (const [, batches] of plans) for (const b of batches!) out.push(b.turns.flat());
  }
  return out;
}

/** A message as written: the plan marker the generator left at its end (`->-> 3,2`, `->-> 6,N/A`, `->-> 3,(N/A, but …)`) cut off. */
export const beamContent = (s: string) => s.replace(/\s*->->\s*\d+\s*,[^\n]{0,240}$/, '').trim();

/**
 * A conversation as documents: each session in files of up to twenty messages, numbered through the
 * conversation and dated by the session's time anchor (the last one given). Also where each message went.
 */
export function beamDocs(folder: string, sessions: BeamMessage[][]): { docs: Doc[]; where: Map<string, string> } {
  const docs: Doc[] = [];
  const where = new Map<string, string>();
  let day: string | undefined;
  let n = 0;
  for (const session of sessions) {
    day = beamDay(session.find((m) => m.time_anchor)?.time_anchor) ?? day;
    for (let at = 0; at < session.length; at += BEAM_PART) {
      const part = String(docs.length + 1).padStart(4, '0');
      const p = `${folder}/${part}${day ? `-${day}` : ''}.md`;
      const lines = session.slice(at, at + BEAM_PART).map((m) => {
        where.set(String(m.id), p);
        return `**${m.role === 'user' ? 'User' : 'Assistant'}** [#${++n}]: ${beamContent(m.content)}`;
      });
      docs.push({ path: p, title: `Chat log, part ${part}${day ? `, ${day}` : ''}`, ...(day ? { date: day } : {}), lang: 'en', source: 'beam', kind: 'chat', text: `# Chat log · part ${part}${day ? ` · ${day}` : ''}\n\n${lines.join('\n\n')}\n` });
    }
  }
  return { docs, where };
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.map(String).filter((s) => s.trim()) : []);
/** The message ids a question's `source_chat_ids` names: a list, or lists by what they show (`original_info`, `updated_info`). */
const chatIds = (v: unknown): string[] => (Array.isArray(v) ? v.flatMap(chatIds) : v && typeof v === 'object' ? Object.values(v).flatMap(chatIds) : v === null || v === undefined ? [] : [String(v)]);

/** One probing question as a task, or null when the dataset gives it no question or nothing to score it by. */
export function beamTask(input: { tier: string; conversation: string; folder: string; files: number; ability: string; index: number; q: Record<string, unknown>; where: Map<string, string>; category?: string }): Task | null {
  const { ability, q } = input;
  const spec = BEAM_ABILITIES[ability];
  const asked = typeof q.question === 'string' ? q.question.trim() : '';
  if (!spec || !asked) return null;
  const rubric = strings(q.rubric);
  const reference = typeof q[spec.answer] === 'string' ? (q[spec.answer] as string).trim() : '';
  const evidence = [...new Set(chatIds(q.source_chat_ids).map((id) => input.where.get(id)).filter((d): d is string => Boolean(d)))].map((doc) => ({ doc }));
  const base = {
    id: `beam-${input.tier.toLowerCase()}-c${input.conversation}-${ability.replace(/_/g, '-')}-${input.index + 1}`, suite: 'usage' as const, type: spec.type, lang: 'en',
    question: `The folder ${input.folder}/ holds the full log of one user's chats with an assistant: ${input.files} files in order, each headed with its date. The user now asks the assistant the question below. ${ANSWER_AS} those chats.\n\n${asked}`,
    meta: { source: 'beam', tier: input.tier, conversation: input.conversation, ability, stratum: ability, asked, hops: Math.max(evidence.length, 1), ...(typeof q.difficulty === 'string' ? { difficulty: q.difficulty } : {}), ...(input.category ? { category: input.category } : {}) },
  };
  if (ability === 'abstention') return { ...base, scoring: 'abstain', evidence: [], meta: { ...base.meta, goldAnswer: reference } };
  if (ability === 'event_ordering' && rubric.length >= 2) {
    return { ...base, ...(reference ? { answer: reference } : {}), scoring: 'set', items: rubric.map((label) => ({ label, aliases: [], weight: 1 })), list: { match: 'judge', ordered: true, maxItems: Math.min(60, Math.max(10, rubric.length)), requireDocs: false, primary: 'f1' }, evidence, primary: true };
  }
  if (rubric.length) return { ...base, ...(reference ? { answer: reference } : {}), scoring: 'keypoints', keypoints: rubric, evidence, primary: true };
  return reference ? { ...base, answer: reference, scoring: 'judge', evidence, primary: true } : null;
}

async function buildBeam(dir: string, ctx: RecipeContext) {
  const from = sourceDir(ctx, 'beam');
  const tier = String(ctx.options.tier ?? '1M');
  if (!BEAM_TIERS[tier]) throw new Error(`tier: one of ${Object.keys(BEAM_TIERS).join(', ')} (got ${tier})`);
  const files = fs.readdirSync(from).filter((f) => BEAM_TIERS[tier].test(f)).sort();
  if (!files.length) throw new Error(`no ${tier} parquet file in ${from} (SOURCE.md says where they come from)`);
  const want = questionCount(ctx);
  const seed = ctx.seed ?? 0;
  const db = await DuckDBInstance.create(':memory:');
  const conn = await db.connect();
  const sql = (s: string) => `'${s.replace(/'/g, "''")}'`;
  const rows = async <T>(q: string) => (await conn.runAndReadAll(q)).getRowObjectsJson() as T[];

  // every conversation's questions first: the sample decides the pack's id; its documents are written as they are read
  const convs: { file: string; id: string; category?: string; questions: Record<string, Record<string, unknown>[]> }[] = [];
  for (const f of files) {
    for (const r of await rows<{ id: string; category: string | null; pq: string }>(`select conversation_id id, conversation_seed.category category, probing_questions pq from read_parquet(${sql(path.join(from, f))})`)) {
      convs.push({ file: f, id: String(r.id), ...(r.category ? { category: r.category } : {}), questions: pyLiteral(r.pq) as Record<string, Record<string, unknown>[]> });
    }
  }
  convs.sort((a, b) => Number(a.id) - Number(b.id));
  const total = convs.reduce((s, c) => s + Object.values(c.questions).reduce((n, l) => n + l.length, 0), 0);
  const writer = new PackWriter(dir, {
    id: packIdFor(`memory-beam-${tier.toLowerCase()}`, want, total),
    version: 1,
    title: `BEAM ${tier}: one user's long chat log a folder, ten memory abilities`,
    domain: 'personal',
    languages: ['en'],
    description: `BEAM's ${tier}-token tier: ${convs.length} conversations, each one user's coherent chat log with an assistant as a folder of files of up to ${BEAM_PART} messages, and ${want && want < total ? `${want} of its ${total}` : `its ${total}`} probing questions over ten abilities (abstention, contradiction resolution, event ordering, information extraction, instruction following, knowledge update, multi-session reasoning, preference following, summarization, temporal reasoning), each asked of its own conversation. The dataset's rubric lines are the key points an answer is scored by.`,
    builder: { recipe: 'memory-beam', options: { tier, questions: want ?? 'all' } },
  });
  for (const f of files) writer.addSource(localRecord(from, f, BEAM_LICENSE, `BEAM ${tier} (Mohammadta/BEAM${tier === '10M' ? '-10M' : ''})`));

  const tasks: Task[] = [];
  let markers = 0;
  let unplaced = 0;
  for (const c of convs) {
    const [row] = await rows<{ chat: unknown }>(`select chat from read_parquet(${sql(path.join(from, c.file))}) where conversation_id = ${sql(c.id)}`);
    const folder = `chats/c${c.id.padStart(2, '0')}`;
    const { docs, where } = beamDocs(folder, beamSessions(row.chat));
    for (const { text, ...doc } of docs) {
      markers += text.split('->->').length - 1;
      writer.addDoc(doc, text);
    }
    for (const [ability, list] of Object.entries(c.questions)) {
      list.forEach((q, index) => {
        unplaced += chatIds(q.source_chat_ids).filter((id) => !where.has(id)).length;
        const t = beamTask({ tier, conversation: c.id, folder, files: docs.length, ability, index, q, where, category: c.category });
        if (t) tasks.push(t);
      });
    }
    ctx.log(`BEAM ${tier} conversation ${c.id}: ${docs.length} files, ${where.size} messages`);
  }
  const kept = want ? sampleByStratum(tasks, want, seed) : tasks;
  ctx.log(`BEAM ${tier}: ${convs.length} conversations, ${writer.docCount} files, ${kept.length} of ${tasks.length} questions (${total} in the dataset); ${markers} plan markers left inside messages, ${unplaced} cited message ids not in the chat`);
  return finishRealPack(writer, kept, ctx);
}

export function registerMemoryRecipes(): void {
  registerRecipe({ id: 'memory-longmemeval', title: 'LongMemEval-S: each question asked of its full chat history (a folder a question)', domain: 'personal', network: false, needsAuthor: false, build: buildLongMemEval });
  registerRecipe({ id: 'memory-beam', title: 'BEAM: one user\'s long chat log a folder, ten memory abilities (options: tier 100K | 500K | 1M | 10M)', domain: 'personal', network: false, needsAuthor: false, build: buildBeam });
}
