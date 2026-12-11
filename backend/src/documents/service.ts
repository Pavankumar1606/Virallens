import { config } from '../config.js';
import { withUserTx, type Db } from '../db/pool.js';
import { conflict, notFound, payloadTooLarge } from '../lib/errors.js';
import { logger } from '../lib/logger.js';
import { redactAnswersCitingDocument } from '../chat/redaction.js';
import type { ValidatedUpload } from './upload.js';

export type VersionStatus = 'uploaded' | 'processing' | 'indexed' | 'failed' | 'superseded';
export type DisplayStatus = 'uploaded' | 'processing' | 'indexed' | 'failed' | 'replacing' | 'deleting';

export interface VersionSummary {
  id: string;
  versionNumber: number;
  filename: string;
  sizeBytes: number;
  pageCount: number | null;
  status: VersionStatus;
  error: string | null;
  notes: Record<string, unknown>;
  createdAt: string;
  processedAt: string | null;
}

export interface DocumentSummary {
  id: string;
  title: string;
  status: DisplayStatus;
  activeVersion: VersionSummary | null;
  /** A newer version still being processed, if any. */
  pendingVersion: VersionSummary | null;
  /** Most recent failed version newer than the active one, if any. */
  lastFailedVersion: VersionSummary | null;
  createdAt: string;
  updatedAt: string;
}

interface DocumentRow {
  id: string;
  title: string;
  status: 'processing' | 'ready' | 'failed' | 'deleting';
  active_version_id: string | null;
  created_at: Date;
  updated_at: Date;
}

interface VersionRow {
  id: string;
  document_id: string;
  version_number: number;
  original_filename: string;
  size_bytes: number;
  page_count: number | null;
  status: VersionStatus;
  error_message: string | null;
  processing_notes: Record<string, unknown>;
  created_at: Date;
  processed_at: Date | null;
}

const toVersion = (v: VersionRow): VersionSummary => ({
  id: v.id,
  versionNumber: v.version_number,
  filename: v.original_filename,
  sizeBytes: v.size_bytes,
  pageCount: v.page_count,
  status: v.status,
  error: v.error_message,
  notes: v.processing_notes,
  createdAt: v.created_at.toISOString(),
  processedAt: v.processed_at?.toISOString() ?? null,
});

function summarise(doc: DocumentRow, versions: VersionRow[]): DocumentSummary {
  const sorted = [...versions].sort((a, b) => b.version_number - a.version_number);
  const active = sorted.find((v) => v.id === doc.active_version_id) ?? null;
  const pending = sorted.find((v) => v.status === 'uploaded' || v.status === 'processing') ?? null;
  const failed = sorted.find((v) => v.status === 'failed' && (!active || v.version_number > active.version_number)) ?? null;

  let status: DisplayStatus;
  if (doc.status === 'deleting') status = 'deleting';
  else if (pending && active) status = 'replacing';
  else if (pending) status = pending.status === 'uploaded' ? 'uploaded' : 'processing';
  else if (active) status = 'indexed';
  else status = 'failed';

  return {
    id: doc.id,
    title: doc.title,
    status,
    activeVersion: active ? toVersion(active) : null,
    pendingVersion: pending ? toVersion(pending) : null,
    lastFailedVersion: failed ? toVersion(failed) : null,
    createdAt: doc.created_at.toISOString(),
    updatedAt: doc.updated_at.toISOString(),
  };
}

const VERSION_COLUMNS = `id, document_id, version_number, original_filename, size_bytes, page_count, status,
  error_message, processing_notes, created_at, processed_at`;

async function loadVersions(db: Db, userId: string, documentIds: string[]): Promise<VersionRow[]> {
  if (!documentIds.length) return [];
  const { rows } = await db.query<VersionRow>(
    `SELECT ${VERSION_COLUMNS} FROM document_versions
      WHERE user_id = $1 AND document_id = ANY($2::uuid[]) AND status <> 'superseded'`,
    [userId, documentIds],
  );
  return rows;
}

