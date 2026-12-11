import { beforeAll, describe, expect, it } from 'vitest';
import { sanitizeFilename } from '../src/documents/upload.js';
import { encryptedPdf, malformedPdf, tablesPdf } from './fixtures/pdfs.js';
import { resetDatabase, signUp, upload, uploadAndProcess, type Agent } from './support/harness.js';

describe('upload validation', () => {
  let agent: Agent;

  beforeAll(async () => {
    await resetDatabase();
    ({ agent } = await signUp('uploader'));
  });

  it('rejects files that are not PDFs, whatever their name or claimed type', async () => {
    const html = Buffer.from('<html><script>alert(1)</script></html>');
    const res = await upload(agent, html, 'invoice.pdf');
    expect(res.status).toBe(415);
    const exe = Buffer.from('MZ\x90\x00 fake executable');
    expect((await upload(agent, exe, 'report.pdf')).status).toBe(415);
  });

  it('rejects malformed and password-protected PDFs with a clear message', async () => {
    const bad = await upload(agent, malformedPdf(), 'broken.pdf');
    expect(bad.status).toBe(400);
    expect(bad.body.error.message).toMatch(/could not be read/i);
    const locked = await upload(agent, await encryptedPdf(), 'locked.pdf');
    expect(locked.status).toBe(400);
    expect(locked.body.error.message).toMatch(/password-protected/i);
  });

  it('rejects empty and oversized uploads', async () => {
    expect((await upload(agent, Buffer.alloc(0), 'empty.pdf')).status).toBe(400);
    const big = Buffer.concat([Buffer.from('%PDF-1.7\n'), Buffer.alloc(6 * 1024 * 1024, 32)]);
    const res = await upload(agent, big, 'big.pdf');
    expect(res.status).toBe(413);
  });

  it('rejects a request without a file', async () => {
    const res = await agent.post('/api/documents').set('x-requested-with', 'virallens').send({});
    expect(res.status).toBe(400);
  });

  it('sanitizes file names', async () => {
    expect(sanitizeFilename('../../etc/passwd')).toBe('passwd');
    expect(sanitizeFilename('C:\\Users\\x\\report.pdf')).toBe('report.pdf');
    expect(sanitizeFilename('inv\u202Efdp.exe')).toBe('invfdp.exe');
    expect(sanitizeFilename('<script>alert(1)</script>.pdf')).not.toMatch(/[<>]/);
    expect(sanitizeFilename('...')).toBe('document.pdf');
    const id = await uploadAndProcess(agent, await tablesPdf(), '../../secret/<Q3>.pdf');
    const doc = await agent.get(`/api/documents/${id}`);
    expect(doc.body.document.activeVersion.filename).toBe('_Q3_.pdf');
  });

  it('serves original files privately with safe headers', async () => {
    const list = await agent.get('/api/documents');
    const id = list.body.documents[0].id;
    const res = await agent.get(`/api/documents/${id}/file`);
    expect(res.status).toBe(200);
    expect(res.headers['content-type']).toBe('application/pdf');
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.headers['x-content-type-options']).toBe('nosniff');
  });

  it('never leaks internal error details', async () => {
    const res = await agent.post('/api/chat/ask').set('x-requested-with', 'virallens').set('content-type', 'application/json').send('{bad json');
    expect(res.status).toBe(400);
    expect(JSON.stringify(res.body)).not.toMatch(/stack|at .*\.ts/);
  });
});
