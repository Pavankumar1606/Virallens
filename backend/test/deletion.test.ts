import { beforeAll, describe, expect, it } from 'vitest';
import { withUserTx } from '../src/db/pool.js';
import { resumePendingDeletions } from '../src/documents/maintenance.js';
import { claimNextJob, processJob } from '../src/ingestion/worker.js';
import { DELETED_ANSWER_TEXT } from '../src/chat/redaction.js';
import { contractPdf, tablesPdf } from './fixtures/pdfs.js';
import { ask, countRows, llm, resetDatabase, signUp, upload, uploadAndProcess, type Agent } from './support/harness.js';

const H = { 'x-requested-with': 'virallens' };

async function everythingFor(userId: string, documentId: string) {
  return {
    documents: await countRows(userId, 'documents', 'id = $1', [documentId]),
    versions: await countRows(userId, 'document_versions', 'document_id = $1', [documentId]),
    files: await countRows(userId, 'document_files f', 'EXISTS (SELECT 1 FROM document_versions v WHERE v.id = f.version_id AND v.document_id = $1)', [documentId]),
    chunks: await countRows(userId, 'chunks', 'document_id = $1', [documentId]),
    jobs: await countRows(userId, 'processing_jobs', 'user_id = $1', [userId]),
    citingMessages: await countRows(userId, 'messages', 'cited_document_ids @> ARRAY[$1]::uuid[]', [documentId]),
  };
}

describe('document deletion', () => {
  let user: { agent: Agent; id: string };
  let documentId: string;
  let conversationId: string;

  beforeAll(async () => {
    await resetDatabase();
    user = await signUp('deleter');
    documentId = await uploadAndProcess(user.agent, await tablesPdf(), 'to-delete.pdf');
    await uploadAndProcess(user.agent, await contractPdf('$10,000', 'keep'), 'keep.pdf');
    const res = await ask(user.agent, 'What is the unit price of the Docking Station?');
    expect(res.body.messages[1].payload.kind).toBe('answer');
    conversationId = res.body.conversation.id;
  });

  it('removes the original file, extracted text, chunks and embeddings', async () => {
    const before = await everythingFor(user.id, documentId);
    expect(before.files).toBe(1);
    expect(before.chunks).toBeGreaterThan(0);

    const res = await user.agent.delete(`/api/documents/${documentId}`).set(H);
    expect(res.status).toBe(204);

    expect(await everythingFor(user.id, documentId)).toEqual({ documents: 0, versions: 0, files: 0, chunks: 0, jobs: 0, citingMessages: 0 });
    expect(await countRows(user.id, 'chunks', `content LIKE '%Docking Station%'`, [])).toBe(0);
    expect(await countRows(user.id, 'pending_deletions', 'document_id = $1', [documentId])).toBe(0);
  });

  it('makes deleted content unreachable through the API and retrieval', async () => {
    expect((await user.agent.get(`/api/documents/${documentId}`)).status).toBe(404);
    expect((await user.agent.get(`/api/documents/${documentId}/file`)).status).toBe(404);
    const res = await ask(user.agent, 'What is the unit price of the Docking Station?');
    expect(JSON.stringify(res.body)).not.toContain('189.99');
    expect(res.body.messages[1].payload.kind).toBe('abstained');
  });

  it('redacts earlier answers that quoted the deleted document', async () => {
    const conv = await user.agent.get(`/api/chat/conversations/${conversationId}`);
    const answer = conv.body.messages[1];
    expect(answer.content).toBe(DELETED_ANSWER_TEXT);
    expect(answer.payload).toEqual({ kind: 'redacted', reason: 'document_deleted' });
    expect(JSON.stringify(conv.body)).not.toContain('189.99');
  });

  it('is idempotent: deleting again changes nothing and reports not found', async () => {
    expect((await user.agent.delete(`/api/documents/${documentId}`).set(H)).status).toBe(404);
    const list = await user.agent.get('/api/documents');
    expect(list.body.documents).toHaveLength(1);
  });

  it('hides a document from retrieval as soon as deletion starts, and finishes interrupted deletions', async () => {
    const id = await uploadAndProcess(user.agent, await tablesPdf(), 'interrupted.pdf');
    // Simulate a crash after step 1 (marked deleting) but before the purge.
    await withUserTx(user.id, async (db) => {
      await db.query(`UPDATE documents SET status = 'deleting' WHERE id = $1`, [id]);
      await db.query('INSERT INTO pending_deletions (document_id, user_id) VALUES ($1, $2)', [id, user.id]);
    });
    llm.reset();
    const res = await ask(user.agent, 'What is the unit price of the Docking Station?');
    expect(JSON.stringify(res.body)).not.toContain('189.99');
    // Not just filtered at save time: the content is never retrieved or sent to the model.
    for (const call of llm.calls) expect(JSON.stringify(call)).not.toContain('Docking Station');

    expect(await resumePendingDeletions()).toBe(1);
    expect(await everythingFor(user.id, id)).toMatchObject({ documents: 0, files: 0, chunks: 0 });
  });

  it('discards processing results for a document deleted while it was being processed', async () => {
    const up = await upload(user.agent, await tablesPdf(), 'racing.pdf');
    const id = up.body.document.id;
    const job = await claimNextJob();
    expect(job).not.toBeNull();
    expect((await user.agent.delete(`/api/documents/${id}`).set(H)).status).toBe(204);
    expect(await processJob(job!)).toBe('skipped');
    expect(await everythingFor(user.id, id)).toMatchObject({ documents: 0, chunks: 0, files: 0 });
  });
});

describe('account deletion', () => {
  it('removes the user and all of their documents, chunks, chats and sessions', async () => {
    await resetDatabase();
    const { agent, id, password } = await signUp('leaving');
    const other = await signUp('staying');
    const docId = await uploadAndProcess(agent, await tablesPdf());
    await uploadAndProcess(other.agent, await contractPdf('$10,000', 'v1'));
    await ask(agent, 'What is the unit price of the Docking Station?');

    expect((await agent.delete('/api/account').set(H).send({ password: 'wrong-password' })).status).toBe(403);
    expect((await agent.delete('/api/account').set(H).send({ password })).status).toBe(204);
    expect((await agent.get('/api/auth/me')).status).toBe(401);

    for (const table of ['documents', 'document_versions', 'document_files', 'chunks', 'conversations', 'messages', 'processing_jobs']) {
      expect(await countRows(id, table, 'user_id = $1', [id]), table).toBe(0);
    }
    expect(await countRows(id, 'chunks', 'document_id = $1', [docId])).toBe(0);
    const { pool } = await import('../src/db/pool.js');
    expect((await pool.query('SELECT count(*)::int AS n FROM users WHERE id = $1', [id])).rows[0].n).toBe(0);
    expect((await pool.query('SELECT count(*)::int AS n FROM sessions WHERE user_id = $1', [id])).rows[0].n).toBe(0);

    // The other user is unaffected.
    expect((await other.agent.get('/api/documents')).body.documents).toHaveLength(1);
  });
});
