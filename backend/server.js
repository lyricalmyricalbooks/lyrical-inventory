import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { validateCanadaPostUrl } from './canadapost-url.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

if (!process.env.IGNORE_ENV_FILE) {
  loadEnv(path.join(__dirname, '.env'));
}

const PORT = Number(process.env.BACKEND_PORT || process.env.PORT || 8787);

if (!process.env.ADMIN_PASSWORD) {
  throw new Error('ADMIN_PASSWORD environment variable is missing.');
}
const ADMIN_PASSWORD = process.env.ADMIN_PASSWORD;

if (!process.env.TOKEN_SECRET) {
  throw new Error('TOKEN_SECRET environment variable is missing.');
}
const TOKEN_SECRET = process.env.TOKEN_SECRET;

if (process.env.NODE_ENV === 'production' && !process.env.CORS_ORIGIN) {
  throw new Error('CORS_ORIGIN environment variable is required in production.');
}
const CORS_ORIGIN = process.env.CORS_ORIGIN || '*';

const DATA_DIR = path.join(__dirname, 'data');
const DATA_FILE = path.join(DATA_DIR, 'store.json');

ensureDataFile();
let store = readStore();

let mockEmailMutex = Promise.resolve();

// ── Canada Post auth ──────────────────────────────────────────────────────
// api.canadapost-postescanada.ca is the Developer Portal gateway and wants an
// OAuth 2.0 client-credentials Bearer token; the retired soa-gw hosts wanted
// HTTP Basic. Decide from the endpoint, never from the shape of the key — a
// Developer Program username is also hex, and guessing sent correct Basic
// credentials into a token exchange that could not succeed.
const CANADAPOST_OAUTH_HOST = 'api.canadapost-postescanada.ca';
const CANADAPOST_TOKEN_URL = 'https://api.canadapost-postescanada.ca/prod/devportal-portaildesdeveloppeurs/cpc-api-native-oauth-provider/oauth2/token';
const cpTokenCache = new Map();

function canadaPostUsesOAuth(endpoint) {
  try {
    const host = new URL(String(endpoint)).hostname.toLowerCase();
    return host === CANADAPOST_OAUTH_HOST || host.endsWith('.' + CANADAPOST_OAUTH_HOST);
  } catch {
    return false;
  }
}

async function canadaPostAuthHeader(key, secret, endpoint, scope = 'merchant') {
  const basic = 'Basic ' + Buffer.from(`${key.trim()}:${secret.trim()}`).toString('base64');
  if (!canadaPostUsesOAuth(endpoint)) return { header: basic, mode: 'basic' };

  // Scope is per-API: Rating and Shipping are separate subscriptions and a token
  // minted for one is not necessarily accepted by the other. It is cached under
  // the scope as well as the key, so asking for a second API cannot hand back
  // the first one's token.
  const wantScope = String(scope || '').trim() || 'merchant';
  const cacheKey = `${key.trim()}::${wantScope}`;
  const cached = cpTokenCache.get(cacheKey);
  if (cached && cached.expiresAt > Date.now()) {
    return { header: `Bearer ${cached.token}`, mode: 'oauth' };
  }

  try {
    const tokenRes = await fetch(CANADAPOST_TOKEN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Accept': 'application/json',
        // The Authentication guide puts the client credentials in these two
        // headers. The Basic header is kept alongside them because it is what
        // has actually been minting working Rating tokens against this gateway,
        // and dropping a working mechanism to follow a document exactly is how
        // a live integration goes dark. Whichever the gateway reads, both agree.
        'X-IBM-Client-Id': key.trim(),
        'X-IBM-Client-Secret': secret.trim(),
        'Authorization': basic
      },
      body: new URLSearchParams({
        grant_type: 'client_credentials',
        client_id: key.trim(),
        client_secret: secret.trim(),
        scope: wantScope
      })
    });
    const tokenJson = await tokenRes.json().catch(() => ({}));
    if (tokenJson && tokenJson.access_token) {
      cpTokenCache.set(cacheKey, { token: tokenJson.access_token, expiresAt: Date.now() + 55 * 60 * 1000 });
      return { header: `Bearer ${tokenJson.access_token}`, mode: 'oauth' };
    }
    // Fall back to Basic rather than aborting: Canada Post's own status code is
    // a better error than one guessed here, and it reaches the client verbatim.
    return { header: basic, mode: 'basic', oauthNote: tokenJson?.error_description || tokenJson?.error || '' };
  } catch (err) {
    return { header: basic, mode: 'basic', oauthNote: err.message };
  }
}

