import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { isolatedCopy } from '../src/eval/agent.js';
import { wikiWithSources } from '../src/eval/systems/llm-wiki.js';

/**
 * A question's own copy of the corpus (src/eval/agent.ts `isolatedCopy`), made and removed off the event loop: on the
 * 100x reports corpus (47,300 files) a synchronous copy and removal took about half a minute a question, during which
 * a run answering many at once answered none of serve's polls.
 */

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'knode-isolated-copy-'));
const src = path.join(tmp, 'corpus');
const files = 3000;

afterAll(() => fs.rmSync(tmp, { recursive: true, force: true }));

function corpus(): void {
  for (let i = 0; i < files; i++) {
    const dir = path.join(src, `w${String(i % 30).padStart(2, '0')}`);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(path.join(dir, `d${i}.md`), `document ${i}\n${'x'.repeat(200)}\n`);
  }
}

const listed = (dir: string) => fs.readdirSync(dir, { recursive: true }).map(String).filter((f) => f.endsWith('.md')).sort();

describe('a question\'s copy of the corpus', () => {
  it('holds every file, leaves the event loop free while it is made, and is removed after', async () => {
    corpus();
    let ticks = 0;
    const timer = setInterval(() => ticks++, 1);
    const copy = await isolatedCopy(src, 'corpus');
    clearInterval(timer);
    // the loop ran while the copy was made: a synchronous copy lets no timer fire until it returns
    expect(ticks).toBeGreaterThan(0);
    expect(listed(copy.dir)).toEqual(listed(src));
    expect(fs.readFileSync(path.join(copy.dir, 'w07', 'd7.md'), 'utf8')).toBe(fs.readFileSync(path.join(src, 'w07', 'd7.md'), 'utf8'));
    // a write in the copy reaches nothing else
    fs.writeFileSync(path.join(copy.dir, 'w00', 'd0.md'), 'changed');
    expect(fs.readFileSync(path.join(src, 'w00', 'd0.md'), 'utf8')).toMatch(/^document 0/);
    const root = path.dirname(copy.dir);
    copy.cleanup();
    for (let i = 0; i < 200 && fs.existsSync(root); i++) await new Promise((r) => setTimeout(r, 25));
    expect(fs.existsSync(root)).toBe(false);
  });

  it('puts a wiki beside the sources the same way', async () => {
    const wiki = path.join(tmp, 'wiki');
    fs.mkdirSync(path.join(wiki, 'sources'), { recursive: true });
    fs.writeFileSync(path.join(wiki, 'index.md'), '# Index\n');
    const copy = await wikiWithSources(wiki, src, 'wiki', 'raw/docs');
    expect(fs.existsSync(path.join(copy.dir, 'wiki', 'index.md'))).toBe(true);
    expect(listed(path.join(copy.dir, 'raw', 'docs')).length).toBe(files);
    copy.cleanup();
  });
});
