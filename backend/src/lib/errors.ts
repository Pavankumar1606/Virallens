/**
 * Errors that are safe to show to the client. Anything else becomes a generic
 * 500 so internal details (SQL, stack traces, file paths) never leak.
 */
export class AppError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly details?: unknown,
  ) {
    super(message);
    this.name = 'AppError';
  }
}

export const badRequest = (message: string, details?: unknown) =>
  new AppError(400, 'bad_request', message, details);
export const unauthorized = (message = 'Authentication required') =>
  new AppError(401, 'unauthorized', message);
/**
 * Used for both "does not exist" and "belongs to someone else", so a user
 * cannot probe which document IDs exist.
 */
export const notFound = (what = 'Resource') => new AppError(404, 'not_found', `${what} not found`);
export const conflict = (message: string) => new AppError(409, 'conflict', message);
export const payloadTooLarge = (message: string) => new AppError(413, 'payload_too_large', message);
export const unsupportedMedia = (message: string) => new AppError(415, 'unsupported_media_type', message);
export const serviceUnavailable = (message: string) => new AppError(503, 'service_unavailable', message);
