import { isAllowedOrigin } from './config.js';

/**
 * Applies strict origin-validated CORS headers.
 * Returns true if the request was an OPTIONS preflight and has been ended with 204.
 */
export function applyCors(req, res, opts = {}) {
  const isDev =
    opts.isDev ??
    (process.env.FUNCTIONS_EMULATOR === 'true' || process.env.NODE_ENV === 'test');
  const origin = req.headers?.origin;

  res.setHeader('Vary', 'Origin');

  if (isAllowedOrigin(origin, isDev)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    res.setHeader('Access-Control-Allow-Headers', 'Authorization, Content-Type');
    res.setHeader('Access-Control-Max-Age', '3600');
  }

  if (req.method === 'OPTIONS') {
    res.status(204).send('');
    return true;
  }

  return false;
}
