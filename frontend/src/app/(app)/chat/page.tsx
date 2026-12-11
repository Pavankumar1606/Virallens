'use client';

import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useRef, useState, type FormEvent, type KeyboardEvent } from 'react';
import { MessageView } from '@/components/chat/AnswerView';
import { SourceViewer } from '@/components/chat/SourceViewer';
import { Button, ErrorMessage, Notice, Spinner } from '@/components/ui';
import { api, ApiError } from '@/lib/api';
import type { Citation, Conversation, DocumentSummary, Message } from '@/lib/types';

function ChatScreen() {
  const router = useRouter();
  const params = useSearchParams();
  const conversationId = params.get('c');

  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [documents, setDocuments] = useState<DocumentSummary[] | null>(null);
  const [question, setQuestion] = useState('');
  const [pending, setPending] = useState<string | null>(null);
  const [loadingConversation, setLoadingConversation] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [openCitation, setOpenCitation] = useState<Citation | null>(null);
  const bottom = useRef<HTMLDivElement>(null);

  const loadConversations = useCallback(() => {
    api.listConversations().then(({ conversations }) => setConversations(conversations)).catch(() => undefined);
  }, []);

  useEffect(() => {
    loadConversations();
    api.listDocuments().then(({ documents }) => setDocuments(documents)).catch(() => setDocuments([]));
  }, [loadConversations]);

  useEffect(() => {
    setError(null);
    if (!conversationId) {
      setMessages([]);
      return;
    }
    setLoadingConversation(true);
    api
      .getConversation(conversationId)
      .then(({ messages }) => setMessages(messages))
      .catch((err) => {
        setMessages([]);
        setError(err instanceof ApiError && err.status === 404 ? 'Conversation not found.' : 'Could not load this conversation.');
      })
      .finally(() => setLoadingConversation(false));
  }, [conversationId]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, pending]);

  async function submit(e?: FormEvent) {
    e?.preventDefault();
    const q = question.trim();
    if (q.length < 2 || pending) return;
    setError(null);
    setPending(q);
    setQuestion('');
    try {
      const res = await api.ask(q, conversationId ?? undefined);
      setMessages((prev) => [...prev, ...res.messages]);
      if (!conversationId) router.replace(`/chat?c=${res.conversation.id}`, { scroll: false });
      loadConversations();
    } catch (err) {
      // Keep the question so the user can retry.
      setQuestion(q);
      setError(err instanceof ApiError ? err.message : 'Something went wrong. Please try again.');
    } finally {
      setPending(null);
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void submit();
    }
  }

  async function removeConversation(id: string) {
    await api.deleteConversation(id).catch(() => undefined);
    if (id === conversationId) router.replace('/chat');
    loadConversations();
  }

  const readyDocs = documents?.filter((d) => d.status === 'indexed' || d.status === 'replacing') ?? [];
  const processingDocs = documents?.filter((d) => ['uploaded', 'processing'].includes(d.status)) ?? [];

  return (
    <div className="grid gap-4 md:grid-cols-[230px_1fr]">
      <aside className="space-y-2">
        <Button className="w-full" variant="secondary" onClick={() => router.push('/chat')}>
          + New chat
        </Button>
        <ul className="max-h-[30vh] space-y-1 overflow-y-auto md:max-h-[70vh]">
          {conversations.map((c) => (
            <li key={c.id} className="group flex items-center gap-1">
              <Link
                href={`/chat?c=${c.id}`}
                className={`flex-1 truncate rounded-md px-2 py-1.5 text-sm ${c.id === conversationId ? 'bg-slate-200 font-medium' : 'hover:bg-slate-100'}`}
                title={c.title}
              >
                {c.title}
              </Link>
              <button
                onClick={() => void removeConversation(c.id)}
                className="rounded px-1.5 text-xs text-slate-400 hover:bg-slate-100 hover:text-red-600 md:invisible md:group-hover:visible"
                aria-label={`Delete conversation ${c.title}`}
              >
                ✕
              </button>
            </li>
          ))}
          {conversations.length === 0 && <li className="px-2 text-xs text-slate-500">No conversations yet.</li>}
        </ul>
      </aside>

      <section className="flex min-h-[70vh] flex-col rounded-lg border border-slate-200 bg-slate-50">
        <div className="border-b border-slate-200 px-4 py-2 text-xs text-slate-600">
          {documents === null
            ? 'Loading documents…'
            : `Searching ${readyDocs.length} ready document${readyDocs.length === 1 ? '' : 's'}`}
          {processingDocs.length > 0 && ` · ${processingDocs.length} still processing`}
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto p-4">
          {documents !== null && readyDocs.length === 0 && (
            <Notice>
              You don&apos;t have any processed documents yet.{' '}
              <Link href="/" className="font-medium underline">
                Upload a PDF
              </Link>{' '}
              first.
            </Notice>
          )}
          {loadingConversation && <Spinner label="Loading conversation…" />}
          {!conversationId && messages.length === 0 && !pending && readyDocs.length > 0 && (
            <div className="py-10 text-center text-sm text-slate-500">
              <p className="mb-1 font-medium text-slate-700">Ask a question about your documents</p>
              <p>Every answer cites the document, page and passage it came from. If your documents don&apos;t say, ViralLens will tell you.</p>
            </div>
          )}
          {messages.map((m) => (
            <MessageView key={m.id} message={m} onOpenCitation={setOpenCitation} />
          ))}
          {pending && (
            <>
              <div className="flex justify-end">
                <div className="max-w-[85%] whitespace-pre-wrap rounded-lg bg-slate-900 px-4 py-2 text-sm text-white">{pending}</div>
              </div>
              <Spinner label="Searching your documents and checking the answer against the sources…" />
            </>
          )}
          <div ref={bottom} />
        </div>

        <form onSubmit={submit} className="border-t border-slate-200 bg-white p-3">
          <ErrorMessage message={error} />
          <div className="mt-2 flex gap-2">
            <textarea
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={onKeyDown}
              rows={2}
              maxLength={2000}
              placeholder="Ask a question… (Enter to send, Shift+Enter for a new line)"
              className="flex-1 resize-none rounded-md border border-slate-300 px-3 py-2 text-sm focus:border-slate-500 focus:outline-none focus:ring-1 focus:ring-slate-500"
              disabled={!!pending}
              aria-label="Question"
            />
            <Button type="submit" disabled={!!pending || question.trim().length < 2}>
              Ask
            </Button>
          </div>
        </form>
      </section>

      {openCitation && <SourceViewer citation={openCitation} onClose={() => setOpenCitation(null)} />}
    </div>
  );
}

export default function ChatPage() {
  return (
    <Suspense fallback={<Spinner label="Loading…" />}>
      <ChatScreen />
    </Suspense>
  );
}
