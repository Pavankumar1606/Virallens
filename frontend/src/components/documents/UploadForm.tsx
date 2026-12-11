'use client';

import { useRef, useState, type DragEvent } from 'react';
import { api, ApiError, MAX_UPLOAD_MB } from '@/lib/api';
import { Button, Card, ErrorMessage } from '../ui';
import { checkPdf } from './pickPdf';

export function UploadForm({ onUploaded }: { onUploaded: () => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [uploading, setUploading] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  async function upload(files: FileList | null) {
    const file = files?.[0];
    if (!file) return;
    setError(null);
    const problem = checkPdf(file);
    if (problem) {
      setError(problem);
      return;
    }
    setUploading(file.name);
    try {
      await api.uploadDocument(file);
      onUploaded();
    } catch (err) {
      setError(err instanceof ApiError ? err.message : 'Upload failed. Please try again.');
    } finally {
      setUploading(null);
      if (input.current) input.current.value = '';
    }
  }

  function onDrop(e: DragEvent) {
    e.preventDefault();
    setDragging(false);
    void upload(e.dataTransfer.files);
  }

  return (
    <Card>
      <h2 className="mb-3 text-base font-semibold">Upload a document</h2>
      <div
        onDragOver={(e) => {
          e.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={onDrop}
        className={`flex flex-col items-center justify-center gap-3 rounded-md border-2 border-dashed px-4 py-8 text-center ${
          dragging ? 'border-slate-500 bg-slate-50' : 'border-slate-300'
        }`}
      >
        <p className="text-sm text-slate-600">
          Drag a PDF here, or choose a file. Up to {MAX_UPLOAD_MB} MB. Scanned PDFs are OCR&apos;d automatically.
        </p>
        <input ref={input} type="file" accept="application/pdf,.pdf" className="sr-only" id="upload-input" onChange={(e) => void upload(e.target.files)} />
        <Button onClick={() => input.current?.click()} disabled={!!uploading}>
          {uploading ? `Uploading ${uploading}…` : 'Choose PDF'}
        </Button>
      </div>
      <div className="mt-3">
        <ErrorMessage message={error} />
      </div>
    </Card>
  );
}
