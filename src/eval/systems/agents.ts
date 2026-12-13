import path from 'node:path';
import { z } from 'zod';
import { isImageFile } from '../../ingest/converters/image.js';
import { isPdfFile } from '../../ingest/converters/pdf.js';
import { inspectVisualAsset } from '../../ingest/visual-inspect.js';
import { readOnlyDir, runAgent } from '../agent.js';
import type { StagedCorpus } from '../pack.js';
import { startServedTools } from '../toolhost.js';
import type { CorpusDoc } from '../types.js';
import { recordAgent, shimClient, SystemEnv, SystemUnderTest } from './types.js';

/**
 * The grep baseline (docs/design/23 §3): a Codex agent in a copy of the
 * source documents with nothing else beside them, read-only, searching with
 * the shell tools it chooses (rg, grep, sed, cat). No index, no build — the
 * question is whether any knowledge base beats this on quality per token.
 */

/** Commands an answering agent is told it has, unless a run says otherwise (`eval run --agent-budget`). */
export const AGENT_BUDGET = 20;
/** Maximum configurable command budget for budget-curve evaluations (e.g. 5 / 10 / 20 / 40 / 100). */
export const AGENT_BUDGET_MAX = 100;

/**
 * The command budget of this run's answering agents: `KNODE_EVAL_AGENT_BUDGET`
 * (set by `eval run --agent-budget`), 1 to 100, else 20. A low budget is the
 * condition under which what an arm has beside grep can pay for itself: at 20
 * every arm of the 2026-11 campaign answered in four to six commands, so the
 * budget never bound and the arms differed only in what they spent.
 */
export function agentBudget(env: NodeJS.ProcessEnv = process.env): number {
  const n = Number(env.KNODE_EVAL_AGENT_BUDGET);
  return Number.isInteger(n) && n >= 1 && n <= AGENT_BUDGET_MAX ? n : AGENT_BUDGET;
}

/**
 * The steps after which a session is stopped: the default (runAgent's 25) at the default budget, else the
 * budget and two more — "about n commands" leaves room for one over and the answer.
 */
export function agentMaxSteps(env: NodeJS.ProcessEnv = process.env): number | undefined {
  const n = agentBudget(env);
  return n === AGENT_BUDGET ? undefined : n + 2;
}

export const AGENT_BRIEF = (where: string) => `You are answering a question about a document collection. ${where}
Work read-only: search and read the files with shell commands (rg, grep, ls, sed -n, head, cat). You have a budget of about ${agentBudget()} commands; answer before you run out. Do not use the network.`;

/**
 * An agent arm's brief (docs/design/33 §2): the one skeleton every file agent
 * gets, with what this arm has — the sentence saying what the folder holds and
 * which tools sit beside it — and, for an arm with knode's tools, the guide to
 * them after it. The four arms of the ladder differ in these alone
 * (src/eval/systems/briefs.ts lists them; tests/eval-briefs.test.ts shows them
 * side by side), so a comparison between two arms is a comparison of what
 * they have, not of how they were asked.
 */
export function armBrief(has: string, guide?: string): string {
  return `${AGENT_BRIEF(has)}${guide ? `\n\n${guide}` : ''}`;
}

/** Arm A's sentence: the sources, nothing else. */
export const GREP_HAS = 'The current directory holds the source documents.';

/**
 * A code localization pack's repository (docs/design/37 §3): the name of the one `codebase/<name>/`
 * folder every staged document lies in, or null for any other corpus.
 */
