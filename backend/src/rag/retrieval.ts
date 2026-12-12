import { config } from '../config.js';
import type { Db } from '../db/pool.js';
import { embedder, toPgVector } from './embeddings.js';

export interface RetrievedChunk {
  chunkId: string;
  documentId: string;
  versionId: string;
  versionNumber: number;
  documentTitle: string;
  pageStart: number;
  pageEnd: number;
  kind: 'text' | 'table';
  section: string | null;
  content: string;
  similarity: number;
  /** Share of the question's search terms that appear in the chunk (0..1). */
  termCoverage: number;
}

const CANDIDATES_PER_METHOD = 30;
const RRF_K = 60;

/** Lexemes (stemmed, stop words removed) from the question, using Postgres' own parser. */
async function queryLexemes(db: Db, text: string): Promise<string[]> {
  const { rows } = await db.query<{ lexemes: string[] }>(
    `SELECT coalesce(array_agg(lexeme), '{}') AS lexemes FROM unnest(to_tsvector('english', $1))`,
    [text],
  );
  return rows[0]?.lexemes ?? [];
}

const orTsQuery = (lexemes: string[]) =>
  lexemes.map((l) => `'${l.replace(/\\/g, '').replace(/'/g, "''")}'`).join(' | ');

/**
 * Hybrid retrieval over the user's ACTIVE document versions only.
 *
 * Ownership and version filters are part of the SQL (and RLS applies on top),
 * so another user's chunks, superseded versions and documents being deleted
 * are never candidates — nothing is fetched and filtered afterwards.
 *
 *  - Vector search (cosine) finds semantically related passages.
 *  - Full-text search finds exact terms, names and numbers that small
 *    embedding models handle poorly.
 *  - Results are fused with Reciprocal Rank Fusion, then a relevance gate
 *    drops passages that are neither semantically close nor share most of the
 *    question's key terms. If nothing passes, the caller abstains.
 */
export async function retrieve(
  db: Db,
  userId: string,
  question: string,
  context: string | null,
): Promise<RetrievedChunk[]> {
  const queries = context ? [question, `${context}\n${question}`] : [question];
  const vectors = await embedder.embed(queries);
  const lexemes = await queryLexemes(db, question);
  const tsQuery = lexemes.length ? orTsQuery(lexemes) : null;
  const q1 = toPgVector(vectors[0]!);
  const q2 = toPgVector(vectors[1] ?? vectors[0]!);

  const { rows } = await db.query<{
    id: string;
    document_id: string;
    version_id: string;
    version_number: number;
    title: string;
    page_start: number;
    page_end: number;
    kind: 'text' | 'table';
    section: string | null;
    content: string;
    similarity: number;
    coverage: number;
    vec_rank: number | null;
    fts_rank: number | null;
  }>(
    `WITH active AS (
        SELECT d.id AS document_id, d.title, v.id AS version_id, v.version_number
          FROM documents d
          JOIN document_versions v ON v.id = d.active_version_id AND v.user_id = d.user_id
         WHERE d.user_id = $1 AND d.status = 'ready' AND v.status = 'indexed'
      ),
      scored AS (
        SELECT c.id, GREATEST(1 - (c.embedding <=> $2::vector), 1 - (c.embedding <=> $3::vector)) AS similarity,
               CASE WHEN $4::text IS NULL THEN 0 ELSE ts_rank_cd(c.tsv, to_tsquery('simple', $4)) END AS text_rank,
               ($4::text IS NOT NULL AND c.tsv @@ to_tsquery('simple', $4)) AS text_match
          FROM chunks c
          JOIN active a ON a.version_id = c.version_id
         WHERE c.user_id = $1
      ),
      vec AS (
        SELECT id, row_number() OVER (ORDER BY similarity DESC) AS rnk
          FROM scored ORDER BY similarity DESC LIMIT ${CANDIDATES_PER_METHOD}
      ),
      fts AS (
        SELECT id, row_number() OVER (ORDER BY text_rank DESC) AS rnk
          FROM scored WHERE text_match ORDER BY text_rank DESC LIMIT ${CANDIDATES_PER_METHOD}
      )
      SELECT c.id, c.document_id, c.version_id, a.version_number, a.title, c.page_start, c.page_end, c.kind,
             c.section, c.content, s.similarity, vec.rnk AS vec_rank, fts.rnk AS fts_rank,
             CASE WHEN cardinality($5::text[]) = 0 THEN 0
                  ELSE cardinality(ARRAY(SELECT unnest(tsvector_to_array(c.tsv)) INTERSECT SELECT unnest($5::text[])))::float
                       / cardinality($5::text[]) END AS coverage
        FROM chunks c
        JOIN active a ON a.version_id = c.version_id
        JOIN scored s ON s.id = c.id
        LEFT JOIN vec ON vec.id = c.id
        LEFT JOIN fts ON fts.id = c.id
       WHERE c.user_id = $1 AND (vec.id IS NOT NULL OR fts.id IS NOT NULL)`,
    [userId, q1, q2, tsQuery, lexemes],
  );

  const minSimilarity = config.RETRIEVAL_MIN_SIMILARITY;
  return rows
    // Relevant if semantically close, or if it contains every search term of
    // the question (short keyword questions like "what is Stack" embed poorly),
    // or most terms and is reasonably close. The model and the validator
    // still decide whether it actually answers the question.
    .filter(
      (r) =>
        r.similarity >= minSimilarity ||
        (lexemes.length > 0 && r.coverage >= 0.999) ||
        (r.coverage >= 0.5 && r.similarity >= minSimilarity - 0.15),
    )
    .map((r) => ({
      row: r,
      score: (r.vec_rank ? 1 / (RRF_K + r.vec_rank) : 0) + (r.fts_rank ? 1 / (RRF_K + r.fts_rank) : 0),
    }))
    .sort((a, b) => b.score - a.score)
    .slice(0, config.RETRIEVAL_TOP_K)
    .map(({ row: r }) => ({
      chunkId: r.id,
      documentId: r.document_id,
      versionId: r.version_id,
      versionNumber: r.version_number,
      documentTitle: r.title,
      pageStart: r.page_start,
      pageEnd: r.page_end,
      kind: r.kind,
      section: r.section,
      content: r.content,
      similarity: Number(r.similarity),
      termCoverage: Number(r.coverage),
    }));
}
