import { config } from '../config.js';
import { withSystemTx, withUserTx, type Db } from '../db/pool.js';
import { logger } from '../lib/logger.js';
import { markAnswersOutdated } from '../chat/redaction.js';
import { embedder, toPgVector } from '../rag/embeddings.js';
import { chunkDocument, embeddingText, type ChunkDraft } from './chunker.js';
import { extractPdf, type ExtractionNotes } from './extract.js';
import { PdfError } from './pdf.js';

/**
 * Ingestion worker. Jobs live in Postgres (processing_jobs), so uploads
 * survive restarts and a crashed job is picked up again.
 *
 * Processing a version:
 *   1. extract → chunk → embed, entirely outside any transaction;
 *   2. one transaction that inserts all chunks AND makes the version active.
 * A version is therefore never visible to retrieval half-indexed, and if
 * anything fails the previously active version keeps serving answers.
 */

const MAX_ATTEMPTS = 3;
const RETRY_DELAY_SECONDS = 30;

interface Job {
  versionId: string;
  userId: string;
  attempts: number;
}

export async function claimNextJob(): Promise<Job | null> {
  return withSystemTx(async (db) => {
    const staleAfter = Math.ceil(config.PROCESSING_TIMEOUT_MS / 1000) + 60;
    const { rows } = await db.query<{ version_id: string; user_id: string; attempts: number }>(
      `UPDATE processing_jobs SET state = 'running', attempts = attempts + 1, locked_at = now()
        WHERE version_id = (
          SELECT version_id FROM processing_jobs
           WHERE (state = 'queued' AND run_after <= now())
              OR (state = 'running' AND locked_at < now() - make_interval(secs => $1))
           ORDER BY created_at
           FOR UPDATE SKIP LOCKED
           LIMIT 1)
        RETURNING version_id, user_id, attempts`,
      [staleAfter],
    );
    const row = rows[0];
    return row ? { versionId: row.version_id, userId: row.user_id, attempts: row.attempts } : null;
  });
}

interface VersionToProcess {
  documentId: string;
  title: string;
  data: Buffer;
}

