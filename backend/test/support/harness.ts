import request from 'supertest';
import type TestAgent from 'supertest/lib/agent.js';
import { createApp } from '../../src/app.js';
import { pool, withUserTx } from '../../src/db/pool.js';
import { processNextJob } from '../../src/ingestion/worker.js';
import { FakeLlm } from './fake-llm.js';

export const llm = new FakeLlm();
export const app = createApp({ llm });

export type Agent = TestAgent;

let counter = 0;

/** Wipes all data between test files. */
export async function resetDatabase(): Promise<void> {
  await pool.query(
    'TRUNCATE users, sessions, documents, document_versions, document_files, chunks, processing_jobs, pending_deletions, conversations, messages CASCADE',
  );
  llm.reset();
}

/** A logged-in user: a supertest agent that keeps the session cookie. */
export async function signUp(name = 'user'): Promise<{ agent: Agent; email: string; password: string; id: string }> {
  const agent = request.agent(app);
  const email = `${name}-${Date.now()}-${++counter}@example.com`;
  const password = 'a-long-test-password';
  const res = await agent.post('/api/auth/signup').set('x-requested-with', 'virallens').send({ email, password });
  if (res.status !== 201) throw new Error(`signup failed: ${res.status} ${JSON.stringify(res.body)}`);
  return { agent, email, password, id: res.body.user.id };
}

export function upload(agent: Agent, pdf: Buffer, filename = 'document.pdf') {
  return agent.post('/api/documents').set('x-requested-with', 'virallens').attach('file', pdf, { filename, contentType: 'application/pdf' });
}

export function replace(agent: Agent, documentId: string, pdf: Buffer, filename = 'document.pdf') {
  return agent
    .post(`/api/documents/${documentId}/versions`)
    .set('x-requested-with', 'virallens')
    .attach('file', pdf, { filename, contentType: 'application/pdf' });
}

export function ask(agent: Agent, question: string, conversationId?: string) {
  return agent.post('/api/chat/ask').set('x-requested-with', 'virallens').send({ question, conversationId });
}

/** Runs the ingestion worker until the queue is empty. */
export async function processAll(): Promise<void> {
  while (await processNextJob()) {
    /* keep going */
  }
}

export async function uploadAndProcess(agent: Agent, pdf: Buffer, filename?: string): Promise<string> {
  const res = await upload(agent, pdf, filename);
  if (res.status !== 201) throw new Error(`upload failed: ${res.status} ${JSON.stringify(res.body)}`);
  await processAll();
  return res.body.document.id as string;
}

/**
 * Raw row count straight from the database (bypassing the API) in the given
 * user's RLS context. Every row stores its owner's user_id, so any leftover
 * data of that user is visible here.
 */
export async function countRows(userId: string, table: string, where: string, params: unknown[]): Promise<number> {
  return withUserTx(userId, async (db) => {
    const { rows } = await db.query<{ n: string }>(`SELECT count(*) AS n FROM ${table} WHERE ${where}`, params);
    return Number(rows[0]!.n);
  });
}
