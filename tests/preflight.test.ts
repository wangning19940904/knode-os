import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { formatPreflightMap, type PreflightMap } from '../src/pack/preflight.js';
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
    expect(formatted).toContain('showing 1 of 18');
    expect(formatted).toContain('远帆数据 — 营收: 2025Q4=12.5亿元');

    const truncated = formatPreflightMap(map, 260);
    expect(truncated.length).toBeLessThanOrEqual(260);
    expect(truncated).toContain('(map truncated)');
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
});
