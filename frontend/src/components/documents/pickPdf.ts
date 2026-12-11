import { MAX_UPLOAD_MB } from '@/lib/api';

/** Client-side pre-check for nicer messages; the server validates again by content. */
export function checkPdf(file: File): string | null {
  if (!/\.pdf$/i.test(file.name) && file.type !== 'application/pdf') return 'Only PDF files are supported.';
  if (file.size === 0) return 'This file is empty.';
  if (file.size > MAX_UPLOAD_MB * 1024 * 1024) return `Files are limited to ${MAX_UPLOAD_MB} MB.`;
  return null;
}
