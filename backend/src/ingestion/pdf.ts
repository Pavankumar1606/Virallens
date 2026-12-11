import { createRequire } from 'node:module';
import path from 'node:path';
import { getDocument, Util, type PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { TextItem as PdfJsTextItem } from 'pdfjs-dist/types/src/display/api.js';

const require = createRequire(import.meta.url);
const pdfjsRoot = path.dirname(require.resolve('pdfjs-dist/package.json'));

/** A run of text with its position in page space (top-left origin, PDF points). */
export interface PositionedText {
  text: string;
  x: number;
  top: number;
  width: number;
  height: number;
}

export interface ExtractedPage {
  pageNumber: number;
  width: number;
  height: number;
  items: PositionedText[];
}

export class PdfError extends Error {
  constructor(
    public readonly reason: 'encrypted' | 'malformed' | 'too_many_pages' | 'empty',
    message: string,
  ) {
    super(message);
    this.name = 'PdfError';
  }
}

/**
 * Opens a PDF with pdf.js in a hardened configuration: no system fonts, no
 * font-face injection, no XFA forms. pdf.js (v6) has no eval/new Function
 * code path, and the scripting sandbox is never loaded here, so embedded PDF
 * JavaScript and other active content is never executed.
 */
export async function openPdf(data: Uint8Array): Promise<PDFDocumentProxy> {
  const task = getDocument({
    // pdf.js may transfer/detach the buffer; give it its own copy.
    data: new Uint8Array(data),
    disableFontFace: true,
    useSystemFonts: false,
    enableXfa: false,
    standardFontDataUrl: path.join(pdfjsRoot, 'standard_fonts') + path.sep,
    cMapUrl: path.join(pdfjsRoot, 'cmaps') + path.sep,
    cMapPacked: true,
    wasmUrl: path.join(pdfjsRoot, 'wasm') + path.sep,
    verbosity: 0,
  });
  try {
    return await task.promise;
  } catch (err) {
    const name = (err as Error)?.name;
    if (name === 'PasswordException') {
      throw new PdfError('encrypted', 'This PDF is password-protected. Remove the password and upload it again.');
    }
    throw new PdfError('malformed', 'This file could not be read as a PDF. It may be corrupted.');
  }
}

export async function closePdf(doc: PDFDocumentProxy): Promise<void> {
  await doc.loadingTask.destroy();
}

/** Splits a pdf.js item on runs of 3+ spaces, which usually separate table cells. */
function splitWideGaps(item: PositionedText): PositionedText[] {
  if (!/\S {3,}\S/.test(item.text)) return [item];
  const parts: PositionedText[] = [];
  const charWidth = item.width / Math.max(item.text.length, 1);
  const re = /\S+(?: {1,2}\S+)*/g;
  let match: RegExpExecArray | null;
  while ((match = re.exec(item.text)) !== null) {
    parts.push({
      text: match[0],
      x: item.x + match.index * charWidth,
      top: item.top,
      width: match[0].length * charWidth,
      height: item.height,
    });
  }
  return parts;
}

export async function extractPageText(doc: PDFDocumentProxy, pageNumber: number): Promise<ExtractedPage> {
  const page = await doc.getPage(pageNumber);
  try {
    const viewport = page.getViewport({ scale: 1 });
    const content = await page.getTextContent();
    const items: PositionedText[] = [];
    for (const raw of content.items) {
      if (!('str' in raw)) continue;
      const item = raw as PdfJsTextItem;
      if (!item.str || !item.str.trim()) continue;
      const tx = Util.transform(viewport.transform, item.transform);
      const fontHeight = Math.hypot(tx[2]!, tx[3]!);
      if (fontHeight <= 0) continue;
      const positioned: PositionedText = {
        text: item.str.replace(/\s+$/u, ''),
        x: tx[4]!,
        top: tx[5]! - fontHeight,
        width: Math.max(item.width * viewport.scale, 0.1),
        height: fontHeight,
      };
      items.push(...splitWideGaps(positioned));
    }
    return { pageNumber, width: viewport.width, height: viewport.height, items };
  } finally {
    page.cleanup();
  }
}
