import fs from 'node:fs';
import path from 'node:path';
import { safePath } from '../fs/files.js';
import { RAW_DOCS } from '../fs/layout.js';
import { readContent } from '../fs/sidecar.js';
import { parseFrontmatter } from '../markdown.js';
import { isImageFile } from './converters/image.js';
import { isPdfFile } from './converters/pdf.js';
import { docDateOf } from './docdate.js';

export interface EmbeddedImageRef {
  /** Resolved source key under raw/docs/, e.g. raw/docs/diagrams/arch.png */
  imageRel: string;
  /** Raw match span in the markdown text. */
  matchStart: number;
  matchEnd: number;
  alt: string;
  hostRel: string;
  hostTitle: string;
  hostDate: string | null;
  sectionHeading: string | null;
  surrounding: string;
}

const MAX_HOST_CONTEXT_CHARS = 1_200;
const MAX_INLINE_VISUAL_CHARS = 2_500;
const SURROUNDING_RADIUS = 300;
const INLINE_MARKER = '> [Embedded visual:';

function isVisualRefTarget(rel: string): boolean {
  return isImageFile(rel) || isPdfFile(rel);
}

function cleanTarget(raw: string): string {
  let target = raw.trim();
  if (target.startsWith('<') && target.endsWith('>')) {
    target = target.slice(1, -1).trim();
  } else {
    const spaceIdx = target.search(/\s+["']/);
    if (spaceIdx > 0) target = target.slice(0, spaceIdx).trim();
  }
  target = target.split(/[?#]/)[0].trim();
  try {
    target = decodeURIComponent(target);
  } catch {
    // keep raw if malformed percent-encoding
  }
  return target;
}

function resolveVisualTarget(
  hostRel: string,
  rawTarget: string,
  allRawFiles?: ReadonlySet<string>,
): string | null {
  const cleaned = cleanTarget(rawTarget);
  if (!cleaned) return null;
  if (/^(?:https?:|data:|mailto:|file:)/i.test(cleaned)) return null;
  const hostPosix = hostRel.replace(/\\/g, '/');
  const hostDir = path.posix.dirname(hostPosix);
  let candidate: string;
  if (cleaned.startsWith(`${RAW_DOCS}/`)) {
    candidate = path.posix.normalize(cleaned);
  } else if (cleaned.startsWith('/')) {
    candidate = path.posix.normalize(`${RAW_DOCS}/${cleaned.replace(/^\/+/, '')}`);
  } else {
    candidate = path.posix.normalize(path.posix.join(hostDir, cleaned));
  }
  if (!candidate.startsWith(`${RAW_DOCS}/`)) return null;
  if (isVisualRefTarget(candidate)) {
    if (!allRawFiles || allRawFiles.has(candidate)) return candidate;
  }
  // Obsidian wikilink fallback: unique basename match under raw/docs/
  if (allRawFiles && !cleaned.includes('/')) {
    const lower = cleaned.toLowerCase();
    const matches: string[] = [];
    for (const file of allRawFiles) {
      if (isVisualRefTarget(file) && path.posix.basename(file).toLowerCase() === lower) {
        matches.push(file);
        if (matches.length > 1) break;
      }
    }
    if (matches.length === 1) return matches[0];
  }
  return isVisualRefTarget(candidate) && !allRawFiles ? candidate : null;
}

function nearestHeadingBefore(text: string, offset: number): string | null {
  const before = text.slice(0, offset);
  const lines = before.split('\n');
  for (let idx = lines.length - 1; idx >= 0; idx--) {
    const match = /^#{1,6}\s+(.+?)\s*$/.exec(lines[idx]);
    if (match) return match[1].trim();
  }
  return null;
}

function extractTitle(hostRel: string, fm: Record<string, unknown>, body: string): string {
  if (typeof fm.title === 'string' && fm.title.trim()) return fm.title.trim();
  const h1 = /^#\s+(.+?)\s*$/m.exec(body);
  if (h1) return h1[1].trim();
  return path.posix.basename(hostRel, path.posix.extname(hostRel));
}

function cleanSurrounding(text: string, start: number, end: number): string {
  const left = text.slice(Math.max(0, start - SURROUNDING_RADIUS), start);
  const right = text.slice(end, Math.min(text.length, end + SURROUNDING_RADIUS));
  const combined = `${left.trim()} [IMAGE] ${right.trim()}`.replace(/\s+/g, ' ').trim();
  return combined.slice(0, 650);
}

/**
 * Find all local image/PDF embeds in a Markdown document under `raw/docs/`.
 */
export function extractEmbeddedImageRefs(
  hostRel: string,
  markdown: string,
  allRawFiles?: ReadonlySet<string>,
): EmbeddedImageRef[] {
  if (!/!\[|<img\b/i.test(markdown)) return [];
  const parsed = parseFrontmatter(markdown);
  const hostTitle = extractTitle(hostRel, parsed.frontmatter, parsed.body);
  const hostDate = docDateOf(hostRel, parsed.frontmatter, parsed.body);
  const refs: EmbeddedImageRef[] = [];

  const patterns: { regex: RegExp; get: (m: RegExpExecArray) => { target: string; alt: string } }[] = [
    { regex: /!\[([^\]]*)\]\(([^)\n]+)\)/g, get: (m) => ({ alt: m[1] ?? '', target: m[2] ?? '' }) },
    { regex: /!\[\[([^\]|\n]+)(?:\|([^\]\n]*))?\]\]/g, get: (m) => ({ alt: m[2] ?? '', target: m[1] ?? '' }) },
    {
      regex: /<img\b[^>]*?\bsrc=["']([^"']+)["'][^>]*>/gi,
      get: (m) => ({
        target: m[1] ?? '',
        alt: /\balt=["']([^"']*)["']/i.exec(m[0])?.[1] ?? '',
      }),
    },
  ];

  for (const { regex, get } of patterns) {
    for (let match = regex.exec(markdown); match !== null; match = regex.exec(markdown)) {
      const { target, alt } = get(match);
      const imageRel = resolveVisualTarget(hostRel, target, allRawFiles);
      if (!imageRel) continue;
      refs.push({
        imageRel,
        matchStart: match.index,
        matchEnd: match.index + match[0].length,
        alt: alt.trim(),
        hostRel,
        hostTitle,
        hostDate,
        sectionHeading: nearestHeadingBefore(markdown, match.index),
        surrounding: cleanSurrounding(markdown, match.index, match.index + match[0].length),
      });
    }
  }

  refs.sort((a, b) => a.matchStart - b.matchStart);
  return refs;
}

/**
 * Scan Markdown/text files under `raw/docs/` and build a host-document context
 * string for each referenced visual asset so Vision transcription resolves
 * entities, dates, and acronyms against its parent document(s).
 */
export function collectHostImageContexts(
  dataDir: string,
  rawFiles: readonly string[],
  skipPredicate?: (rel: string) => boolean,
): Map<string, string> {
  const allSet = new Set(rawFiles);
  const grouped = new Map<string, string[]>();

  for (const rel of rawFiles) {
    if (!/\.(?:md|markdown|mdx)$/i.test(rel)) continue;
    if (skipPredicate?.(rel)) continue;
    let text: string;
    try {
      text = fs.readFileSync(safePath(dataDir, rel), 'utf8');
    } catch {
      continue;
    }
    if (!/!\[|<img\b/i.test(text)) continue;
    const refs = extractEmbeddedImageRefs(rel, text, allSet);
    for (const ref of refs) {
      const parts = [
        `Host document: ${ref.hostRel} (title: "${ref.hostTitle}"${ref.hostDate ? `, date: ${ref.hostDate}` : ''}${ref.sectionHeading ? `, section: "${ref.sectionHeading}"` : ''})`,
        ...(ref.alt ? [`Caption/alt: ${ref.alt}`] : []),
        ...(ref.surrounding ? [`Surrounding text: ${ref.surrounding}`] : []),
      ];
      const bucket = grouped.get(ref.imageRel) ?? [];
      bucket.push(parts.join('\n'));
      grouped.set(ref.imageRel, bucket);
    }
  }

  const out = new Map<string, string>();
  for (const [imageRel, entries] of grouped) {
    const joined = entries.join('\n---\n');
    out.set(imageRel, joined.length > MAX_HOST_CONTEXT_CHARS ? `${joined.slice(0, MAX_HOST_CONTEXT_CHARS)}…` : joined);
  }
  return out;
}

function stripFrontmatterBody(markdown: string): string {
  const fm = /^---[ \t]*\r?\n[\s\S]*?\r?\n---[ \t]*(?:\r?\n|$)/.exec(markdown);
  return (fm ? markdown.slice(fm[0].length) : markdown).trim();
}

/**
 * Expand embedded local image links in a Markdown document with concise sidecar
 * visual summaries (when their sidecar `content.md` already exists), so chunks
 * and Tier-1 entity/relation/table extraction see prose and figure facts jointly.
 */
export function inlineEmbeddedImageSummaries(
  dataDir: string,
  docRel: string,
  markdown: string,
): string {
  if (!/\.(?:md|markdown|mdx)$/i.test(docRel)) return markdown;
  if (!/!\[|<img\b/i.test(markdown)) return markdown;
  if (markdown.includes(INLINE_MARKER)) return markdown;

  const refs = extractEmbeddedImageRefs(docRel, markdown);
  if (refs.length === 0) return markdown;

  const seenImages = new Set<string>();
  const insertions: { offset: number; block: string }[] = [];

  for (const ref of refs) {
    if (seenImages.has(ref.imageRel)) continue;
    const rawSidecar = readContent(dataDir, ref.imageRel);
    if (!rawSidecar) continue;
    const body = stripFrontmatterBody(rawSidecar);
    if (!body) continue;
    seenImages.add(ref.imageRel);
    const trimmed = body.length > MAX_INLINE_VISUAL_CHARS ? `${body.slice(0, MAX_INLINE_VISUAL_CHARS)}\n…` : body;
    const quoted = trimmed.split('\n').map((line) => (line.trim() ? `> ${line}` : '>')).join('\n');
    const block = `\n\n${INLINE_MARKER} ${ref.imageRel}]\n${quoted}\n`;
    const nextNewline = markdown.indexOf('\n', ref.matchEnd);
    const insertAt = nextNewline === -1 ? markdown.length : nextNewline;
    insertions.push({ offset: insertAt, block });
  }

  if (insertions.length === 0) return markdown;
  insertions.sort((a, b) => b.offset - a.offset);
  let result = markdown;
  for (const { offset, block } of insertions) {
    result = `${result.slice(0, offset)}${block}${result.slice(offset)}`;
  }
  return result;
}
