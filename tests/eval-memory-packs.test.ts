import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DuckDBInstance } from '@duckdb/node-api';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { docText, type LoadedPack, loadPack } from '../src/eval/pack.js';
import { recipe } from '../src/eval/packs/index.js';
import { beamContent, beamDay, beamSessions, lmeFolder, type LmeQuestion, pyLiteral } from '../src/eval/packs/memory.js';
import '../src/eval/packs/recipes.js';

/**
 * The agent-memory recipes (src/eval/packs/memory.ts) on invented data in each dataset's own layout: a
 * LongMemEval-S JSON file and a BEAM parquet file written here, never the downloads themselves.
 */

let tmp: string;
const packs: Record<string, LoadedPack> = {};

const session = (said: string, answer = false) => [{ role: 'user', content: said, ...(answer ? { has_answer: true } : {}) }, { role: 'assistant', content: 'Noted.' }];
const LME: LmeQuestion[] = [
  {
    question_id: 'q1', question_type: 'knowledge-update', question: 'Where do I keep my bike now?', answer: 'In the shed', question_date: '2023/05/30 (Tue) 10:00',
    // out of date order, as the dataset has it for some questions
    haystack_dates: ['2023/05/20 (Sat) 09:00', '2023/05/02 (Tue) 08:00', '2023/05/11 (Thu) 12:00'],
    haystack_session_ids: ['answer_aa_2', 'answer_aa_1', 'sharegpt_x_0'],
    haystack_sessions: [session('I moved my bike to the shed last week.', true), session('My bike lives in the hallway for now.', true), session('Suggest a pasta recipe.')],
    answer_session_ids: ['answer_aa_1', 'answer_aa_2'],
  },
  {
    question_id: 'q2_abs', question_type: 'single-session-user', question: 'What is the name of my parrot?', answer: 'You did not mention a parrot.', question_date: '2023/06/01 (Thu) 10:00',
    haystack_dates: ['2023/05/03 (Wed) 08:00'], haystack_session_ids: ['answer_bb_1'], haystack_sessions: [session('My cat is called Miso.', true)], answer_session_ids: ['answer_bb_1'],
  },
];

const BEAM_QUESTIONS = `{'abstention': [{'question': 'What did my manager say?', 'ideal_response': 'There is no information about that.', 'rubric': ['no information']}], 'information_extraction': [{'question': "When does the sprint end?", 'answer': 'It\\'s March 29.', 'difficulty': 'easy', 'source_chat_ids': [2], 'rubric': ['LLM response should state: March 29']}], 'knowledge_update': [{'question': 'What is the cache TTL?', 'answer': '20 minutes', 'source_chat_ids': {'original_info': [0], 'updated_info': [4]}, 'rubric': ['LLM response should state: 20 minutes']}], 'event_ordering': [{'question': 'In what order did I bring things up? Mention ONLY two items.', 'answer': 'Cache, then sprint.', 'source_chat_ids': [0, 2], 'rubric': ['Cache', 'Sprint']}]}`;

beforeAll(async () => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'knode-memory-'));
  const lme = path.join(tmp, 'longmemeval');
  const beam = path.join(tmp, 'beam');
  fs.mkdirSync(lme);
  fs.mkdirSync(beam);
  fs.writeFileSync(path.join(lme, 'longmemeval_s_cleaned.json'), JSON.stringify(LME));
  const db = await DuckDBInstance.create(':memory:');
  const conn = await db.connect();
  const msg = (id: number, role: string, content: string, anchor: string | null) => `{'content': '${content}', 'id': ${id}, 'role': '${role}', 'time_anchor': ${anchor ? `'${anchor}'` : 'NULL'}}`;
  const chat = `[[${msg(0, 'user', 'Set the cache TTL to 10 minutes. ->-> 1,1', 'March-15-2024')}, ${msg(1, 'assistant', 'Done.', null)}, ${msg(2, 'user', 'The sprint ends on March 29. ->-> 1,N/A', null)}, ${msg(3, 'assistant', 'Noted.', null)}], [${msg(4, 'user', 'Make the TTL 20 minutes.', 'April-05-2024')}, ${msg(5, 'assistant', 'Updated.', null)}]]`;
  await conn.run(`copy (select '7' conversation_id, {'category': 'Coding'} conversation_seed, ${chat} chat, '${BEAM_QUESTIONS.replace(/'/g, "''")}' probing_questions) to '${path.join(beam, '100K.parquet')}' (format parquet)`);
  const build = async (name: string, id: string, options: Record<string, unknown>) => {
    const out = path.join(tmp, 'packs', name);
    const issues = await recipe(id).build(out, { seed: 0, log: () => {}, options });
    expect(issues.errors).toEqual([]);
    packs[name] = loadPack(out);
  };
  await build('lme', 'memory-longmemeval', { from: lme });
  await build('beam', 'memory-beam', { from: beam, tier: '100K' });
});
afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe('pyLiteral', () => {
  it('reads what Python repr writes', () => {
    expect(pyLiteral(`{'a': [1, -2.5, True, None], "b": 'it\\'s', 'c': {'d': ("x", 'y\\n')}, 'e': []}`)).toEqual({ a: [1, -2.5, true, null], b: "it's", c: { d: ['x', 'y\n'] }, e: [] });
    expect(() => pyLiteral(`{'a': 1} x`)).toThrow(/text after the value/);
    expect(() => pyLiteral(`{'a': 'open`)).toThrow(/unterminated/);
  });
});