export async function listDocuments(userId: string): Promise<DocumentSummary[]> {
  return withUserTx(userId, async (db) => {
    const { rows: docs } = await db.query<DocumentRow>(
      `SELECT id, title, status, active_version_id, created_at, updated_at
         FROM documents WHERE user_id = $1 ORDER BY created_at DESC`,
      [userId],
    );
    const versions = await loadVersions(db, userId, docs.map((d) => d.id));
    return docs.map((d) => summarise(d, versions.filter((v) => v.document_id === d.id)));
  });
}

export async function getDocument(userId: string, documentId: string): Promise<DocumentSummary> {
  return withUserTx(userId, async (db) => {
    const { rows } = await db.query<DocumentRow>(
      `SELECT id, title, status, active_version_id, created_at, updated_at
         FROM documents WHERE id = $1 AND user_id = $2`,
      [documentId, userId],
    );
    const doc = rows[0];
    if (!doc) throw notFound('Document');
    return summarise(doc, await loadVersions(db, userId, [doc.id]));
  });
}

async function enforceQuotas(db: Db, userId: string, newBytes: number, isNewDocument: boolean): Promise<void> {
  const { rows } = await db.query<{ documents: string; bytes: string | null }>(
    `SELECT (SELECT count(*) FROM documents WHERE user_id = $1 AND status <> 'deleting') AS documents,
            (SELECT sum(v.size_bytes) FROM document_versions v JOIN document_files f ON f.version_id = v.id
              WHERE v.user_id = $1) AS bytes`,
    [userId],
  );
  const usage = rows[0]!;
  if (isNewDocument && Number(usage.documents) >= config.MAX_DOCUMENTS_PER_USER) {
    throw conflict(`You have reached the limit of ${config.MAX_DOCUMENTS_PER_USER} documents. Delete one to upload more.`);
  }
  if (Number(usage.bytes ?? 0) + newBytes > config.MAX_STORAGE_MB_PER_USER * 1024 * 1024) {
    throw payloadTooLarge(`This upload would exceed your ${config.MAX_STORAGE_MB_PER_USER} MB storage limit.`);
  }
}

