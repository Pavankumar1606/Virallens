import { pool } from '../db/pool.js';
import { logger } from '../lib/logger.js';
import { purgeDocument } from './service.js';

/**
 * Finishes deletions that were interrupted (e.g. a crash between marking a
 * document 'deleting' and purging it). Runs at startup and periodically.
 */
export async function resumePendingDeletions(): Promise<number> {
  const { rows } = await pool.query<{ document_id: string; user_id: string }>(
    'SELECT document_id, user_id FROM pending_deletions ORDER BY created_at LIMIT 50',
  );
  let completed = 0;
  for (const row of rows) {
    try {
      await purgeDocument(row.user_id, row.document_id);
      completed++;
    } catch (err) {
      logger.error({ documentId: row.document_id, err: (err as Error).message }, 'could not complete pending deletion');
    }
  }
  return completed;
}
