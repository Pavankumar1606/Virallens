import { Router, type Response } from 'express';
import { rateLimit } from 'express-rate-limit';
import { z } from 'zod';
import { cookieSecure, config } from '../config.js';
import { pool } from '../db/pool.js';
import { hashPassword, verifyPassword } from '../auth/password.js';
import { createSession, revokeSession, SESSION_COOKIE } from '../auth/sessions.js';
import { requireAuth } from '../auth/middleware.js';
import { AppError, conflict } from '../lib/errors.js';
import { parse } from '../lib/validate.js';
import { logger } from '../lib/logger.js';

const email = z
  .string()
  .trim()
  .toLowerCase()
  .max(254)
  .pipe(z.email({ message: 'Enter a valid email address.' }));

const signupSchema = z.object({
  email,
  password: z
    .string()
    .min(10, 'Password must be at least 10 characters.')
    .max(128, 'Password must be at most 128 characters.'),
});

const loginSchema = z.object({
  email,
  password: z.string().min(1, 'Enter your password.').max(128),
});

function setSessionCookie(res: Response, token: string, expiresAt: Date) {
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: cookieSecure,
    sameSite: 'lax',
    path: '/',
    expires: expiresAt,
  });
}

export function authRouter(): Router {
  const router = Router();

  const authLimiter = rateLimit({
    windowMs: 15 * 60_000,
    limit: config.NODE_ENV === 'test' ? 1000 : 30,
    standardHeaders: 'draft-7',
    legacyHeaders: false,
    message: { error: { code: 'rate_limited', message: 'Too many attempts. Please wait a few minutes and try again.' } },
  });

  router.post('/signup', authLimiter, async (req, res) => {
    const input = parse(signupSchema, req.body);
    const passwordHash = await hashPassword(input.password);
    let userId: string;
    try {
      const { rows } = await pool.query<{ id: string }>(
        'INSERT INTO users (email, password_hash) VALUES ($1, $2) RETURNING id',
        [input.email, passwordHash],
      );
      userId = rows[0]!.id;
    } catch (err) {
      if ((err as { code?: string }).code === '23505') throw conflict('An account with this email already exists.');
      throw err;
    }
    const session = await createSession(userId);
    setSessionCookie(res, session.token, session.expiresAt);
    logger.info({ userId }, 'user signed up');
    res.status(201).json({ user: { id: userId, email: input.email } });
  });

  router.post('/login', authLimiter, async (req, res) => {
    const input = parse(loginSchema, req.body);
    const { rows } = await pool.query<{ id: string; email: string; password_hash: string }>(
      'SELECT id, email, password_hash FROM users WHERE lower(email) = $1',
      [input.email],
    );
    const user = rows[0];
    const ok = await verifyPassword(input.password, user?.password_hash ?? null);
    if (!user || !ok) {
      // Same message for unknown email and wrong password.
      throw new AppError(401, 'invalid_credentials', 'Incorrect email or password.');
    }
    const session = await createSession(user.id);
    setSessionCookie(res, session.token, session.expiresAt);
    res.json({ user: { id: user.id, email: user.email } });
  });

  router.post('/logout', requireAuth, async (req, res) => {
    await revokeSession(req.auth!.sessionToken);
    res.clearCookie(SESSION_COOKIE, { path: '/', httpOnly: true, secure: cookieSecure, sameSite: 'lax' });
    res.status(204).end();
  });

  router.get('/me', requireAuth, (req, res) => {
    res.json({ user: { id: req.auth!.userId, email: req.auth!.email } });
  });

  return router;
}