const server = http.createServer(async (req, res) => {
  try {
    setCors(res);

    if (req.method === 'OPTIONS') {
      res.writeHead(204);
      res.end();
      return;
    }

    const url = new URL(req.url, `http://${req.headers.host}`);
    const route = `${req.method} ${url.pathname}`;

    if (route === 'GET /health') return sendJson(res, 200, { ok: true, uptime: process.uptime() });
    if (route === 'POST /api/auth/login') return handleLogin(req, res);

    // Canada Post Direct API Proxy
    if (url.pathname === '/api/canadapost/rates' && req.method === 'POST') {
      const body = await readJson(req, res);
      if (!body) return;
      // jsonPayload since the client moved to the JSON API; xmlPayload is read
      // as a fallback so an older cached bundle keeps working rather than
      // POSTing `undefined` as its body.
      const { jsonPayload, xmlPayload, apiKey, apiSecret, targetEndpoint } = body;
      const payload = jsonPayload || xmlPayload;
      const key = apiKey || process.env.CANADAPOST_API_KEY;
      const secret = apiSecret || process.env.CANADAPOST_API_SECRET;
      const rawEndpoint = targetEndpoint || 'https://api.canadapost-postescanada.ca/prod/devportal-portaildesdeveloppeurs/rating/v1/prices';
      const endpoint = validateCanadaPostUrl(rawEndpoint);

      if (!key || !secret) {
        return sendJson(res, 400, { error: 'Missing Canada Post API key or secret' });
      }
      if (!endpoint) {
        return sendJson(res, 400, { error: 'Invalid or disallowed Canada Post rating endpoint' });
      }
      if (!payload) {
        return sendJson(res, 400, { error: 'Missing Canada Post rating payload' });
      }

      try {
        const auth = await canadaPostAuthHeader(key, secret, endpoint);
        const cpRes = await fetch(endpoint, {
          method: 'POST',
          redirect: 'error',
          headers: {
            'Accept': 'application/json',
            'Content-Type': 'application/json',
            'Authorization': auth.header,
            'Accept-language': 'en-CA'
          },
          body: payload
        });

        const text = await cpRes.text();
        return sendJson(res, cpRes.status, { ok: cpRes.ok, status: cpRes.status, authMode: auth.mode, oauthNote: auth.oauthNote || '', json: text });
      } catch (err) {
        console.error('Canada Post proxy failed:', err);
        return sendJson(res, 502, { error: `Canada Post proxy error: ${err.message}` });
      }
    }

    if (url.pathname === '/api/canadapost/track' && req.method === 'GET') {
      const pin = url.searchParams.get('pin');
      const apiKey = req.headers['x-cp-api-key'] || process.env.CANADAPOST_API_KEY;
      const apiSecret = req.headers['x-cp-api-secret'] || process.env.CANADAPOST_API_SECRET;
      if (!pin) return sendJson(res, 400, { error: 'Missing tracking pin parameter' });
      if (!apiKey || !apiSecret) return sendJson(res, 400, { error: 'Missing Canada Post API credentials' });

      try {
        const endpoint = `https://api.canadapost-postescanada.ca/prod/devportal-portaildesdeveloppeurs/tracking/v1/pins/${encodeURIComponent(pin)}/summaries`;
        const auth = await canadaPostAuthHeader(apiKey, apiSecret, endpoint);
        const cpRes = await fetch(endpoint, {
          headers: {
            'Accept': 'application/json',
            'Authorization': auth.header,
            'Accept-language': 'en-CA'
          }
        });
        const text = await cpRes.text();
        return sendJson(res, cpRes.status, { ok: cpRes.ok, status: cpRes.status, authMode: auth.mode, json: text });
      } catch (err) {
        return sendJson(res, 502, { error: `Canada Post tracking proxy error: ${err.message}` });
      }
    }

    if (url.pathname === '/api/canadapost/shipment' && req.method === 'POST') {
      const body = await readJson(req, res);
      if (!body) return;
      const { jsonPayload, xmlPayload, apiKey, apiSecret, targetEndpoint, customerNumber, zonosAccountKey, scope } = body;
      const payload = jsonPayload || xmlPayload;
      const key = apiKey || process.env.CANADAPOST_API_KEY;
      const secret = apiSecret || process.env.CANADAPOST_API_SECRET;
      const custNum = customerNumber || process.env.CANADAPOST_CUSTOMER_NUMBER || '';
      const rawEndpoint = targetEndpoint || (custNum ? `https://api.canadapost-postescanada.ca/prod/devportal-portaildesdeveloppeurs/shipping/v1/${encodeURIComponent(custNum)}/${encodeURIComponent(custNum)}/shipments` : '');

      if (!key || !secret) {
        return sendJson(res, 400, { error: 'Missing Canada Post API key or secret' });
      }
      if (!rawEndpoint) {
        return sendJson(res, 400, { error: 'Missing Canada Post shipment endpoint — no label was created' });
      }
      const endpoint = validateCanadaPostUrl(rawEndpoint);
      if (!endpoint) {
        return sendJson(res, 400, { error: 'Invalid or disallowed Canada Post shipment endpoint — no label was created' });
      }
      if (!custNum) {
        return sendJson(res, 400, { error: 'Missing Canada Post customer number — a shipment cannot be attached to an account without it' });
      }
      // A shipment request with no body would be answered by Canada Post with a
      // schema error, which reads as "your address is wrong" rather than "this
      // proxy dropped the payload". Catch it here instead.
      if (!payload) {
        return sendJson(res, 400, { error: 'Missing Canada Post shipment payload — no label was created' });
      }

      try {
        const auth = await canadaPostAuthHeader(key, secret, endpoint, scope);
        const headers = {
          'Accept': 'application/json',
          'Content-Type': 'application/json',
          'Authorization': auth.header,
          'Accept-language': 'en-CA'
        };
        const zKey = zonosAccountKey || process.env.CANADAPOST_ZONOS_KEY;
        if (zKey && zKey.trim()) {
          headers['X-CPC-Zonos-Key'] = zKey.trim();
        }

        const cpRes = await fetch(endpoint, { method: 'POST', redirect: 'error', headers, body: payload });

        const text = await cpRes.text();
        return sendJson(res, cpRes.status, { ok: cpRes.ok, status: cpRes.status, authMode: auth.mode, oauthNote: auth.oauthNote || '', json: text });
      } catch (err) {
        console.error('Canada Post shipment proxy failed:', err);
        return sendJson(res, 502, { error: `Canada Post shipment error: ${err.message}` });
      }
    }

    if (url.pathname === '/api/canadapost/artifact' && req.method === 'GET') {
      const artifactUrl = url.searchParams.get('url');
      // Headers only: a key or secret in the query string is written verbatim
      // into every access log the request touches.
      const apiKey = req.headers['x-cp-api-key'] || process.env.CANADAPOST_API_KEY;
      const apiSecret = req.headers['x-cp-api-secret'] || process.env.CANADAPOST_API_SECRET;

      if (!artifactUrl) return sendJson(res, 400, { error: 'Missing artifact url parameter' });
      const safeArtifactUrl = validateCanadaPostUrl(artifactUrl);
      if (!safeArtifactUrl) return sendJson(res, 400, { error: 'Invalid or disallowed Canada Post artifact URL' });
      if (!apiKey || !apiSecret) return sendJson(res, 400, { error: 'Missing Canada Post credentials' });

      try {
        const auth = await canadaPostAuthHeader(apiKey, apiSecret, safeArtifactUrl);
        const cpRes = await fetch(safeArtifactUrl, {
          redirect: 'error',
          headers: {
            'Accept': 'application/pdf',
            'Authorization': auth.header
          }
        });

        if (!cpRes.ok) {
          return sendJson(res, cpRes.status, { error: `Artifact fetch failed: ${cpRes.statusText}` });
        }

        const buffer = await cpRes.arrayBuffer();
        res.writeHead(200, {
          'Content-Type': 'application/pdf',
          'Content-Disposition': 'inline; filename="canadapost-shipping-label.pdf"'
        });
        res.end(Buffer.from(buffer));
        return;
      } catch (err) {
        return sendJson(res, 502, { error: `Failed to fetch artifact: ${err.message}` });
      }
    }

    if (url.pathname === '/api/canadapost/refund' && (req.method === 'POST' || req.method === 'DELETE')) {
      const body = await readJson(req, res);
      if (!body) return;
      const { shipmentId, apiKey, apiSecret, targetEndpoint, customerNumber, email } = body;
      const key = apiKey || process.env.CANADAPOST_API_KEY;
      const secret = apiSecret || process.env.CANADAPOST_API_SECRET;
      const custNum = customerNumber || process.env.CANADAPOST_CUSTOMER_NUMBER || '';
      const rawEndpoint = targetEndpoint || `https://api.canadapost-postescanada.ca/prod/devportal-portaildesdeveloppeurs/shipping/v1/${encodeURIComponent(custNum)}/${encodeURIComponent(custNum)}/shipments/${encodeURIComponent(shipmentId || '')}/refund`;
      const endpoint = validateCanadaPostUrl(rawEndpoint);

      if (!key || !secret) {
        return sendJson(res, 400, { error: 'Missing Canada Post API key or secret' });
      }
      if (!endpoint) {
        return sendJson(res, 400, { error: 'Invalid or disallowed Canada Post refund endpoint' });
      }

      try {
        const auth = await canadaPostAuthHeader(key, secret, endpoint);
        const headers = {
          'Accept': 'application/json',
          'Content-Type': 'application/json',
          'Authorization': auth.header,
          'Accept-language': 'en-CA'
        };

        const cpRes = await fetch(endpoint, {
          method: 'POST',
          redirect: 'error',
          headers,
          body: JSON.stringify({ email: email || 'publisher@lyricalmyrical.com' })
        });

        const text = await cpRes.text();
        return sendJson(res, cpRes.status, { ok: cpRes.ok, status: cpRes.status, authMode: auth.mode, json: text });
      } catch (err) {
        return sendJson(res, 502, { error: `Canada Post refund proxy error: ${err.message}` });
      }
    }

    if (url.pathname === '/api/zonos/graphql' && req.method === 'POST') {
      const body = await readJson(req, res);
      if (!body) return;
      const { query, variables, apiKey } = body;
      const token = apiKey || req.headers['credentialtoken'] || process.env.ZONOS_API_KEY;

      if (!token) {
        return sendJson(res, 400, { error: 'Missing Zonos API credential token' });
      }

      try {
        const zonosRes = await fetch('https://api.zonos.com/graphql', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'credentialToken': token.trim()
          },
          body: JSON.stringify({ query, variables })
        });

        const json = await zonosRes.json();
        return sendJson(res, zonosRes.status, json);
      } catch (err) {
        console.error('Zonos GraphQL proxy failed:', err);
        return sendJson(res, 502, { error: `Zonos proxy error: ${err.message}` });
      }
    }

    if (url.pathname === '/api/campaign/send' && req.method === 'POST') {
      const body = await readJson(req, res);
      if (!body) return;
      const { to, subject, body: emailBody, htmlBody, replyTo, simulated, threadId } = body;

      const resendKey = req.headers['x-resend-api-key'] || process.env.RESEND_API_KEY;
      const resendFrom = req.headers['x-resend-from'] || process.env.RESEND_FROM;

      // Try to get user if token is present, but don't reject if not
      let user = null;
      try {
        const auth = req.headers.authorization || '';
        if (auth.startsWith('Bearer ')) {
          const token = auth.slice('Bearer '.length);
          user = verifyToken(token);
        }
      } catch (_) {}

      if (resendKey && resendFrom && !simulated) {
        try {
          const payload = {
            from: resendFrom,
            to: [to],
            subject: subject,
            text: emailBody
          };
          if (htmlBody) payload.html = htmlBody;
          if (replyTo) payload.reply_to = replyTo;

          const resendRes = await fetch('https://api.resend.com/emails', {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              'Authorization': `Bearer ${resendKey}`
            },
            body: JSON.stringify(payload)
          });

          if (!resendRes.ok) {
            const errText = await resendRes.text();
            throw new Error(`Resend API error: ${errText}`);
          }

          const resendData = await resendRes.json();
          appendAudit(user ? user.email : 'anonymous', 'campaign.send_single_resend', { to, subject });
          return sendJson(res, 200, { ok: true, emailed: true, via: 'resend', id: resendData.id });
        } catch (err) {
          console.error('Resend delivery failed:', err);
          res.writeHead(500, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: `Resend delivery failed: ${err.message}` }));
          return;
        }
      }

      console.log(`[MOCK MAIL] Sending campaign email:
      To: ${to}
      Subject: ${subject}
      Reply-To: ${replyTo || 'default'}
      Body: ${(emailBody || '').substring(0, 100)}...`);
      
      // Save mocked emails to a local file for inspection (Next Move #3)
      mockEmailMutex = mockEmailMutex.then(async () => {
        try {
          const mailDir = path.join(__dirname, 'data');
          await fs.promises.mkdir(mailDir, { recursive: true });

          const filePath = path.join(mailDir, 'mock-emails.json');
          let existing = [];
          try {
            const fileContent = await fs.promises.readFile(filePath, 'utf8');
            existing = JSON.parse(fileContent);
          } catch (e) {
            existing = [];
          }

          existing.push({
            timestamp: new Date().toISOString(),
            to,
            subject,
            replyTo,
            body: emailBody,
            htmlBody,
            simulated: !!simulated,
            threadId: threadId || null
          });
          await fs.promises.writeFile(filePath, JSON.stringify(existing, null, 2), 'utf8');
        } catch (err) {
          console.error('Failed to save mock email locally:', err);
        }
      });
      
      appendAudit(user ? user.email : 'anonymous', 'campaign.send_single', { to, subject });
      return sendJson(res, 200, { ok: true, emailed: true, via: 'mock-backend' });
    }

    const user = requireAuth(req, res);
    if (!user) return;

    if (route === 'GET /api/dashboard/stats') return sendJson(res, 200, buildDashboardStats());
    if (route === 'GET /api/audit-log') return sendJson(res, 200, { items: store.auditLog.slice(-200).reverse() });

    if (url.pathname === '/api/website-settings') {
      if (req.method === 'GET') return sendJson(res, 200, store.websiteSettings);
      if (req.method === 'PUT') return await handleUpdateWebsiteSettings(req, res, user);
    }

    if (url.pathname === '/api/shipping-profiles' && req.method === 'GET') {
      return sendJson(res, 200, { items: Object.values(store.shippingProfiles) });
    }
    if (url.pathname === '/api/shipping-profiles' && req.method === 'POST') {
      return await handleCreateShippingProfile(req, res, user);
    }

    if (url.pathname.startsWith('/api/shipping-profiles/')) {
      const id = url.pathname.split('/').pop();
      if (req.method === 'GET') return handleGetById(res, store.shippingProfiles, id, 'Shipping profile');
      if (req.method === 'PUT') return await handleUpdateShippingProfile(req, res, user, id);
      if (req.method === 'DELETE') return await handleDeleteShippingProfile(res, user, id);
    }

    if (url.pathname === '/api/authors' && req.method === 'GET') {
      return sendJson(res, 200, { items: Object.values(store.authors) });
    }
    if (url.pathname === '/api/authors' && req.method === 'POST') {
      return await handleCreateAuthor(req, res, user);
    }

    if (url.pathname.startsWith('/api/authors/')) {
      const id = url.pathname.split('/').pop();
      if (req.method === 'GET') return handleGetById(res, store.authors, id, 'Author');
      if (req.method === 'PUT') return await handleUpdateAuthor(req, res, user, id);
      if (req.method === 'DELETE') return await handleDeleteAuthor(res, user, id);
    }

    if (url.pathname === '/api/books' && req.method === 'GET') {
      return sendJson(res, 200, { items: Object.values(store.books) });
    }
    if (url.pathname === '/api/books' && req.method === 'POST') {
      return await handleCreateBook(req, res, user);
    }

    if (url.pathname.match(/^\/api\/books\/[^/]+\/photos$/) && req.method === 'POST') {
      const id = url.pathname.split('/')[3];
      return await handleAddBookPhoto(req, res, user, id);
    }

    if (url.pathname.match(/^\/api\/books\/[^/]+\/photos\/[^/]+$/) && req.method === 'DELETE') {
      const [, , , bookId, , photoId] = url.pathname.split('/');
      return await handleDeleteBookPhoto(res, user, bookId, photoId);
    }

    if (url.pathname.startsWith('/api/books/')) {
      const id = url.pathname.split('/').pop();
      if (req.method === 'GET') return handleGetById(res, store.books, id, 'Book');
      if (req.method === 'PUT') return await handleUpdateBook(req, res, user, id);
      if (req.method === 'DELETE') return await handleDeleteBook(res, user, id);
    }

    // Compatibility endpoints for existing frontend data model.
    if (url.pathname.match(/^\/api\/inventory\/books\/[^/]+$/)) {
      const bookId = url.pathname.split('/').pop();
      if (req.method === 'GET') {
        return sendJson(res, 200, { data: store.inventory.books[bookId] ?? null });
      }
      if (req.method === 'PUT') {
        const body = await readJson(req, res);
        if (!body) return;
        store.inventory.books[bookId] = body.data;
        appendAudit(user.email, 'inventory.book.updated', { bookId });
        await persist();
        return sendJson(res, 200, { ok: true });
      }
    }

    if (url.pathname.match(/^\/api\/inventory\/settings\/[^/]+$/)) {
      const key = url.pathname.split('/').pop();
      if (req.method === 'GET') return sendJson(res, 200, { data: store.inventory.settings[key] ?? null });
      if (req.method === 'PUT') {
        const body = await readJson(req, res);
        if (!body) return;
        store.inventory.settings[key] = body.data;
        appendAudit(user.email, 'inventory.settings.updated', { key });
        await persist();
        return sendJson(res, 200, { ok: true });
      }
    }

    if (url.pathname === '/api/inventory/catalog') {
      if (req.method === 'GET') return sendJson(res, 200, { data: store.inventory.catalog ?? null });
      if (req.method === 'PUT') {
        const body = await readJson(req, res);
        if (!body) return;
        store.inventory.catalog = body.data;
        appendAudit(user.email, 'inventory.catalog.updated');
        await persist();
        return sendJson(res, 200, { ok: true });
      }
    }

    sendJson(res, 404, { error: 'Not Found' });
  } catch (err) {
    console.error(err);
    sendJson(res, 500, { error: 'Internal Server Error' });
  }
});

