// The Apps Script web app no longer answers anonymous callers: every request
// except the plain health check carries the signed-in user's Firebase ID token
// (GET: ?idToken=..., POST: a top-level "idToken" field in the JSON body).
// Rather than touch each of the ~30 call sites, one wrapper around fetch adds
// the token to any request aimed at an Apps Script web-app address.
const GAS_HOSTS = new Set(['script.google.com', 'script.googleusercontent.com']);

export function isGasUrl(input) {
  try {
    const u = new URL(typeof input === 'string' ? input : input && input.url, 'https://invalid.example/');
    return u.protocol === 'https:' && GAS_HOSTS.has(u.hostname);
  } catch (_) { return false; }
}

// Returns [input, init] with the token attached. Leaves non-Apps-Script
// requests, token-less calls and bodies that already carry a token untouched.
export function withGasToken(input, init, token) {
  if (!token || !isGasUrl(input)) return [input, init];
  const urlStr = typeof input === 'string' ? input : (input && input.url ? String(input.url) : String(input));
  const method = String((init && init.method) || (typeof input === 'object' && input && input.method) || 'GET').toUpperCase();
  if (method === 'GET') {
    if (/[?&]idToken=/.test(urlStr)) return [input, init];
    // The bare health/capabilities GET stays anonymous.
    if (!/[?&]action=/.test(urlStr)) return [input, init];
    const nextUrl = urlStr + (urlStr.includes('?') ? '&' : '?') + 'idToken=' + encodeURIComponent(token);
    if (typeof input === 'string') return [nextUrl, init];
    if (typeof Request !== 'undefined' && input instanceof Request) return [new Request(nextUrl, input), init];
    return [nextUrl, init];
  }
  const body = init && init.body;
  const trimmed = typeof body === 'string' ? body.trimStart() : '';
  if (method === 'POST' && trimmed.length > 2 && trimmed[0] === '{' && trimmed[1] === '"') {
    // Our key goes first, so a body that already carries its own idToken
    // (receipt finder) keeps it: JSON.parse takes the last duplicate.
    return [input, { ...init, body: '{"idToken":' + JSON.stringify(token) + ',' + trimmed.slice(1) }];
  }
  return [input, init];
}

export function installGasAuth(getToken, target = globalThis) {
  if (!target.fetch || /** @type {any} */ (target.fetch).__gasAuth) return;
  const original = target.fetch.bind(target);
  const wrapped = async function (input, init) {
    if (isGasUrl(input)) {
      let token = '';
      try { token = await getToken(); } catch (_) { token = ''; }
      [input, init] = withGasToken(input, init, token);
    }
    return original(input, init);
  };
  wrapped.__gasAuth = true;
  target.fetch = wrapped;
}
