import type { NextFunction, Request, Response } from 'express';
import { config } from '../config.js';
import { AppError, unauthorized } from '../lib/errors.js';
import { resolveSession, SESSION_COOKIE } from './sessions.js';

export interface AuthContext {
  userId: string;
  email: string;
  sessionToken: string;
}

declare module 'express-serve-static-core' {
  interface Request {
    auth?: AuthContext;
  }
}

/** Rejects the request with 401 unless it carries a valid session cookie. */
export async function requireAuth(req: Request, _res: Response, next: NextFunction): Promise<void> {
  const token: unknown = req.cookies?.[SESSION_COOKIE];
  if (typeof token !== 'string') throw unauthorized();
  const session = await resolveSession(token);
  if (!session) throw unauthorized('Your session has expired. Please log in again.');
  req.auth = { ...session, sessionToken: token };
  next();
}

/** Returns the authenticated user's id; only valid after requireAuth. */
export function currentUserId(req: Request): string {
  if (!req.auth) throw unauthorized();
  return req.auth.userId;
}

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/** "https://App.example.com/" → "https://app.example.com" */
const normalizeOrigin = (value: string) => value.trim().replace(/^["']|["']$/g, '').replace(/\/+$/, '').toLowerCase();

/** FRONTEND_ORIGIN may list several origins separated by commas. */
const allowedOrigins = new Set(config.FRONTEND_ORIGIN.split(',').map(normalizeOrigin).filter(Boolean));

/**
 * CSRF protection for cookie-authenticated requests:
 *  - session cookie is SameSite=Lax (no cross-site POST/DELETE cookies), and
 *  - state-changing requests must carry a custom header, which a cross-site
 *    page cannot add without a CORS preflight (which this API never approves),
 *  - if the browser sends an Origin header it must be one of our frontends.
 */
export function csrfProtection(req: Request, _res: Response, next: NextFunction): void {
  if (SAFE_METHODS.has(req.method)) return next();
  if (req.get('x-requested-with') !== 'virallens') {
    throw new AppError(403, 'csrf', 'Missing request header');
  }
  const origin = req.get('origin');
  if (origin && !allowedOrigins.has(normalizeOrigin(origin))) {
    // The origin is not secret; echoing it makes a misconfigured FRONTEND_ORIGIN easy to fix.
    throw new AppError(
      403,
      'csrf',
      `Cross-origin request rejected: this site (${origin}) is not in the API's FRONTEND_ORIGIN setting.`,
    );
  }
  next();
}
