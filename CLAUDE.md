# CLAUDE.md — instructions for AI coding agents working on ViralLens

ViralLens is a "chat with your documents" RAG app: Next.js + Tailwind frontend (`frontend/`), Express API (`backend/`), Postgres + pgvector. TypeScript everywhere. Read `README.md` §8–12 before changing retrieval, versioning, privacy or deletion.

## Non-negotiable product rules

These come from the users in the brief. A change that weakens one of them is a bug, even if it makes a demo look better.

1. **Accuracy over answers.** Never show a statement that isn't backed by a retrieved passage. Keep `rag/validate.ts` deterministic: quotes must occur in the cited passage; numbers in direct claims must appear in the cited passages; otherwise drop the claim or abstain. Never add "fallback" answers from general knowledge.
2. **Privacy.** Every query touching user data runs inside `withUserTx(userId, …)` (sets `app.user_id` for RLS) **and** filters by `user_id` explicitly. Never filter ownership in application code after fetching. Never return 403 vs 404 differently for other users' resources (always 404). Never log document text, passwords, tokens or LLM error bodies.
3. **Versions.** Retrieval may only read chunks of `documents.active_version_id` for documents with `status = 'ready'`. Inserting a version's chunks and switching the active version must stay in **one** transaction (`ingestion/worker.ts → finishVersion`). A failed version must never touch the active one.
4. **Untrusted documents.** Document text goes only in the user message inside the nonce-tagged SOURCE markers (`rag/prompt.ts`). Never put document text in the system message, never give the model tools, never execute anything from model output.
5. **Deletion.** Mark `deleting` first (hides from retrieval), then purge in one transaction that also redacts answers citing the document, then verify. Return success only after commit. Any new table holding document-derived data needs `user_id`, RLS, `ON DELETE CASCADE`, and a line in the purge verification.

## Engineering rules

- TypeScript strict; no `any` unless at an untyped library boundary (comment why).
- Validate all request input with zod (`lib/validate.ts`); throw `AppError` helpers (`lib/errors.ts`) for client-visible errors; never leak internals.
- Configuration only through `backend/src/config.ts` (env, validated). No secrets in code, tests or fixtures.
- No mock data or fake responses in the product. The LLM test double lives only in `backend/test/support/`.
- Schema changes: add a new numbered file in `backend/migrations/` (never edit an applied migration once deployed); update `docs/DATABASE.md`.
- Keep modules small and single-purpose; follow the existing folder layout (`auth/`, `documents/`, `ingestion/`, `rag/`, `chat/`, `routes/`).
- Frontend: plain, accessible, responsive Tailwind; the UI must surface status, errors, citations and abstentions honestly. No decorative work.

## Verify before claiming

- Run `npm test` (backend; real Postgres; needs `TEST_DATABASE_URL`, which it truncates) and `npm run typecheck`. Report the actual numbers.
- For a security-relevant change, add a test that fails without the change, and check it fails (break the code, run, restore).
- For PDF/table changes, assert extracted cells exactly (see `test/ingestion.test.ts`); never claim a table "works" without checking its contents.
- For answer-quality changes, run `npm run eval` against the real model and paste the result.
- Don't mark work done while a test fails; say what is unverified.

## Useful commands

```bash
npm run dev          # migrate + API + worker + web (needs .env)
npm test             # backend tests
npm run eval         # live LLM evaluation (uses quota)
npm run samples      # regenerate samples/*.pdf
npm run typecheck && npm run build
```
