import { createApp } from './app.js';
import { config } from './config.js';
import { purgeExpiredSessions } from './auth/sessions.js';
import { checkRlsEnforced, pool } from './db/pool.js';
import { runMigrations } from './db/migrate.js';
import { resumePendingDeletions } from './documents/maintenance.js';
import { terminateOcr } from './ingestion/ocr.js';
import { startWorker } from './ingestion/worker.js';
import { logger } from './lib/logger.js';
import { OpenAiCompatibleClient } from './rag/llm.js';

async function main() {
  await runMigrations();
  await checkRlsEnforced();
  await resumePendingDeletions();

  const app = createApp({ llm: new OpenAiCompatibleClient() });
  const server = app.listen(config.PORT, () => {
    logger.info(
      { port: config.PORT, frontendOrigin: config.FRONTEND_ORIGIN, llmModel: config.LLM_MODEL, llmConfigured: !!config.LLM_API_KEY },
      'ViralLens API listening',
    );  });

  const stopWorker = config.WORKER_ENABLED ? startWorker() : () => undefined;
  const maintenance = setInterval(() => {
    purgeExpiredSessions().catch((err) => logger.warn({ err: err.message }, 'session cleanup failed'));
    resumePendingDeletions().catch((err) => logger.warn({ err: err.message }, 'deletion sweep failed'));
  }, 10 * 60_000);

  const shutdown = async (signal: string) => {
    logger.info({ signal }, 'shutting down');
    clearInterval(maintenance);
    stopWorker();
    server.close();
    await terminateOcr().catch(() => undefined);
    await pool.end().catch(() => undefined);
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));
}

main().catch((err) => {
  logger.fatal({ err: err.message }, 'failed to start');
  process.exit(1);
});