describe('memory-longmemeval', () => {
  it('gives each question its own folder, whose name and files say nothing of the gold', () => {
    const p = packs.lme;
    expect(p.manifest.id).toBe('memory-longmemeval-s');
    const folder = lmeFolder('q1');
    // oldest first, whatever the dataset's order
    expect(p.docs.filter((d) => d.path.startsWith(folder)).map((d) => d.path)).toEqual([`${folder}/001-2023-05-02.md`, `${folder}/002-2023-05-11.md`, `${folder}/003-2023-05-20.md`]);
    for (const d of p.docs) {
      expect(d.path).not.toMatch(/answer|_abs|sharegpt|q[12]/);
      expect(docText(p, d.path)).not.toMatch(/answer_|has_answer|sharegpt/);
    }
  });

  it('asks the question of that folder on its date, with the evidence sessions as gold', () => {
    const t = packs.lme.tasks.find((x) => x.id === 'lme-q1')!;
    expect(t.question).toContain(`The folder ${lmeFolder('q1')}/ holds`);
    expect(t.question).toContain('3 sessions');
    expect(t.question.endsWith('Where do I keep my bike now?')).toBe(true);
    expect([t.type, t.scoring, t.answer, t.asOf]).toEqual(['update', 'judge', 'In the shed', '2023-05-30']);
    expect(t.evidence.map((e) => e.doc)).toEqual([`${lmeFolder('q1')}/001-2023-05-02.md`, `${lmeFolder('q1')}/003-2023-05-20.md`]);
    const abs = packs.lme.tasks.find((x) => x.id === 'lme-q2_abs')!;
    expect([abs.type, abs.scoring, abs.answer, abs.evidence.length]).toEqual(['unanswerable', 'abstain', undefined, 0]);
    expect(abs.meta?.stratum).toBe('abstention');
  });
});

describe('memory-beam', () => {
  it('reads both chat layouts and cuts the plan markers', () => {
    expect(beamContent('Help me plan. ->-> 3,12')).toBe('Help me plan.');
    expect(beamContent('Help me plan. ->-> 6,(N/A, but related)')).toBe('Help me plan.');
    expect(beamContent('a -> b')).toBe('a -> b');
    expect(beamDay('March-05-2024')).toBe('2024-03-05');
    expect(beamDay(null)).toBeUndefined();
    const m = (id: number) => ({ id, role: 'user', content: String(id) });
    // 10M: plans of batches of turn groups, ten keys an element of which one is set
    const tenM = [{ 'plan-2': null, 'plan-1': [{ turns: [[m(0), m(1)], [m(2)]] }] }, { 'plan-1': null, 'plan-2': [{ turns: [[m(3)]] }, { turns: [[m(4)]] }] }];
    expect(beamSessions(tenM).map((s) => s.map((x) => x.id))).toEqual([[0, 1, 2], [3], [4]]);
    expect(beamSessions([[m(0)], [m(1)]]).map((s) => s.length)).toEqual([1, 1]);
  });

  it('writes a conversation as dated files and its questions with the rubric as gold', () => {
    const p = packs.beam;
    expect(p.manifest.id).toBe('memory-beam-100k');
    expect(p.docs.map((d) => d.path)).toEqual(['chats/c07/0001-2024-03-15.md', 'chats/c07/0002-2024-04-05.md']);
    const first = docText(p, 'chats/c07/0001-2024-03-15.md');
    expect(first).toContain('**User** [#1]: Set the cache TTL to 10 minutes.\n');
    expect(first).not.toContain('->->');
    const by = (ability: string) => p.tasks.find((t) => t.meta?.ability === ability)!;
    const ie = by('information_extraction');
    expect([ie.scoring, ie.answer, ie.keypoints]).toEqual(['keypoints', "It's March 29.", ['LLM response should state: March 29']]);
    expect(ie.question).toContain('The folder chats/c07/ holds');
    expect(by('knowledge_update').evidence.map((e) => e.doc)).toEqual(['chats/c07/0001-2024-03-15.md', 'chats/c07/0002-2024-04-05.md']);
    const eo = by('event_ordering');
    expect([eo.scoring, eo.list?.ordered, eo.items?.map((i) => i.label)]).toEqual(['set', true, ['Cache', 'Sprint']]);
    expect([by('abstention').scoring, by('abstention').evidence.length]).toEqual(['abstain', 0]);
  });
});
