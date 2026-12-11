import { defineConfig } from 'vitest/config';

/**
 * Tests run against a real Postgres + pgvector database (they truncate it, so
 * use a dedicated one) and the real local embedding model. Only the LLM is
 * replaced, by a deterministic stand-in (test/support/fake-llm.ts).
 */
const testEnv = {
  NODE_ENV: 'test',
  DATABASE_URL: process.env.TEST_DATABASE_URL ?? 'postgresql://virallens_app:virallens_dev_pw@localhost:5432/virallens_test',
  WORKER_ENABLED: 'false',
  MAX_UPLOAD_MB: '5',
  LLM_API_KEY: 'test-key-not-used',
};
// Applied here so global setup (migrations) and test workers share it.
Object.assign(process.env, testEnv);

export default defineConfig({
  test: {
    environment: 'node',
    fileParallelism: false,
    testTimeout: 120_000,
    hookTimeout: 120_000,
    globalSetup: ['./test/support/global-setup.ts'],
    env: testEnv,
  },
});
