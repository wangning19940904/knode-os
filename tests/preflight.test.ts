import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildPreflightMap, extractExplicitSubjectCodes, formatPreflightMap, isGlobalOrAggregationQuestion, type PreflightMap } from '../src/pack/preflight.js';
import { createContext } from '../src/context.js';
import { sync } from '../src/ingest/sync.js';
import { toVectorLiteral } from '../src/store/db.js';
import { namedEntities } from '../src/search/facts.js';
import { namedSubjects } from '../src/search/subjects.js';
import { readEvalMcpTag, taggedMcpUrl } from '../src/eval/toolhost.js';
import { DIAGNOSTIC_SYSTEMS, SYSTEMS } from '../src/eval/systems/index.js';
import { wikiWithSources } from '../src/eval/systems/llm-wiki.js';

describe('preflight knowledge map', () => {
  it('returns empty string when no hits exist', () => {
    const empty: PreflightMap = {
      question: 'unknown topic',
      entities: [],
      relations: [],
      directories: [],
      files: [],
      claims: [],
      totalMatchedClaims: 0,
      tableFacts: [],
      elapsedMs: 12,
    };
    expect(formatPreflightMap(empty)).toBe('');
  });

  it('renders entities, aliases, relations, directories, files, claims, and table facts concisely', () => {
    const map: PreflightMap = {
      question: '凯子是谁？最近有什么动态？',
      entities: [
        {
          id: 'ent-1',
          name: '郑凯',
          type: 'person',
          aliases: ['凯子'],
          wikiPath: 'wiki/entities/郑凯.md',
          mentionCount: 12,
          claimCount: 18,
        },
      ],
      relations: [{ source: '郑凯', type: 'friend_of', target: '陈悦' }],
      directories: [
        { dir: 'raw/docs/chat/', hits: 5 },
        { dir: 'raw/docs/diary/', hits: 2 },
      ],
      files: [
        {
          path: 'raw/docs/chat/w01-2026-03-03-3.md',
          title: '3月3日聊天',
          score: 0.91,
          channels: ['lexical', 'semantic'],
          docDate: '2026-03-03',
          snippet: '陈悦称郑凯为凯子，郑凯祝贺陈悦拿到远帆数据录用。',
        },
      ],
      claims: [
        {
          subject: '郑凯',
          statement: '郑凯在聊天中被陈悦称为凯子',
          date: '2026-03-03',
          validFrom: null,
          validTo: null,
          status: 'fact',
          superseded: false,
          sourcePath: 'raw/docs/chat/w01-2026-03-03-3.md',
        },
      ],
      totalMatchedClaims: 18,
      tableFacts: [
        {
          subject: '远帆数据',
          statement: '远帆数据 — 营收: 2025Q4=12.5亿元',
          date: '2025Q4',
          sourcePath: 'raw/docs/reports/2025q4.md',
        },
      ],
      elapsedMs: 42,
    };

    const formatted = formatPreflightMap(map);
    expect(formatted).toContain('Preflight Knowledge Map');
    expect(formatted).toContain('郑凯 [person] (aliases: 凯子) -> `wiki/entities/郑凯.md` [18 claims]');
    expect(formatted).toContain('郑凯 --friend_of--> 陈悦');
    expect(formatted).toContain('`raw/docs/chat/` (5)');
    expect(formatted).toContain('`raw/docs/chat/w01-2026-03-03-3.md` (2026-03-03) [lexical+semantic]');
    expect(formatted).toContain('"3月3日聊天"');
    expect(formatted).toContain('look-alike');
    expect(formatted).toContain('Anti-early-stop rule');
    expect(formatted).toContain('distinct state transitions/milestones');
    expect(formatted).toContain('showing 1 of 18');
    expect(formatted).toContain('远帆数据 — 营收: 2025Q4=12.5亿元');

    const truncated = formatPreflightMap(map, 260);
    expect(truncated.length).toBeLessThanOrEqual(260);
    expect(truncated).toContain('(map truncated)');
  });

  it('extracts multi-stock codes / ticker lists and renders partial table coverage warnings', () => {
    expect(
      extractExplicitSubjectCodes('按2022年末资本充足率排序：002142、002839、601398、601939'),
    ).toEqual(['002142', '002839', '601398', '601939']);
    expect(
      extractExplicitSubjectCodes('Compare 2023 net income of CURV, TJX, BKE, BASE, KE in USD.'),
    ).toEqual(['CURV', 'TJX', 'BKE', 'BASE', 'KE']);
    expect(extractExplicitSubjectCodes('What typhoon made landfall in Vietnam in 2012?')).toEqual([]);

    const partialMap: PreflightMap = {
      question: '比较 600036、601398 的营业总成本',
      entities: [],
      relations: [],
      directories: [{ dir: 'raw/docs/reports/zh/', hits: 3 }],
      files: [
        {
          path: 'raw/docs/pages/nature/14235dc79d58.md',
          title: 'Typhoon Pakhar (2012)',
          score: 0.88,
          channels: ['semantic'],
          docDate: '2012-04-01',
          snippet: 'Typhoon Pakhar made landfall in southern Vietnam.',
        },
      ],
      claims: [],
      totalMatchedClaims: 0,
      tableFacts: [
        {
          subject: '600036',
          statement: '600036 — 营业总成本: 2022: 180,250',
          date: '2022',
          sourcePath: 'raw/docs/reports/zh/cmb.md',
        },
      ],
      tableCoverage: {
        requestedSubjects: 2,
        matchedSubjects: 1,
        missingSubjects: ['601398'],
      },
      elapsedMs: 18,
    };
    const out = formatPreflightMap(partialMap);
    expect(out).toContain('"Typhoon Pakhar (2012)"');
    expect(out).toContain('PARTIAL: 1/2 subjects matched; missing: 601398');
  });

  it('preserves Table Facts and Key Claims via per-section budgets even with 10 verbose candidate files', () => {
    const files = Array.from({ length: 10 }, (_, idx) => ({
      path: `raw/docs/reports/zh/hash-${idx.toString().padStart(4, '0')}.md`,
      title: `6000${idx} 2023年年度报告完整版财务报表附注`,
      score: 0.9 - idx * 0.02,
      channels: ['lexical', 'semantic'],
      docDate: '2024-04-01',
      snippet: '这是一段非常冗长的财务报告正文摘要用于测试文件列表很长时是否会把底部的结构化表格事实和关键断言完全截断掉导致模型漏看重要信息。',
    }));
    const map: PreflightMap = {
      question: '比较 600036 的营业总成本与资本充足率',
      entities: [
        { id: 'cmb', name: '招商银行', type: 'organization', aliases: ['600036'], wikiPath: 'wiki/entities/cmb.md', mentionCount: 20, claimCount: 50 },
      ],
      relations: [{ source: '招商银行', type: 'operates_in', target: '中国银行业' }],
      hop2Paths: [{ chain: '招商银行 --owns--> 招银理财 ; 招银理财 --manages--> 固收产品', via: '招银理财', viaWikiPath: 'wiki/entities/cmb-wm.md', isBridge: false }],
      communities: [{ path: 'wiki/communities/cmb.md', title: '招商银行 Cluster' }],
      corpusDocCount: 397,
      directories: [{ dir: 'raw/docs/reports/zh/', hits: 10 }],
      files,
      claims: [
        {
          subject: '招商银行',
          statement: '招商银行2022年末资本充足率为17.77%',
          date: '2022-12-31',
          validFrom: null,
          validTo: null,
          status: 'fact',
          superseded: false,
          conflict: true,
          sourcePath: 'raw/docs/reports/zh/cmb.md',
        },
      ],
      totalMatchedClaims: 50,
      tableFacts: [
        {
          subject: '600036',
          statement: '600036 — 营业总成本: 2022: 180,250 (单位：百万元)',
          date: '2022',
          sourcePath: 'raw/docs/reports/zh/cmb.md',
        },
      ],
      elapsedMs: 25,
    };
    const formatted = formatPreflightMap(map, 2600);
    expect(formatted.length).toBeLessThanOrEqual(2600);
    expect(formatted).toContain('**Matched Table Facts**');
    expect(formatted).toContain('180,250');
    expect(formatted).toContain('**Key Claims');
    expect(formatted).toContain('(CONFLICT)');
    expect(formatted).toContain('**Graph Bridges & 2-Hop Leads**');
    expect(formatted).toContain('**Topic Communities (Global Overviews)**');
    expect(formatted).toContain('397 indexed documents');
  });

  it('discovers semantic entities via entity_embeddings and 2-hop bridge paths in buildPreflightMap', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knode-pf-v2-'));
    const ctx = await createContext(dir);
    try {
      const dim = ctx.config.embedding.dimensions;
      const unitVec = (slot: number) => {
        const v = new Array<number>(dim).fill(0);
        v[slot] = 1;
        return v;
      };
      await ctx.store.query(
        `INSERT INTO entities (id, name, type, aliases, description, mention_count)
         VALUES
           ('ent-nvidia', 'NVIDIA', 'organization', '["NVDA"]'::jsonb, 'GPU maker', 10),
           ('ent-blackwell', 'Blackwell', 'product', '[]'::jsonb, 'GPU architecture', 4),
           ('ent-tsmc', 'TSMC', 'organization', '["台积电"]'::jsonb, 'Foundry', 8),
           ('ent-generic', '本行', 'organization', '["600036"]'::jsonb, 'Generic hub', 900)`,
      );
      await ctx.store.query(
        `INSERT INTO entity_embeddings (entity_id, fold_sha, model, embedding)
         VALUES ('ent-nvidia', 'sha1', 'mock-embed', $1::vector)`,
        [toVectorLiteral(unitVec(0))],
      );
      await ctx.store.query(
        `INSERT INTO relations (id, source_id, target_id, type, weight)
         VALUES
           ('rel-1', 'ent-nvidia', 'ent-blackwell', 'produces', 3),
           ('rel-2', 'ent-blackwell', 'ent-tsmc', 'manufactured_by', 3)`,
      );
      await ctx.store.query(
        `INSERT INTO claims (id, subject_id, type, attribute, statement, status, kind, valid_from)
         VALUES
           ('cl-1', 'ent-nvidia', 'fact', 'sla_minutes', 'NVIDIA SLA is 15 minutes', 'fact', 'fact', '2024-01-01T00:00:00Z'),
           ('cl-2', 'ent-nvidia', 'fact', 'sla_minutes', 'NVIDIA SLA is 5 minutes', 'fact', 'fact', '2024-06-01T00:00:00Z')`,
      );

      const mockCtx = {
        ...ctx,
        config: { ...ctx.config, embedding: { ...ctx.config.embedding, provider: 'openai' as const } },
        embedder: {
          model: 'mock-embed',
          dimensions: dim,
          async embed(texts: string[]) {
            return texts.map((t) => (t.includes('辉达') ? unitVec(0) : unitVec(1)));
          },
        },
      };

      // Lexical-blind query: asks "辉达" and "台积电" (neither "NVIDIA" nor "Blackwell" appears verbatim!)
      const pf = await buildPreflightMap(mockCtx, '辉达 和 台积电 之间有什么代工合作？');
      expect(pf.entities.some((e) => e.name === 'NVIDIA')).toBe(true);
      expect(pf.entities.some((e) => e.name === 'TSMC')).toBe(true);
      expect(pf.entities.some((e) => e.name === '本行')).toBe(false);
      expect(pf.hop2Paths?.some((h) => h.isBridge && h.via === 'Blackwell')).toBe(true);
      expect(pf.claims.some((c) => c.conflict === true)).toBe(true);
    } finally {
      await ctx.datasources.closeAll();
      await ctx.store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('preserves single-seed 2-hop chains, enforces per-seed relation fairness, and renders multi-hop chain leads', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knode-pf-mh-'));
    const ctx = await createContext(dir);
    try {
      await ctx.store.query(
        `INSERT INTO entities (id, name, type, aliases, description, mention_count, wiki_path)
         VALUES
           ('ent-wekl', 'WEKL', 'organization', '[]'::jsonb, 'Radio station', 2, 'wiki/entities/wekl.md'),
           ('ent-augusta', 'Augusta', 'location', '[]'::jsonb, 'City', 4, 'wiki/entities/augusta.md'),
           ('ent-georgia', 'Georgia', 'location', '[]'::jsonb, 'US state', 6, 'wiki/entities/georgia.md'),
           ('ent-thai', 'Thailand', 'location', '[]'::jsonb, 'Country', 30, 'wiki/entities/thailand.md'),
           ('ent-king', 'King Sai Setthathirat', 'person', '["Setthathirath"]'::jsonb, 'Monarch', 2, 'wiki/entities/setthathirat.md'),
           ('ent-laos', 'Laos', 'location', '[]'::jsonb, 'Country', 8, 'wiki/entities/laos.md')`,
      );
      await ctx.store.query(
        `INSERT INTO entity_alias_keys (entity_id, kind, alias_key)
         VALUES
           ('ent-wekl', 'exact', 'wekl'),
           ('ent-thai', 'exact', 'thailand'),
           ('ent-king', 'exact', 'king sai setthathirat'),
           ('ent-king', 'exact', 'setthathirath')`,
      );
      // Add 10 high-weight Thailand edges so a global LIMIT or unfair sort would starve King Sai Setthathirat
      for (let idx = 1; idx <= 10; idx += 1) {
        await ctx.store.query(
          `INSERT INTO entities (id, name, type, aliases, mention_count) VALUES ($1, $2, 'location', '[]'::jsonb, 3)`,
          [`ent-t${idx}`, `ThaiNeighbor${idx}`],
        );
        await ctx.store.query(
          `INSERT INTO relations (id, source_id, target_id, type, weight) VALUES ($1, 'ent-thai', $2, 'related_to', 10)`,
          [`rel-t${idx}`, `ent-t${idx}`],
        );
      }
      await ctx.store.query(
        `INSERT INTO relations (id, source_id, target_id, type, weight)
         VALUES
           ('rel-wekl-1', 'ent-wekl', 'ent-augusta', 'located_in', 3),
           ('rel-wekl-2', 'ent-augusta', 'ent-georgia', 'located_in', 3),
           ('rel-king-1', 'ent-king', 'ent-laos', 'citizen_of', 1)`,
      );

      // Single-seed 4-hop question: Augusta -> Georgia has overlap === 0 with question terms, yet must survive
      const pfSingle = await buildPreflightMap(
        ctx,
        'Which county shares a border with the county where the most populous city in the state where WEKL operates is located?',
      );
      expect(pfSingle.hop2Paths?.some((h) => h.chain.includes('Augusta') && h.chain.includes('Georgia'))).toBe(true);
      expect(pfSingle.walkSteps?.some((s) => s.source === 'WEKL' && s.target === 'Augusta')).toBe(true);
      const md = formatPreflightMap(pfSingle);
      expect(md).toContain('**Multi-Hop Chain Leads**');
      expect(md).toContain('Georgia');

      // Hub fairness: Thailand has 10 weight-10 edges, King Sai Setthathirat has 1 weight-1 edge
      const pfFair = await buildPreflightMap(
        ctx,
        'What is the natural boundary between Thailand and the country Setthathirath is a citizen of?',
        { maxRelations: 6 },
      );
      expect(pfFair.relations.some((r) => r.source === 'King Sai Setthathirat' && r.target === 'Laos')).toBe(true);
    } finally {
      await ctx.datasources.closeAll();
      await ctx.store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('surfaces (RENAME/HISTORY) claims and prioritizes [primary] entity documents', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knode-pf-primary-'));
    const docsDir = path.join(dir, 'raw', 'docs');
    fs.mkdirSync(docsDir, { recursive: true });
    fs.writeFileSync(
      path.join(docsDir, 'stanley-cup-trivia.md'),
      '# Stanley Cup Trivia\n\nToronto Maple Leafs Stanley Cup history trivia mentions Toronto Maple Leafs winning championships many times.\n',
    );
    fs.writeFileSync(
      path.join(docsDir, 'toronto-maple-leafs.md'),
      '# Toronto Maple Leafs\n\nThe Toronto Maple Leafs won their first Stanley Cup under that name in 1932.\n',
    );
    const ctx = await createContext(dir);
    try {
      await sync(ctx);
      await ctx.store.query(
        `INSERT INTO entities (id, name, type, aliases, description, mention_count)
         VALUES ('ent-leafs', 'Toronto Maple Leafs', 'organization', '["Maple Leafs"]'::jsonb, 'NHL team', 12)`,
      );
      await ctx.store.query(
        `INSERT INTO entity_alias_keys (entity_id, kind, alias_key)
         VALUES
           ('ent-leafs', 'exact', 'toronto maple leafs'),
           ('ent-leafs', 'exact', 'maple leafs')`,
      );
      await ctx.store.query(
        `INSERT INTO claims (id, subject_id, type, attribute, statement, status, kind, valid_from)
         VALUES
           ('cl-1', 'ent-leafs', 'fact', 'sport', 'Toronto Maple Leafs play ice hockey in the NHL', 'fact', 'fact', '2020-01-01T00:00:00Z'),
           ('cl-2', 'ent-leafs', 'fact', 'name', 'Toronto Maple Leafs were formerly known as the Toronto St. Patricks until 1927', 'fact', 'fact', '1927-02-14T00:00:00Z')`,
      );

      const map = await buildPreflightMap(ctx, 'When did the Toronto Maple Leafs first win the Stanley Cup?');
      expect(map.files[0]?.path).toBe('raw/docs/toronto-maple-leafs.md');
      expect(map.files[0]?.channels[0]).toBe('primary');
      const renameClaim = map.claims.find((c) => c.statement.includes('formerly known as'));
      expect(renameClaim?.renameHistory).toBe(true);

      const formatted = formatPreflightMap(map);
      expect(formatted).toContain('[primary');
      expect(formatted).toContain('(RENAME/HISTORY)');
    } finally {
      await ctx.datasources.closeAll();
      await ctx.store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('filters ambiguous shared alias-only entity matches across namedEntities and namedSubjects', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knode-pf-alias-'));
    const ctx = await createContext(dir);
    try {
      await ctx.store.query(
        `INSERT INTO entities (id, name, type, aliases, mention_count)
         VALUES
           ('ent-hz-team', '杭州平台组', 'organization', '[]'::jsonb, 20),
           ('ent-xm-sla', '厦门平台组服务可用性', 'concept', '["服务可用性"]'::jsonb, 15),
           ('ent-wh-sla', '武汉平台组服务可用性', 'concept', '["服务可用性"]'::jsonb, 15)`,
      );
      await ctx.store.query(
        `INSERT INTO entity_alias_keys (entity_id, kind, alias_key)
         VALUES
           ('ent-hz-team', 'exact', '杭州平台组'),
           ('ent-xm-sla', 'exact', '厦门平台组服务可用性'),
           ('ent-xm-sla', 'exact', '服务可用性'),
           ('ent-wh-sla', 'exact', '武汉平台组服务可用性'),
           ('ent-wh-sla', 'exact', '服务可用性')`,
      );

      const q = '杭州平台组在2024年各周服务可用性的平均值是多少？';
      const ids = await namedEntities(ctx.store, q);
      expect(ids).toEqual(['ent-hz-team']);

      const subjects = await namedSubjects(ctx.store, q);
      expect(subjects.map((s) => s.text)).toEqual(['杭州平台组']);
    } finally {
      await ctx.datasources.closeAll();
      await ctx.store.close();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe('eval MCP URL tagging and system registration', () => {
  it('encodes and decodes system/task tag in loopback-safe URL path', () => {
    const url = taggedMcpUrl('http://127.0.0.1:43210/mcp', 'agent-knode-delegate', 't-bp~r2');
    expect(url).toMatch(/^http:\/\/127\.0\.0\.1:\d{1,5}\/[A-Za-z0-9/_-]*$/);
    expect(readEvalMcpTag(new Request(url))).toEqual({ system: 'agent-knode-delegate', task: 't-bp~r2' });
    expect(readEvalMcpTag(new Request('http://127.0.0.1:43210/mcp'))).toBeNull();
  });

  it('registers agent-knode-preflight as a diagnostic system', () => {
    expect(SYSTEMS['agent-knode-preflight']).toBeTypeOf('function');
    expect(DIAGNOSTIC_SYSTEMS).toContain('agent-knode-preflight');
    const sys = SYSTEMS['agent-knode-preflight']();
    expect(sys.id).toBe('agent-knode-preflight');
    expect(sys.group).toBe('knode');
  });

  it('shares a hardlinked wikiWithSources snapshot across concurrent holders and cleans up on last release', () => {
    const base = fs.mkdtempSync(path.join(os.tmpdir(), 'knode-wiki-snap-'));
    const wikiDir = path.join(base, 'wiki');
    const srcDir = path.join(base, 'sources');
    fs.mkdirSync(path.join(wikiDir, 'entities'), { recursive: true });
    fs.mkdirSync(path.join(srcDir, 'reports'), { recursive: true });
    fs.writeFileSync(path.join(wikiDir, 'entities', 'a.md'), '# Entity A\n');
    fs.writeFileSync(path.join(srcDir, 'reports', 'r1.md'), 'Revenue 100\n');

    try {
      const first = wikiWithSources(wikiDir, srcDir, 'wiki', 'raw/docs');
      const second = wikiWithSources(wikiDir, srcDir, 'wiki', 'raw/docs');
      expect(second.dir).toBe(first.dir);
      expect(fs.readFileSync(path.join(first.dir, 'wiki', 'entities', 'a.md'), 'utf8')).toBe('# Entity A\n');
      expect(fs.readFileSync(path.join(first.dir, 'raw', 'docs', 'reports', 'r1.md'), 'utf8')).toBe('Revenue 100\n');

      first.cleanup();
      // Snapshot stays alive while second holder is active
      expect(fs.existsSync(path.join(second.dir, 'wiki', 'entities', 'a.md'))).toBe(true);
      second.cleanup();
      // Cleaned up once last holder releases, leaving source files untouched
      expect(fs.existsSync(first.dir)).toBe(false);
      expect(fs.existsSync(path.join(wikiDir, 'entities', 'a.md'))).toBe(true);
      expect(fs.existsSync(path.join(srcDir, 'reports', 'r1.md'))).toBe(true);

      // Subsequent call after update sees new files
      fs.writeFileSync(path.join(srcDir, 'reports', 'r2.md'), 'Revenue 200\n');
      const third = wikiWithSources(wikiDir, srcDir, 'wiki', 'raw/docs');
      expect(third.dir).not.toBe(first.dir);
      expect(fs.readFileSync(path.join(third.dir, 'raw', 'docs', 'reports', 'r2.md'), 'utf8')).toBe('Revenue 200\n');
      third.cleanup();
    } finally {
      fs.rmSync(base, { recursive: true, force: true });
    }
  });

  it('detects descriptive global synthesis prompts and ranks communities by member excerpt', async () => {
    expect(isGlobalOrAggregationQuestion('Describe the various start and end dates of World War II.')).toBe(true);
    expect(isGlobalOrAggregationQuestion('Characterize the systems of genocide and forced labor during World War II.')).toBe(true);
    expect(isGlobalOrAggregationQuestion('What key events in 1941 culminated in the Pacific War?')).toBe(true);
    expect(isGlobalOrAggregationQuestion('When was Alan Turing born?')).toBe(false);

    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knode-preflight-comm-'));
    try {
      fs.mkdirSync(path.join(dir, 'raw', 'docs'), { recursive: true });
      fs.mkdirSync(path.join(dir, 'wiki', 'communities'), { recursive: true });
      fs.writeFileSync(path.join(dir, 'raw', 'docs', 'ww2.md'), 'Forced labor and concentration camps during World War II.');
      fs.writeFileSync(
        path.join(dir, 'wiki', 'communities', 'general-governorship.md'),
        '---\ntitle: "General Governorship Cluster"\n---\n# General Governorship Cluster\nMember Entities: Poles, Jews, Holocaust, forced labor, concentration camps.\n',
      );
      fs.writeFileSync(
        path.join(dir, 'wiki', 'communities', 'tsr.md'),
        '---\ntitle: "TSR Cluster"\n---\n# TSR Cluster\nMember Entities: Typhoon forecasts, Northwest Pacific.\n',
      );
      const ctx = await createContext(dir);
      try {
        await sync(ctx, { datasources: false });
        const map = await buildPreflightMap(ctx, 'Characterize the systems of genocide, concentration camps, and forced labor during World War II.');
        expect(map.communities?.some((comm) => comm.path === 'wiki/communities/general-governorship.md')).toBe(true);
        expect(map.communities?.some((comm) => comm.path === 'wiki/communities/tsr.md')).toBe(false);
      } finally {
        await ctx.datasources.closeAll();
        await ctx.store.close();
      }
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
