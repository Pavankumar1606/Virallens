import pg from 'pg';
import { config } from '../config.js';
import { logger } from '../lib/logger.js';

export const pool = new pg.Pool({
  connectionString: config.DATABASE_URL,
  ssl: config.DATABASE_SSL ? { rejectUnauthorized: false } : undefined,
  max: 10,
});

pool.on('error', (err) => {
  logger.error({ err: err.message }, 'idle database client error');
});

export type Db = pg.PoolClient;

/**
 * Runs `fn` in a transaction scoped to one user. `app.user_id` is set with
 * SET LOCAL semantics, so Row-Level Security limits every statement in the
 * transaction to that user's rows — even a query missing its own user_id
 * filter cannot read or write another user's data.
 */
export async function withUserTx<T>(userId: string, fn: (db: Db) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('app.user_id', $1, true)", [userId]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/** Transaction without a user scope — only for auth tables and the job queue. */
export async function withSystemTx<T>(fn: (db: Db) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Warns loudly if the database role can bypass RLS (superuser or BYPASSRLS),
 * because then the database-level isolation layer is not active.
 */
export async function checkRlsEnforced(): Promise<boolean> {
  const { rows } = await pool.query<{ rolsuper: boolean; rolbypassrls: boolean }>(
    'SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user',
  );
  const role = rows[0];
  const enforced = !!role && !role.rolsuper && !role.rolbypassrls;
  if (!enforced) {
    logger.warn(
      'Database role is superuser or has BYPASSRLS: row-level security is NOT enforced. ' +
        'Connect as a dedicated non-superuser role (see docs/DEPLOYMENT.md). Application-level filters still apply.',
    );
  }
  return enforced;
}
