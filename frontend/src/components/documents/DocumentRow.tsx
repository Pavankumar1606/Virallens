'use client';

import { useRef, useState } from 'react';
import { api, ApiError, formatBytes, formatDate } from '@/lib/api';
import type { DocumentSummary } from '@/lib/types';
import { Button } from '../ui';
import { checkPdf } from './pickPdf';
import { StatusBadge } from './StatusBadge';

function processingDetails(doc: DocumentSummary): string[] {
  const notes = doc.activeVersion?.notes;
  if (!notes) return [];
  const details: string[] = [];
  if (notes.pageCount) details.push(`${notes.pageCount} page${notes.pageCount === 1 ? '' : 's'}`);
  if (notes.tableCount) details.push(`${notes.tableCount} table${notes.tableCount === 1 ? '' : 's'} detected`);
  if (notes.ocrPages?.length) details.push(`OCR used on ${notes.ocrPages.length} page${notes.ocrPages.length === 1 ? '' : 's'}`);
  return details;
}

function warnings(doc: DocumentSummary): string[] {
  const notes = doc.activeVersion?.notes;
  const list: string[] = [];
  if (notes?.lowConfidenceOcrPages?.length) {
    list.push(`OCR quality was low on page(s) ${notes.lowConfidenceOcrPages.join(', ')}; answers from those pages may be less reliable.`);
  }
  if (notes?.ocrSkippedPages?.length) {
    list.push(`${notes.ocrSkippedPages.length} scanned page(s) were not OCR'd because of the per-document OCR limit.`);
  }
  if (notes?.emptyPages?.length) list.push(`No text found on page(s) ${notes.emptyPages.join(', ')}.`);
  return list;
}

export function DocumentRow({ doc, onChanged }: { doc: DocumentSummary; onChanged: () => void }) {
  const replaceInput = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState<'replace' | 'delete' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirmDelete, setConfirmDelete] = useState(false);

  const active = doc.activeVersion;
  const canReplace = doc.status === 'indexed' || doc.status === 'failed';
  const canDelete = doc.status !== 'deleting';

  async function replace(files: FileList | null) {
    const file = files?.[0];
    if (replaceInput.current) replaceInput.current.value = '';
    if (!file) return;
    const problem = checkPdf(file);
    if (problem) return setError(problem);
    setError(null);
    setBusy('replace');
    try {
      await api.replaceDocument(doc.id, file);
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not upload the new version.');
    } finally {
      setBusy(null);
    }
  }

  async function remove() {
    setBusy('delete');
    setError(null);
    try {
      await api.deleteDocument(doc.id);
      onChanged();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not delete the document. Please try again.');
      setBusy(null);
    }
  }

  return (
    <li className="py-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="min-w-0 space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="truncate font-medium" title={doc.title}>
              {doc.title}
            </h3>
            <StatusBadge status={doc.status} />
            {active && <span className="rounded bg-slate-100 px-1.5 py-0.5 text-xs text-slate-600">Active: v{active.versionNumber}</span>}
          </div>
          <p className="text-xs text-slate-500">
            {active
              ? `${active.filename} · ${formatBytes(active.sizeBytes)} · indexed ${formatDate(active.processedAt ?? active.createdAt)}`
              : doc.pendingVersion
                ? `${doc.pendingVersion.filename} · uploaded ${formatDate(doc.pendingVersion.createdAt)}`
                : `Uploaded ${formatDate(doc.createdAt)}`}
          </p>
          {processingDetails(doc).length > 0 && <p className="text-xs text-slate-500">{processingDetails(doc).join(' · ')}</p>}
          {doc.pendingVersion && active && (
            <p className="text-xs text-blue-800">
              Version {doc.pendingVersion.versionNumber} is being processed. Answers keep using version {active.versionNumber} until it is ready.
            </p>
          )}
          {doc.pendingVersion && !active && <p className="text-xs text-blue-800">Extracting text and tables… larger or scanned PDFs take longer.</p>}
          {doc.lastFailedVersion && (
            <p className="text-xs text-red-700">
              Version {doc.lastFailedVersion.versionNumber} failed: {doc.lastFailedVersion.error ?? 'unknown error'}
              {active ? ` Version ${active.versionNumber} is still active.` : ''}
            </p>
          )}
          {warnings(doc).map((w) => (
            <p key={w} className="text-xs text-amber-800">
              {w}
            </p>
          ))}
          {error && <p className="text-xs text-red-700">{error}</p>}
        </div>

        <div className="flex shrink-0 flex-wrap gap-2">
          {active && doc.status !== 'deleting' && (
            <a href={api.documentFileUrl(doc.id)} target="_blank" rel="noopener noreferrer" className="rounded-md px-3 py-2 text-sm text-slate-600 hover:bg-slate-100">
              View PDF
            </a>
          )}
          <input ref={replaceInput} type="file" accept="application/pdf,.pdf" className="sr-only" onChange={(e) => void replace(e.target.files)} />
          <Button variant="secondary" disabled={!canReplace || !!busy} onClick={() => replaceInput.current?.click()} title="Upload a newer version of this document">
            {busy === 'replace' ? 'Uploading…' : 'Replace'}
          </Button>
          {confirmDelete ? (
            <span className="flex items-center gap-2">
              <Button variant="danger" disabled={!!busy} onClick={() => void remove()}>
                {busy === 'delete' ? 'Deleting…' : 'Confirm delete'}
              </Button>
              <Button variant="ghost" disabled={!!busy} onClick={() => setConfirmDelete(false)}>
                Cancel
              </Button>
            </span>
          ) : (
            <Button variant="secondary" disabled={!canDelete || !!busy} onClick={() => setConfirmDelete(true)}>
              Delete
            </Button>
          )}
        </div>
      </div>
      {confirmDelete && busy !== 'delete' && (
        <p className="mt-2 text-xs text-slate-600">
          This permanently deletes the file, its extracted text and search index, and any saved answers that quoted it.
        </p>
      )}
    </li>
  );
}
