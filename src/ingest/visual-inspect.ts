import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import sharp from 'sharp';
import { isImageFile } from './converters/image.js';
import { extractPdfPageText, isPdfFile, renderPdfPage } from './converters/pdf.js';
import { DEFAULT_MAX_IMAGE_DIMENSION, requireVision, stripOuterFence, VisionModel } from './converters/shared.js';

export interface InspectVisualOptions {
  absPath: string;
  rel: string;
  question: string;
  /** 1-based page number(s) when inspecting a PDF (up to 3 pages per call; defaults to [1]). */
  pages?: number[];
  vision?: VisionModel;
  maxImageDimension?: number;
}

export interface InspectVisualResult {
  path: string;
  kind: 'image' | 'pdf';
  pages?: number[];
  totalPages?: number;
  model: string;
  answer: string;
}

const MAX_INSPECT_PDF_PAGES = 3;

const VISUAL_INSPECT_SYSTEM = [
  'You are performing targeted visual verification on an original image or PDF page(s) for a knowledge base.',
  'Answer the focus question accurately and concisely from what is visibly shown in the image(s).',
  'Quote exact numbers, units, labels, axis ticks, arrow directions, branch conditions, timestamps, and footnotes verbatim.',
  'If the requested item, object type (e.g. chart vs logo), metric/axis, branch, value, or page premise is NOT shown or is redacted in the image(s), start your response with "PREMISE NOT MET:" followed by what is actually visible — never guess, extrapolate, or treat a different item as matching the question.',
].join(' ');

/**
 * Inspect an original image or 1–3 specific pages of a PDF on demand using a
 * vision model. Used by both `knode_inspect_image` (MCP) and `agent-grep-vision`.
 */
export async function inspectVisualAsset(opts: InspectVisualOptions): Promise<InspectVisualResult> {
  const { absPath, rel, question } = opts;
  if (!fs.existsSync(absPath) || !fs.statSync(absPath).isFile()) {
    throw new Error(`visual asset not found: ${rel}`);
  }
  const vision = requireVision(opts.vision, rel);
  const maxDim = Math.max(256, opts.maxImageDimension ?? DEFAULT_MAX_IMAGE_DIMENSION);
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'knode-inspect-'));

  try {
    if (isImageFile(rel)) {
      const normalized = path.join(tempDir, 'image.png');
      await sharp(absPath, { pages: 1 })
        .rotate()
        .resize({ width: maxDim, height: maxDim, fit: 'inside', withoutEnlargement: true })
        .flatten({ background: '#ffffff' })
        .png()
        .toFile(normalized);
      const response = await vision.complete(
        [
          { role: 'system', content: VISUAL_INSPECT_SYSTEM },
          { role: 'user', content: `Source image: ${rel}\nFocus question: ${question}` },
        ],
        { images: [{ path: normalized, mimeType: 'image/png' }], maxTokens: 4_000 },
      );
      return {
        path: rel,
        kind: 'image',
        model: vision.label,
        answer: stripOuterFence(response).trim(),
      };
    }

    if (isPdfFile(rel)) {
      const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
      const data = new Uint8Array(fs.readFileSync(absPath));
      const pdf = await pdfjs.getDocument({ data, useSystemFonts: true, isEvalSupported: false }).promise;
      try {
        const requested = (opts.pages?.length ? opts.pages : [1])
          .map((n) => Math.trunc(n))
          .filter((n) => n >= 1 && n <= pdf.numPages);
        const uniquePages = [...new Set(requested)].slice(0, MAX_INSPECT_PDF_PAGES);
        if (uniquePages.length === 0) {
          throw new Error(`requested page(s) out of range for ${rel} (1..${pdf.numPages})`);
        }
        const renderedPaths: string[] = [];
        const textHints: string[] = [];
        for (const pageNum of uniquePages) {
          const page = await pdf.getPage(pageNum);
          try {
            const outPng = path.join(tempDir, `page-${pageNum}.png`);
            await renderPdfPage(page, outPng, maxDim);
            renderedPaths.push(outPng);
            const pageText = (await extractPdfPageText(page)).slice(0, 600);
            if (pageText) textHints.push(`Page ${pageNum} text preview: ${pageText}`);
          } finally {
            page.cleanup();
          }
        }
        const hintBlock = textHints.length ? `\n\nOptional text layer excerpt:\n${textHints.join('\n---\n')}` : '';
        const response = await vision.complete(
          [
            { role: 'system', content: VISUAL_INSPECT_SYSTEM },
            {
              role: 'user',
              content: `Source PDF: ${rel} (showing page${uniquePages.length > 1 ? 's' : ''} ${uniquePages.join(', ')} of ${pdf.numPages}, in order)\nFocus question: ${question}${hintBlock}`,
            },
          ],
          {
            images: renderedPaths.map((p) => ({ path: p, mimeType: 'image/png' })),
            maxTokens: 4_000,
          },
        );
        return {
          path: rel,
          kind: 'pdf',
          pages: uniquePages,
          totalPages: pdf.numPages,
          model: vision.label,
          answer: stripOuterFence(response).trim(),
        };
      } finally {
        await pdf.destroy();
      }
    }

    throw new Error(`unsupported visual file type for inspection: ${rel} (expected an image or .pdf)`);
  } finally {
    fs.rmSync(tempDir, { recursive: true, force: true });
  }
}
