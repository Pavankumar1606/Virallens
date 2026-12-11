import { beforeAll, describe, expect, it } from 'vitest';
import { checkRlsEnforced, withUserTx } from '../src/db/pool.js';
import { contractPdf, tablesPdf } from './fixtures/pdfs.js';
import { ask, llm, replace, resetDatabase, signUp, uploadAndProcess, type Agent } from './support/harness.js';

const H = { 'x-requested-with': 'virallens' };

describe('tenant isolation', () => {
  let alice: { agent: Agent; id: string };
  let bob: { agent: Agent; id: string };
  let aliceDoc: string;
  let aliceConversation: string;

  beforeAll(async () => {
    await resetDatabase();
    alice = await signUp('alice');
    bob = await signUp('bob');
    aliceDoc = await uploadAndProcess(alice.agent, await tablesPdf(), 'alice-procurement.pdf');
    await uploadAndProcess(bob.agent, await contractPdf('$10,000', 'v1'), 'bob-contract.pdf');
    const res = await ask(alice.agent, 'What is the unit price of the Docking Station?');
    expect(res.status).toBe(200);
    aliceConversation = res.body.conversation.id;
  });

  it('runs with row-level security enforced (non-superuser, no BYPASSRLS)', async () => {
    expect(await checkRlsEnforced()).toBe(true);
  });

  it("does not list another user's documents", async () => {
    const res = await bob.agent.get('/api/documents');
    expect(res.status).toBe(200);
    expect(res.body.documents.map((d: { id: string }) => d.id)).not.toContain(aliceDoc);
    expect(res.body.documents).toHaveLength(1);
  });

  it('rejects direct access to another user’s document by ID (metadata, file, replace, delete)', async () => {
    expect((await bob.agent.get(`/api/documents/${aliceDoc}`)).status).toBe(404);
    expect((await bob.agent.get(`/api/documents/${aliceDoc}/file`)).status).toBe(404);
    const replaceRes = await replace(bob.agent, aliceDoc, await contractPdf('$1', 'evil'));
    expect(replaceRes.status).toBe(404);
    expect((await bob.agent.delete(`/api/documents/${aliceDoc}`).set(H)).status).toBe(404);
    // Alice's document is untouched.
    const mine = await alice.agent.get(`/api/documents/${aliceDoc}`);
    expect(mine.status).toBe(200);
    expect(mine.body.document.status).toBe('indexed');
    expect(mine.body.document.activeVersion.versionNumber).toBe(1);
  });

  it('never retrieves another user’s chunks, even for a question that matches them exactly', async () => {
    llm.reset();
    const res = await ask(bob.agent, 'What is the unit price of the Docking Station?');
    expect(res.status).toBe(200);
    const answer = res.body.messages[1];
    // Bob's only document is unrelated, so the answer must not contain Alice's data.
    expect(JSON.stringify(answer)).not.toContain('189.99');
    for (const call of llm.calls) {
      expect(JSON.stringify(call)).not.toContain('Docking Station');
    }
  });

  it("keeps chat history private", async () => {
    expect((await bob.agent.get(`/api/chat/conversations/${aliceConversation}`)).status).toBe(404);
    expect((await bob.agent.delete(`/api/chat/conversations/${aliceConversation}`).set(H)).status).toBe(404);
    const list = await bob.agent.get('/api/chat/conversations');
    expect(list.body.conversations.map((c: { id: string }) => c.id)).not.toContain(aliceConversation);
    // Bob cannot append to Alice's conversation either.
    const append = await ask(bob.agent, 'Anything else?', aliceConversation);
    expect(append.status).toBe(404);
    expect((await alice.agent.get(`/api/chat/conversations/${aliceConversation}`)).status).toBe(200);
  });

  it('enforces isolation in the database itself: a query without a user filter only sees the current user’s rows', async () => {
    await withUserTx(bob.id, async (db) => {
      const docs = await db.query('SELECT user_id FROM documents');
      expect(docs.rows.every((r) => r.user_id === bob.id)).toBe(true);
      const chunks = await db.query('SELECT user_id, content FROM chunks');
      expect(chunks.rows.length).toBeGreaterThan(0);
      expect(chunks.rows.every((r) => r.user_id === bob.id)).toBe(true);
      const messages = await db.query('SELECT user_id FROM messages');
      expect(messages.rows.every((r) => r.user_id === bob.id)).toBe(true);
      const files = await db.query('SELECT user_id FROM document_files');
      expect(files.rows.every((r) => r.user_id === bob.id)).toBe(true);
    });
  });

  it('refuses writes that would attach data to another user', async () => {
    await expect(
      withUserTx(bob.id, (db) => db.query(`INSERT INTO conversations (user_id, title) VALUES ($1, 'sneaky')`, [alice.id])),
    ).rejects.toThrow(/row-level security/);
  });

  it('returns nothing when no user context is set', async () => {
    const { pool } = await import('../src/db/pool.js');
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM chunks');
    expect(rows[0].n).toBe(0);
  });

  it('treats malformed IDs as not found', async () => {
    expect((await alice.agent.get('/api/documents/not-a-uuid')).status).toBe(404);
    expect((await alice.agent.get("/api/documents/1' OR '1'='1")).status).toBe(404);
  });
});
