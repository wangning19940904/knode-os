import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createContext } from '../src/context.js';
import { sync } from '../src/ingest/sync.js';
import { buildPreflightMap, formatPreflightMap } from '../src/pack/preflight.js';
import { ask } from '../src/search/ask.js';
import { extractExplicitPathPrefixes, resolveQuestionScopeFilter, stripScopePreamble } from '../src/search/scope-prefix.js';
import { isEmptyFilter, NO_FILTER, resolveScopeFilter } from '../src/store/resolver.js';

const dirs: string[] = [];

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'knode-scope-prefix-'));
  dirs.push(dir);
  return dir;
}

afterEach(() => {
  while (dirs.length) fs.rmSync(dirs.pop()!, { recursive: true, force: true });
});

describe('explicit directory-prefix scope filtering', () => {
  it('extracts folder prefixes while ignoring dates, URLs, units, and slash alternatives', () => {
    expect(
      extractExplicitPathPrefixes(
        "The folder histories/u-075748f1/ holds one user's past chat sessions. Today is 2023/05/30 (Tue) 23:40. What degree did I graduate with?",
      ),
    ).toEqual(['histories/u-075748f1']);

    expect(
      extractExplicitPathPrefixes(
        "The folder chats/c01/ holds the full log of one user's chats with an assistant: 90 files in order.",
      ),
    ).toEqual(['chats/c01']);

    expect(
      extractExplicitPathPrefixes('请查看目录 周报/2024-W44 里的风险变更记录'),
    ).toEqual(['周报/2024-W44']);

    expect(
      extractExplicitPathPrefixes('Check https://example.com/histories/u-999/ for SNL 12/6/1997, BMI 30 kg/m2, 1/18 scale, main/principal cast, 他/她的姐姐'),
    ).toEqual([]);
  });

  it('strips leading folder-scoping preamble paragraph only when resolved into filter.sources', () => {
    const multiPara =
      "The folder histories/u-075748f1/ holds one user's past chat sessions.\n\nWhat degree did I graduate with?";
    const scoped = resolveScopeFilter({ sources: ['raw/docs/histories/u-075748f1'] });
    expect(stripScopePreamble(multiPara, scoped)).toBe('What degree did I graduate with?');
    expect(stripScopePreamble(multiPara, NO_FILTER)).toBe(multiPara);

    const singlePara = '请查看目录 周报/2024-W44 里的风险变更记录';
    const zhScoped = resolveScopeFilter({ sources: ['raw/docs/周报/2024-W44'] });
    expect(stripScopePreamble(singlePara, zhScoped)).toBe(singlePara);
  });

  it('resolves verified folder prefixes and scopes both ask() and buildPreflightMap() to that folder only', async () => {
    const dir = tempDir();
    const ctx = await createContext(dir);
    try {
      const userADir = path.join(dir, 'raw', 'docs', 'histories', 'u-aaa');
      const userBDir = path.join(dir, 'raw', 'docs', 'histories', 'u-bbb');
      fs.mkdirSync(userADir, { recursive: true });
      fs.mkdirSync(userBDir, { recursive: true });

      const fileA = path.join(userADir, '001-2023-05-20.md');
      const fileB = path.join(userBDir, '001-2023-05-20.md');
      fs.writeFileSync(
        fileA,
        '# Chat session 001\n\nUser: I graduated with a degree in Mechanical Engineering from Purdue.\nAssistant: Congratulations on your Mechanical Engineering degree!\n',
      );
      fs.writeFileSync(
        fileB,
        '# Chat session 001\n\nUser: I graduated with a degree in Business Administration from NYU. What degree did I graduate with? Business Administration!\nAssistant: You graduated with a degree in Business Administration.\n',
      );

      await sync(ctx, { extract: false });

      const questionA =
        "The folder histories/u-aaa/ holds one user's past chat sessions with an assistant: 1 session. Today is 2023/05/30 (Tue) 23:40. The user now asks: What degree did I graduate with?";
      const resolved = await resolveQuestionScopeFilter(ctx.store, questionA);
      expect(resolved.sources).toEqual(['raw/docs/histories/u-aaa']);

      const missing = await resolveQuestionScopeFilter(
        ctx.store,
        'The folder histories/u-missing/ holds chats. What degree did I graduate with?',
      );
      expect(isEmptyFilter(missing)).toBe(true);

      const explicit = resolveScopeFilter({ sources: ['raw/docs/histories/u-bbb'] });
      const kept = await resolveQuestionScopeFilter(ctx.store, questionA, explicit);
      expect(kept.sources).toEqual(['raw/docs/histories/u-bbb']);

      const askResult = await ask(ctx.store, ctx.config, ctx.embedder, ctx.llm, questionA, { track: false });
      expect(askResult.route.scopePrefixes).toEqual(['raw/docs/histories/u-aaa']);
      expect(askResult.contexts.length).toBeGreaterThan(0);
      expect(askResult.contexts.every((c) => c.path.startsWith('raw/docs/histories/u-aaa/'))).toBe(true);
      expect(askResult.contexts.some((c) => c.content.includes('Mechanical Engineering'))).toBe(true);
      expect(askResult.contexts.some((c) => c.path.includes('u-bbb'))).toBe(false);

      const preflight = await buildPreflightMap(ctx, questionA);
      expect(preflight.scopePrefixes).toEqual(['raw/docs/histories/u-aaa']);
      expect(preflight.files.length).toBeGreaterThan(0);
      expect(preflight.files.every((f) => f.path.startsWith('raw/docs/histories/u-aaa/'))).toBe(true);
      expect(formatPreflightMap(preflight)).toContain('_Scoped to: `raw/docs/histories/u-aaa/`_');
    } finally {
      await ctx.store.close();
    }
  });
});
