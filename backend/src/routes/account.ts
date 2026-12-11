import { Router } from 'express';
import { z } from 'zod';
import { cookieSecure } from '../config.js';
import { currentUserId } from '../auth/middleware.js';
import { hashPassword, verifyPassword } from '../auth/password.js';
import { revokeOtherSessions, SESSION_COOKIE } from '../auth/sessions.js';
import { pool, withUserTx } from '../db/pool.js';
import { AppError } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { parse } from '../lib/validate.js';

const passwordChangeSchema = z.object({
  currentPassword: z.string().min(1).max(128),
  newPassword: z.string().min(10, 'New password must be at least 10 characters.').max(128),
});

const deleteSchema = z.object({ password: z.string().min(1, 'Enter your password to confirm.').max(128) });

async function assertPassword(userId: string, password: string) {
  const { rows } = await pool.query<{ password_hash: string }>('SELECT password_hash FROM users WHERE id = $1', [userId]);
  if (!(await verifyPassword(password, rows[0]?.password_hash ?? null))) {
    throw new AppError(403, 'invalid_password', 'Incorrect password.');
  }
}

export function accountRouter(): Router {
  const router = Router();

  router.get('/', async (req, res) => {
    const userId = currentUserId(req);
    const { rows } = await pool.query<{ email: string; created_at: Date }>('SELECT email, created_at FROM users WHERE id = $1', [userId]);
    const usage = await withUserTx(userId, async (db) => {
      const { rows: u } = await db.query<{ documents: string; bytes: string | null; conversations: string }>(
        `SELECT (SELECT count(*) FROM documents WHERE user_id = $1) AS documents,
                (SELECT sum(v.size_bytes) FROM document_versions v JOIN document_files f ON f.version_id = v.id WHERE v.user_id = $1) AS bytes,
                (SELECT count(*) FROM conversations WHERE user_id = $1) AS conversations`,
        [userId],
      );
      return u[0]!;
    });
    res.json({
      account: {
        email: rows[0]?.email,
        createdAt: rows[0]?.created_at.toISOString(),
        documents: Number(usage.documents),
        storageBytes: Number(usage.bytes ?? 0),
        conversations: Number(usage.conversations),
      },
    });
  });

  router.post('/password', async (req, res) => {
    const userId = currentUserId(req);
    const input = parse(passwordChangeSchema, req.body);
    await assertPassword(userId, input.currentPassword);
    await pool.query('UPDATE users SET password_hash = $2 WHERE id = $1', [userId, await hashPassword(input.newPassword)]);
    // Other devices are logged out after a password change.
    await revokeOtherSessions(userId, req.auth!.sessionToken);
    res.status(204).end();
  });

  /**
   * Deletes the account and, through ON DELETE CASCADE, every document,
   * version, original file, chunk, embedding, conversation, message and
   * session belonging to it — in a single transaction.
   */
  router.delete('/', async (req, res) => {
    const userId = currentUserId(req);
    const input = parse(deleteSchema, req.body);
    await assertPassword(userId, input.password);
    await withUserTx(userId, async (db) => {
      await db.query('DELETE FROM users WHERE id = $1', [userId]);
    });
    logger.info({ userId }, 'account deleted');
    res.clearCookie(SESSION_COOKIE, { path: '/', httpOnly: true, secure: cookieSecure, sameSite: 'lax' });
    res.status(204).end();
  });

  return router;
}
