import cookieParser from 'cookie-parser';
import express, { type NextFunction, type Request, type Response } from 'express';
import helmet from 'helmet';
import multer from 'multer';
import { config } from './config.js';
import { csrfProtection, requireAuth } from './auth/middleware.js';
import { AppError } from './lib/errors.js';
import { logger } from './lib/logger.js';
import type { LlmClient } from './rag/llm.js';
import { accountRouter } from './routes/account.js';
import { authRouter } from './routes/auth.js';
import { chatRouter } from './routes/chat.js';
import { documentsRouter } from './routes/documents.js';

export interface AppDependencies {
  llm: LlmClient;
}

export function createApp({ llm }: AppDependencies) {
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);
  app.use(helmet());
  app.use(express.json({ limit: '64kb' }));
  app.use(cookieParser());
  app.use('/api', csrfProtection);

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  app.use('/api/auth', authRouter());
  app.use('/api/documents', requireAuth, documentsRouter());
  app.use('/api/chat', requireAuth, chatRouter(llm));
  app.use('/api/account', requireAuth, accountRouter());

  app.use('/api', (_req, _res, next) => next(new AppError(404, 'not_found', 'Not found')));

  // Central error handler: known errors keep their status and message;
  // everything else is logged and returned as a generic 500.
  app.use((err: unknown, req: Request, res: Response, _next: NextFunction) => {
    if (err instanceof multer.MulterError) {
      const tooLarge = err.code === 'LIMIT_FILE_SIZE';
      res.status(tooLarge ? 413 : 400).json({
        error: {
          code: tooLarge ? 'payload_too_large' : 'bad_request',
          message: tooLarge ? `Files are limited to ${config.MAX_UPLOAD_MB} MB.` : 'Invalid upload. Send one PDF in the "file" field.',
        },
      });
      return;
    }
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({ error: { code: 'bad_request', message: 'Malformed JSON body.' } });
      return;
    }
    if (err instanceof AppError) {
      res.status(err.status).json({ error: { code: err.code, message: err.message, details: err.details } });
      return;
    }
    logger.error({ err: err instanceof Error ? { message: err.message, stack: err.stack } : String(err), path: req.path }, 'unhandled error');
    res.status(500).json({ error: { code: 'internal_error', message: 'Something went wrong. Please try again.' } });
  });

  return app;
}
