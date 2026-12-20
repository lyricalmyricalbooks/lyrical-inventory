import { AuthError } from './auth.js';
import { applyCors } from './cors.js';

export function jsonError(res, status, message, extra = {}) {
  res.status(status).json({
    ok: false,
    error: message,
    ...extra,
  });
}

/**
 * Wraps an HTTP Cloud Function handler with strict CORS, AuthError mapping,
 * and safe 500 error handling without leaking stack traces.
 */
export function withHttpHandler(handler, opts = {}) {
  return async (req, res) => {
    try {
      if (applyCors(req, res, opts)) return;
      await handler(req, res);
    } catch (err) {
      if (err instanceof AuthError) {
        jsonError(res, err.status, err.message);
        return;
      }
      console.error('[CloudFunctionError]', err);
      jsonError(res, 500, 'Internal server error');
    }
  };
}