if (process.env.NODE_ENV !== 'test') {
  server.listen(PORT, () => {
    console.log(`Backend listening on http://localhost:${PORT}`);
  });
}

function setCors(res) {
  res.setHeader('Access-Control-Allow-Origin', CORS_ORIGIN);
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization');
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
}

async function handleLogin(req, res) {
  const body = await readJson(req, res);
  if (!body) return;
  if (body.password !== ADMIN_PASSWORD) return sendJson(res, 401, { error: 'Invalid credentials' });

  const token = signToken({ email: 'admin@local', role: 'admin' });
  sendJson(res, 200, { token, user: { email: 'admin@local', role: 'admin' } });
}

function requireAuth(req, res) {
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Bearer ')) {
    sendJson(res, 401, { error: 'Missing bearer token' });
    return null;
  }
  const token = auth.slice('Bearer '.length);
  const payload = verifyToken(token);
  if (!payload) {
    sendJson(res, 401, { error: 'Invalid or expired token' });
    return null;
  }
  return payload;
}

function signToken(payload) {
  const exp = Date.now() + 1000 * 60 * 60 * 12;
  const body = Buffer.from(JSON.stringify({ ...payload, exp })).toString('base64url');
  const sig = crypto.createHmac('sha256', TOKEN_SECRET).update(body).digest('base64url');
  return `${body}.${sig}`;
}

