import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { AppContext, createContext } from '../src/context.js';
import { sync } from '../src/ingest/sync.js';
import { ensureCorpusPages, ensureMentionPages } from '../src/wiki/corpus.js';
import { datedClaimCounts, timelineCountHint } from '../src/wiki/corpus-views.js';
import { ensureEntityStubs, GENERATORS } from '../src/wiki/pages.js';
import type { EmbeddingProvider } from '../src/ingest/embeddings.js';

/**
 * Mention pages planned ahead of their writes, several at once (src/wiki/corpus.ts `writeMentions`): the pages are
 * the pages a pass that plans each just before its write makes, whatever the width, and also where the scan's cap
 * is reached and the pages written earlier in the pass are what bring a later page's count to it.
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'knode-mentions-parallel-'));
const opened: AppContext[] = [];

/** Families of one and of several runs, named across documents, and documents that name more than one family. */
function corpus(): Record<string, string> {
  const families = ['Hain Celestial Group', 'Gemini', '宁波银行', 'Bank of Ningbo Co., Ltd.', '西安银行A股可转换公司债券', 'ASC 350-40', 'Main Event', '公允价值变动净收益/(损失)'];
  const docs: Record<string, string> = {};
  for (let i = 0; i < 18; i++) {
    const named = families.filter((_, k) => (i + k) % 3 !== 0);
    const lines = named.map((n, k) => `Paragraph ${k}: ${n} is discussed in report ${i}, beside ${families[(k + i) % families.length]}.`);
    docs[`raw/docs/reports/r${String(i).padStart(2, '0')}.md`] = `---
title: Report ${i}
entities:
${named.map((n) => `  - { name: "${n}", type: organization }`).join('\n')}
---
${lines.join('\n\n')}
`;
  }
  return docs;
}

async function workspace(name: string): Promise<AppContext> {
  const dir = path.join(tmp, name);
  for (const [rel, text] of Object.entries(corpus())) {
    fs.mkdirSync(path.dirname(path.join(dir, rel)), { recursive: true });
    fs.writeFileSync(path.join(dir, rel), text);
  }
  const ctx = await createContext(dir);
  opened.push(ctx);
  await sync(ctx, { llmGraph: false });
  return ctx;
}

