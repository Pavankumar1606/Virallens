import { createRequire } from 'node:module';
import path from 'node:path';
import { createWorker, OEM, type Worker } from 'tesseract.js';
import type { PDFDocumentProxy } from 'pdfjs-dist/legacy/build/pdf.mjs';
import type { RenderParameters } from 'pdfjs-dist/types/src/display/api.js';
import type { ExtractedPage, PositionedText } from './pdf.js';

const require = createRequire(import.meta.url);
// English traineddata shipped as an npm package, so OCR works fully offline.
const langPath = path.join(path.dirname(require.resolve('@tesseract.js-data/eng/package.json')), '4.0.0');

/** Render scale for OCR: 2.5 × 72 dpi ≈ 180 dpi, a good speed/accuracy balance for Tesseract. */
const RENDER_SCALE = 2.5;
const MIN_WORD_CONFIDENCE = 30;

let workerPromise: Promise<Worker> | null = null;

function getWorker(): Promise<Worker> {
  workerPromise ??= createWorker('eng', OEM.LSTM_ONLY, {
    langPath,
    gzip: true,
    cacheMethod: 'none',
  }).catch((err: unknown) => {
    workerPromise = null;
    throw err;
  });
  return workerPromise;
}

export async function terminateOcr(): Promise<void> {
  if (!workerPromise) return;
  const worker = await workerPromise.catch(() => null);
  workerPromise = null;
  await worker?.terminate();
}

export interface OcrResult {
  page: ExtractedPage;
  meanConfidence: number;
}

/**
 * OCRs one PDF page: render it to a bitmap with pdf.js, run Tesseract, and
 * return word boxes in the same coordinate space as native text extraction,
 * so the same layout/table analysis applies to scanned pages.
 */
export async function ocrPage(doc: PDFDocumentProxy, pageNumber: number): Promise<OcrResult> {
  const page = await doc.getPage(pageNumber);
  try {
    const viewport = page.getViewport({ scale: RENDER_SCALE });
    const width = Math.ceil(viewport.width);
    const height = Math.ceil(viewport.height);
    // In Node, pdf.js' canvas factory is backed by @napi-rs/canvas.
    const factory = doc.canvasFactory as {
      create(w: number, h: number): { canvas: { toBuffer(mime: 'image/png'): Buffer }; context: unknown };
    };
    const { canvas, context } = factory.create(width, height);
    await page.render({
      canvas: null,
      canvasContext: context as RenderParameters['canvasContext'],
      viewport,
    }).promise;
    const png = canvas.toBuffer('image/png');

    const worker = await getWorker();
    const { data } = await worker.recognize(png, {}, { blocks: true, text: false });

    const items: PositionedText[] = [];
    const confidences: number[] = [];
    for (const block of data.blocks ?? []) {
      for (const paragraph of block.paragraphs) {
        for (const line of paragraph.lines) {
          for (const word of line.words) {
            const text = word.text.trim();
            if (!text || word.confidence < MIN_WORD_CONFIDENCE) continue;
            confidences.push(word.confidence);
            items.push({
              text,
              x: word.bbox.x0 / RENDER_SCALE,
              top: word.bbox.y0 / RENDER_SCALE,
              width: (word.bbox.x1 - word.bbox.x0) / RENDER_SCALE,
              height: (word.bbox.y1 - word.bbox.y0) / RENDER_SCALE,
            });
          }
        }
      }
    }
    const meanConfidence = confidences.length ? confidences.reduce((a, b) => a + b, 0) / confidences.length : 0;
    return {
      page: { pageNumber, width: viewport.width / RENDER_SCALE, height: viewport.height / RENDER_SCALE, items },
      meanConfidence,
    };
  } finally {
    page.cleanup();
  }
}
