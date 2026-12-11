'use client';

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import { DocumentRow } from '@/components/documents/DocumentRow';
import { UploadForm } from '@/components/documents/UploadForm';
import { Card, ErrorMessage, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import type { DocumentSummary } from '@/lib/types';

const BUSY = new Set(['uploaded', 'processing', 'replacing', 'deleting']);

export default function DashboardPage() {
  const [documents, setDocuments] = useState<DocumentSummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const { documents } = await api.listDocuments();
      setDocuments(documents);
      setError(null);
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Could not load your documents.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Poll while anything is still processing.
  const anyBusy = documents?.some((d) => BUSY.has(d.status)) ?? false;
  useEffect(() => {
    if (!anyBusy) return;
    const timer = setInterval(() => void load(), 2500);
    return () => clearInterval(timer);
  }, [anyBusy, load]);

  const ready = documents?.filter((d) => d.status === 'indexed' || d.status === 'replacing').length ?? 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 className="text-xl font-semibold">Your documents</h1>
          <p className="text-sm text-slate-600">Only you can see these documents and anything extracted from them.</p>
        </div>
        <Link
          href="/chat"
          className={`rounded-md px-4 py-2 text-sm font-medium ${ready ? 'bg-slate-900 text-white hover:bg-slate-700' : 'pointer-events-none bg-slate-200 text-slate-500'}`}
          aria-disabled={!ready}
        >
          Ask questions →
        </Link>
      </div>

      <UploadForm onUploaded={() => void load()} />

      <Card>
        <div className="mb-2 flex items-center justify-between">
          <h2 className="text-base font-semibold">Documents {documents ? `(${documents.length})` : ''}</h2>
          {anyBusy && <Spinner label="Updating…" />}
        </div>
        <ErrorMessage message={error} />
        {documents === null && !error && <Spinner label="Loading documents…" />}
        {documents?.length === 0 && (
          <p className="py-6 text-center text-sm text-slate-500">No documents yet. Upload a PDF above to get started.</p>
        )}
        {!!documents?.length && (
          <ul className="divide-y divide-slate-200">
            {documents.map((doc) => (
              <DocumentRow key={doc.id} doc={doc} onChanged={() => void load()} />
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
