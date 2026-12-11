# Known limitations

**Not yet verified**
- Answer quality with a real LLM (sandbox had no LLM access). Run `npm run eval`.
- `docker compose up` end-to-end (compose validated; same production commands run natively).
- Hosted deployment (planned: Vercel + Render + Supabase; see DEPLOYMENT.md).

**Documents and extraction**
- PDF only. No DOCX, XLSX, HTML or images.
- Table detection is geometric. Merged or nested header cells, very narrow gutters, borderless tables whose columns don't line up, and rotated pages can lose row/column structure (the text is still indexed and searchable).
- A multi-page table is only linked when it ends one page and starts the next with the same number of columns.
- OCR is English-only (Tesseract `eng`). Handwriting is not supported. Low-confidence pages are flagged but still indexed. At most 60 OCR pages per document by default.
- Charts and images are not interpreted. Text inside vector graphics may be missing.
- Footnotes and side notes are read in position order and may land in the middle of a paragraph.

**Retrieval and answers**
- The embedding model is small and English-centric (all-MiniLM-L6-v2, 256-token window). Non-English documents work mostly through keyword search.
- At most 8 passages per question, so very broad questions ("summarise all my documents") get partial answers. The app is built for specific questions.
- Validation checks quotes and numbers, not the meaning of a paraphrase. A claim can cite a real quote and still misread it.
- Arithmetic across rows (totals, averages) is only allowed as a labelled "interpretation" and is not recomputed by the app.
- The relevance threshold (0.3 cosine) was tuned on the test documents only.

**Product**
- No email verification or password reset by email.
- No sharing between users, no restoring old versions (superseded versions are purged on purpose).
- Answers are not streamed (validation needs the full answer first).
- Groq free-tier rate limits apply to all users together. Users are limited to 15 questions per minute.
- Original files live in Postgres, so database size is the scaling limit (per-user quota: 150 MB, 50 documents).
- The ingestion worker runs inside the API process. A very large OCR job slows other requests on a small instance.

**Data retention outside the app**
- Postgres reclaims deleted rows at VACUUM; hosting providers keep backups under their own policies; passages sent to a hosted LLM fall under that provider's retention terms.
