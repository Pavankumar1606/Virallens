import pino from 'pino';
import { config } from '../config.js';

/**
 * Structured logger. Request bodies are never logged, and known sensitive
 * fields are redacted in case they end up in a logged object by mistake.
 */
export const logger = pino({
  level: config.NODE_ENV === 'test' ? 'silent' : config.LOG_LEVEL,
  redact: {
    paths: [
      'password',
      '*.password',
      'newPassword',
      '*.newPassword',
      'token',
      '*.token',
      'req.headers.cookie',
      'req.headers.authorization',
      'content',
      '*.content',
      'text',
      '*.text',
    ],
    censor: '[redacted]',
  },
});