function verifyToken(token) {
  const [body, sig] = token.split('.');
  if (!body || !sig) return null;
  const expectedSig = crypto.createHmac('sha256', TOKEN_SECRET).update(body).digest('base64url');
  if (!crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expectedSig))) return null;
  const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
  if (!payload.exp || Date.now() > payload.exp) return null;
  return payload;
}

async function handleCreateShippingProfile(req, res, user) {
  const body = await readJson(req, res);
  if (!body) return;
  const id = slug(body.name || `shipping-${Date.now()}`);
  const profile = {
    id,
    name: String(body.name || '').trim(),
    carrier: String(body.carrier || '').trim(),
    serviceLevel: String(body.serviceLevel || '').trim(),
    price: num(body.price),
    currency: body.currency || 'USD',
    estimatedDays: String(body.estimatedDays || '').trim(),
    region: String(body.region || '').trim(),
    active: body.active !== false,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  if (!profile.name) return sendJson(res, 400, { error: 'name is required' });
  store.shippingProfiles[id] = profile;
  appendAudit(user.email, 'shipping.create', { id });
  await persist();
  sendJson(res, 201, profile);
}

async function handleUpdateShippingProfile(req, res, user, id) {
  const current = store.shippingProfiles[id];
  if (!current) return sendJson(res, 404, { error: 'Shipping profile not found' });
  const body = await readJson(req, res);
  if (!body) return;
  store.shippingProfiles[id] = { ...current, ...body, id, updatedAt: new Date().toISOString() };
  appendAudit(user.email, 'shipping.update', { id });
  await persist();
  sendJson(res, 200, store.shippingProfiles[id]);
}

async function handleDeleteShippingProfile(res, user, id) {
  if (!store.shippingProfiles[id]) return sendJson(res, 404, { error: 'Shipping profile not found' });
  const inUse = Object.values(store.books).some((b) => b.shippingProfileId === id);
  if (inUse) return sendJson(res, 409, { error: 'Shipping profile is in use by a book' });
  delete store.shippingProfiles[id];
  appendAudit(user.email, 'shipping.delete', { id });
  await persist();
  sendJson(res, 200, { ok: true });
}

async function handleCreateAuthor(req, res, user) {
  const body = await readJson(req, res);
  if (!body) return;
  const id = slug(body.name || `author-${Date.now()}`);
  const author = {
    id,
    name: String(body.name || '').trim(),
    email: String(body.email || '').trim().toLowerCase(),
    bio: String(body.bio || '').trim(),
    website: String(body.website || '').trim(),
    social: body.social || {},
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  if (!author.name) return sendJson(res, 400, { error: 'name is required' });
  store.authors[id] = author;
  appendAudit(user.email, 'author.create', { id });
  await persist();
  sendJson(res, 201, author);
}

async function handleUpdateAuthor(req, res, user, id) {
  const current = store.authors[id];
  if (!current) return sendJson(res, 404, { error: 'Author not found' });
  const body = await readJson(req, res);
  if (!body) return;
  store.authors[id] = { ...current, ...body, id, updatedAt: new Date().toISOString() };
  appendAudit(user.email, 'author.update', { id });
  await persist();
  sendJson(res, 200, store.authors[id]);
}

async function handleDeleteAuthor(res, user, id) {
  if (!store.authors[id]) return sendJson(res, 404, { error: 'Author not found' });
  const inUse = Object.values(store.books).some((b) => (b.authorIds || []).includes(id));
  if (inUse) return sendJson(res, 409, { error: 'Author is in use by one or more books' });
  delete store.authors[id];
  appendAudit(user.email, 'author.delete', { id });
  await persist();
  sendJson(res, 200, { ok: true });
}

async function handleCreateBook(req, res, user) {
  const body = await readJson(req, res);
  if (!body) return;
  const id = slug(body.slug || body.title || `book-${Date.now()}`);
  if (store.books[id]) return sendJson(res, 409, { error: 'Book already exists' });
  const book = normalizeBook({ id, ...body });
  if (!book.title) return sendJson(res, 400, { error: 'title is required' });
  store.books[id] = book;
  appendAudit(user.email, 'book.create', { id });
  await persist();
  sendJson(res, 201, book);
}

async function handleUpdateBook(req, res, user, id) {
  const current = store.books[id];
  if (!current) return sendJson(res, 404, { error: 'Book not found' });
  const body = await readJson(req, res);
  if (!body) return;
  const book = normalizeBook({ ...current, ...body, id, photos: current.photos });
  store.books[id] = book;
  appendAudit(user.email, 'book.update', { id });
  await persist();
  sendJson(res, 200, book);
}

async function handleDeleteBook(res, user, id) {
  if (!store.books[id]) return sendJson(res, 404, { error: 'Book not found' });
  delete store.books[id];
  appendAudit(user.email, 'book.delete', { id });
  await persist();
  sendJson(res, 200, { ok: true });
}

async function handleAddBookPhoto(req, res, user, id) {
  const book = store.books[id];
  if (!book) return sendJson(res, 404, { error: 'Book not found' });
  const body = await readJson(req, res);
  if (!body) return;
  if (!Array.isArray(book.photos)) book.photos = [];
  if (book.photos.length >= 10) return sendJson(res, 409, { error: 'Maximum 10 photos allowed per book' });

  const photo = {
    id: crypto.randomUUID(),
    url: String(body.url || '').trim(),
    alt: String(body.alt || '').trim(),
    sortOrder: Number.isFinite(Number(body.sortOrder)) ? Number(body.sortOrder) : book.photos.length,
    createdAt: new Date().toISOString(),
  };
  if (!photo.url) return sendJson(res, 400, { error: 'url is required' });

  book.photos.push(photo);
  book.updatedAt = new Date().toISOString();
  appendAudit(user.email, 'book.photo.add', { id, photoId: photo.id });
  await persist();
  sendJson(res, 201, photo);
}

async function handleDeleteBookPhoto(res, user, bookId, photoId) {
  const book = store.books[bookId];
  if (!book) return sendJson(res, 404, { error: 'Book not found' });
  const before = book.photos?.length || 0;
  book.photos = (book.photos || []).filter((p) => p.id !== photoId);
  if (book.photos.length === before) return sendJson(res, 404, { error: 'Photo not found' });
  book.updatedAt = new Date().toISOString();
  appendAudit(user.email, 'book.photo.delete', { id: bookId, photoId });
  await persist();
  sendJson(res, 200, { ok: true });
}

async function handleUpdateWebsiteSettings(req, res, user) {
  const body = await readJson(req, res);
  if (!body) return;
  store.websiteSettings = {
    ...store.websiteSettings,
    ...body,
    updatedAt: new Date().toISOString(),
  };
  appendAudit(user.email, 'settings.website.update');
  await persist();
  sendJson(res, 200, store.websiteSettings);
}

function normalizeBook(raw) {
  return {
    id: raw.id,
    title: str(raw.title),
    subtitle: str(raw.subtitle),
    isbn: str(raw.isbn),
    sku: str(raw.sku),
    publicationDate: str(raw.publicationDate),
    format: str(raw.format),
    status: str(raw.status || 'draft'),
    language: str(raw.language || 'en'),
    pageCount: int(raw.pageCount),
    listPrice: num(raw.listPrice),
    salePrice: num(raw.salePrice),
    currency: str(raw.currency || 'USD'),
    inventoryCount: int(raw.inventoryCount),
    lowStockThreshold: int(raw.lowStockThreshold),
    shippingProfileId: str(raw.shippingProfileId),
    authorIds: Array.isArray(raw.authorIds) ? raw.authorIds : [],
    genres: Array.isArray(raw.genres) ? raw.genres : [],
    tags: Array.isArray(raw.tags) ? raw.tags : [],
    seoTitle: str(raw.seoTitle),
    seoDescription: str(raw.seoDescription),
    featured: Boolean(raw.featured),
    photos: Array.isArray(raw.photos) ? raw.photos.slice(0, 10) : [],
    acceptedMethods: Array.isArray(raw.acceptedMethods) ? raw.acceptedMethods : ['stripe', 'paypal', 'interac', 'cash_card'],
    useGlobalMethods: raw.useGlobalMethods !== undefined ? Boolean(raw.useGlobalMethods) : true,
    shipLength: raw.shipLength !== undefined && raw.shipLength !== null ? num(raw.shipLength) : null,
    shipWidth: raw.shipWidth !== undefined && raw.shipWidth !== null ? num(raw.shipWidth) : null,
    shipHeight: raw.shipHeight !== undefined && raw.shipHeight !== null ? num(raw.shipHeight) : null,
    shipDimUnit: str(raw.shipDimUnit || 'in'),
    shipWeight: raw.shipWeight !== undefined && raw.shipWeight !== null ? num(raw.shipWeight) : null,
    shipWeightUnit: str(raw.shipWeightUnit || 'lb'),
    createdAt: raw.createdAt || new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
}

function buildDashboardStats() {
  const books = Object.values(store.books);

  // ⚡ Bolt Optimization: Loop Fusion
  // Combined one .reduce() and two .filter() calls into a single loop to reduce iteration passes and eliminate intermediate arrays
  let totalInventory = 0;
  let lowStockBooks = 0;
  let featuredBooks = 0;

  for (const b of books) {
    const invCount = Number(b.inventoryCount) || 0;
    const threshold = Number(b.lowStockThreshold) || 0;

    totalInventory += invCount;
    if (invCount <= threshold) lowStockBooks++;
    if (b.featured) featuredBooks++;
  }

  return {
    books: books.length,
    authors: Object.keys(store.authors).length,
    shippingProfiles: Object.keys(store.shippingProfiles).length,
    totalInventory,
    lowStockBooks,
    featuredBooks,
    updatedAt: new Date().toISOString(),
  };
}

function handleGetById(res, collection, id, label) {
  const record = collection[id];
  if (!record) return sendJson(res, 404, { error: `${label} not found` });
  sendJson(res, 200, record);
}

function appendAudit(actor, action, metadata = {}) {
  store.auditLog.push({
    id: crypto.randomUUID(),
    actor,
    action,
    metadata,
    at: new Date().toISOString(),
  });
  if (store.auditLog.length > 1000) {
    store.auditLog = store.auditLog.slice(-1000);
  }
}

function ensureDataFile() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (!fs.existsSync(DATA_FILE)) {
    fs.writeFileSync(DATA_FILE, JSON.stringify(defaultStore(), null, 2));
  }
}

function readStore() {
  const content = fs.readFileSync(DATA_FILE, 'utf8');
  const parsed = JSON.parse(content);
  return { ...defaultStore(), ...parsed };
}

let _writeQueue = Promise.resolve();
async function persist() {
  const data = JSON.stringify(store, null, 2);
  const task = _writeQueue.then(() => fs.promises.writeFile(DATA_FILE, data)).catch(err => {
    console.error('Failed to write store.json:', err);
  });
  _writeQueue = task;
  await task;
}

function defaultStore() {
  return {
    books: {},
    authors: {},
    shippingProfiles: {},
    websiteSettings: {
      siteName: 'Lyricalmyrical Books',
      seo: { titleTemplate: '%s · Lyricalmyrical Books', defaultDescription: '' },
      merchandising: { featuredCollectionTitle: 'Featured Books', showBadges: true },
      announcements: [],
      updatedAt: new Date().toISOString(),
    },
    auditLog: [],
    inventory: {
      books: {},
      settings: {},
      catalog: null,
    },
  };
}

async function readJson(req, res) {
  const chunks = [];
  for await (const chunk of req) chunks.push(chunk);
  const raw = Buffer.concat(chunks).toString('utf8');
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    sendJson(res, 400, { error: 'Invalid JSON body' });
    return null;
  }
}

function sendJson(res, code, payload) {
  res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
  res.end(JSON.stringify(payload));
}

function loadEnv(file) {
  if (!fs.existsSync(file)) return;
  const rows = fs.readFileSync(file, 'utf8').split('\n');
  for (const row of rows) {
    const line = row.trim();
    if (!line || line.startsWith('#')) continue;
    const idx = line.indexOf('=');
    if (idx === -1) continue;
    const key = line.slice(0, idx).trim();
    const value = line.slice(idx + 1).trim();
    if (!process.env[key]) process.env[key] = value;
  }
}

function str(v) { return String(v ?? '').trim(); }
function int(v) { const n = Number(v); return Number.isFinite(n) ? Math.trunc(n) : 0; }
function num(v) { const n = Number(v); return Number.isFinite(n) ? n : 0; }
function slug(v) {
  return String(v || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '') || crypto.randomUUID();
}

export { normalizeBook, buildDashboardStats, store, defaultStore };