export function stagedRepository(staged: Pick<StagedCorpus, 'docs'>): string | null {
  const names = new Set(staged.docs.map((d) => /^codebase\/([^/]+)\//.exec(d.path)?.[1] ?? ''));
  const [name] = names;
  return names.size === 1 && name ? name : null;
}

/** Arm A's sentence on a repository: the session's working tree is the repository at its base commit. */
export const GREP_HAS_REPOSITORY = (name: string) => `The current directory is the code repository ${name}: its files as of one commit, without git history.`;

/**
 * The catalog `agent-grep-catalog` finds beside the sources (docs/design/38 §5.2): one line per staged document — its
 * path, and the title and date the pack's corpus metadata (`corpus.jsonl`) gives it, blank where it gives none.
 * Written from that metadata alone, never by a model, and from nothing of the pack's gold, holdout or tasks: what
 * it adds to arm A is a table of contents, so that an arm whose files have hashed names
 * (`real-mudabench`'s `reports/en/88ee6102cbb1.md`) can find a company's report without knode's compiled pages.
 */
export function catalogText(docs: readonly Pick<CorpusDoc, 'path' | 'title' | 'date'>[]): string {
  const cell = (s: string | undefined) => (s ?? '').replace(/\s+/g, ' ').replace(/\|/g, '\\|').trim();
  const rows = [...docs].sort((a, b) => a.path.localeCompare(b.path)).map((d) => `| ${cell(d.path)} | ${cell(d.title)} | ${cell(d.date)} |`);
  return ['# Catalog of the source documents', '', '| path | title | date |', '| --- | --- | --- |', ...rows, ''].join('\n');
}

/** The catalog's file name: `CATALOG.md`, unless the corpus has a document of that name at its root. */
export function catalogFile(docs: readonly Pick<CorpusDoc, 'path'>[]): string {
  const taken = new Set(docs.map((d) => d.path));
  let name = 'CATALOG.md';
  for (let i = 2; taken.has(name); i++) name = `CATALOG-${i}.md`;
  return name;
}

/** `agent-grep-catalog`'s sentence: arm A's, and one more saying what the catalog is. */
export const GREP_CATALOG_HAS = (file = 'CATALOG.md') => `${GREP_HAS} ${file} lists every document, one per line, with its path, title and date (taken from the collection's metadata).`;

export const GREP_VISION_TOOL = 'inspect_image';

export const GREP_VISION_HAS = `${GREP_HAS} You also have one tool, \`${GREP_VISION_TOOL}\` (on the MCP server vision): ${GREP_VISION_TOOL}(path, question, page?, pages?) runs a vision model on an image file (.png/.jpg/.webp/etc.) or 1–3 pages of a PDF (.pdf) in the current directory to answer a focused visual question. Each ${GREP_VISION_TOOL} call counts against the budget as a command does.`;

export function hasVisualAssets(docs: readonly Pick<CorpusDoc, 'path'>[]): boolean {
  return docs.some((d) => isImageFile(d.path) || isPdfFile(d.path));
}

export function agentGrep(): SystemUnderTest {
  return grepArm('agent-grep', 'Codex agent with grep over the sources', false);
}

/**
 * `agent-grep-catalog` (docs/design/38 §5.2): arm A's folder and brief, and a catalog file beside the sources
 * (`catalogText`), so that what a wiki adds as a table of contents is told apart from what it adds as compiled
 * knowledge. Not on a repository: its catalog would be its file list. Run only when named.
 */
export function agentGrepCatalog(): SystemUnderTest {
  return {
    ...grepArm('agent-grep-catalog', 'Codex agent with grep over the sources and a catalog of them', true),
    applicable: (_pack, staged) => !staged || stagedRepository(staged) === null,
  };
}

function safeUnderRoot(rootDir: string, relPath: string): { absPath: string; rel: string } {
  const cleaned = relPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const resolvedRoot = path.resolve(rootDir);
  const absPath = path.resolve(resolvedRoot, cleaned);
  if (absPath !== resolvedRoot && !absPath.startsWith(`${resolvedRoot}${path.sep}`)) {
    throw new Error(`path escapes corpus directory: ${relPath}`);
  }
  return { absPath, rel: path.relative(resolvedRoot, absPath).replace(/\\/g, '/') };
}

/**
 * Fair multimodal baseline: Arm A (`rg/grep/sed/cat` over raw sources) plus
 * an on-demand `inspect_image(path, question, page?, pages?)` MCP tool metered
 * through the run's shim. Compares on-demand visual lookup against knode's
 * pre-compiled multimodal knowledge base + graph + sidecars + `knode_inspect_image`.
 */
export function agentGrepVision(): SystemUnderTest {
  return {
    id: 'agent-grep-vision',
    label: 'Codex agent with grep over the sources and on-demand vision inspection',
    group: 'agent-grep',
    kind: 'agent',
    answers: true,
    async answer(task, prompt, env: SystemEnv) {
      await env.quota.wait();
      const copy = readOnlyDir(env.staged.dir, 'corpus');
      const inspected = new Set<string>();
      const vision = shimClient(env, { system: 'agent-grep-vision', stage: 'vision', task: task.id });
      const host = await startServedTools(
        {
          name: 'vision',
          version: '0.1.0',
          instructions: `Use ${GREP_VISION_TOOL} to inspect image files (.png/.jpg/.webp) or specific page(s) of PDF files (.pdf) in the current directory.`,
        },
        [GREP_VISION_TOOL],
        (server) => {
          server.registerTool(
            GREP_VISION_TOOL,
            {
              title: 'Inspect an image or PDF page visually',
              description: 'Run targeted vision analysis on an image file or 1–3 specific pages of a PDF in the current corpus directory.',
              inputSchema: {
                path: z.string().describe('Relative path to an image or PDF file in the current directory'),
                question: z.string().min(1).describe('Focused question about what to read or verify in the image/page'),
                page: z.number().int().min(1).optional().describe('1-based page number for PDF files (default 1)'),
                pages: z.array(z.number().int().min(1)).min(1).max(3).optional().describe('Up to 3 1-based page numbers for PDF files'),
              },
            },
            async ({ path: relPath, question, page, pages }) => {
              const { absPath, rel } = safeUnderRoot(copy.dir, relPath);
              inspected.add(rel);
              const pageList = pages?.length ? pages : page !== undefined ? [page] : undefined;
              const result = await inspectVisualAsset({ absPath, rel, question, pages: pageList, vision });
              return { content: [{ type: 'text' as const, text: JSON.stringify(result, null, 2) }] };
            },
          );
        },
      );
      try {
        const r = await runAgent({
          cwd: copy.dir,
          sandbox: 'read-only',
          model: env.models.model,
          effort: env.models.answerEffort,
          maxSteps: agentMaxSteps(),
          prompt: `${armBrief(GREP_VISION_HAS)}\n\n${prompt}`,
          mcp: { name: 'vision', url: host.url, token: host.secret, enabledTools: [GREP_VISION_TOOL] },
        });
        recordAgent(env.meter, { system: 'agent-grep-vision', stage: 'agent', task: task.id }, env.models.model, r);
        const retrieved = [...new Set([...r.filesTouched, ...inspected])];
        return {
          text: r.text,
          retrieved,
          toolCalls: r.toolCalls,
          commands: r.commands,
          outputs: r.outputs,
          capped: r.capped,
          closing: r.closing,
          leaked: r.leaked,
          error: r.error,
        };
      } finally {
        await host.close().catch(() => {});
        copy.cleanup();
      }
    },
  };
}

function grepArm(id: 'agent-grep' | 'agent-grep-catalog', label: string, catalog: boolean): SystemUnderTest {
  return {
    id,
    label,
    group: 'agent-grep',
    kind: 'agent',
    answers: true,
    async answer(task, prompt, env: SystemEnv) {
      await env.quota.wait();
      // a repository is the session's working tree, as it is for a coding agent (docs/design/37 §3)
      const repo = catalog ? null : stagedRepository(env.staged);
      // the catalog of the documents staged now: an update batch's among them once it is applied
      const file = catalog ? catalogFile(env.staged.docs) : null;
      const copy = readOnlyDir(env.staged.dir, 'corpus', file ? { extraFiles: { [file]: catalogText(env.staged.docs) } } : undefined);
      try {
        const has = file ? GREP_CATALOG_HAS(file) : repo ? GREP_HAS_REPOSITORY(repo) : GREP_HAS;
        const r = await runAgent({
          cwd: repo ? path.join(copy.dir, 'codebase', repo) : copy.dir,
          sandbox: 'read-only',
          model: env.models.model,
          effort: env.models.answerEffort,
          maxSteps: agentMaxSteps(),
          disableViewImage: true,
          prompt: `${armBrief(has)}\n\n${prompt}`,
        });
        recordAgent(env.meter, { system: id, stage: 'agent', task: task.id }, env.models.model, r);
        // the catalog is no document read
        const touched = r.filesTouched.filter((f) => f !== file);
        return { text: r.text, retrieved: repo ? touched.map((f) => `codebase/${repo}/${f}`) : touched, toolCalls: r.toolCalls, commands: r.commands, outputs: r.outputs, capped: r.capped, closing: r.closing, leaked: r.leaked, error: r.error };
      } finally {
        copy.cleanup();
      }
    },
  };
}
