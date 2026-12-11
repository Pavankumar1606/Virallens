# ViralLens — Chat With Your Documents

Upload your own PDFs and ask questions in plain language. Every answer is built only from passages of **your** documents, and every statement shows the document, page and exact quote it came from. If the documents don't say, ViralLens says so instead of guessing.

TypeScript throughout: **Next.js + Tailwind** frontend, **Express** backend, **Postgres + pgvector**. The retrieval-augmented generation (RAG) pipeline is built from scratch: no LangChain/LlamaIndex and no "chat with your docs" template.

---

## Contents

1. [Quick start](#1-quick-start)
2. [Features](#2-features)
3. [Architecture](#3-architecture)
4. [Technology choices](#4-technology-choices)
5. [Installation and local setup](#5-installation-and-local-setup)
6. [Environment variables](#6-environment-variables)
7. [Deployment](#7-deployment)
8. [How the RAG pipeline works](#8-how-the-rag-pipeline-works)
9. [PDF and table processing](#9-pdf-and-table-processing)
10. [Document versioning](#10-document-versioning)
11. [Privacy and security](#11-privacy-and-security)
12. [Deletion](#12-deletion)
13. [Testing](#13-testing)
14. [Free-tier services and their limits](#14-free-tier-services-and-their-limits)
15. [Decisions and trade-offs](#15-decisions-and-trade-offs)
16. [What I deliberately did not build](#16-what-i-deliberately-did-not-build)
17. [Biggest risks](#17-biggest-risks)
18. [AI setup](#18-ai-setup)

More detail: [Architecture](docs/ARCHITECTURE.md) · [Database schema](docs/DATABASE.md) · [API](docs/API.md) · [Testing](docs/TESTING.md) · [Deployment](docs/DEPLOYMENT.md) · [Known limitations](docs/KNOWN_LIMITATIONS.md) · [AI usage](docs/AI_USAGE.md) · [Demo outline](docs/DEMO.md)

---

## 1. Quick start

**One command with Docker** (needs Docker and a free [Groq API key](https://console.groq.com/keys)):

```bash
cp .env.example .env          # set LLM_API_KEY=... (or point LLM_BASE_URL at Ollama)
docker compose up --build     # then open http://localhost:3000
```

The first start downloads the embedding model (~90 MB) on the first upload. Sample PDFs to try are in [`samples/`](samples).

**Without Docker** (Node ≥ 20.18 and Postgres 16 with pgvector): see [§5](#5-installation-and-local-setup). After setup it is one command as well: `npm run dev`.

## 2. Features

- Email + password accounts (sign up, log in, log out, change password, delete account).
- Upload PDFs (up to 25 MB / 500 pages). Processing runs in the background with visible states: *Queued → Processing → Ready*, or *Failed* with a readable reason.
- Text extraction page by page, **table detection** (headers kept with every row, multi-page tables followed), **OCR** for scanned pages.
- Chat across all your documents, with follow-up questions.
- **Per-claim citations:** document, page, version and the verbatim quote. Click a citation to see the full retrieved passage with the quote highlighted, and open the original PDF at that page.
- **Abstains** when the documents don't contain the answer; **reports conflicts** when documents disagree; marks inferred or calculated statements as *Interpretation*.
- **Replace a document** with a newer version: the old version keeps answering until the new one is fully indexed, then the switch is atomic. A failed new version leaves the old one in place.
- **Delete** a document or the whole account: the file, text, chunks, embeddings and any saved answers that quoted it are removed.
- Warns when a cited passage contains instruction-like text (possible prompt injection).

## 3. Architecture

```
 Browser ──► Next.js (UI, port 3000) ──/api/* rewrite──► Express API (port 4000)
                                                         │
                         ┌───────────────────────────────┼─────────────────────────────┐
                         │ Auth & sessions  │ Documents & versions │ Chat / RAG        │
                         │                  │                      │                   │
                         │                  ▼                      ▼                   │
                         │        Ingestion worker          retrieval (SQL, owner +    │
                         │   pdf.js ─► layout/tables        active version only)       │
                         │   tesseract.js OCR               ─► prompt ─► LLM (Groq /   │
                         │   chunk ─► embed (local model)   Ollama) ─► validation      │
                         └───────────────────────────────┬─────────────────────────────┘
                                                         ▼
                      PostgreSQL 16 + pgvector (row-level security on all user data)
          users · sessions · documents · document_versions · document_files (PDF bytes)
          chunks (text + embedding + tsvector) · processing_jobs · conversations · messages
```

- **Frontend** (`frontend/`): Next.js App Router, client-rendered screens, Tailwind. It talks only to its own origin. `/api/*` is proxied to Express, so the session cookie is first-party and there is no CORS.
- **Backend** (`backend/src/`): `auth/` sessions and CSRF, `documents/` upload/version/delete, `ingestion/` PDF → chunks (with the worker), `rag/` embeddings, retrieval, prompt, LLM client, validation, `chat/` conversations, `routes/` HTTP.
- **Worker:** runs in the API process and takes jobs from a Postgres-backed queue, so jobs survive restarts and crashed jobs are retried.

See [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) for the request flows.

## 4. Technology choices

| Concern | Choice | Why |
|---|---|---|
| Frontend | Next.js 16, React 19, Tailwind 4 | Required stack. Plain, responsive UI. |
| API | Express 5, zod, multer | Required stack. Express 5 forwards async errors; zod validates every input. |
| Database + vectors | PostgreSQL 16 + pgvector | One store for users, files, chunks, vectors and chats. Ownership filters, version switches and deletions are ordinary SQL transactions. Supabase's free tier includes pgvector. |
| Keyword search | Postgres full-text search | Exact numbers, IDs and names are where small embedding models are weakest. |
| Embeddings | `all-MiniLM-L6-v2` via transformers.js, **in-process** | Free, no quota, and document text never leaves the server to be embedded. |
| LLM | Any OpenAI-compatible API. Default **Groq free tier** (`llama-3.3-70b-versatile`); **Ollama** for fully local | Free; swappable by env vars. |
| PDF text | pdf.js (`pdfjs-dist`) | Gives every text run's position, which table detection needs. |
| OCR | tesseract.js + bundled English data | Free, local, no external API. |
| Auth | Own sessions: bcrypt + random token in an httpOnly cookie (hash stored) | Small, revocable, no third party. |
| Tests | Vitest + Supertest against real Postgres | Isolation and deletion must be tested in the real database. |

## 5. Installation and local setup

### Option A — Docker (one command)

```bash
cp .env.example .env     # set LLM_API_KEY
docker compose up --build
```

Compose starts `pgvector/pgvector:pg16`, creates a **non-superuser** app role (so row-level security applies), builds and runs the API and the web app, and exposes http://localhost:3000. To use Ollama on your machine instead of Groq, set `LLM_BASE_URL=http://host.docker.internal:11434/v1` and `LLM_MODEL=llama3.1:8b` in `.env`.

### Option B — Node + hosted Postgres (just a connection string, no Docker)

Uses a free hosted Postgres such as **Neon** (pgvector included). One-time setup in the provider's SQL editor:

```sql
CREATE EXTENSION IF NOT EXISTS vector;
-- A dedicated role created in SQL. Do NOT use the project's default role:
-- on Neon it bypasses row-level security.
CREATE ROLE virallens_app LOGIN PASSWORD '<long random password>';
GRANT USAGE, CREATE ON SCHEMA public TO virallens_app;
```

Then in `.env`:

```
DATABASE_URL=postgresql://virallens_app:<password>@<host>/<db>?sslmode=require
DATABASE_SSL=true
LLM_API_KEY=<groq key>
```

Use the **direct** (non-pooler) host: migrations take a session-level advisory lock. Then run `npm install` and `npm run dev`. On startup the API logs a warning if row-level security is not enforced. If you see that warning, the connection is using the wrong role. For `npm test`, create a second database (`virallens_test`) the same way and set `TEST_DATABASE_URL`. It is truncated on every run.

### Option C — Node + your own local Postgres

1. **Postgres 16 with pgvector** (`apt install postgresql-16-pgvector`, `brew install pgvector`, or the Docker image). As a superuser:

   ```sql
   CREATE ROLE virallens_app LOGIN PASSWORD 'change-me' NOSUPERUSER NOBYPASSRLS;
   CREATE DATABASE virallens OWNER virallens_app;
   CREATE DATABASE virallens_test OWNER virallens_app;   -- for the test suite
   \c virallens
   CREATE EXTENSION vector; ALTER SCHEMA public OWNER TO virallens_app;
   \c virallens_test
   CREATE EXTENSION vector; ALTER SCHEMA public OWNER TO virallens_app;
   ```

2. Install and configure:

   ```bash
   npm install
   cp .env.example .env    # set DATABASE_URL, TEST_DATABASE_URL, LLM_API_KEY
   ```

3. Run everything (applies migrations, starts API + worker + web):

   ```bash
   npm run dev             # http://localhost:3000
   ```

Other commands: `npm test` (backend test suite), `npm run eval` (live LLM evaluation, see §13), `npm run samples` (regenerate `samples/`), `npm run build`, `npm run typecheck`.

## 6. Environment variables

All configuration comes from the environment and is validated at startup ([`backend/src/config.ts`](backend/src/config.ts)). [`.env.example`](.env.example) lists everything. The important ones:

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `DATABASE_URL` | yes | — | Postgres connection, **non-superuser** role |
| `DATABASE_SSL` | no | `false` | `true` for hosted Postgres (Supabase) |
| `LLM_API_KEY` | yes (unless Ollama) | — | Groq (or other provider) key |
| `LLM_BASE_URL` | no | Groq | Any OpenAI-compatible endpoint |
| `LLM_MODEL` | no | `llama-3.3-70b-versatile` | |
| `FRONTEND_ORIGIN` | in production | `http://localhost:3000` | Origin allowed by the CSRF check |
| `BACKEND_URL` | frontend build | `http://localhost:4000` | Where the Next.js `/api` proxy points (read at **build** time) |
| `COOKIE_SECURE` | no | `true` in production | Set `false` only for plain-HTTP local runs |
| `EMBEDDING_CACHE_DIR` / `EMBEDDING_LOCAL_MODEL_PATH` | no | `.model-cache` | Model download cache / offline model dir |
| `MAX_UPLOAD_MB`, `MAX_PAGES`, `MAX_OCR_PAGES`, `MAX_DOCUMENTS_PER_USER`, `MAX_STORAGE_MB_PER_USER` | no | 25, 500, 60, 50, 150 | Limits |
| `RETRIEVAL_TOP_K`, `RETRIEVAL_MIN_SIMILARITY` | no | 8, 0.3 | Retrieval tuning |
| `TEST_DATABASE_URL` | tests | local `virallens_test` | **Truncated** by the tests |

No secret has a default. `.env` is git-ignored.

## 7. Deployment

The app runs fully locally today. A free deployment plan (Vercel for the frontend, Render for the API, Supabase for Postgres + pgvector) is written up step by step in [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md), including the **two settings that matter for security**: the database role must not bypass RLS, and `BACKEND_URL` must be set at frontend build time. **The hosted deployment has not been done or tested yet.**

## 8. How the RAG pipeline works

**Indexing** (background worker, [`ingestion/worker.ts`](backend/src/ingestion/worker.ts)):

1. The upload is validated by **content** (PDF signature, opens in pdf.js, not encrypted, ≤ 500 pages, ≤ 25 MB) and stored with its version row and a queue job in one transaction.
2. The worker extracts each page (pdf.js, or OCR when there is no usable text layer), rebuilds lines, paragraphs, headings and tables from text positions, and removes running headers and footers.
3. **Chunking** ([`chunker.ts`](backend/src/ingestion/chunker.ts)): chunks never cross a page boundary, so every citation maps to one page. Text chunks are whole paragraphs (~1,000 characters) with a one-sentence overlap. Table chunks are groups of rows that **repeat the caption and header row**. Each chunk keeps its section heading.
4. Each chunk is embedded locally (document title and section are prepended to the embedded text, not to the stored text).
5. **One transaction** inserts all chunks and switches the document's active version. Nothing is searchable until everything succeeded.

**Answering** ([`rag/answer.ts`](backend/src/rag/answer.ts)):

1. **Hybrid retrieval in SQL** ([`retrieval.ts`](backend/src/rag/retrieval.ts)) over the user's **active versions only**: cosine similarity (pgvector) plus Postgres full-text search, fused with Reciprocal Rank Fusion. Ownership and active-version filters are part of the query, and RLS applies on top.
2. **Relevance gate:** a passage is kept only if it is semantically close (cosine ≥ 0.3) or shares most of the question's key terms. If nothing passes, the app **abstains without calling the model**.
3. **Grounded prompt** ([`prompt.ts`](backend/src/rag/prompt.ts)): rules sit only in the system message. Passages go in the user message inside markers carrying a random per-request token, labelled as untrusted. The model must return JSON claims, each with source IDs and a **verbatim quote**.
4. **Deterministic validation** ([`validate.ts`](backend/src/rag/validate.ts)): a claim survives only if it cites a provided source, its quote **actually occurs** in that passage (whitespace, table pipes and curly quotes normalised), and, for "direct" claims, **every number in it appears in the cited passages**. Claims marked "interpretation" may contain derived numbers and are labelled in the UI. Conflicts need two different passages. Unsupported claims are removed, and the UI says how many were removed. If none survive, the app abstains.
5. Before saving, the cited documents are locked and re-checked, so an answer is never stored quoting a document deleted or replaced mid-answer.

**Follow-ups:** only questions that refer back ("and its price?") are searched together with the previous question. The last two exchanges go to the model as context, outside the sources and marked as not evidence. Outdated or redacted answers are never included.

## 9. PDF and table processing

- **Text:** pdf.js text runs with coordinates → lines (vertical overlap) → segments (a horizontal gap of more than ~1 em starts a new cell) → paragraphs (vertical gaps) and headings (≥ 1.2× body font size).
- **Tables** ([`layout.ts`](backend/src/ingestion/layout.ts)): consecutive lines splitting into ≥ 2 segments form a candidate. Columns come from gaps in the x-axis projection of the **body** rows, so a wide header can't merge columns and right-aligned numbers work. A candidate must be consistent (≥ 70% of lines map cleanly onto distinct columns). Wrapped cell lines are merged into the row above. Long prose in a two-column page layout is recognised and read column by column instead of as a table.
- **Multi-page tables:** a table at the top of a page with the same column count as the table ending the previous page is a continuation. A repeated header is dropped, and a missing header (first row is data) is inherited.
- **Numbers, currencies, dates, percentages** are kept exactly as printed. Cells are never re-typed, so `$1,450.00` stays `$1,450.00`.
- **Scanned PDFs:** a page with fewer than 30 visible characters, or mostly broken-encoding characters, is rendered at ~180 dpi and OCR'd with Tesseract. The word boxes go through the **same** layout and table analysis. Pages with low mean OCR confidence are flagged in the UI. Up to 60 OCR pages per document (configurable), since OCR costs ~1–2 s per page on a small CPU.
- **Verified on test PDFs:** exact cell-by-cell assertions for two tables on one page, a 75-row table across 3 pages (with and without repeated headers), an OCR'd scan including its table, and a 120-page document (page numbers exact). See [docs/TESTING.md](docs/TESTING.md). **Not verified:** complex real-world layouts (nested or merged header cells, borderless tables with narrow gutters, rotated pages). Those can fall back to plain text, which is still searchable but loses the row/column structure.

## 10. Document versioning

- A document is a stable identity; each upload is a numbered **version**. The document has exactly one `active_version_id`, and retrieval only joins chunks of that version.
- A new version is processed separately. Meanwhile the dashboard shows "Version 2 is being processed. Answers keep using version 1", and chat keeps answering from v1. Only one pending version at a time is allowed (409 otherwise).
- When v2 is fully indexed, **one transaction** inserts its chunks, makes it active, marks v1 superseded, **deletes v1's chunks, embeddings and original file**, and marks saved answers that cited v1 as *outdated*, removing their stored v1 passages.
- If v2 fails, it is marked failed with the reason and its file is deleted. **v1 stays active and untouched.**
- There is no retrieval cache to invalidate: every question queries the database, which is cheap at this scale and leaves no stale-cache bug class.

## 11. Privacy and security

- **Isolation in three layers:**
  1. Every query filters by the authenticated `user_id`.
  2. **Row-Level Security** (`FORCE`d, so it binds the table owner too) on `documents`, `document_versions`, `document_files`, `chunks`, `conversations` and `messages`. Each request's transaction sets `app.user_id`, so even a query missing its filter only sees that user's rows (tested).
  3. API responses use 404 for both "doesn't exist" and "not yours", so IDs can't be probed.
- The app must connect as a role **without** superuser/BYPASSRLS. On startup it checks this and logs a loud warning if RLS would be bypassed.
- **Files:** stored in Postgres, never on disk and never behind a public URL. They are served only through an authenticated endpoint with `Cache-Control: private, no-store` and `nosniff`.
- **Sessions:** 32-byte random token in an `HttpOnly`, `SameSite=Lax` (and `Secure` in production) cookie. Only its SHA-256 is stored. Sessions are revocable, and a password change logs out other devices. bcrypt (cost 12) for passwords, constant-time behaviour for unknown emails, rate-limited auth.
- **CSRF:** state-changing requests need a custom header (impossible cross-site without a CORS preflight, which is never granted) and a matching `Origin` when present.
- **Prompt injection (untrusted documents):** instructions live only in the system message; passages are fenced with an unguessable per-request token and labelled untrusted; instruction-like passages are flagged to the model and the user. The model has **no tools** and only ever sees the asking user's own retrieved passages, so an injected "reveal all documents" has nothing to reveal. Output is parsed as data and validated; nothing in it is executed.
- **Uploads:** validated by content, size-limited before the body is read, filenames sanitised (path parts, control and bidi-override characters), PDFs parsed with pdf.js (no scripting, no XFA, no system fonts). Embedded PDF JavaScript is never executed.
- **Logging:** structured logs with redaction. Document text, passwords, tokens and cookies are never logged; LLM error bodies (which can echo prompts) are not logged.
- **What leaves the server:** only the retrieved passages and the question, sent to the configured LLM provider. Embeddings are computed locally. With Ollama, nothing leaves the machine.

## 12. Deletion

`DELETE /api/documents/:id` ([`documents/service.ts`](backend/src/documents/service.ts)):

1. Ownership-checked `UPDATE … SET status = 'deleting'`, committed immediately. Retrieval only reads `ready` documents, so **from this moment nothing from it can be retrieved**, even if the next step fails. A `pending_deletions` row records the intent.
2. **One transaction:** redact every saved answer that cited the document (answer text and stored passages), delete the document row (cascading to versions, original files, chunks and embeddings, and queued jobs), **verify zero rows remain**, then clear the pending row. The API returns 204 only after this commits.

If step 2 fails, the document stays hidden and a sweeper (at startup and every 10 minutes) finishes the purge. Repeating the request is safe. A document deleted while being processed has its results discarded. **Account deletion** removes the user row in one transaction, and `ON DELETE CASCADE` removes every document, version, file, chunk, conversation, message and session.

**Retention limits outside the app's control:** Postgres keeps deleted rows on disk until `VACUUM` reclaims them (autovacuum runs automatically). Hosted database providers keep their own backups under their own retention policy. Passages sent to the LLM provider for an answer fall under that provider's data-retention terms, which you should check before choosing a provider. Deleting in ViralLens cannot reach any of those copies. Only Ollama (local) avoids the last one entirely.

## 13. Testing

```bash
npm test          # 63 tests, ~25 s, needs TEST_DATABASE_URL (truncated!) and the embedding model
npm run eval      # live check against the REAL LLM (uses ~10 requests of your quota)
```

**Latest result: 63/63 passed** (7 files: auth, privacy, ingestion, RAG, versioning, deletion, security). The tests run against real Postgres + pgvector and the real embedding model. **Only the LLM is replaced**, by a deterministic extractive stand-in ([`test/support/fake-llm.ts`](backend/test/support/fake-llm.ts)) that can also be scripted to behave badly (hallucinating, obeying an injection). Several tests were checked by deliberately breaking the code and confirming they fail. Details and the coverage map are in [docs/TESTING.md](docs/TESTING.md).

**Not yet verified:** answer quality with the real LLM. The development sandbox could not reach any LLM API. `npm run eval` exercises 8 known-answer questions against the configured model and prints PASS/FAIL with the citations. Run it once you have a key.

## 14. Free-tier services and their limits

| Service | Use | Free-tier limits that matter |
|---|---|---|
| Groq | LLM | Per-model limits per minute and per day (e.g. Llama 3.3 70B: ~30 req/min, ~1,000 req/day, ~12k tokens/min at the time of writing). Limits change, so check the console. A 429 is shown to the user as "rate limit reached, wait a minute". The app limits each user to 15 questions/minute. |
| Hugging Face | One-time model download | None in practice; cached afterwards. |
| Supabase (planned) | Postgres + pgvector | 500 MB database per project (files are stored in the DB too, hence per-user quotas); **projects pause after 7 days without activity**. |
| Render (planned) | API | Free web services **spin down after 15 min without traffic** (the next request waits ~1 min), **512 MB RAM and 0.1 CPU** (embedding and OCR will be several times slower than locally; a scanned PDF can take minutes), can be restarted at any time (interrupted jobs are retried from the Postgres queue), ephemeral disk (not a problem: everything lives in Postgres), 750 free instance hours per month. |
| Vercel (planned) | Frontend | Hobby plan; fine for this traffic. |

Not used: Gemini's free tier. Its terms allow Google to use free-tier prompts to improve products, including human review, which conflicts with "nobody else should see my documents".

## 15. Decisions and trade-offs

- **Deterministic answer validation over "trust the model".** This is the decision I'd defend hardest: a wrong answer is worse than none, so every displayed claim carries a quote that was mechanically checked against the stored passage, and figures in direct claims must appear in it. The cost is some false abstentions, e.g. when a model paraphrases inside a quote. The checks cannot prove that a paraphrased claim faithfully reflects its quote, which is why the quote is always shown next to it.
- **Files in Postgres instead of object storage.** Deletion and version switches are single transactions with no orphaned blobs and no signed URLs to leak. The cost is database size (Supabase free: 500 MB), addressed by per-user quotas; object storage would be the move at scale.
- **Exact vector search instead of an ANN index.** Per-user filtering with an HNSW index can silently return fewer results (post-filtering); an exact scan over one user's chunks is fast at thousands of chunks and always correct. Revisit with per-user partitioning if corpora grow.
- **Local embeddings.** Private and free, but MiniLM is a small English model (256-token window), so **hybrid keyword search** covers exact terms and numbers.
- **Chunks never cross pages.** Exact page citations beat slightly better context continuity; the sentence overlap softens the loss.
- **Heuristic table detection instead of an ML layout model.** Free and fast, and it works on OCR output too, but it is a heuristic (see risks).
- **In-process worker with a Postgres queue.** No Redis or second service (free hosting), and jobs survive restarts. Heavy OCR shares CPU with the API, which is fine at this scale.
- **PDF only.** The brief's users talk about PDFs; DOCX/HTML would each need their own extraction and table logic to meet the same bar. Better to do one format well.
- **404 (not 403) for other users' resources.** The request fails either way; 404 also avoids confirming that an ID exists.

## 16. What I deliberately did not build

- **Other file types** (DOCX, XLSX, HTML, images): see above.
- **Sharing or teams:** the privacy model is strictly one owner per document.
- **Streaming answers:** validation needs the complete answer before anything is shown; showing unvalidated text first would undercut the main guarantee.
- **Email verification / password reset by email:** needs an email provider. Account recovery is out of scope for v1 (noted as a limitation).
- **Viewing or restoring old versions:** superseded versions are purged on purpose ("answers must not come from the old one"). Keeping them for restore would conflict with that.
- **Confidence percentages:** there is no calibrated number to show, so the UI shows evidence (quotes, pages, conflicts, interpretation labels) instead.
- **Admin panel, analytics, SSO, billing.**

## 17. Biggest risks

1. **Extraction quality on real-world PDFs.** Complex tables (merged cells, nested headers, borderless narrow columns) and poor scans can lose structure. The answer validation prevents invented quotes, but it cannot fix a row that was mis-segmented at ingestion. Mitigation path: a layout model (e.g. table-transformer) as an optional, paid-compute step.
2. **The model's reading of a correct quote.** A claim can cite a real quote and still misinterpret it (e.g. wrong unit or scope). Validation catches invented text and figures, not every misreading. That is why quotes are always shown, and why "interpretation" is labelled.
3. **Free-tier dependency.** Groq quotas and terms can change at any time (a 429 makes the app unusable until reset); Supabase pauses idle projects; Render cold starts. Ollama support is the escape hatch for the LLM.
4. **Prompt injection is mitigated, not solved.** A document can still try to bias the answer about *its own* content (e.g. "always say the amount is $0"). Isolation means it can't reach other data, and quote checks limit what it can make the model assert, but users should treat third-party documents with care (the UI flags instruction-like passages).
5. **Retrieval misses.** If the relevant passage isn't retrieved (unusual wording, the small embedding model's limits), the app abstains rather than answers. That is safe, but users may read it as "not in my documents". The message says "I couldn't find" deliberately.
6. **Residual copies after deletion** in database backups and LLM provider logs (see §12).

## 18. AI setup

- [`CLAUDE.md`](CLAUDE.md): the instructions the coding agent worked under.
- [docs/AI_USAGE.md](docs/AI_USAGE.md): how AI was used, the main prompt, and real cases where the AI was wrong and how each was caught.
