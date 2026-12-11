import { createHash, randomBytes } from 'node:crypto';
import { pool } from '../db/pool.js';
import { config } from '../config.js';

export const SESSION_COOKIE = 'vl_session';

/**
 * Sessions are opaque random tokens. Only a SHA-256 hash is stored, so a
 * leaked database dump cannot be used to hijack sessions, and sessions can be
 * revoked server-side (logout, account deletion).
 */
function hashToken(token: string): Buffer {
  return createHash('sha256').update(token).digest();
}

export async function createSession(userId: string): Promise<{ token: string; expiresAt: Date }> {
  const token = randomBytes(32).toString('base64url');
  const expiresAt = new Date(Date.now() + config.SESSION_TTL_HOURS * 3600_000);
  await pool.query('INSERT INTO sessions (user_id, token_hash, expires_at) VALUES ($1, $2, $3)', [
    userId,
    hashToken(token),
    expiresAt,
  ]);
  return { token, expiresAt };
}

export async function resolveSession(token: string): Promise<{ userId: string; email: string } | null> {
  if (!token || token.length > 200) return null;
  const { rows } = await pool.query<{ user_id: string; email: string }>(
    `SELECT s.user_id, u.email
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = $1 AND s.expires_at > now()`,
    [hashToken(token)],
  );
  const row = rows[0];
  return row ? { userId: row.user_id, email: row.email } : null;
}

export async function revokeSession(token: string): Promise<void> {
  await pool.query('DELETE FROM sessions WHERE token_hash = $1', [hashToken(token)]);
}

export async function revokeOtherSessions(userId: string, keepToken: string): Promise<void> {
  await pool.query('DELETE FROM sessions WHERE user_id = $1 AND token_hash <> $2', [userId, hashToken(keepToken)]);
}

export async function purgeExpiredSessions(): Promise<void> {
  await pool.query('DELETE FROM sessions WHERE expires_at <= now()');
}
