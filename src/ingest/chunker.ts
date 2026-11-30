import path from 'node:path';
import { RecursiveCharacterTextSplitter } from '@langchain/textsplitters';
import { estimateTokens } from '../llm/tokens.js';
import { codeLanguageOf, splitCodebaseKey } from './codebase/files.js';

export interface ChunkPiece {
  content: string;
  tokenCount: number;
}

export interface ChunkContext {
  title?: string | null;
  date?: string | null;
}

const HEADING_RE = /^(#{1,4})\s+(.+?)\s*#*\s*$/;
const PIPE_SEP_RE = /^\s*\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?\s*$/;
const PIPE_ROW_RE = /^\s*\|.*\|\s*$/;
const SCALE_HINT_RE = /(?:单位\s*[:：]\s*[^\n|]{1,30}|币种\s*[:：]\s*[^\n|]{1,20}|in\s+(?:thousands|millions|billions)|\$?\s*in\s+(?:thousands|millions|billions)|amounts?\s+in\s+(?:thousands|millions|billions))/i;

function cleanHeaderText(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

function compactHeadingPath(headings: string[]): string {
  const joined = headings.filter(Boolean).join(' > ');
  return joined.length > 120 ? `${joined.slice(0, 119)}…` : joined;
}

interface TableCarry {
  header: string;
  separator: string;
  scale: string | null;
}

function pieceStartsInsideTable(piece: string): boolean {
  const lines = piece.split('\n').map((line) => line.trim()).filter(Boolean);
  if (lines.length === 0) return false;
  if (!PIPE_ROW_RE.test(lines[0])) return false;
  if (lines.length >= 2 && PIPE_SEP_RE.test(lines[1])) return false;
  return !PIPE_SEP_RE.test(lines[0]);
}

function scanChunkStructure(
  piece: string,
  headings: string[],
  activeTable: TableCarry | null,
  carriedScale: string | null,
): { headings: string[]; table: TableCarry | null; recentScale: string | null } {
  const nextHeadings = [...headings];
  let nextTable = activeTable;
  let recentScale: string | null = activeTable?.scale ?? carriedScale;
  const lines = piece.split('\n');

  for (let idx = 0; idx < lines.length; idx++) {
    const trimmed = lines[idx].trim();
    if (!trimmed) {
      if (nextTable && idx > 0 && !PIPE_ROW_RE.test(lines[idx - 1].trim())) {
        nextTable = null;
      }
      continue;
    }
    const heading = HEADING_RE.exec(trimmed);
    if (heading) {
      const level = heading[1].length;
      nextHeadings.length = level - 1;
      nextHeadings[level - 1] = cleanHeaderText(heading[2]);
      nextTable = null;
      recentScale = null;
      continue;
    }
    const scaleMatch = SCALE_HINT_RE.exec(trimmed);
    if (scaleMatch && !PIPE_ROW_RE.test(trimmed)) {
      recentScale = cleanHeaderText(scaleMatch[0]);
    }
    if (idx + 1 < lines.length && PIPE_ROW_RE.test(trimmed) && PIPE_SEP_RE.test(lines[idx + 1].trim())) {
      nextTable = {
        header: trimmed,
        separator: lines[idx + 1].trim(),
        scale: recentScale,
      };
      idx++;
      continue;
    }
    if (!PIPE_ROW_RE.test(trimmed) && !PIPE_SEP_RE.test(trimmed)) {
      nextTable = null;
    }
  }

  return { headings: nextHeadings, table: nextTable, recentScale };
}

function buildContextHeader(
  context: ChunkContext | undefined,
  headings: string[],
  piece: string,
  isFirst: boolean,
): string {
  const parts: string[] = [];
  const title = context?.title ? cleanHeaderText(context.title) : '';
  const date = context?.date ? cleanHeaderText(context.date) : '';
  const opening = piece.slice(0, 180).toLowerCase();
  if (title && (!isFirst || !opening.includes(title.toLowerCase()))) {
    parts.push(title.length > 90 ? `${title.slice(0, 89)}…` : title);
  }
  if (date && (!isFirst || !opening.includes(date.toLowerCase()))) {
    parts.push(date);
  }
  const section = compactHeadingPath(headings);
  if (section && !piece.trimStart().startsWith('#')) {
    parts.push(section);
  }
  return parts.length > 0 ? `[${parts.join(' | ')}]` : '';
}

/** Strip the single-line `[title | date | section]` header prepended by contextual chunking. */
export function stripChunkContext(content: string): string {
  const match = /^\[[^\n]+\]\n/.exec(content);
  return match ? content.slice(match[0].length) : content;
}

/**
 * Split a document into chunks using LangChain's RecursiveCharacterTextSplitter.
 * Markdown files use the markdown-aware separator set so headings stay intact;
 * `markdown` overrides the extension check for derived Markdown whose source
 * key ends in .pdf / .png / .jsonl.
 *
 * When `context` is provided on multi-chunk documents, each chunk receives a
 * deterministic contextual header (document title, date, active Markdown
 * heading path) and continuation chunks inside split Markdown tables inherit
 * the table's header and scale/unit line so vector and keyword recall preserve
 * subject, period, and column identity.
 */
export async function chunkText(
  filePath: string,
  content: string,
  opts: { chunkSize: number; chunkOverlap: number },
  extra: { markdown?: boolean; context?: ChunkContext } = {},
): Promise<ChunkPiece[]> {
  const ext = path.extname(filePath).toLowerCase();
  const isMarkdown = extra.markdown ?? (ext === '.md' || ext === '.markdown' || ext === '.mdx');
  const splitter = isMarkdown
    ? RecursiveCharacterTextSplitter.fromLanguage('markdown', opts)
    : new RecursiveCharacterTextSplitter(opts);
  const rawPieces = (await splitter.splitText(content))
    .map((p) => p.trim())
    .filter((p) => p.length > 0);

  if (!extra.context || rawPieces.length <= 1) {
    return rawPieces.map((p) => ({ content: p, tokenCount: estimateTokens(p) }));
  }

  let headings: string[] = [];
  let activeTable: TableCarry | null = null;
  let recentScale: string | null = null;

  return rawPieces.map((piece, idx) => {
    const prefixParts: string[] = [];
    const header = buildContextHeader(extra.context, isMarkdown ? headings : [], piece, idx === 0);
    if (header) prefixParts.push(header);
    if (isMarkdown && activeTable && pieceStartsInsideTable(piece)) {
      const tablePrefix = activeTable.scale
        ? `${activeTable.scale}\n${activeTable.header}\n${activeTable.separator}`
        : `${activeTable.header}\n${activeTable.separator}`;
      prefixParts.push(tablePrefix);
    }
    if (isMarkdown) {
      const scanned = scanChunkStructure(piece, headings, activeTable, recentScale);
      headings = scanned.headings;
      activeTable = scanned.table;
      recentScale = scanned.recentScale;
    }
    const text = prefixParts.length > 0 ? `${prefixParts.join('\n')}\n${piece}` : piece;
    return { content: text, tokenCount: estimateTokens(text) };
  });
}

/**
 * Split a repository file along its language's definitions (docs/design/25):
 * the recursive splitter tries the coarsest separator first — a top-level
 * `fn`, `class`, `def`, `export` — so a chunk is a whole definition where one
 * fits, and only a definition longer than a chunk is cut inside.
 *
 * Every chunk opens with the file it came from and the definition it sits in,
 * when that is not its own first line: code read out of context says little
 * (a `fn new()` could be anything), and the path is what tells an embedding,
 * a keyword search and a reader which `new` this is.
 */
export async function chunkCode(
  filePath: string,
  content: string,
  opts: { chunkSize: number; chunkOverlap: number },
): Promise<ChunkPiece[]> {
  const lang = codeLanguageOf(filePath);
  const key = splitCodebaseKey(filePath);
  const shown = key ? `${key.name}/${key.path}` : filePath;
  const header = `File: ${shown}${lang ? ` (${lang.name})` : ''}`;
  // code is denser than prose: smaller pieces keep one definition per chunk
  const size = Math.max(400, Math.min(opts.chunkSize, 1600));
  const splitter = new RecursiveCharacterTextSplitter({
    chunkSize: size,
    chunkOverlap: Math.min(opts.chunkOverlap, Math.floor(size / 8)),
    ...(lang?.separators ? { separators: lang.separators } : {}),
    keepSeparator: true,
  });
  const pieces = (await splitter.splitText(content)).map((p) => p.replace(/^\n+|\s+$/g, '')).filter((p) => p.trim().length > 0);
  let lastDefinition: string | null = null;
  return pieces.map((piece) => {
    const first = piece.split('\n', 1)[0];
    const opensDefinition = DEFINITION_LINE.test(first);
    const context = !opensDefinition && lastDefinition ? `${header} — in ${lastDefinition}` : header;
    // the last top-level definition this piece reaches into is where the next one continues
    for (const line of piece.split('\n')) if (DEFINITION_LINE.test(line)) lastDefinition = shorten(line.trim());
    const text = `${context}\n\n${piece}`;
    return { content: text, tokenCount: estimateTokens(text) };
  });
}

/** A top-level declaration in the common languages: what a chunk that continues it belongs to. */
const DEFINITION_LINE = /^(?:export\s+|pub(?:\([^)]*\))?\s+|public\s+|private\s+|protected\s+|internal\s+|async\s+|static\s+|abstract\s+|final\s+)*(?:function\*?|class|interface|type|enum|struct|trait|impl(?:<[^>]*>)?|fn|def|func|module|namespace|object|protocol|extension|actor|defmodule)\s+[A-Za-z_$]/;

function shorten(line: string): string {
  const clean = line.replace(/\s*\{\s*$/, '').replace(/\s+/g, ' ');
  return clean.length > 100 ? `${clean.slice(0, 99)}…` : clean;
}
