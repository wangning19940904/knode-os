import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import type { PDFPageProxy } from 'pdfjs-dist';
import type { ConverterInput, DocumentConverterPlugin } from '../../plugins/types.js';
import { ConversionResult, DEFAULT_MAX_IMAGE_DIMENSION, DEFAULT_MAX_PDF_PAGES, meaningfulLength, transcribeImage, withProvenance } from './shared.js';

/**
 * The built-in PDF converter: text pages are read with pdf.js, scanned pages
 * without extractable text are rendered and sent through Vision, and mixed
 * pages containing embedded images or substantial vector graphics (charts,
 * diagrams, flowcharts) fuse the exact pdf.js text layer with a Vision visual
 * supplement when a vision model is configured.
 */

/** Minimum vector drawing primitives on a text page before treating it as containing a vector chart/diagram. */
export const PDF_VECTOR_VISUAL_THRESHOLD = 24;

export interface PdfPageVisualStats {
  imageOps: number;
  vectorOps: number;
  hasVisuals: boolean;
}

export function isPdfFile(file: string): boolean {
  return path.extname(file).toLowerCase() === '.pdf';
}

/**
 * Inspect a PDF page's operator list for embedded raster images or dense vector
 * drawing paths (bar/line charts, flowcharts, architecture figures). Simple
 * header/footer divider rules stay well below `PDF_VECTOR_VISUAL_THRESHOLD`.
 */
export async function inspectPdfPageVisuals(
  page: PDFPageProxy,
  ops: Record<string, number>,
): Promise<PdfPageVisualStats> {
  const list = await page.getOperatorList();
  const imageOpSet = new Set<number>([
    ops.paintImageXObject,
    ops.paintInlineImageXObject,
    ops.paintImageMaskXObject,
    ops.paintImageXObjectRepeat,
    ops.paintInlineImageXObjectGroup,
    ops.paintImageMaskXObjectGroup,
  ].filter((v): v is number => typeof v === 'number'));
  const pathPrimSet = new Set<number>([
    ops.lineTo,
    ops.curveTo,
    ops.curveTo2,
    ops.curveTo3,
    ops.rectangle,
  ].filter((v): v is number => typeof v === 'number'));
  const strokeFillSet = new Set<number>([
    ops.stroke,
    ops.closeStroke,
    ops.fill,
    ops.eoFill,
    ops.fillStroke,
    ops.eoFillStroke,
    ops.closeFillStroke,
    ops.closeEOFillStroke,
  ].filter((v): v is number => typeof v === 'number'));
  const constructPathOp = typeof ops.constructPath === 'number' ? ops.constructPath : -1;

  let imageOps = 0;
  let vectorOps = 0;
  const fnArray = list.fnArray ?? [];
  const argsArray = list.argsArray ?? [];
  for (let idx = 0; idx < fnArray.length; idx++) {
    const fn = fnArray[idx];
    if (imageOpSet.has(fn)) {
      imageOps++;
    } else if (fn === constructPathOp) {
      const subOps = argsArray[idx]?.[0];
      if (Array.isArray(subOps)) {
        for (const sub of subOps) {
          if (pathPrimSet.has(sub as number)) vectorOps++;
        }
      } else {
        vectorOps++;
      }
    } else if (pathPrimSet.has(fn) || strokeFillSet.has(fn)) {
      vectorOps++;
    }
  }
  return {
    imageOps,
    vectorOps,
    hasVisuals: imageOps > 0 || vectorOps >= PDF_VECTOR_VISUAL_THRESHOLD,
  };
}

function isEmptyVisualSupplement(body: string): boolean {
  const trimmed = body.trim();
  return !trimmed || /^none\.?$/i.test(trimmed) || /^no substantive visual/i.test(trimmed);
}

