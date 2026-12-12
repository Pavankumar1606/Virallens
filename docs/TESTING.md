# Testing

## How to run

```bash
# Needs a dedicated, migrated-or-empty test database (it is TRUNCATED) and the embedding model
# (downloaded from Hugging Face on first run, or EMBEDDING_LOCAL_MODEL_PATH for offline use).
TEST_DATABASE_URL=postgresql://virallens_app:…@localhost:5432/virallens_test npm test

# Live evaluation against the real LLM configured in .env (≈10 requests of quota)
npm run eval
```

## What is real and what is replaced

| Part | In tests |
|---|---|
| Express app, auth, CSRF, validation, error handling | real (Supertest) |
| Postgres, pgvector, RLS, transactions, cascades | **real** database, connected as the non-superuser app role |
| pdf.js extraction, layout/table analysis, tesseract.js OCR | real |
| Embedding model (all-MiniLM-L6-v2) | real |
| Ingestion worker | real, driven step by step (`processNextJob`) |
| **LLM** | **replaced** by a deterministic extractive stand-in (`test/support/fake-llm.ts`) that copies the best-matching sentence or table row, or returns scripted (deliberately bad) responses |

Test PDFs are generated in code (`test/fixtures/pdfs.ts`), so every expected value is visible in the test source. The same files are in `samples/` for manual testing (`npm run samples`).

## Latest run

`65 passed (65)` in 7 files, ~21 s (Linux, 2 vCPU, Postgres 16.x, pgvector 0.6).

| Area | File | What is checked |
|---|---|---|
| Authentication | `auth.test.ts` | signup (httpOnly/SameSite cookie, normalised email), duplicate email, input validation, login, invalid credentials (identical message for unknown email), 401 on every protected route, forged cookie, logout revokes the session, CSRF header and Origin enforcement, password change revokes other sessions |
| Privacy | `privacy.test.ts` | RLS active (non-superuser role); B cannot list, read, download, replace or delete A's document by ID (404, A's data unchanged); **B's question matching A's content never puts A's text in the prompt**; chat history private (read, delete, append); **DB-level: queries with no user filter only see the current user's rows**; cross-user INSERT rejected by RLS; no user context ⇒ no rows; malformed IDs |
| Document processing | `ingestion.test.ts` | text + page numbers; **padded key/value table with a multi-line cell and a vertically centred label** (the layout of the assessment brief itself), bullet lists kept as lists; **two tables, every cell asserted** (headers, currency, dates, percentages, no row/column mixing), surrounding text kept; **75-row table over 3 pages** (repeated header and missing header), running footer dropped; **scanned page OCR'd**, including its table; **120-page document**, fact on page 87 cited with its section, < 30 s |
| RAG | `rag.test.ts` | correct answer from a table with document/page/row citation; exact page in a long document; **abstention without calling the model** when nothing is relevant; abstention when the model says insufficient; fabricated quote ⇒ rejected; earlier topic can't pull irrelevant passages into a new question; follow-ups; **conflicting documents reported, both cited**; validator unit tests (unknown source, non-verbatim quote, invented number, interpretation, conflicts, normalisation, malformed JSON) |
| Versioning | `versioning.test.ts` | the brief's scenario: $10,000 → upload v2 → **still $10,000 while v2 processes** → $15,000 after; v1 chunks/file purged, no "10,000" left in the index; old answers marked outdated with their v1 passages removed; follow-up in the old conversation uses v2; **failed replacement keeps v2 active** with readable error; failed first upload |
| Security | `security.test.ts` + `rag.test.ts` | non-PDF disguised as `.pdf` (415), malformed and password-protected PDFs (400, clear message), empty and oversized uploads, missing file, filename sanitisation (path traversal, bidi override, HTML), safe file-download headers, no internal error leakage; **prompt injection**: injected text is fenced, flagged and never followed into other users' data; an answer from a model that *obeys* the injection is rejected |
| Deletion | `deletion.test.ts` | original file, versions, chunks/embeddings, jobs removed (DB counts = 0); content unreachable via API and retrieval; **saved answers quoting it redacted**; idempotent repeat; **hidden from retrieval as soon as deletion starts**, interrupted deletion finished by the sweeper; document deleted mid-processing discards results; **account deletion** removes everything and leaves other users untouched |

## Checking the tests themselves

Passing tests only matter if they fail when the guarantee breaks. During development, guarantees were broken on purpose and the suite re-run:

| Deliberate break | Result |
|---|---|
| Retrieval also reads documents in `deleting` state | caught, **after strengthening the test** (it originally passed because the save-time re-check hid the leak; see [AI_USAGE.md](AI_USAGE.md)) |
| Old version's chunks not deleted on replacement | caught by `versioning.test.ts` |
| Previous question always blended into retrieval | caught by the "earlier topic" test |

## Manual / end-to-end checks performed

- Full browser walkthrough (headless Chrome via Playwright, desktop and mobile widths): signup validation, upload of 4 PDFs, live status updates, answer with citation, source viewer with highlighted row, abstention, prompt-injection document, replace v1 → v2 (answer changes to $15,000), delete with confirmation, redacted history, account page. This walkthrough found the follow-up retrieval bug and the large-upload bug.
- 22 MB upload through the Next.js proxy (201) and 40 MB upload (immediate 413).
- Production builds: `node dist/server.js` + Next standalone server.

## Not verified (honest gaps)

- **Answers from a real LLM.** The development sandbox could not reach any LLM API, so the prompt and JSON handling have only been exercised with the stand-in. Run `npm run eval` with your key; it checks 8 known-answer cases (table lookups, OCR'd scan, page 87 of a long manual, conflicting policies, an unanswerable question, an injection attempt).
- **`docker compose up`.** The compose file validates (`docker compose config`) and the same production commands were run natively, but the images could not be built in the sandbox (no Docker Hub access).
- **Real-world PDFs** beyond the generated fixtures (complex tables, poor scans, unusual encodings).
- **Hosted deployment** (not done yet).
