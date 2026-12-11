'use client';

import { useEffect } from 'react';
import { api } from '@/lib/api';
import { findQuote } from '@/lib/highlight';
import type { Citation } from '@/lib/types';
import { Button, Notice } from '../ui';

function pages(c: Citation) {
  return c.pageStart === c.pageEnd ? `page ${c.pageStart}` : `pages ${c.pageStart}–${c.pageEnd}`;
}

/** Shows the exact retrieved passage behind a citation, with the quote highlighted. */
export function SourceViewer({ citation, onClose }: { citation: Citation; onClose: () => void }) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose]);

  const snippet = citation.snippet;
  const range = snippet && citation.quote ? findQuote(snippet, citation.quote) : null;

  return (
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/30 sm:items-center" onClick={onClose} role="presentation">
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="source-title"
        className="max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-t-lg bg-white p-5 shadow-xl sm:rounded-lg"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="mb-3 flex items-start justify-between gap-4">
          <div>
            <p className="text-xs font-medium uppercase tracking-wide text-slate-500">Source [{citation.id}]</p>
            <h2 id="source-title" className="font-semibold">
              {citation.documentTitle}
            </h2>
            <p className="text-sm text-slate-600">
              {pages(citation)} · version {citation.versionNumber} · {citation.kind === 'table' ? 'table' : 'text'}
            </p>
          </div>
          <Button variant="ghost" onClick={onClose} aria-label="Close source">
            ✕
          </Button>
        </div>

        <div className="space-y-3">
          {citation.status === 'outdated' && (
            <Notice tone="warning">
              This citation points to version {citation.versionNumber}, which has since been replaced. Its content has been removed from the index, so the
              passage is no longer available.
            </Notice>
          )}
          {citation.instructionLike && (
            <Notice tone="warning">
              This passage contains text that looks like instructions to an AI. It was treated only as document content and was not followed.
            </Notice>
          )}
          {citation.quote && (
            <div>
              <p className="mb-1 text-xs font-medium text-slate-500">Quoted in the answer (found verbatim in the passage)</p>
              <blockquote className="border-l-4 border-amber-400 bg-amber-50 px-3 py-2 text-sm">{citation.quote}</blockquote>
            </div>
          )}
          {snippet && (
            <div>
              <p className="mb-1 text-xs font-medium text-slate-500">Full retrieved passage</p>
              <pre
                className={`whitespace-pre-wrap rounded-md border border-slate-200 bg-slate-50 p-3 text-sm leading-relaxed ${
                  citation.kind === 'table' ? 'font-mono text-xs' : 'font-sans'
                }`}
              >
                {range ? (
                  <>
                    {snippet.slice(0, range[0])}
                    <mark className="rounded bg-amber-200 px-0.5">{snippet.slice(range[0], range[1])}</mark>
                    {snippet.slice(range[1])}
                  </>
                ) : (
                  snippet
                )}
              </pre>
            </div>
          )}
          {citation.status === 'current' && (
            <a
              href={api.documentFileUrl(citation.documentId, citation.pageStart)}
              target="_blank"
              rel="noopener noreferrer"
              className="inline-block text-sm font-medium text-slate-900 underline"
            >
              Open the original PDF at {pages(citation)} ↗
            </a>
          )}
        </div>
      </div>
    </div>
  );
}