/** The mention pages a workspace holds: each file's text (but the time it was written at), and its page row. */
async function pages(ctx: AppContext): Promise<Record<string, { text: string; inputs: string; status: string }>> {
  const rows = await ctx.store.query<{ path: string; inputs_sha: string; status: string }>(`SELECT path, inputs_sha, status FROM pages WHERE kind = 'mentions' ORDER BY path`);
  return Object.fromEntries(rows.map((r) => [r.path, { text: fs.existsSync(path.join(ctx.dataDir, r.path)) ? fs.readFileSync(path.join(ctx.dataDir, r.path), 'utf8').replace(/^(\s*)at: '[^']*'$/gm, '$1at: <when written>') : '', inputs: r.inputs_sha, status: r.status }]));
}

afterAll(async () => {
  for (const ctx of opened) {
    await ctx.datasources.closeAll();
    await ctx.store.close();
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('mention pages planned ahead', () => {
  it('are the pages planned one at a time, at every width and cap, the cap reached by pages of the same pass included', async () => {
    const seen: string[] = [];
    // caps from below what one family's documents fill to above what every chunk holds
    for (const cap of [2, 5, 9, 14, 20, 40, 4000]) {
      const one = await workspace(`one-${cap}`);
      const wide = await workspace(`wide-${cap}`);
      const entities = (ctx: AppContext) => ctx.store.query<{ id: string }>(`SELECT id FROM entities WHERE tx_to IS NULL ORDER BY id`);
      // two passes each: the second plans again every page the first wrote, beside the wiki chunks the first put there
      for (let pass = 0; pass < 2; pass++) {
        const a = await ensureMentionPages(one, { planConcurrency: 1, mentionScanChunks: cap, focus: { entities: (await entities(one)).map((e) => e.id), claims: [] }, maxMentions: 50 });
        const b = await ensureMentionPages(wide, { planConcurrency: 8, mentionScanChunks: cap, focus: { entities: (await entities(wide)).map((e) => e.id), claims: [] }, maxMentions: 50 });
        expect({ cap, pass, written: b }).toEqual({ cap, pass, written: a });
      }
      const [pa, pb] = [await pages(one), await pages(wide)];
      expect(Object.keys(pa).length).toBeGreaterThan(3);
      // the paths differ only by workspace, not by what they hold
      expect({ cap, pages: pb }).toEqual({ cap, pages: pa });
      if (Object.values(pa).some((p) => p.text.includes('at least'))) seen.push(`capped@${cap}`);
    }
    // the small caps did cap: the guard was exercised, not just the easy case
    expect(seen.length).toBeGreaterThan(0);
  }, 300_000);

  it('reuses speculative plans after cumulative writes exceed cap when per-plan delta stays under cap', async () => {
    const ctx = await workspace('speculative-delta');
    const entities = (await ctx.store.query<{ id: string }>(`SELECT id FROM entities WHERE tx_to IS NULL ORDER BY id`)).map((e) => e.id);
    let planLookups = 0;
    const origQuery = ctx.store.query.bind(ctx.store);
    const countingStore = Object.assign(Object.create(ctx.store), {
      query: <T>(sql: string, params?: unknown[]) => {
        if (sql.includes('SELECT id, name, type, aliases, fold_sha, wiki_path, canonical_id FROM entities WHERE id = $1')) planLookups++;
        return origQuery<T>(sql, params);
      },
    });
    // the 12 mention pages write ~56 wiki chunks total (4-6 per page); with width=2 and cap=80,
    // cumulative scanned+added exceeds 80 midway through the pass, while
    // scanned + addedSinceStart stays under 80 so every speculative plan is reused once
    const written = await ensureMentionPages({ ...ctx, store: countingStore }, {
      planConcurrency: 2,
      mentionScanChunks: 80,
      focus: { entities, claims: [] },
      maxMentions: 50,
    });
    expect(written.length).toBeGreaterThanOrEqual(6);
    expect(planLookups).toBe(written.length);
  }, 120_000);

  it('timeline plan with precomputed timelineCountHint matches unhinted plan without count(*) queries', async () => {
    const ctx = await workspace('timeline-hint');
    fs.writeFileSync(path.join(ctx.dataDir, 'raw/docs/reports/dated.md'), `---
title: Dated Events
claims:
  - { subject: Gemini, type: event, statement: Gemini milestone one, eventDate: "2021-02-10" }
  - { subject: Gemini, type: event, statement: Gemini milestone two, eventDate: "2024-06-15" }
---
Dated milestones for Gemini.
`);
    await sync(ctx, { llmGraph: false });
    const years = await datedClaimCounts(ctx.store);
    const hint = { timelineCounts: timelineCountHint(years) };
    let countQueries = 0;
    const origQuery = ctx.store.query.bind(ctx.store);
    const countingStore = Object.assign(Object.create(ctx.store), {
      query: <T>(sql: string, params?: unknown[]) => {
        if (sql.includes('SELECT count(*)::int AS n FROM claims')) countQueries++;
        return origQuery<T>(sql, params);
      },
    });
    const gen = GENERATORS.timeline;
    for (const pagePath of ['wiki/timelines/all.md', 'wiki/timelines/2020s.md', 'wiki/timelines/2024.md']) {
      const plain = await gen.plan(ctx, pagePath);
      const hinted = await gen.plan({ ...ctx, store: countingStore }, pagePath, hint);
      expect(hinted).toEqual(plain);
    }
    expect(countQueries).toBe(0);
  }, 120_000);
});

/** The embedder, counting its calls and the texts they carried. */
function counting(embedder: EmbeddingProvider): EmbeddingProvider & { calls: number; texts: number } {
  const c = {
    model: embedder.model,
    dimensions: embedder.dimensions,
    calls: 0,
    texts: 0,
    embed: async (texts: string[]) => {
      c.calls++;
      c.texts += texts.length;
      return embedder.embed(texts);
    },
  };
  return c;
}

/** Every chunk of the wiki pages under `prefix`, with its vector of the embedder's model (null: none). */
async function pageVectors(ctx: AppContext, prefix: string): Promise<{ id: string; content: string; v: number[] | null }[]> {
  const rows = await ctx.store.query<{ id: string; content: string; v: string | null }>(
    `SELECT c.id, c.content, e.embedding::text AS v FROM chunks c JOIN documents d ON d.id = c.document_id
     LEFT JOIN embeddings e ON e.chunk_id = c.id AND e.model = $2
     WHERE d.path LIKE $1 ORDER BY d.path, c.seq`,
    [`${prefix}%`, ctx.embedder.model],
  );
  return rows.map((r) => ({ id: r.id, content: r.content, v: r.v ? (JSON.parse(r.v) as number[]) : null }));
}

describe('pages written in a pass', () => {
  it('are embedded together once they are written: every chunk has the vector an inline write gives it, in a few calls', async () => {
    const ctx = await workspace('embed-batch');
    const embedder = counting(ctx.embedder);
    const pass = { ...ctx, embedder };
    const entities = (await ctx.store.query<{ id: string }>(`SELECT id FROM entities WHERE tx_to IS NULL ORDER BY id`)).map((e) => e.id);
    const mentions = await ensureMentionPages(pass, { focus: { entities, claims: [] }, maxMentions: 50 });
    const stubs = await ensureEntityStubs(pass, { focus: entities, minClaims: null, minMentions: null, max: 50, actor: 'entities' });
    await ensureCorpusPages(pass, { focus: { entities, claims: [] }, maxMentions: 50 });
    expect(mentions.length).toBeGreaterThan(3);
    // the sync wrote the entity pages already (through its own path); this pass finds them current
    expect(stubs).toEqual([]);
    for (const prefix of ['wiki/mentions/', 'wiki/entities/']) {
      const chunks = await pageVectors(ctx, prefix);
      expect(chunks.length).toBeGreaterThan(0);
      // none waits for a vector, and each is the one the embedder gives its text alone
      expect(chunks.filter((c) => c.v === null).map((c) => c.id)).toEqual([]);
      const alone = await ctx.embedder.embed(chunks.map((c) => c.content));
      for (let i = 0; i < chunks.length; i++) {
        const dot = chunks[i].v!.reduce((s, x, j) => s + x * alone[i][j], 0) / (Math.hypot(...chunks[i].v!) * Math.hypot(...alone[i]));
        expect({ id: chunks[i].id, same: dot > 0.9999 }).toEqual({ id: chunks[i].id, same: true });
      }
    }
    // a call for each batch of pages, not one for each page written
    expect(embedder.calls).toBeLessThan(mentions.length);
    expect(embedder.texts).toBeGreaterThan(0);
  }, 300_000);

  it('leave the vectors to a background embedder where the context has one, as before', async () => {
    const ctx = await workspace('embed-background');
    let kicked = 0;
    const embedder = counting(ctx.embedder);
    const pass = { ...ctx, embedder, embeddings: { kick: () => void kicked++ } };
    const entities = (await ctx.store.query<{ id: string }>(`SELECT id FROM entities WHERE tx_to IS NULL ORDER BY id`)).map((e) => e.id);
    const before = (await pageVectors(ctx, 'wiki/mentions/')).length;
    expect(before).toBe(0);
    const mentions = await ensureMentionPages(pass, { focus: { entities, claims: [] }, maxMentions: 50 });
    expect(mentions.length).toBeGreaterThan(3);
    // written, not embedded here: the background embedder's backlog
    expect(embedder.calls).toBe(0);
    const chunks = await pageVectors(ctx, 'wiki/mentions/');
    expect(chunks.length).toBeGreaterThan(0);
    expect(chunks.every((c) => c.v === null)).toBe(true);
  }, 300_000);
});
