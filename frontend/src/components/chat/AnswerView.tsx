'use client';

import ReactMarkdown from 'react-markdown';
import remarkGfm from 'remark-gfm';
import type { AbstainPayload, AnswerPayload, Citation, Message } from '@/lib/types';
import { Notice } from '../ui';

function CitationChips({ ids, citations, onOpen }: { ids: number[]; citations: Citation[]; onOpen: (c: Citation) => void }) {
  return (
    <>
      {ids.map((id) => {
        const c = citations.find((x) => x.id === id);
        if (!c) return null;
        return (
          <button
            key={id}
            onClick={() => onOpen(c)}
            className="ml-1 inline-flex items-center rounded bg-slate-200 px-1.5 text-xs font-medium text-slate-800 hover:bg-slate-300"
            title={`${c.documentTitle}, page ${c.pageStart}`}
          >
            {id}
          </button>
        );
      })}
    </>
  );
}

function Answer({ payload, onOpen }: { payload: AnswerPayload; onOpen: (c: Citation) => void }) {
  return (
    <div className="space-y-3">
      {payload.outdated && (
        <Notice tone="warning">This answer was based on a version of a document that has since been replaced. Ask again to get an answer from the current version.</Notice>
      )}
      <div className="space-y-2">
        {payload.claims.map((claim, i) => (
          <div key={i} className="text-sm leading-relaxed">
            {claim.basis === 'interpretation' && (
              <span className="mr-1.5 rounded bg-violet-100 px-1.5 py-0.5 text-xs font-medium text-violet-800" title="Inferred or calculated from the sources, not stated directly">
                Interpretation
              </span>
            )}
            <span className="answer-md">
              <ReactMarkdown remarkPlugins={[remarkGfm]} skipHtml>
                {claim.text}
              </ReactMarkdown>
            </span>
            <CitationChips ids={claim.citationIds} citations={payload.citations} onOpen={onOpen} />
          </div>
        ))}
      </div>

      {payload.conflicts.length > 0 && (
        <div className="rounded-md border border-amber-300 bg-amber-50 p-3 text-sm">
          <p className="mb-1 font-medium text-amber-900">The sources disagree</p>
          <ul className="space-y-1">
            {payload.conflicts.map((c, i) => (
              <li key={i}>
                {c.description}
                <CitationChips ids={c.citationIds} citations={payload.citations} onOpen={onOpen} />
              </li>
            ))}
          </ul>
        </div>
      )}

      {payload.missingInformation && <p className="text-xs text-slate-600">Not covered by your documents: {payload.missingInformation}</p>}
      {payload.removedClaims > 0 && (
        <p className="text-xs text-slate-500">
          {payload.removedClaims} statement{payload.removedClaims === 1 ? ' was' : 's were'} left out because the cited text could not be found in your documents.
        </p>
      )}

      <div className="border-t border-slate-200 pt-2">
        <p className="mb-1 text-xs font-medium text-slate-500">Sources</p>
        <ol className="space-y-1">
          {payload.citations.map((c) => (
            <li key={c.id}>
              <button onClick={() => onOpen(c)} className="text-left text-xs text-slate-700 hover:underline">
                <span className="font-medium">[{c.id}]</span> {c.documentTitle} — p. {c.pageStart}
                {c.pageEnd !== c.pageStart ? `–${c.pageEnd}` : ''} (v{c.versionNumber}){c.kind === 'table' ? ' · table' : ''}
                {c.status === 'outdated' && <span className="ml-1 text-amber-700">· outdated</span>}
                {c.instructionLike && <span className="ml-1 text-amber-700">· contains instruction-like text</span>}
                {c.quote && <span className="block truncate text-slate-500">“{c.quote}”</span>}
              </button>
            </li>
          ))}
        </ol>
      </div>
    </div>
  );
}

function Abstained({ content, payload }: { content: string; payload: AbstainPayload }) {
  return (
    <div className="space-y-1 text-sm">
      <p className="font-medium text-slate-800">{content}</p>
      {payload.missingInformation && <p className="text-xs text-slate-600">{payload.missingInformation}</p>}
      {payload.reason !== 'no_documents' && (
        <p className="text-xs text-slate-500">ViralLens only answers when it can point to supporting text in your documents.</p>
      )}
    </div>
  );
}

export function MessageView({ message, onOpenCitation }: { message: Message; onOpenCitation: (c: Citation) => void }) {
  if (message.role === 'user') {
    return (
      <div className="flex justify-end">
        <div className="max-w-[85%] whitespace-pre-wrap rounded-lg bg-slate-900 px-4 py-2 text-sm text-white">{message.content}</div>
      </div>
    );
  }
  const payload = message.payload;
  return (
    <div className="flex justify-start">
      <div className="w-full max-w-[95%] rounded-lg border border-slate-200 bg-white px-4 py-3 shadow-sm">
        {payload?.kind === 'answer' && <Answer payload={payload} onOpen={onOpenCitation} />}
        {payload?.kind === 'abstained' && <Abstained content={message.content} payload={payload} />}
        {payload?.kind === 'redacted' && <p className="text-sm italic text-slate-500">{message.content}</p>}
        {!payload && <p className="text-sm">{message.content}</p>}
      </div>
    </div>
  );
}