async function startVersion(job: Job): Promise<VersionToProcess | null> {
  return withUserTx(job.userId, async (db) => {
    const { rows } = await db.query<{ document_id: string; title: string; data: Buffer; doc_status: string }>(
      `SELECT v.document_id, d.title, d.status AS doc_status, f.data
         FROM document_versions v
         JOIN documents d ON d.id = v.document_id AND d.user_id = v.user_id
         JOIN document_files f ON f.version_id = v.id AND f.user_id = v.user_id
        WHERE v.id = $1 AND v.user_id = $2 AND v.status IN ('uploaded', 'processing')`,
      [job.versionId, job.userId],
    );
    const row = rows[0];
    if (!row || row.doc_status === 'deleting') {
      await db.query('DELETE FROM processing_jobs WHERE version_id = $1', [job.versionId]);
      return null;
    }
    await db.query(`UPDATE document_versions SET status = 'processing' WHERE id = $1 AND user_id = $2`, [
      job.versionId,
      job.userId,
    ]);
    return { documentId: row.document_id, title: row.title, data: row.data };
  });
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new PdfError('malformed', 'Processing took too long and was stopped.')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

async function insertChunks(db: Db, job: Job, documentId: string, chunks: ChunkDraft[], vectors: number[][]) {
  const BATCH = 200;
  for (let start = 0; start < chunks.length; start += BATCH) {
    const slice = chunks.slice(start, start + BATCH);
    await db.query(
      `INSERT INTO chunks (user_id, document_id, version_id, chunk_index, page_start, page_end, kind, section, content, embedding)
       SELECT $1, $2, $3, t.idx, t.ps, t.pe, t.kind, t.section, t.content, t.emb::vector
         FROM unnest($4::int[], $5::int[], $6::int[], $7::text[], $8::text[], $9::text[], $10::text[])
           AS t(idx, ps, pe, kind, section, content, emb)`,
      [
        job.userId,
        documentId,
        job.versionId,
        slice.map((_, i) => start + i),
        slice.map((c) => c.pageStart),
        slice.map((c) => c.pageEnd),
        slice.map((c) => c.kind),
        slice.map((c) => c.section),
        slice.map((c) => c.content),
        slice.map((_, i) => toPgVector(vectors[start + i]!)),
      ],
    );
  }
}

/** Inserts the chunks and switches the active version in one transaction. */
async function finishVersion(job: Job, documentId: string, chunks: ChunkDraft[], vectors: number[][], notes: ExtractionNotes) {
  return withUserTx(job.userId, async (db) => {
    const { rows } = await db.query<{ status: string; active_version_id: string | null }>(
      'SELECT status, active_version_id FROM documents WHERE id = $1 AND user_id = $2 FOR UPDATE',
      [documentId, job.userId],
    );
    const doc = rows[0];
    if (!doc || doc.status === 'deleting') {
      logger.info({ versionId: job.versionId }, 'document deleted during processing; discarding results');
      return false;
    }
    const { rowCount } = await db.query(
      `UPDATE document_versions
          SET status = 'indexed', processed_at = now(), page_count = $3, processing_notes = $4, error_message = NULL
        WHERE id = $1 AND user_id = $2 AND status = 'processing'`,
      [job.versionId, job.userId, notes.pageCount, { ...notes, chunkCount: chunks.length }],
    );
    if (!rowCount) return false;

    await insertChunks(db, job, documentId, chunks, vectors);

    const previous = doc.active_version_id;
    await db.query(
      `UPDATE documents SET active_version_id = $3, status = 'ready', updated_at = now() WHERE id = $1 AND user_id = $2`,
      [documentId, job.userId, job.versionId],
    );
    if (previous && previous !== job.versionId) {
      // The old version stops participating in retrieval at commit; its
      // chunks, embeddings and original file are purged in the same transaction.
      await db.query(`UPDATE document_versions SET status = 'superseded' WHERE id = $1 AND user_id = $2`, [previous, job.userId]);
      await db.query('DELETE FROM chunks WHERE version_id = $1 AND user_id = $2', [previous, job.userId]);
      await db.query('DELETE FROM document_files WHERE version_id = $1 AND user_id = $2', [previous, job.userId]);
      await markAnswersOutdated(db, job.userId, previous);
    }
    await db.query('DELETE FROM processing_jobs WHERE version_id = $1', [job.versionId]);
    return true;
  });
}

async function failVersion(job: Job, documentId: string, message: string) {
  await withUserTx(job.userId, async (db) => {
    await db.query(
      `UPDATE document_versions SET status = 'failed', error_message = $3, processed_at = now()
        WHERE id = $1 AND user_id = $2`,
      [job.versionId, job.userId, message],
    );
    // Nothing from a failed version is kept except its metadata and error.
    await db.query('DELETE FROM chunks WHERE version_id = $1 AND user_id = $2', [job.versionId, job.userId]);
    await db.query('DELETE FROM document_files WHERE version_id = $1 AND user_id = $2', [job.versionId, job.userId]);
    await db.query('DELETE FROM processing_jobs WHERE version_id = $1', [job.versionId]);
    // A first upload that fails leaves the document in 'failed'; a failed
    // replacement leaves the existing active version untouched.
    await db.query(
      `UPDATE documents SET status = 'failed', updated_at = now()
        WHERE id = $1 AND user_id = $2 AND active_version_id IS NULL AND status <> 'deleting'`,
      [documentId, job.userId],
    );
  });
}

async function requeue(job: Job) {
  await withSystemTx((db) =>
    db.query(
      `UPDATE processing_jobs SET state = 'queued', locked_at = NULL, run_after = now() + make_interval(secs => $2)
        WHERE version_id = $1`,
      [job.versionId, RETRY_DELAY_SECONDS * job.attempts],
    ),
  );
}

export async function processJob(job: Job): Promise<'indexed' | 'failed' | 'skipped' | 'retrying'> {
  const version = await startVersion(job);
  if (!version) return 'skipped';
  const started = Date.now();
  try {
    const { chunks, vectors, notes } = await withTimeout(
      (async () => {
        const { pages, notes } = await extractPdf(version.data);
        const chunks = chunkDocument(pages);
        if (!chunks.length) throw new PdfError('empty', 'No readable text was found in this PDF.');
        const vectors = await embedder.embed(chunks.map((c) => embeddingText(version.title, c)));
        return { chunks, vectors, notes };
      })(),
      config.PROCESSING_TIMEOUT_MS,
    );
    const done = await finishVersion(job, version.documentId, chunks, vectors, notes);
    logger.info(
      { versionId: job.versionId, chunks: chunks.length, pages: notes.pageCount, ocrPages: notes.ocrPages.length, ms: Date.now() - started },
      done ? 'version indexed' : 'version discarded',
    );
    return done ? 'indexed' : 'skipped';
  } catch (err) {
    const isDocumentProblem = err instanceof PdfError;
    logger.warn({ versionId: job.versionId, attempt: job.attempts, err: (err as Error).message }, 'processing failed');
    if (!isDocumentProblem && job.attempts < MAX_ATTEMPTS) {
      await requeue(job);
      return 'retrying';
    }
    const message = isDocumentProblem
      ? (err as Error).message
      : 'Processing failed because of an internal error. Please try uploading the file again.';
    await failVersion(job, version.documentId, message).catch((e) =>
      logger.error({ versionId: job.versionId, err: (e as Error).message }, 'could not record failure'),
    );
    return 'failed';
  }
}

/** Processes the next queued job, if any. Returns false when the queue is empty. */
export async function processNextJob(): Promise<boolean> {
  const job = await claimNextJob();
  if (!job) return false;
  await processJob(job);
  return true;
}

export function startWorker(pollMs = 2000): () => void {
  let stopped = false;
  let timer: NodeJS.Timeout | undefined;
  const loop = async () => {
    if (stopped) return;
    try {
      while (!stopped && (await processNextJob())) {
        /* drain the queue */
      }
    } catch (err) {
      logger.error({ err: (err as Error).message }, 'worker loop error');
    }
    if (!stopped) timer = setTimeout(loop, pollMs);
  };
  void loop();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
