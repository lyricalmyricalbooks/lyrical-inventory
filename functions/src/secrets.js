import { defineSecret } from 'firebase-functions/params';

export const GEMINI_API_KEY = defineSecret('GEMINI_API_KEY');
export const OPENROUTER_API_KEY = defineSecret('OPENROUTER_API_KEY');
export const PLAID_CLIENT_ID = defineSecret('PLAID_CLIENT_ID');
export const PLAID_SECRET = defineSecret('PLAID_SECRET');
export const MAIL_API_KEY = process.env.USE_TRANSACTIONAL_MAIL === 'true' ? defineSecret('MAIL_API_KEY') : null;
export const GOOGLE_OAUTH_CLIENT_ID = defineSecret('GOOGLE_OAUTH_CLIENT_ID');
export const GOOGLE_OAUTH_CLIENT_SECRET = defineSecret('GOOGLE_OAUTH_CLIENT_SECRET');
export const TOKEN_ENCRYPTION_KEY = defineSecret('TOKEN_ENCRYPTION_KEY');