export async function convertPdf(input: ConverterInput): Promise<ConversionResult> {
  const { absPath: sourcePath, rel: rawRel, vision } = input;
  const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
  const data = new Uint8Array(fs.readFileSync(sourcePath));
  const loadingTask = pdfjs.getDocument({ data, useSystemFonts: true, isEvalSupported: false });
  const pdf = await loadingTask.promise;
  const maxPages = Math.max(1, input.maxPdfPages ?? DEFAULT_MAX_PDF_PAGES);
  const pageCount = Math.min(pdf.numPages, maxPages);
  const sections: string[] = [];
  const warnings: string[] = [];
  let textPages = 0;
  let visionPages = 0;
  let hybridPages = 0;

  try {
    for (let pageNumber = 1; pageNumber <= pageCount; pageNumber++) {
      const page = await pdf.getPage(pageNumber);
      const text = await extractPdfPageText(page);
      const textLength = meaningfulLength(text);
      if (textLength >= 20 || (textLength > 0 && !vision?.enabled)) {
        let visualSupplement = '';
        if (vision?.enabled) {
          let hasVisuals = false;
          try {
            const stats = await inspectPdfPageVisuals(page, pdfjs.OPS as unknown as Record<string, number>);
            hasVisuals = stats.hasVisuals;
          } catch {
            hasVisuals = false;
          }
          if (hasVisuals) {
            const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'knode-pdf-hybrid-'));
            const rendered = path.join(tempDir, `page-${pageNumber}.png`);
            try {
              await renderPdfPage(page, rendered, input.maxImageDimension);
              const excerpt = text.slice(0, 1200);
              const supplement = await transcribeImage(
                vision,
                rendered,
                `PDF page ${pageNumber} of ${pdf.numPages}: ${path.basename(rawRel)}\n\nExtracted text preview (already saved, do not repeat prose):\n${excerpt}`,
                { mode: 'pdf-visual-supplement', hostContext: input.hostContext },
              );
              if (!isEmptyVisualSupplement(supplement)) {
                visualSupplement = supplement;
              }
            } catch (err) {
              warnings.push(`page ${pageNumber} visual supplement failed: ${err instanceof Error ? err.message : String(err)}`);
            } finally {
              fs.rmSync(tempDir, { recursive: true, force: true });
            }
          }
        }
        if (visualSupplement) {
          hybridPages++;
          sections.push(`## Page ${pageNumber}\n\n${text}\n\n### Visual Content\n\n${visualSupplement}`);
        } else {
          textPages++;
          sections.push(`## Page ${pageNumber}\n\n${text}`);
        }
        page.cleanup();
        continue;
      }

      if (!vision?.enabled) {
        warnings.push(`page ${pageNumber} has no extractable text and no vision model is configured`);
        sections.push(`## Page ${pageNumber}\n\n> This page has no extractable text. Configure a vision-capable document model to transcribe it.`);
        page.cleanup();
        continue;
      }

      const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'knode-pdf-page-'));
      const rendered = path.join(tempDir, `page-${pageNumber}.png`);
      try {
        await renderPdfPage(page, rendered, input.maxImageDimension);
        const body = await transcribeImage(vision, rendered, `PDF page ${pageNumber} of ${pdf.numPages}: ${path.basename(rawRel)}`, { hostContext: input.hostContext });
        sections.push(`## Page ${pageNumber}\n\n${body}`);
        visionPages++;
      } finally {
        page.cleanup();
        fs.rmSync(tempDir, { recursive: true, force: true });
      }
    }
  } finally {
    await pdf.destroy();
  }

  if (pdf.numPages > pageCount) warnings.push(`only the first ${pageCount} of ${pdf.numPages} pages were converted`);
  if (textPages === 0 && visionPages === 0 && hybridPages === 0) {
    throw new Error(`PDF has no extractable text and vision conversion is unavailable: ${rawRel}`);
  }

  const kind = visionPages === 0 && hybridPages === 0
    ? 'pdf-text'
    : textPages === 0 && hybridPages === 0
      ? 'pdf-vision'
      : 'pdf-hybrid';
  const model = visionPages > 0 || hybridPages > 0 ? vision!.label : 'pdfjs';
  const warningBlock = warnings.length ? `\n\n## Conversion warnings\n\n${warnings.map((warning) => `- ${warning}`).join('\n')}` : '';
  return {
    markdown: withProvenance(rawRel, kind, model, sections.join('\n\n') + warningBlock),
    kind,
    model,
    warnings,
  };
}

export async function renderPdfPage(
  page: PDFPageProxy,
  outputPath: string,
  maxDimension = DEFAULT_MAX_IMAGE_DIMENSION,
): Promise<void> {
  const base = page.getViewport({ scale: 1 });
  const scale = Math.min(2, Math.max(1, maxDimension / Math.max(base.width, base.height)));
  const viewport = page.getViewport({ scale });
  const canvas = createCanvas(Math.ceil(viewport.width), Math.ceil(viewport.height));
  const context = canvas.getContext('2d');
  await page.render({ canvasContext: context as never, viewport }).promise;
  fs.writeFileSync(outputPath, canvas.toBuffer('image/png'));
}

export async function extractPdfPageText(
  page: PDFPageProxy,
): Promise<string> {
  const content = await page.getTextContent();
  const lines: string[] = [];
  let line = '';
  let lastY: number | null = null;
  let lastEndX = 0;

  for (const raw of content.items) {
    if (!('str' in raw) || !raw.str) continue;
    const item = raw as { str: string; transform: number[]; width: number; hasEOL?: boolean };
    const x = item.transform[4] ?? 0;
    const y = item.transform[5] ?? 0;
    const newLine = lastY !== null && Math.abs(y - lastY) > 2;
    if (newLine && line.trim()) {
      lines.push(line.trim());
      line = '';
    }
    if (line && x - lastEndX > 1) line += ' ';
    line += item.str;
    lastY = y;
    lastEndX = x + (item.width ?? 0);
    if (item.hasEOL && line.trim()) {
      lines.push(line.trim());
      line = '';
      lastY = null;
    }
  }
  if (line.trim()) lines.push(line.trim());
  return lines.join('\n').replace(/[ \t]+\n/g, '\n').replace(/\n{3,}/g, '\n\n').trim();
}

export const pdfConverter: DocumentConverterPlugin = {
  id: 'pdf',
  label: 'PDF · pdf.js text, vision for scanned and mixed visual pages',
  extensions: ['.pdf'],
  // 2: mixed text+visual pages fuse pdf.js text with vision chart/diagram/figure supplements
  version: 2,
  usesVision: true,
  convert: convertPdf,
};
