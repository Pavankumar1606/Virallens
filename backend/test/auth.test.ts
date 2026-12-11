import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import { app, resetDatabase, signUp } from './support/harness.js';

const H = { 'x-requested-with': 'virallens' };

describe('authentication', () => {
  beforeAll(resetDatabase);

  it('signs up a new user and sets an httpOnly session cookie', async () => {
    const res = await request(app).post('/api/auth/signup').set(H).send({ email: 'New.User@Example.com', password: 'long-enough-pw' });
    expect(res.status).toBe(201);
    expect(res.body.user.email).toBe('new.user@example.com');
    const cookie = String(res.headers['set-cookie']);
    expect(cookie).toMatch(/vl_session=/);
    expect(cookie).toMatch(/HttpOnly/i);
    expect(cookie).toMatch(/SameSite=Lax/i);
    expect(res.body).not.toHaveProperty('user.password_hash');
  });

  it('rejects a duplicate email (case-insensitive)', async () => {
    const res = await request(app).post('/api/auth/signup').set(H).send({ email: 'new.user@EXAMPLE.com', password: 'long-enough-pw' });
    expect(res.status).toBe(409);
  });

  it('validates signup input', async () => {
    const short = await request(app).post('/api/auth/signup').set(H).send({ email: 'x@example.com', password: 'short' });
    expect(short.status).toBe(400);
    const badEmail = await request(app).post('/api/auth/signup').set(H).send({ email: 'not-an-email', password: 'long-enough-pw' });
    expect(badEmail.status).toBe(400);
  });

  it('logs in with correct credentials', async () => {
    const res = await request(app).post('/api/auth/login').set(H).send({ email: 'new.user@example.com', password: 'long-enough-pw' });
    expect(res.status).toBe(200);
    expect(String(res.headers['set-cookie'])).toMatch(/vl_session=/);
  });

  it('rejects invalid credentials with the same message for unknown email and wrong password', async () => {
    const wrongPw = await request(app).post('/api/auth/login').set(H).send({ email: 'new.user@example.com', password: 'wrong-password' });
    const noUser = await request(app).post('/api/auth/login').set(H).send({ email: 'nobody@example.com', password: 'wrong-password' });
    expect(wrongPw.status).toBe(401);
    expect(noUser.status).toBe(401);
    expect(wrongPw.body.error.message).toBe(noUser.body.error.message);
  });

  it('rejects unauthenticated API requests', async () => {
    for (const [method, path] of [
      ['get', '/api/documents'],
      ['get', '/api/chat/conversations'],
      ['get', '/api/account'],
      ['get', '/api/auth/me'],
    ] as const) {
      const res = await request(app)[method](path);
      expect(res.status, path).toBe(401);
    }
    const ask = await request(app).post('/api/chat/ask').set(H).send({ question: 'hello there' });
    expect(ask.status).toBe(401);
  });

  it('rejects a forged session cookie', async () => {
    const res = await request(app).get('/api/documents').set('Cookie', 'vl_session=forged-token-value');
    expect(res.status).toBe(401);
  });

  it('revokes the session on logout', async () => {
    const { agent } = await signUp('logout');
    expect((await agent.get('/api/auth/me')).status).toBe(200);
    expect((await agent.post('/api/auth/logout').set(H)).status).toBe(204);
    expect((await agent.get('/api/auth/me')).status).toBe(401);
  });

  it('requires the CSRF header and a same-origin Origin on state-changing requests', async () => {
    const noHeader = await request(app).post('/api/auth/login').send({ email: 'new.user@example.com', password: 'long-enough-pw' });
    expect(noHeader.status).toBe(403);
    const evilOrigin = await request(app)
      .post('/api/auth/login')
      .set(H)
      .set('Origin', 'https://evil.example')
      .send({ email: 'new.user@example.com', password: 'long-enough-pw' });
    expect(evilOrigin.status).toBe(403);
  });

  it('changes the password and logs out other sessions', async () => {
    const { agent, email, password } = await signUp('pwchange');
    const other = request.agent(app);
    await other.post('/api/auth/login').set(H).send({ email, password });
    expect((await other.get('/api/auth/me')).status).toBe(200);

    const wrong = await agent.post('/api/account/password').set(H).send({ currentPassword: 'nope', newPassword: 'another-long-pw' });
    expect(wrong.status).toBe(403);
    const ok = await agent.post('/api/account/password').set(H).send({ currentPassword: password, newPassword: 'another-long-pw' });
    expect(ok.status).toBe(204);
    expect((await agent.get('/api/auth/me')).status).toBe(200);
    expect((await other.get('/api/auth/me')).status).toBe(401);
    const relogin = await request(app).post('/api/auth/login').set(H).send({ email, password: 'another-long-pw' });
    expect(relogin.status).toBe(200);
  });
});
