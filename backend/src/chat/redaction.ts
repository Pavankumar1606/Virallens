import type { Db } from '../db/pool.js';
import type { AnswerPayload } from './types.js';

export const DELETED_ANSWER_TEXT =
  'This answer cited a document that has since been deleted, so it has been removed.';

/**
 * When a document is deleted, any stored answer that cited it is redacted:
 * the answer text and the source snippets saved with it are derived from the
 * deleted document and must not outlive it.
 */
export async function redactAnswersCitingDocument(db: Db, userId: string, documentId: string): Promise<number> {
  const result = await db.query(
    `UPDATE messages
        SET content = $3,
            payload = jsonb_build_object('kind', 'redacted', 'reason', 'document_deleted'),
            cited_document_ids = '{}',
            cited_version_ids = '{}'
      WHERE user_id = $1 AND role = 'assistant' AND cited_document_ids @> ARRAY[$2]::uuid[]`,
    [userId, documentId, DELETED_ANSWER_TEXT],
  );
  return result.rowCount ?? 0;
}

/**
 * When a version is superseded, answers that cited it stay in the history
 * but are marked outdated, and the old version's passages stored in them are
 * removed (that content is purged from the index at the same time).
 */
export async function markAnswersOutdated(db: Db, userId: string, versionId: string): Promise<number> {
  const { rows } = await db.query<{ id: string; payload: AnswerPayload | null; cited_version_ids: string[] }>(
    `SELECT id, payload, cited_version_ids FROM messages
      WHERE user_id = $1 AND role = 'assistant' AND cited_version_ids @> ARRAY[$2]::uuid[]
      FOR UPDATE`,
    [userId, versionId],
  );
  for (const row of rows) {
    const payload = row.payload;
    if (payload?.kind === 'answer') {
      payload.outdated = true;
      for (const c of payload.citations) {
        if (c.versionId === versionId) {
          c.status = 'outdated';
          c.quote = null;
          c.snippet = null;
        }
      }
    }
    await db.query('UPDATE messages SET payload = $3, cited_version_ids = $4 WHERE id = $1 AND user_id = $2', [
      row.id,
      userId,
      payload,
      row.cited_version_ids.filter((v) => v !== versionId),
    ]);
  }
  return rows.length;
}
