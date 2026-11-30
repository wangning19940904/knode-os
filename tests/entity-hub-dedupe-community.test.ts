import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { AppContext, createContext } from '../src/context.js';
import { auditDuplicateEntities } from '../src/graph/dedupe.js';
import { isGenericSelfReference, rewriteGenericReferences } from '../src/graph/llm-extract.js';
import { ensureCommunityPages } from '../src/wiki/communities.js';

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'knode-phase2-'));
const opened: AppContext[] = [];

afterAll(async () => {
  for (const ctx of opened) {
    await ctx.datasources.closeAll();
    await ctx.store.close();
  }
  fs.rmSync(tmp, { recursive: true, force: true });
});

describe('generic self-reference hub guard, cross-alias dedupe, and community summaries', () => {
  it('rewrites generic self-references (本行/本公司/the Company) onto the document subject and strips generic aliases', () => {
    expect(isGenericSelfReference('本行')).toBe(true);
    expect(isGenericSelfReference('the Company')).toBe(true);
    expect(isGenericSelfReference('招商银行')).toBe(false);

    const rewritten = rewriteGenericReferences(
      {
        entities: [
          { name: '招商银行', type: 'organization', aliases: ['本行', 'CMB'] },
          { name: '本行', type: 'organization', aliases: ['600036', '本公司'] },
          { name: '国家金融监督管理总局', type: 'organization', aliases: [] },
        ],
        relations: [
          { source: '本行', target: '国家金融监督管理总局', type: 'regulated_by' },
          { source: '本行', target: '本公司', type: 'related_to' },
        ],
        claims: [
          { subject: '本行', statement: '2022年末资本充足率为17.77%。', type: 'fact', kind: 'fact' },
        ],
        subject: { name: '本行', type: 'organization' },
      },
      { pageTitle: '600036 招商银行 2022年年度报告' },
    );

    expect(rewritten.entities.map((e) => e.name)).toEqual(['招商银行', '国家金融监督管理总局']);
    expect(rewritten.entities[0].aliases).toEqual(['CMB', '600036']);
    expect(rewritten.relations).toEqual([
      { source: '招商银行', target: '国家金融监督管理总局', type: 'regulated_by' },
    ]);
    expect(rewritten.claims).toHaveLength(1);
    expect(rewritten.claims[0].subject).toBe('招商银行');
    expect(rewritten.subject).toEqual({ name: '招商银行', type: 'organization' });

    // Multi-company digest with no unambiguous subject: generic hub and its dangling claims are dropped
    const multi = rewriteGenericReferences({
      entities: [
        { name: 'Company A', type: 'organization', aliases: [] },
        { name: 'Company B', type: 'organization', aliases: [] },
        { name: 'the Company', type: 'organization', aliases: [] },
      ],
      relations: [{ source: 'the Company', target: 'Company A', type: 'competes_with' }],
      claims: [{ subject: 'the Company', statement: 'Revenue grew 10%.', type: 'fact', kind: 'fact' }],
    });
    expect(multi.entities.map((e) => e.name)).toEqual(['Company A', 'Company B']);
    expect(multi.relations).toEqual([]);
    expect(multi.claims).toEqual([]);
  });

  it('proposes zero-overlap alias pairs (辉达 / NVDA) via shared rare graph neighbors', async () => {
    const dir = path.join(tmp, 'ws-dedupe-graph');
    fs.mkdirSync(dir, { recursive: true });
    const ctx = await createContext(dir);
    opened.push(ctx);

    const seedEntities = [
      ['ent-huida', '辉达', 'organization', '辉达'],
      ['ent-nvda', 'NVDA', 'organization', 'nvda'],
      ['ent-cuda', 'CUDA', 'technology', 'cuda'],
      ['ent-blackwell', 'Blackwell', 'product', 'blackwell'],
      ['ent-jensen', 'Jensen Huang', 'person', 'jensen huang'],
    ];
    for (const [id, name, type, key] of seedEntities) {
      await ctx.store.query(
        `INSERT INTO entities (id, name, type, aliases, description, name_key, mention_count, evidence_count)
         VALUES ($1, $2, $3, '[]'::jsonb, '', $4, 3, 2)`,
        [id, name, type, key],
      );
    }
    const edges = [
      ['r1', 'ent-huida', 'ent-cuda', 'produces'],
      ['r2', 'ent-huida', 'ent-blackwell', 'produces'],
      ['r3', 'ent-huida', 'ent-jensen', 'led_by'],
      ['r4', 'ent-nvda', 'ent-cuda', 'produces'],
      ['r5', 'ent-nvda', 'ent-blackwell', 'produces'],
      ['r6', 'ent-nvda', 'ent-jensen', 'led_by'],
    ];
    for (const [id, src, dst, type] of edges) {
      await ctx.store.query(
        `INSERT INTO relations (id, source_id, target_id, type, weight) VALUES ($1, $2, $3, $4, 2)`,
        [id, src, dst, type],
      );
    }

    const stats = await auditDuplicateEntities(ctx);
    expect(stats.candidates).toBeGreaterThanOrEqual(1);
    const suggestions = await ctx.store.query<{ payload: unknown; title: string }>(
      `SELECT title, payload FROM suggestions WHERE kind = 'merge'`,
    );
    expect(suggestions.some((s) => s.title.includes('辉达') && s.title.includes('NVDA'))).toBe(true);
  });

  it('generates deterministic cross-document community pages and index under wiki/communities/', async () => {
    const dir = path.join(tmp, 'ws-communities');
    fs.mkdirSync(dir, { recursive: true });
    const ctx = await createContext(dir);
    opened.push(ctx);

    const nodes = [
      ['nvidia', 'NVIDIA', 'organization', '["英伟达","NVDA"]'],
      ['blackwell', 'Blackwell', 'product', '[]'],
      ['cuda', 'CUDA', 'technology', '[]'],
      ['tsmc', 'TSMC', 'organization', '["台积电"]'],
    ];
    for (const [id, name, type, aliases] of nodes) {
      await ctx.store.query(
        `INSERT INTO entities (id, name, type, aliases, description, mention_count)
         VALUES ($1, $2, $3, $4::jsonb, '', 5)`,
        [id, name, type, aliases],
      );
    }
    const rels = [
      ['cr1', 'nvidia', 'blackwell', 'produces'],
      ['cr2', 'nvidia', 'cuda', 'produces'],
      ['cr3', 'nvidia', 'tsmc', 'partners_with'],
      ['cr4', 'blackwell', 'tsmc', 'manufactured_by'],
      ['cr5', 'blackwell', 'cuda', 'uses'],
    ];
    for (const [id, s, t, type] of rels) {
      await ctx.store.query(
        `INSERT INTO relations (id, source_id, target_id, type, weight) VALUES ($1, $2, $3, $4, 3)`,
        [id, s, t, type],
      );
    }
    await ctx.store.query(
      `INSERT INTO claims (id, subject_id, type, statement, status, kind, valid_from)
       VALUES ('cc1', 'nvidia', 'fact', 'NVIDIA launched Blackwell GPUs fabricated at TSMC.', 'fact', 'fact', '2024-03-18T00:00:00Z')`,
    );

    const written = await ensureCommunityPages(
      {
        store: ctx.store,
        dataDir: ctx.dataDir,
        config: ctx.config,
        llm: ctx.llm,
        embedder: ctx.embedder,
        datasources: ctx.datasources,
      },
      { minSize: 3 },
    );
    expect(written).toContain('wiki/communities/index.md');
    const clusterPage = written.find((p) => p !== 'wiki/communities/index.md');
    expect(clusterPage).toBeDefined();
    const content = fs.readFileSync(path.join(ctx.dataDir, clusterPage!), 'utf8');
    expect(content).toContain('NVIDIA');
    expect(content).toContain('Blackwell');
    expect(content).toContain('NVIDIA launched Blackwell GPUs fabricated at TSMC.');
  });
});
