import type { DisplayStatus } from '@/lib/types';

const STYLES: Record<DisplayStatus, { label: string; className: string }> = {
  uploaded: { label: 'Queued', className: 'bg-slate-100 text-slate-700' },
  processing: { label: 'Processing', className: 'bg-blue-100 text-blue-800' },
  indexed: { label: 'Ready', className: 'bg-emerald-100 text-emerald-800' },
  failed: { label: 'Failed', className: 'bg-red-100 text-red-800' },
  replacing: { label: 'New version processing', className: 'bg-blue-100 text-blue-800' },
  deleting: { label: 'Deleting', className: 'bg-slate-200 text-slate-600' },
};

export function StatusBadge({ status }: { status: DisplayStatus }) {
  const { label, className } = STYLES[status];
  const busy = status === 'processing' || status === 'replacing' || status === 'uploaded';
  return (
    <span className={`inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium ${className}`}>
      {busy && <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" aria-hidden />}
      {label}
    </span>
  );
}
