# Deployment (free tiers) — plan, not yet performed

> Status: **not deployed or tested in a hosted environment yet.** The steps below follow from how the app is built. Free-tier terms change, so check each provider's current limits before relying on them.

Target: **Supabase** (Postgres + pgvector) · **Render** free web service (Express API + worker) · **Vercel** Hobby (Next.js). All three have free plans without a card at the time of writing; never enable paid add-ons.

## 1. Database — Supabase

1. Create a project (free plan). In *Database → Extensions*, enable **vector**.
2. **Create a dedicated app role, so row-level security is enforced.** Supabase's default `postgres` role may bypass RLS. In the SQL editor:

   ```sql
   CREATE ROLE virallens_app LOGIN PASSWORD '<long random password>' NOSUPERUSER NOBYPASSRLS;
   GRANT USAGE, CREATE ON SCHEMA public TO virallens_app;
   GRANT CONNECT ON DATABASE postgres TO virallens_app;
   -- Supabase installs extensions into the "extensions" schema; make the vector type resolvable.
   GRANT USAGE ON SCHEMA extensions TO virallens_app;
   ALTER ROLE virallens_app SET search_path = public, extensions;
   ```

3. Use the **session-mode pooler or direct connection** string with user `virallens_app` (the app uses `SET LOCAL`-style settings inside transactions, which also works with transaction pooling, but session mode is the safer default). Set `DATABASE_SSL=true`.
4. After the first API start (which runs migrations), check the API logs: there must be **no** "row-level security is NOT enforced" warning.

Limits: 500 MB database (original PDFs count; per-user quotas keep this in check). The project **pauses after 7 days without activity** and must then be resumed from the dashboard.

## 2. API — Render (free web service)

- New *Web Service* from the repo, **Docker** runtime, Dockerfile path `backend/Dockerfile`, build context = repo root, instance type **Free**.
- Environment:

  ```
  NODE_ENV=production
  DATABASE_URL=postgresql://virallens_app:…@…supabase…:5432/postgres
  DATABASE_SSL=true
  FRONTEND_ORIGIN=https://<your-app>.vercel.app
  LLM_API_KEY=<groq key>        # LLM_BASE_URL / LLM_MODEL optional
  EMBEDDING_CACHE_DIR=/tmp/model-cache
  ```

- Health check path: `/api/health`.

Limits to expect: **spins down after 15 min without traffic** (the next request takes about a minute); **512 MB RAM / 0.1 CPU**, so embedding and especially OCR are much slower than locally (scanned PDFs can take minutes); may restart at any time (queued and running jobs resume from Postgres; the model re-downloads after a restart because the disk is ephemeral); 750 free instance hours per month.

## 3. Frontend — Vercel

- Import the repo, root directory `frontend`, framework Next.js.
- Environment variable **`BACKEND_URL=https://<your-api>.onrender.com`**. It is read at **build** time (the `/api` rewrite is compiled in), so redeploy after changing it.
- The browser only talks to the Vercel domain; `/api/*` is proxied to Render, so the session cookie is first-party (`Secure`, `SameSite=Lax`).
- Uploads pass through the Vercel proxy. Check that a ~20 MB upload works after deploying. If the platform caps proxied request bodies lower than Next's own setting, lower `MAX_UPLOAD_MB` to match (the API rejects oversized uploads by `Content-Length` immediately, so users get a clear 413 instead of a hang).

## 4. Smoke test after deploying

1. Sign up with a new account; upload `samples/Q3 procurement report (tables).pdf`; wait for *Ready*.
2. Ask "What is the unit price of the Docking Station?" and open the citation.
3. Sign up a second account in a private window; confirm it sees no documents and that `GET /api/documents/<first account's doc id>` returns 404.
4. Replace and delete a document; confirm the answers change.
5. Run `npm run eval` locally against the production database **only if** you are happy to create and delete a temporary user there.
