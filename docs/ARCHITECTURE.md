# Architecture

## Components

| Component | Location | Responsibility |
|---|---|---|
| Web app | `frontend/src` | Screens: signup, login, documents dashboard (upload, status, replace, delete, view PDF), chat (conversations, answers, citations, source viewer), account. Talks only to `/api/*` on its own origin. |
| API | `backend/src/app.ts`, `routes/` | HTTP, auth middleware, CSRF check, validation, central error handling. |
| Auth | `backend/src/auth/` | Password hashing, server-side sessions, `requireAuth`, CSRF. |
| Documents | `backend/src/documents/` | Upload validation, create/replace/list, file download, deletion and the deletion sweeper. |
| Ingestion | `backend/src/ingestion/` | `pdf.ts` (pdf.js), `ocr.ts` (tesseract.js), `layout.ts` (lines, paragraphs, headings, tables), `extract.ts` (per-page orchestration), `chunker.ts`, `worker.ts` (queue + atomic version switch). |
| RAG | `backend/src/rag/` | `embeddings.ts` (local model), `retrieval.ts` (hybrid SQL search), `prompt.ts`, `llm.ts` (OpenAI-compatible client), `validate.ts` (deterministic answer checks), `answer.ts` (pipeline). |
| Chat | `backend/src/chat/` | Conversations, storing answers with race-safe re-check, redaction on delete/replace. |
| Database | PostgreSQL 16 + pgvector | All state, including original PDFs. RLS on all user-content tables. |

## Request flows

### Upload

```
POST /api/documents (multipart)
  rejectOversizedUpload (Content-Length) → multer (memory, size cap) → validateUpload
    (PDF signature, pdf.js opens it, not encrypted, ≤ MAX_PAGES)
  withUserTx: quota check → INSERT documents, document_versions(v1, 'uploaded'),
              document_files(bytes), processing_jobs
  ← 201 document (status 'uploaded')
```

### Processing (worker loop, every 2 s when idle)

```
claimNextJob  (UPDATE … FOR UPDATE SKIP LOCKED; stale 'running' jobs are reclaimed)
startVersion  (withUserTx: version → 'processing'; skip if document is being deleted)
extractPdf → chunkDocument → embed        (outside any transaction, with a timeout)
finishVersion (withUserTx, ONE transaction):
    lock document row; abort if deleted
    version → 'indexed'; INSERT all chunks
    documents.active_version_id = new version, status 'ready'
    previous version → 'superseded'; DELETE its chunks + file; mark answers outdated
    DELETE job
on error: PdfError → failVersion (keeps active version); other errors retry ×3 with backoff
```

### Question

```
POST /api/chat/ask {question, conversationId?}
  load conversation + last 2 exchanges (excluding redacted/outdated answers)
  answerQuestion (withUserTx):
     no ready documents → abstain
     retrieve: embed question (+ previous question only for follow-ups)
               SQL: active versions of this user only → vector + full-text → RRF → relevance gate
     nothing relevant → abstain (model not called)
     buildMessages (system rules; nonce-fenced untrusted sources) → LLM (JSON)
     parse (one retry on invalid JSON) → validateAnswer (quotes, numbers, sources)
  store (withUserTx): lock cited documents FOR SHARE; if any cited version is no longer
     active → store a "please ask again" message instead; else store question + answer
  ← conversation + both messages
```

### Delete

```
DELETE /api/documents/:id
  tx1: UPDATE status 'deleting' (ownership-checked) + pending_deletions row   ← invisible from here on
  tx2: redact answers citing it → DELETE documents (cascades) → verify 0 rows remain → clear pending row
  ← 204 (only after tx2 commits)
  sweeper: retries tx2 for any pending_deletions (startup + every 10 min)
```

## Why these boundaries

- **The database is the security boundary**, not the frontend and not only the API code: RLS makes a forgotten `WHERE user_id` fail closed.
- **The model is untrusted too.** It receives only the asking user's passages, has no tools, and its output is validated before anything reaches the user or the database.
- **A single store** (Postgres) for files, vectors and metadata keeps versioning and deletion transactional, which is the core of three of the six user requirements.
