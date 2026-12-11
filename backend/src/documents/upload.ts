import { createHash } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import multer from 'multer';
import { config } from '../config.js';
import { badRequest, unsupportedMedia } from '../lib/errors.js';
import { inspectPdf } from '../ingestion/extract.js';
import { PdfError } from '../ingestion/pdf.js';

/**
 * Files are held in memory (never written to the server's disk) and capped
 * in size before they are read.
 */
export const uploadMiddleware = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: config.MAX_UPLOAD_MB * 1024 * 1024,
    files: 1,
    fields: 5,
    fieldSize: 1024,
  },
}).single('file');

/**
 * Rejects an oversized upload from its Content-Length header, before any of
 * the body is read. Besides saving work, this matters behind a proxy that
 * truncates large bodies (Next.js rewrites cap them): waiting for bytes that
 * never arrive would otherwise hang the request until it times out.
 */
export function rejectOversizedUpload(req: Request, res: Response, next: NextFunction): void {
  const declared = Number(req.get('content-length') ?? 0);
  const allowance = config.MAX_UPLOAD_MB * 1024 * 1024 + 64 * 1024; // multipart overhead
  if (declared > allowance) {
    res.set('Connection', 'close');
    res.status(413).json({ error: { code: 'payload_too_large', message: `Files are limited to ${config.MAX_UPLOAD_MB} MB.` } });
    return;
  }
  next();
}

export interface ValidatedUpload {
  filename: string;
  title: string;
  data: Buffer;
  sha256: string;
  sizeBytes: number;
  pageCount: number;
  mimeType: 'application/pdf';
}

/**
 * Makes a user-supplied filename safe to store and display: no path parts,
 * no control or bidi-override characters, bounded length.
 */
export function sanitizeFilename(raw: string): string {
  const base = raw.split(/[\\/]/).pop() ?? '';
  const cleaned = base
    .normalize('NFC')
    // Control characters and Unicode bidi overrides (used to disguise extensions).
    .replace(/[\u0000-\u001f\u007f‪-‮⁦-⁩]/g, '')
    .replace(/[<>:"|?*]/g, '_')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^\.+/, '');
  const limited = cleaned.length > 150 ? cleaned.slice(0, 146) + cleaned.slice(-4) : cleaned;
  return limited || 'document.pdf';
}

export const titleFromFilename = (filename: string) => filename.replace(/\.pdf$/i, '').trim() || 'Untitled document';

/**
 * Validates an uploaded file by content, not by the client's claimed type:
 * it must start with the PDF signature and open cleanly in pdf.js.
 */
export async function validateUpload(file: Express.Multer.File | undefined): Promise<ValidatedUpload> {
  if (!file) throw badRequest('Choose a PDF file to upload.');
  const data = file.buffer;
  if (!data?.length) throw badRequest('The uploaded file is empty.');

  const signature = data.subarray(0, 1024).toString('latin1');
  if (!signature.includes('%PDF-')) {
    throw unsupportedMedia('Only PDF files are supported. This file is not a PDF.');
  }

  let pageCount: number;
  try {
    ({ pageCount } = await inspectPdf(data));
  } catch (err) {
    if (err instanceof PdfError) throw badRequest(err.message);
    throw err;
  }

  const filename = sanitizeFilename(file.originalname ?? '');
  return {
    filename: /\.pdf$/i.test(filename) ? filename : `${filename}.pdf`,
    title: titleFromFilename(filename),
    data,
    sha256: createHash('sha256').update(data).digest('hex'),
    sizeBytes: data.length,
    pageCount,
    mimeType: 'application/pdf',
  };
}
