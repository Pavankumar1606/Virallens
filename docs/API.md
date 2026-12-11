# API

Base path `/api`. JSON unless noted. Authentication is the `vl_session` cookie (httpOnly) set by signup/login.

**Every non-GET request must send `X-Requested-With: virallens`** (CSRF protection); requests with a foreign `Origin` are rejected with 403.

Errors always look like:

```json
{ "error": { "code": "not_found", "message": "Document not found", "details": [] } }
```

Common codes: `bad_request` 400, `unauthorized` / `invalid_credentials` 401, `csrf` / `invalid_password` 403, `not_found` 404 (also used for other users' resources), `conflict` 409, `payload_too_large` 413, `unsupported_media_type` 415, `rate_limited` 429/503, `llm_error` 502, `service_unavailable` 503, `internal_error` 500.

## Auth

| Method & path | Body | Response |
|---|---|---|
| `POST /auth/signup` | `{ email, password }` (password 10–128 chars) | 201 `{ user: { id, email } }` + cookie · 409 if email taken |
| `POST /auth/login` | `{ email, password }` | 200 `{ user }` + cookie · 401 (same message for unknown email and wrong password) |
| `POST /auth/logout` | — | 204, session revoked |
| `GET /auth/me` | — | `{ user }` or 401 |

Auth endpoints are rate-limited (30 per 15 min per IP).

## Documents

| Method & path | Body | Response |
|---|---|---|
| `GET /documents` | — | `{ documents: DocumentSummary[] }` |
| `POST /documents` | multipart, field `file` (PDF ≤ 25 MB) | 201 `{ document }` · 400 malformed/encrypted/too many pages · 413 too large · 415 not a PDF · 409 document quota |
| `GET /documents/:id` | — | `{ document }` · 404 |
| `POST /documents/:id/versions` | multipart `file` | 201 `{ document }` (status `replacing`) · 409 if a version is already processing |
| `DELETE /documents/:id` | — | 204 after everything is purged · 404 |
| `GET /documents/:id/file` | — | `application/pdf` of the **active** version, `Cache-Control: private, no-store` |

`DocumentSummary`:

```ts
{
  id, title,
  status: 'uploaded' | 'processing' | 'indexed' | 'failed' | 'replacing' | 'deleting',
  activeVersion: Version | null,       // the one answers come from
  pendingVersion: Version | null,      // a newer version still processing
  lastFailedVersion: Version | null,   // failed version newer than the active one
  createdAt, updatedAt
}
Version = { id, versionNumber, filename, sizeBytes, pageCount, status, error, notes, createdAt, processedAt }
notes = { pageCount, ocrPages[], lowConfidenceOcrPages[], ocrSkippedPages[], emptyPages[], tableCount, chunkCount }
```

## Chat

| Method & path | Body | Response |
|---|---|---|
| `POST /chat/ask` | `{ question (2–2000 chars), conversationId? }` | `{ conversation, messages: [userMessage, assistantMessage] }` · rate-limited 15/min/user |
| `GET /chat/conversations` | — | `{ conversations }` (newest first) |
| `GET /chat/conversations/:id` | — | `{ conversation, messages }` · 404 |
| `DELETE /chat/conversations/:id` | — | 204 · 404 |

Assistant `payload` is one of:

```ts
// An answer that passed validation
{ kind: 'answer',
  claims: { text, basis: 'direct' | 'interpretation', citationIds: number[] }[],
  conflicts: { description, citationIds: number[] }[],
  citations: { id, chunkId, documentId, versionId, versionNumber, documentTitle,
               pageStart, pageEnd, kind: 'text'|'table', quote, snippet,
               instructionLike: boolean, status: 'current' | 'outdated' }[],
  missingInformation: string | null,
  removedClaims: number,          // claims dropped by validation
  outdated?: boolean }            // a cited version was replaced later

// No answer
{ kind: 'abstained', reason: 'no_documents' | 'no_relevant_passages' | 'model_insufficient_evidence' | 'validation_failed',
  missingInformation, searchedDocuments }

// The cited document was deleted
{ kind: 'redacted', reason: 'document_deleted' }
```

## Account

| Method & path | Body | Response |
|---|---|---|
| `GET /account` | — | `{ account: { email, createdAt, documents, storageBytes, conversations } }` |
| `POST /account/password` | `{ currentPassword, newPassword }` | 204; other sessions are revoked · 403 wrong password |
| `DELETE /account` | `{ password }` | 204; user and all data deleted, cookie cleared · 403 wrong password |

## Health

`GET /health` → `{ ok: true }` (no auth).
