// Same location as the Firestore database (nam5, US multi-region) and the
// website project's functions. Firestore triggers must be co-located with the
// database, and every read/write would otherwise cross regions.
export const REGION = 'us-central1';
export const PROJECT_ID = 'lyricalmyrical-37c46';
export const PROJECT_NUMBER = '448719824639';
export const STORAGE_BUCKET = 'lyricalmyrical-37c46.firebasestorage.app';
export const TIME_ZONE = 'America/Toronto';
export const PUBLISHER_EMAIL = 'lyricalmyricalbooks@gmail.com';
export const APP_URL = 'https://lyricalmyricalbooks.github.io/lyrical-inventory/';
export const PLAID_VERSION = '2020-09-14';
export const RUNTIME_SERVICE_ACCOUNT = `inventory-functions@${PROJECT_ID}.iam.gserviceaccount.com`;
export const DEFAULT_COMPUTE_SERVICE_ACCOUNT = `${PROJECT_NUMBER}-compute@developer.gserviceaccount.com`;
export const GOOGLE_AUTH_CALLBACK_URL = `https://${REGION}-${PROJECT_ID}.cloudfunctions.net/googleAuth/callback`;
// The account Google signs this project's Workspace add-on calls with
// (Marketplace SDK > HTTP Deployments > Service Account Email).
export const ADDON_SERVICE_ACCOUNT = `service-${PROJECT_NUMBER}@gcp-sa-gsuiteaddons.iam.gserviceaccount.com`;
export const GMAIL_ADDON_URL = `https://${REGION}-${PROJECT_ID}.cloudfunctions.net/gmailAddon`;

export const ALLOWED_ORIGINS = new Set([
  'https://lyricalmyricalbooks.github.io',
  'https://lyricalmyrical-37c46.web.app',
  'https://lyricalmyrical-37c46.firebaseapp.com',
]);

export const CALLABLE_CORS_ORIGINS = [
  'https://lyricalmyricalbooks.github.io',
  'https://lyricalmyrical-37c46.web.app',
  'https://lyricalmyrical-37c46.firebaseapp.com',
  /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i,
];

export const GOOGLE_OAUTH_SCOPES = [
  'openid',
  'email',
  'https://www.googleapis.com/auth/gmail.readonly',
  'https://www.googleapis.com/auth/gmail.send',
];

const LOCAL_ORIGIN_RE = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i;

/**
 * Returns true if the request Origin header is permitted for CORS.
 * Localhost origins are only permitted when running in the Firebase Emulator or test environment.
 */
export function isAllowedOrigin(origin, isDev = false) {
  if (!origin || typeof origin !== 'string') return false;
  if (ALLOWED_ORIGINS.has(origin)) return true;
  if (isDev && LOCAL_ORIGIN_RE.test(origin)) return true;
  return false;
}

/**
 * Formats a Date (or timestamp ms/ISO string) as YYYY-MM-DD in America/Toronto (or given TZ).
 */
export function formatLocalDay(input = new Date(), timeZone = TIME_ZONE) {
  const date = input instanceof Date ? input : new Date(input);
  if (Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const get = (t) => parts.find((p) => p.type === t)?.value || '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/**
 * Formats a Date as YYYY-MM in America/Toronto (or given TZ).
 */
export function formatLocalMonth(input = new Date(), timeZone = TIME_ZONE) {
  return formatLocalDay(input, timeZone).slice(0, 7);
}
