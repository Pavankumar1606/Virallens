import { beforeAll, describe, expect, it } from 'vitest';
import type { AnswerPayload } from '../src/chat/types.js';
import { blankPdf, contractPdf } from './fixtures/pdfs.js';
import { ask, countRows, processAll, replace, resetDatabase, signUp, uploadAndProcess, type Agent } from './support/harness.js';

const QUESTION = 'What is the contract amount?';

async function answerText(agent: Agent, conversationId?: string) {
  const res = await ask(agent, QUESTION, conversationId);
  expect(res.status).toBe(200);
  return { res, payload: res.body.messages[1].payload as AnswerPayload, text: res.body.messages[1].content as string };
}

describe('document versions', () => {
  let user: { agent: Agent; id: string };
  let documentId: string;
  let firstConversation: string;
  let v1Id: string;

  beforeAll(async () => {
    await resetDatabase();
    user = await signUp('versions');
    documentId = await uploadAndProcess(user.agent, await contractPdf('$10,000', 'v1'), 'contract.pdf');
  });

  it('answers from version 1', async () => {
    const { res, payload, text } = await answerText(user.agent);
    expect(text).toContain('$10,000');
    expect(payload.citations[0]!.versionNumber).toBe(1);
    firstConversation = res.body.conversation.id;
    v1Id = payload.citations[0]!.versionId;
  });

  it('keeps answering from version 1 while version 2 is still processing', async () => {
    const up = await replace(user.agent, documentId, await contractPdf('$15,000', 'v2'), 'contract-v2.pdf');
    expect(up.status).toBe(201);
    expect(up.body.document.status).toBe('replacing');
    expect(up.body.document.activeVersion.versionNumber).toBe(1);
    expect(up.body.document.pendingVersion.versionNumber).toBe(2);

    // Not yet processed: no partial v2 content is visible.
    const { text } = await answerText(user.agent);
    expect(text).toContain('$10,000');
    expect(text).not.toContain('$15,000');

    // Only one pending version at a time.
    const again = await replace(user.agent, documentId, await contractPdf('$20,000', 'v3'));
    expect(again.status).toBe(409);
  });

  it('switches to version 2 once it is indexed, and the old version is excluded', async () => {
    await processAll();
    const doc = await user.agent.get(`/api/documents/${documentId}`);
    expect(doc.body.document.status).toBe('indexed');
    expect(doc.body.document.activeVersion.versionNumber).toBe(2);

    const { payload, text } = await answerText(user.agent);
    expect(text).toContain('$15,000');
    expect(text).not.toContain('$10,000');
    expect(payload.citations.every((c) => c.versionNumber === 2)).toBe(true);

    // Old version's chunks, embeddings and file are gone; its metadata row is marked superseded.
    expect(await countRows(user.id, 'chunks', 'version_id = $1', [v1Id])).toBe(0);
    expect(await countRows(user.id, 'document_files', 'version_id = $1', [v1Id])).toBe(0);
    expect(await countRows(user.id, 'chunks', `content LIKE '%10,000%'`, [])).toBe(0);
    expect(await countRows(user.id, 'document_versions', `id = $1 AND status = 'superseded'`, [v1Id])).toBe(1);
  });

  it('marks earlier answers that cited version 1 as outdated and removes their old passages', async () => {
    const conv = await user.agent.get(`/api/chat/conversations/${firstConversation}`);
    const old = conv.body.messages[1].payload as AnswerPayload;
    expect(old.outdated).toBe(true);
    expect(old.citations[0]!.status).toBe('outdated');
    expect(old.citations[0]!.snippet).toBeNull();
    expect(old.citations[0]!.quote).toBeNull();
  });

  it('does not let an outdated answer feed a follow-up in the same conversation', async () => {
    const { text } = await answerText(user.agent, firstConversation);
    expect(text).toContain('$15,000');
    expect(text).not.toContain('$10,000');
  });

  it('keeps the current version when a replacement fails to process', async () => {
    const up = await replace(user.agent, documentId, await blankPdf(), 'broken.pdf');
    expect(up.status).toBe(201);
    await processAll();

    const doc = await user.agent.get(`/api/documents/${documentId}`);
    expect(doc.body.document.status).toBe('indexed');
    expect(doc.body.document.activeVersion.versionNumber).toBe(2);
    expect(doc.body.document.lastFailedVersion.versionNumber).toBe(3);
    expect(doc.body.document.lastFailedVersion.error).toMatch(/No readable text/);

    const { text } = await answerText(user.agent);
    expect(text).toContain('$15,000');

    // The failed version keeps no file or chunks.
    const failedId = doc.body.document.lastFailedVersion.id;
    expect(await countRows(user.id, 'document_files', 'version_id = $1', [failedId])).toBe(0);
    expect(await countRows(user.id, 'chunks', 'version_id = $1', [failedId])).toBe(0);
  });

  it('marks a first upload that fails as failed, with a readable error', async () => {
    const id = await uploadAndProcess(user.agent, await blankPdf(), 'empty-scan.pdf');
    const doc = await user.agent.get(`/api/documents/${id}`);
    expect(doc.body.document.status).toBe('failed');
    expect(doc.body.document.activeVersion).toBeNull();
    expect(doc.body.document.lastFailedVersion.error).toMatch(/No readable text/);
  });
});
