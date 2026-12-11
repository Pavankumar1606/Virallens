# Database schema

Source of truth: [`backend/migrations/001_initial_schema.sql`](../backend/migrations/001_initial_schema.sql). Migrations run automatically on API start (`runMigrations`, serialised with an advisory lock) or via `npm run migrate`.

## Tables

| Table | Key columns | Notes |
|---|---|---|
| `users` | `id`, `email` (unique, case-insensitive), `password_hash` | bcrypt hash. |
| `sessions` | `user_id`, `token_hash` (SHA-256 of the cookie token), `expires_at` | Server-side, revocable. Expired rows purged every 10 min. |
| `documents` | `user_id`, `title`, `status` (`processing`/`ready`/`failed`/`deleting`), `active_version_id`, `latest_version_number` | The stable identity of a document. Retrieval reads only `status = 'ready'`. |
| `document_versions` | `document_id`, `user_id`, `version_number`, `original_filename`, `size_bytes`, `sha256`, `page_count`, `status` (`uploaded`/`processing`/`indexed`/`failed`/`superseded`), `error_message`, `processing_notes` (OCR pages, tables, chunk count) | Superseded and failed versions keep only this metadata. |
| `document_files` | `version_id` (PK), `user_id`, `data bytea` | Original PDF bytes. Deleted when a version is superseded or fails, and with the document. |
| `chunks` | `user_id`, `document_id`, `version_id`, `chunk_index`, `page_start`, `page_end`, `kind` (`text`/`table`), `section`, `content`, `embedding vector(384)`, `tsv tsvector` (generated) | Indexes: `(user_id, version_id)` and GIN on `tsv`. No ANN index on purpose (see README §15). |
| `processing_jobs` | `version_id` (PK), `user_id`, `state`, `attempts`, `run_after`, `locked_at` | Ingestion queue: IDs only, no content. Not under RLS (the worker spans users); it never holds document data. |
| `pending_deletions` | `document_id`, `user_id` | Deletions marked but not yet purged; the sweeper finishes them. IDs only. |
| `conversations` | `user_id`, `title` | |
| `messages` | `conversation_id`, `user_id`, `role`, `content`, `payload jsonb` (claims, citations with quotes/snippets, conflicts), `cited_document_ids uuid[]`, `cited_version_ids uuid[]` | GIN indexes on the cited arrays let deletion and replacement find answers to redact or mark outdated. |

## Relationships and cascades

```
users ─┬─< sessions
       ├─< documents ─┬─< document_versions ─┬─< document_files
       │              │                      ├─< chunks
       │              │                      └─< processing_jobs
       │              └─< chunks
       ├─< conversations ─< messages
       └─ (user_id on every content table, all ON DELETE CASCADE)
documents.active_version_id → document_versions.id (ON DELETE SET NULL)
```

Deleting a `users` row removes everything that belongs to the user. Deleting a `documents` row removes its versions, files, chunks and jobs.

## Row-Level Security

On `documents`, `document_versions`, `document_files`, `chunks`, `conversations`, `messages`:

```sql
ALTER TABLE … ENABLE ROW LEVEL SECURITY;
ALTER TABLE … FORCE ROW LEVEL SECURITY;           -- applies to the table owner too
CREATE POLICY …_owner ON … USING (user_id = app_current_user_id())
                         WITH CHECK (user_id = app_current_user_id());
-- app_current_user_id() = NULLIF(current_setting('app.user_id', true), '')::uuid
```

`withUserTx(userId, fn)` runs `set_config('app.user_id', userId, true)` (transaction-local) before `fn`. Without a user context, these tables return no rows. **RLS is bypassed by superusers and `BYPASSRLS` roles**, so the app must connect as a dedicated role (`virallens_app` in the setup instructions). The API checks this at startup and logs a warning otherwise.
