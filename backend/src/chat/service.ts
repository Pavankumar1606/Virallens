import { withUserTx, type Db } from '../db/pool.js';
import { notFound } from '../lib/errors.js';
import { answerQuestion } from '../rag/answer.js';
import type { LlmClient } from '../rag/llm.js';
import type { HistoryTurn } from '../rag/prompt.js';
import { renderAnswerText } from '../rag/validate.js';
import type { MessagePayload } from './types.js';

export interface ConversationSummary {
  id: string;
  title: string;
  createdAt: string;
  updatedAt: string;
}

export interface MessageView {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  payload: MessagePayload | null;
  createdAt: string;
}

interface MessageRow {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  payload: MessagePayload | null;
  created_at: Date;
}

const toMessage = (r: MessageRow): MessageView => ({
  id: r.id,
  role: r.role,
  content: r.content,
  payload: r.payload,
  createdAt: r.created_at.toISOString(),
});

const ABSTAIN_TEXT: Record<string, string> = {
  no_documents: 'You have no processed documents yet. Upload a PDF and wait for it to finish processing, then ask again.',
  no_relevant_passages: "I couldn't find anything in your documents that answers this question.",
  model_insufficient_evidence: "Your documents don't contain enough information to answer this question.",
  validation_failed:
    "I couldn't produce an answer that is verifiably supported by your documents, so I'm not giving one. Try rephrasing or asking something more specific.",
};

export async function listConversations(userId: string): Promise<ConversationSummary[]> {
  return withUserTx(userId, async (db) => {
    const { rows } = await db.query<{ id: string; title: string; created_at: Date; updated_at: Date }>(
      'SELECT id, title, created_at, updated_at FROM conversations WHERE user_id = $1 ORDER BY updated_at DESC LIMIT 100',
      [userId],
    );
    return rows.map((r) => ({ id: r.id, title: r.title, createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString() }));
  });
}

async function loadConversation(db: Db, userId: string, conversationId: string) {
  const { rows } = await db.query<{ id: string; title: string; created_at: Date; updated_at: Date }>(
    'SELECT id, title, created_at, updated_at FROM conversations WHERE id = $1 AND user_id = $2',
    [conversationId, userId],
  );
  const row = rows[0];
  if (!row) throw notFound('Conversation');
  return { id: row.id, title: row.title, createdAt: row.created_at.toISOString(), updatedAt: row.updated_at.toISOString() };
}

export async function getConversation(userId: string, conversationId: string) {
  return withUserTx(userId, async (db) => {
    const conversation = await loadConversation(db, userId, conversationId);
    const { rows } = await db.query<MessageRow>(
      `SELECT id, role, content, payload, created_at FROM messages
        WHERE conversation_id = $1 AND user_id = $2 ORDER BY created_at, role DESC`,
      [conversationId, userId],
    );
    return { conversation, messages: rows.map(toMessage) };
  });
}

export async function deleteConversation(userId: string, conversationId: string): Promise<void> {
  await withUserTx(userId, async (db) => {
    const { rowCount } = await db.query('DELETE FROM conversations WHERE id = $1 AND user_id = $2', [conversationId, userId]);
    if (!rowCount) throw notFound('Conversation');
  });
}

async function loadHistory(db: Db, userId: string, conversationId: string): Promise<HistoryTurn[]> {
  const { rows } = await db.query<{ role: 'user' | 'assistant'; content: string; payload: MessagePayload | null }>(
    `SELECT role, content, payload FROM messages
      WHERE conversation_id = $1 AND user_id = $2 ORDER BY created_at DESC, role ASC LIMIT 4`,
    [conversationId, userId],
  );
  return rows
    .reverse()
    // Redacted and outdated answers are not given to the model at all.
    .filter((r) => r.payload?.kind !== 'redacted' && !(r.payload?.kind === 'answer' && r.payload.outdated))
    .map((r) => ({ role: r.role, content: r.content }));
}

export const RACE_TEXT =
  'A document used for this answer was deleted or replaced while the answer was being prepared. Please ask again.';

/**
 * Answers a question and stores both messages. The answer is computed
 * outside the write transaction; when storing it, the cited documents are
 * re-checked (with a row lock) so an answer is never saved quoting a document
 * or version that was deleted/replaced in the meantime.
 */
export async function ask(
  userId: string,
  llm: LlmClient,
  input: { conversationId?: string; question: string },
): Promise<{ conversation: ConversationSummary; messages: MessageView[] }> {
  const { question } = input;
  const { conversation, history } = await withUserTx(userId, async (db) => {
    if (input.conversationId) {
      const conversation = await loadConversation(db, userId, input.conversationId);
      return { conversation, history: await loadHistory(db, userId, conversation.id) };
    }
    return { conversation: null, history: [] as HistoryTurn[] };
  });

  const { result } = await withUserTx(userId, (db) => answerQuestion(db, llm, userId, question, history));

  return withUserTx(userId, async (db) => {
    let conv = conversation;
    if (!conv) {
      const title = question.length > 80 ? `${question.slice(0, 77)}...` : question;
      const { rows } = await db.query<{ id: string; title: string; created_at: Date; updated_at: Date }>(
        'INSERT INTO conversations (user_id, title) VALUES ($1, $2) RETURNING id, title, created_at, updated_at',
        [userId, title],
      );
      const r = rows[0]!;
      conv = { id: r.id, title: r.title, createdAt: r.created_at.toISOString(), updatedAt: r.updated_at.toISOString() };
    } else {
      await db.query('UPDATE conversations SET updated_at = now() WHERE id = $1 AND user_id = $2', [conv.id, userId]);
    }

    let content: string;
    let payload: MessagePayload;
    let citedDocuments: string[] = [];
    let citedVersions: string[] = [];

    if (result.kind === 'answer') {
      citedDocuments = [...new Set(result.payload.citations.map((c) => c.documentId))];
      citedVersions = [...new Set(result.payload.citations.map((c) => c.versionId))];
      // Lock the cited documents and confirm each cited version is still active.
      const { rows } = await db.query<{ active_version_id: string }>(
        `SELECT active_version_id FROM documents
          WHERE user_id = $1 AND id = ANY($2::uuid[]) AND status = 'ready' FOR SHARE`,
        [userId, citedDocuments],
      );
      const active = new Set(rows.map((r) => r.active_version_id));
      if (citedVersions.every((v) => active.has(v))) {
        payload = result.payload;
        content = renderAnswerText(result.payload);
      } else {
        payload = { kind: 'abstained', reason: 'validation_failed', missingInformation: null, searchedDocuments: 0 };
        content = RACE_TEXT;
        citedDocuments = [];
        citedVersions = [];
      }
    } else {
      payload = result.payload;
      content = ABSTAIN_TEXT[result.payload.reason] ?? ABSTAIN_TEXT.validation_failed!;
    }

    const { rows: inserted } = await db.query<MessageRow>(
      `INSERT INTO messages (conversation_id, user_id, role, content, payload, cited_document_ids, cited_version_ids, created_at)
       VALUES ($1, $2, 'user', $3, NULL, '{}', '{}', clock_timestamp()),
              ($1, $2, 'assistant', $4, $5, $6, $7, clock_timestamp() + interval '1 millisecond')
       RETURNING id, role, content, payload, created_at`,
      [conv.id, userId, question, content, payload, citedDocuments, citedVersions],
    );
    return { conversation: conv, messages: inserted.map(toMessage) };
  });
}
