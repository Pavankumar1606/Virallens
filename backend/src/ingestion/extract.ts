import { config } from '../config.js';
import { analysePage, bodyTextHeight, buildLines, linkMultiPageTables, stripRunningLines, type Line, type PageLayout } from './layout.js';
import { ocrPage } from './ocr.js';
import { closePdf, extractPageText, openPdf, PdfError, type ExtractedPage } from './pdf.js';

export interface ExtractionNotes {
  pageCount: number;
  ocrPages: number[];
  lowConfidenceOcrPages: number[];
  ocrSkippedPages: number[];
  emptyPages: number[];
  tableCount: number;
}

export interface ExtractionResult {
  pages: PageLayout[];
  notes: ExtractionNotes;
}

/** Fewer non-space characters than this on a page means "probably scanned". */
const MIN_NATIVE_CHARS = 30;

function nativeTextIsUsable(page: ExtractedPage): boolean {
  const text = page.items.map((i) => i.text).join('');
  const visible = text.replace(/\s/g, '');
  if (visible.length < MIN_NATIVE_CHARS) return false;
  // Broken font encodings produce replacement/private-use characters; OCR is better then.
  const garbage = (visible.match(/[�-]/g) ?? []).length;
  return garbage / visible.length < 0.3;
}

/** Validates a PDF quickly at upload time (opens it, checks page count). */
export async function inspectPdf(data: Uint8Array): Promise<{ pageCount: number }> {
  const doc = await openPdf(data);
  try {
    if (doc.numPages > config.MAX_PAGES) {
      throw new PdfError('too_many_pages', `This PDF has ${doc.numPages} pages; the limit is ${config.MAX_PAGES}.`);
    }
    if (doc.numPages === 0) throw new PdfError('empty', 'This PDF has no pages.');
    return { pageCount: doc.numPages };
  } finally {
    await closePdf(doc);
  }
}

/**
 * Extracts page-by-page structure from a PDF. Pages without a usable text
 * layer are OCR'd (up to MAX_OCR_PAGES per document).
 */
export async function extractPdf(data: Uint8Array): Promise<ExtractionResult> {
  const doc = await openPdf(data);
  try {
    if (doc.numPages > config.MAX_PAGES) {
      throw new PdfError('too_many_pages', `This PDF has ${doc.numPages} pages; the limit is ${config.MAX_PAGES}.`);
    }
    const notes: ExtractionNotes = {
      pageCount: doc.numPages,
      ocrPages: [],
      lowConfidenceOcrPages: [],
      ocrSkippedPages: [],
      emptyPages: [],
      tableCount: 0,
    };

    const pages: { page: ExtractedPage; lines: Line[] }[] = [];
    for (let n = 1; n <= doc.numPages; n++) {
      let page = await extractPageText(doc, n);
      if (!nativeTextIsUsable(page)) {
        if (notes.ocrPages.length < config.MAX_OCR_PAGES) {
          const ocr = await ocrPage(doc, n);
          notes.ocrPages.push(n);
          if (ocr.meanConfidence < 70) notes.lowConfidenceOcrPages.push(n);
          // Keep whichever source found more text.
          if (ocr.page.items.length > page.items.length) page = ocr.page;
        } else {
          notes.ocrSkippedPages.push(n);
        }
      }
      if (page.items.length === 0) notes.emptyPages.push(n);
      pages.push({ page, lines: buildLines(page.items) });
    }

    const bodyHeight = bodyTextHeight(pages.flatMap((p) => p.lines));
    stripRunningLines(pages, bodyHeight);
    const layouts = pages.map(({ page, lines }) => analysePage(page.pageNumber, lines, bodyHeight));
    linkMultiPageTables(layouts);
    notes.tableCount = layouts.flatMap((l) => l.blocks).filter((b) => b.type === 'table' && !b.continued).length;

    if (notes.emptyPages.length === doc.numPages) {
      throw new PdfError('empty', 'No readable text was found in this PDF, even after OCR.');
    }
    return { pages: layouts, notes };
  } finally {
    await closePdf(doc);
  }
}
