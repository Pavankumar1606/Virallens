# AI setup and where the AI was wrong

## Setup

- **Agent:** Claude (Anthropic) running as an autonomous coding agent with shell access, a local Postgres and headless Chrome. It was asked to plan first, then build, run, test and document the app.
- **Instructions:** the assessment brief plus a detailed requirements prompt (six user requirements as engineering requirements, free-only services, testing, honesty rules such as "never fabricate test results"). The standing rules distilled from it for future work are in [`CLAUDE.md`](../CLAUDE.md).
- **Human role:** set the requirements and constraints, review the plan and the trade-offs in the README, and run what the sandbox couldn't (real LLM `npm run eval`, Docker, deployment).
- **Working method:** small steps with something run after each one (extraction scripts on generated PDFs, curl smoke tests, the test suite, a browser walkthrough); a commit per meaningful step.

## Where the AI was wrong, and how it was caught

All of these happened while building this repository; the fixing commits are in the history.

### 1. A deletion test that could not fail (caught by mutation testing)

The AI wrote a test meant to prove that a document is invisible to retrieval as soon as its deletion starts. It asserted that the *answer* didn't contain the deleted document's figures. To check the test, retrieval was deliberately broken so it *included* documents being deleted. **The test still passed.** A second safeguard, which re-checks cited documents before saving an answer, replaced the leaked answer with a "please ask again" message, so the test never observed the retrieval leak. The deleted document's text had still reached the model's prompt.

**Fix:** the test now also asserts that the deleted content never appears in any prompt sent to the model; with the deliberate break it fails, without it it passes. Lesson: a passing security test needs to be seen failing once. *(commit: "Add integration tests…", see the message)*

### 2. Large uploads hung behind the Next.js proxy (caught by an end-to-end test with a 22 MB file)

The AI assumed Next.js 16's 10 MB `proxyClientMaxBodySize` limit only applied to middleware, not to `rewrites`, and said so in its notes. A real 22 MB upload through the frontend hung for 120 s and returned 500, while the same upload straight to the API succeeded in 0.5 s. Next had truncated the body at 10 MB, so the API waited for bytes that never came.

**Fix:** raise the proxy limit to 30 MB, and make the API reject oversized uploads from `Content-Length` before reading the body, so even a truncated body can't hang a request (40 MB now gets an immediate 413). *(commit: "Fix large uploads through the Next.js proxy")*

### 3. An unrelated question retrieved passages from the previous topic (caught in a browser walkthrough)

To support follow-ups, the AI always searched with the previous question added. In the walkthrough, "What is the capital of Peru?", asked after a question about a docking station, reached the model with docking-station passages instead of abstaining at the relevance gate. The final answer was still an abstention, but only because the model declined; the gate should have stopped it.

**Fix:** the previous question is only used for questions that refer back ("and its price?"), plus a test that fails without the fix. *(commit: "Only search with the previous question for genuine follow-ups")*

### Smaller ones

- **Running headers vs chapter titles:** the header/footer stripper removed the repeated "Chapter N: …" headings of the 120-page test document, losing section context. Caught by reading the extracted chunks; fixed by only stripping lines no larger than body text.
- **RLS and the test helper:** the AI first wrote a test helper that turned `row_security` off to count rows across users. For a non-superuser under `FORCE ROW LEVEL SECURITY` that raises an error instead of bypassing. Caught on review before running; the helper now counts within the owner's RLS context.
- **Outdated library API:** it used pdf.js's `isEvalSupported` option, which no longer exists in pdf.js v6 (that code path was removed). Caught by the TypeScript compiler.