async function insertVersion(db: Db, userId: string, documentId: string, versionNumber: number, upload: ValidatedUpload) {
  const { rows } = await db.query<{ id: string }>(
    `INSERT INTO document_versions
       (document_id, user_id, version_number, original_filename, mime_type, size_bytes, sha256, page_count)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [documentId, userId, versionNumber, upload.filename, upload.mimeType, upload.sizeBytes, upload.sha256, upload.pageCount],
  );
  const versionId = rows[0]!.id;
  await db.query('INSERT INTO document_files (version_id, user_id, data) VALUES ($1, $2, $3)', [versionId, userId, upload.data]);
  await db.query('INSERT INTO processing_jobs (version_id, user_id) VALUES ($1, $2)', [versionId, userId]);
  return versionId;
}

export async function createDocument(userId: string, upload: ValidatedUpload): Promise<DocumentSummary> {
  const documentId = await withUserTx(userId, async (db) => {
    await enforceQuotas(db, userId, upload.sizeBytes, true);
    const { rows } = await db.query<{ id: string }>(
      `INSERT INTO documents (user_id, title, status, latest_version_number) VALUES ($1, $2, 'processing', 1) RETURNING id`,
      [userId, upload.title],
    );
    const id = rows[0]!.id;
    await insertVersion(db, userId, id, 1, upload);
    return id;
  });
  logger.info({ userId, documentId }, 'document uploaded');
  return getDocument(userId, documentId);
}

/**
 * Uploads a new version. It is processed on its own; the current active
 * version keeps answering questions until the new one is fully indexed, then
 * the switch happens atomically (see ingestion/worker.ts).
 */
export async function replaceDocument(userId: string, documentId: string, upload: ValidatedUpload): Promise<DocumentSummary> {
  await withUserTx(userId, async (db) => {
    const { rows } = await db.query<{ status: string; latest_version_number: number }>(
      'SELECT status, latest_version_number FROM documents WHERE id = $1 AND user_id = $2 FOR UPDATE',
      [documentId, userId],
    );
    const doc = rows[0];
    if (!doc || doc.status === 'deleting') throw notFound('Document');
    const { rows: pending } = await db.query(
      `SELECT 1 FROM document_versions WHERE document_id = $1 AND user_id = $2 AND status IN ('uploaded', 'processing')`,
      [documentId, userId],
    );
    if (pending.length) throw conflict('A new version of this document is already being processed. Wait for it to finish.');
    await enforceQuotas(db, userId, upload.sizeBytes, false);
    const next = doc.latest_version_number + 1;
    await db.query('UPDATE documents SET latest_version_number = $3, updated_at = now() WHERE id = $1 AND user_id = $2', [
      documentId,
      userId,
      next,
    ]);
    await insertVersion(db, userId, documentId, next, upload);
  });
  logger.info({ userId, documentId }, 'document version uploaded');
  return getDocument(userId, documentId);
}

export async function getActiveFile(
  userId: string,
  documentId: string,
): Promise<{ data: Buffer; filename: string; versionNumber: number }> {
  return withUserTx(userId, async (db) => {
    const { rows } = await db.query<{ data: Buffer; original_filename: string; version_number: number }>(
      `SELECT f.data, v.original_filename, v.version_number
         FROM documents d
         JOIN document_versions v ON v.id = d.active_version_id AND v.user_id = d.user_id
         JOIN document_files f ON f.version_id = v.id AND f.user_id = d.user_id
        WHERE d.id = $1 AND d.user_id = $2 AND d.status = 'ready'`,
      [documentId, userId],
    );
    const row = rows[0];
    if (!row) throw notFound('Document');
    return { data: row.data, filename: row.original_filename, versionNumber: row.version_number };
  });
}

// ---------------------------------------------------------------------------
// Deletion
// ---------------------------------------------------------------------------

export interface DeletionReport {
  documentId: string;
  redactedAnswers: number;
}

/**
 * Deletes a document and everything derived from it. Two steps:
 *  1. Mark it 'deleting' (committed immediately). Retrieval only reads
 *     documents with status 'ready', so from this moment nothing from it can
 *     be retrieved, even if step 2 fails.
 *  2. In one transaction: redact chat answers that cited it, delete the
 *     document row (cascading to versions, original files, chunks,
 *     embeddings and queued jobs), then verify nothing is left.
 * Calling it again after a partial failure resumes at step 2 (idempotent).
 */
export async function deleteDocument(userId: string, documentId: string): Promise<DeletionReport> {
  await withUserTx(userId, async (db) => {
    const { rowCount } = await db.query(
      `UPDATE documents SET status = 'deleting', updated_at = now() WHERE id = $1 AND user_id = $2`,
      [documentId, userId],
    );
    if (!rowCount) throw notFound('Document');
    await db.query(
      'INSERT INTO pending_deletions (document_id, user_id) VALUES ($1, $2) ON CONFLICT (document_id) DO NOTHING',
      [documentId, userId],
    );
  });
  return purgeDocument(userId, documentId);
}

export async function purgeDocument(userId: string, documentId: string): Promise<DeletionReport> {
  const report = await withUserTx(userId, async (db) => {
    const redactedAnswers = await redactAnswersCitingDocument(db, userId, documentId);
    await db.query('DELETE FROM documents WHERE id = $1 AND user_id = $2', [documentId, userId]);
    const { rows } = await db.query<{ remaining: string }>(
      `SELECT (SELECT count(*) FROM document_versions WHERE document_id = $1)
            + (SELECT count(*) FROM chunks WHERE document_id = $1)
            + (SELECT count(*) FROM document_files f JOIN document_versions v ON v.id = f.version_id WHERE v.document_id = $1)
            + (SELECT count(*) FROM messages WHERE cited_document_ids @> ARRAY[$1]::uuid[]) AS remaining`,
      [documentId],
    );
    if (Number(rows[0]!.remaining) !== 0) {
      // Rolls back the transaction; the document stays hidden ('deleting') for a retry.
      throw new Error('Deletion verification failed: derived data still present');
    }
    await db.query('DELETE FROM pending_deletions WHERE document_id = $1 AND user_id = $2', [documentId, userId]);
    return { documentId, redactedAnswers };
  });
  logger.info({ userId, documentId, redactedAnswers: report.redactedAnswers }, 'document deleted');
  return report;
}
