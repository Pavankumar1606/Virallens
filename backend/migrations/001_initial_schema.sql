-- ViralLens initial schema.
--
-- Tenant isolation is enforced twice:
--   1. Every query in the application filters by user_id explicitly.
--   2. Row-Level Security (FORCE'd, so it also applies to the table owner)
--      restricts every user-data table to rows whose user_id equals the
--      per-transaction setting app.user_id. A query that forgets its
--      user_id filter still cannot see another user's rows.
--
-- The application must connect as a role WITHOUT superuser/BYPASSRLS.

CREATE EXTENSION IF NOT EXISTS vector;

CREATE TABLE users (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email         text NOT NULL,
  password_hash text NOT NULL,
  created_at    timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email_key ON users (lower(email));

CREATE TABLE sessions (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash  bytea NOT NULL UNIQUE,
  expires_at  timestamptz NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sessions_user_id_idx ON sessions (user_id);

-- A logical document. Its content lives in versions; exactly one version
-- (active_version_id) is used for retrieval.
CREATE TABLE documents (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id             uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title               text NOT NULL,
  -- processing: no version indexed yet; ready: has an active version;
  -- failed: first version failed; deleting: hidden, deletion in progress.
  status              text NOT NULL DEFAULT 'processing'
                        CHECK (status IN ('processing', 'ready', 'failed', 'deleting')),
  active_version_id   uuid,
  latest_version_number integer NOT NULL DEFAULT 0,
  created_at          timestamptz NOT NULL DEFAULT now(),
  updated_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX documents_user_id_idx ON documents (user_id);

CREATE TABLE document_versions (
  id                uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  document_id       uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  user_id           uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  version_number    integer NOT NULL,
  original_filename text NOT NULL,
  mime_type         text NOT NULL,
  size_bytes        integer NOT NULL,
  sha256            text NOT NULL,
  page_count        integer,
  status            text NOT NULL DEFAULT 'uploaded'
                      CHECK (status IN ('uploaded', 'processing', 'indexed', 'failed', 'superseded')),
  error_message     text,
  processing_notes  jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at        timestamptz NOT NULL DEFAULT now(),
  processed_at      timestamptz,
  UNIQUE (document_id, version_number)
);
CREATE INDEX document_versions_user_id_idx ON document_versions (user_id);

ALTER TABLE documents
  ADD CONSTRAINT documents_active_version_fk
  FOREIGN KEY (active_version_id) REFERENCES document_versions(id) ON DELETE SET NULL;

-- Original uploaded bytes. Kept in Postgres (not a separate object store) so
-- that deleting a document removes the file in the same transaction as its
-- chunks and embeddings: there is no window where one exists without the other.
CREATE TABLE document_files (
  version_id  uuid PRIMARY KEY REFERENCES document_versions(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  data        bytea NOT NULL
);
CREATE INDEX document_files_user_id_idx ON document_files (user_id);

CREATE TABLE chunks (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id       uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  document_id   uuid NOT NULL REFERENCES documents(id) ON DELETE CASCADE,
  version_id    uuid NOT NULL REFERENCES document_versions(id) ON DELETE CASCADE,
  chunk_index   integer NOT NULL,
  page_start    integer NOT NULL,
  page_end      integer NOT NULL,
  kind          text NOT NULL CHECK (kind IN ('text', 'table')),
  section       text,
  content       text NOT NULL,
  embedding     vector(384) NOT NULL,
  tsv           tsvector GENERATED ALWAYS AS (to_tsvector('english', content)) STORED
);
-- Retrieval always filters by (user_id, version_id) first. With per-user
-- corpora in the thousands of chunks an exact scan is fast and, unlike an
-- approximate (HNSW) index with post-filtering, never silently drops results.
CREATE INDEX chunks_user_version_idx ON chunks (user_id, version_id);
CREATE INDEX chunks_tsv_idx ON chunks USING gin (tsv);

-- Ingestion queue. Contains only identifiers, never document content.
CREATE TABLE processing_jobs (
  version_id  uuid PRIMARY KEY REFERENCES document_versions(id) ON DELETE CASCADE,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  state       text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued', 'running')),
  attempts    integer NOT NULL DEFAULT 0,
  run_after   timestamptz NOT NULL DEFAULT now(),
  locked_at   timestamptz,
  created_at  timestamptz NOT NULL DEFAULT now()
);

-- Documents marked for deletion whose purge has not completed yet. Lets a
-- sweeper finish deletions that failed half-way (e.g. on a crash).
CREATE TABLE pending_deletions (
  document_id uuid PRIMARY KEY,
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE conversations (
  id          uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id     uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title       text NOT NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  updated_at  timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX conversations_user_id_idx ON conversations (user_id, updated_at DESC);

CREATE TABLE messages (
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id     uuid NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  user_id             uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  role                text NOT NULL CHECK (role IN ('user', 'assistant')),
  content             text NOT NULL,
  -- Structured answer: claims, citations (with snippets), conflicts.
  payload             jsonb,
  -- Which documents/versions this answer cited, so deletion and version
  -- replacement can find and redact the snippets stored in payload.
  cited_document_ids  uuid[] NOT NULL DEFAULT '{}',
  cited_version_ids   uuid[] NOT NULL DEFAULT '{}',
  created_at          timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX messages_conversation_idx ON messages (conversation_id, created_at);
CREATE INDEX messages_cited_documents_idx ON messages USING gin (cited_document_ids);
CREATE INDEX messages_cited_versions_idx ON messages USING gin (cited_version_ids);

-- Row-Level Security on every table holding user content.
CREATE FUNCTION app_current_user_id() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT NULLIF(current_setting('app.user_id', true), '')::uuid $$;

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['documents', 'document_versions', 'document_files', 'chunks', 'conversations', 'messages']
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY %I ON %I USING (user_id = app_current_user_id()) WITH CHECK (user_id = app_current_user_id())',
      t || '_owner', t);
  END LOOP;
END $$;
