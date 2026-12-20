// Lazy-loaded Folio screen: Settings › Cloud services
// Manages the zero-Apps-Script Firebase Cloud Functions v2 backend:
//   - Instant per-feature routing switches (Cloud vs legacy Apps Script)
//   - One-click Google Account OAuth for Gmail & Open Call
//   - Google Sheet ID, service-account sharing email, and outbox controls
//   - One-time PLAID_ITEMS migration (preserves itemIds so zero lines duplicate)
//   - Non-secret Cloud Config (AI models, Plaid env, mail provider, promo rules)
//   - Secret Manager readiness checklist (never displays secret values)
import { escapeHtml } from '../lib/html.js';
import { isTestProfileActive } from '../lib/test-profile.js';
import {
  BACKEND_FEATURES,
  GOOGLE_AUTH_URL,
  callCloud,
  extractSpreadsheetId,
  loadBackendRoutes,
} from '../lib/cloud-api.js';

function toast(msg, kind) {
  if (typeof window.showToast === 'function') window.showToast(msg, kind);
}

function pill(ok, yesLabel = 'Ready', noLabel = 'Not set') {
  return `<span class="tc-service-status ${ok ? 'tc-status-ok' : 'tc-status-warn'}">${escapeHtml(ok ? yesLabel : noLabel)}</span>`;
}

async function fetchOAuthUrl(op = 'start') {
  const token = typeof window._fbGetIdToken === 'function' ? await window._fbGetIdToken() : '';
  if (!token) throw new Error('Sign in as publisher first.');
  const path = op === 'disconnect' ? `${GOOGLE_AUTH_URL}/disconnect` : GOOGLE_AUTH_URL;
  const res = await fetch(path, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ op }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.ok) throw new Error(data.error || `Request failed (${res.status})`);
  return data;
}

async function renderCloudServices() {
  const host = document.getElementById('cs-body');
  if (!host) return;
  host.innerHTML = '<div class="card"><p class="section-subcopy">Loading cloud status…</p></div>';

  const inTestProfile = isTestProfileActive();
  let aiError = '';
  let sheetError = '';
  const [rawRoutes, rawCfg, oauthStatus, aiStatus, sheetStatus] = await Promise.all([
    loadBackendRoutes().catch(() => ({})),
    window._fbReadCloudConfig?.().catch(() => ({})) || {},
    window._fbReadOpsState?.('googleOAuthStatus').catch(() => null),
    inTestProfile ? null : callCloud('money', 'aistatus').catch((err) => { aiError = err?.message || 'Unavailable'; return null; }),
    inTestProfile ? null : callCloud('sheets', 'status').catch((err) => { sheetError = err?.message || 'Unavailable'; return null; }),
  ]);

  const routes = rawRoutes && typeof rawRoutes === 'object' ? rawRoutes : {};
  const cfg = rawCfg && typeof rawCfg === 'object' ? rawCfg : {};

  const googleConnected = Boolean(oauthStatus?.connected);
  const activeSa = sheetStatus?.serviceAccount || '';
  const mailMode = aiStatus?.mailMode || 'gmail';
  const mailStatusRow = mailMode === 'transactional'
    ? `<div class="settings-home-row" style="cursor:default"><span class="settings-home-text"><span class="settings-home-title">Transactional mail key</span></span>${pill(Boolean(aiStatus?.mailConfigured))}</div>`
    : `<div class="settings-home-row" style="cursor:default"><span class="settings-home-text"><span class="settings-home-title">Email delivery (Gmail OAuth)</span><span class="settings-home-sub">No MAIL_API_KEY needed — uses your connected shop Gmail account.</span></span>${inTestProfile ? pill(false, 'Connected', 'Test mode') : pill(googleConnected, 'Connected', 'Connect Google')}</div>`;
  const testNoticeHtml = inTestProfile
    ? `<div class="card" style="margin-bottom:14px">
        <h3>Test Profile active</h3>
        <p class="section-subcopy" style="margin:4px 0 0">Live Cloud Functions aren’t called in the Test Profile so your real shop stays safe. Switch back to your main shop profile to connect Google, share your Sheet, or check live Cloud status.</p>
      </div>`
    : '';
  const routesHtml = BACKEND_FEATURES.map((f) => {
    const onCloud = routes[f.key] === 'cloud';
    return `
      <div class="settings-home-row" style="cursor:default">
        <span class="settings-home-text">
          <span class="settings-home-title">${escapeHtml(f.label)}</span>
          <span class="settings-home-sub">${escapeHtml(f.hint)}</span>
        </span>
        <button type="button" class="btn sm ${onCloud ? 'gold' : ''}" data-cs-route="${escapeHtml(f.key)}" data-cs-next="${onCloud ? 'appsScript' : 'cloud'}">
          ${onCloud ? 'Firebase Cloud' : 'Legacy Script'}
        </button>
      </div>`;
  }).join('');

  host.innerHTML = `
    ${testNoticeHtml}
    <div class="card" style="margin-bottom:14px">
      <h3>Feature routing &amp; instant rollback</h3>
      <p class="section-subcopy">Switch each part over to Firebase Cloud Functions once its keys are ready. You can switch any feature back to the legacy script at any time.</p>
      <div class="settings-home-list" style="margin-top:10px">${routesHtml}</div>
    </div>

    <div class="card" style="margin-bottom:14px">
      <div style="display:flex;justify-content:space-between;align-items:center;gap:12px;flex-wrap:wrap">
        <div>
          <h3 style="margin:0">Google account (Gmail &amp; Open Call)</h3>
          <p class="section-subcopy" style="margin:4px 0 0">${googleConnected
            ? `Connected as ${escapeHtml(oauthStatus.email || 'publisher')}`
            : 'Not connected yet — connect once to replace browser Gmail popups and Apps Script sweeps.'}</p>
          ${oauthStatus?.lastError ? `<p class="section-subcopy" style="color:var(--danger,#b91c1c);margin:4px 0 0">${escapeHtml(oauthStatus.lastError)}</p>` : ''}
        </div>
        <div style="display:flex;gap:8px;align-items:center">
          ${pill(googleConnected, 'Connected', 'Disconnected')}
          ${googleConnected
            ? '<button type="button" class="btn sm" id="cs-google-disconnect">Disconnect</button>'
            : '<button type="button" class="btn sm gold" id="cs-google-connect">Connect Google</button>'}
        </div>
      </div>
    </div>

    <div class="card" style="margin-bottom:14px">
      <h3>Google Sheet &amp; outbox</h3>
      <p class="section-subcopy">Share your spreadsheet as <strong>Editor</strong> with the service account below, then paste your Sheet URL. No script needs to be pasted into the Sheet.</p>
      <div class="form-group" style="margin-top:10px">
        <label for="cs-sa-email">Active runtime service account email</label>
        <div style="display:flex;gap:8px">
          <input id="cs-sa-email" readonly value="${escapeHtml(activeSa)}" placeholder="${escapeHtml(inTestProfile ? 'Switch to your main shop profile to view' : (sheetError ? `Could not load (${sheetError})` : 'Unavailable — deploy sheets function'))}">
          <button type="button" class="btn sm" id="cs-copy-sa" ${activeSa ? '' : 'disabled'}>Copy</button>
        </div>
        ${activeSa && !sheetStatus?.dedicatedSaEnabled ? '<p class="section-subcopy" style="margin:4px 0 0">Currently using the default Compute Engine account. Switch to a dedicated least-privilege account later if you want tighter permissions.</p>' : ''}
      </div>
      <div class="form-group">
        <label for="cs-sheet-url">Google Sheet URL or ID</label>
        <input id="cs-sheet-url" placeholder="https://docs.google.com/spreadsheets/d/..." value="${escapeHtml(cfg.spreadsheetUrl || cfg.spreadsheetId || '')}">
      </div>
      <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center">
        <button type="button" class="btn sm gold" id="cs-sheet-save">Save &amp; verify Sheet</button>
        <button type="button" class="btn sm" id="cs-outbox-drain">Sync pending (${sheetStatus ? Number(sheetStatus.pending || 0) : '—'})</button>
        <button type="button" class="btn sm" id="cs-outbox-retry">Retry failed (${sheetStatus ? Number(sheetStatus.failed || 0) : '—'})</button>
      </div>
    </div>

    <div class="card" style="margin-bottom:14px">
      <h3>Move existing bank connections (one-time)</h3>
      <p class="section-subcopy">Paste the <code>PLAID_ITEMS</code> value from Apps Script › Project Settings › Script Properties once. Existing bank IDs stay identical so no transactions are duplicated.</p>
      <div class="form-group" style="margin-top:10px">
        <label for="cs-plaid-json">PLAID_ITEMS JSON</label>
        <textarea id="cs-plaid-json" rows="3" placeholder='[{"itemId":"...","token":"access-...","institution":"..."}]'></textarea>
      </div>
      <button type="button" class="btn sm gold" id="cs-plaid-import">Move bank connections</button>
    </div>

    <div class="card" style="margin-bottom:14px">
      <h3>Cloud settings (non-secret)</h3>
      <div class="g2">
        <div class="form-group"><label for="cs-gemini-model">Gemini model</label><input id="cs-gemini-model" value="${escapeHtml(cfg.geminiModel || 'gemini-3.8-flash')}"></div>
        <div class="form-group"><label for="cs-or-model">OpenRouter backup model</label><input id="cs-or-model" value="${escapeHtml(cfg.openRouterModel || 'openrouter/free')}"></div>
        <div class="form-group"><label for="cs-plaid-env">Plaid environment</label>
          <select id="cs-plaid-env">
            <option value="production" ${cfg.plaidEnv !== 'sandbox' ? 'selected' : ''}>Production</option>
            <option value="sandbox" ${cfg.plaidEnv === 'sandbox' ? 'selected' : ''}>Sandbox</option>
          </select>
        </div>
        <div class="form-group"><label for="cs-mail-provider">Mail provider</label>
          <select id="cs-mail-provider">
            <option value="" ${!cfg.mailProvider ? 'selected' : ''}>Gmail API (default)</option>
            ${['resend', 'brevo', 'sendgrid', 'mailgun', 'postmark'].map((p) => `<option value="${p}" ${cfg.mailProvider === p ? 'selected' : ''}>${p}</option>`).join('')}
          </select>
          ${mailMode !== 'transactional' ? '<p class="section-subcopy" style="margin:4px 0 0">Gmail OAuth is active. Third-party providers only take effect if <code>MAIL_API_KEY</code> and <code>USE_TRANSACTIONAL_MAIL=true</code> are configured on the backend.</p>' : ''}
        </div>
        <div class="form-group"><label for="cs-mail-from">From email</label><input id="cs-mail-from" value="${escapeHtml(cfg.mailFrom || '')}"></div>
        <div class="form-group"><label for="cs-mail-name">From name</label><input id="cs-mail-name" value="${escapeHtml(cfg.mailFromName || 'Lyricalmyrical Inventory')}"></div>
        <div class="form-group"><label for="cs-mail-domain">Mailgun domain (optional)</label><input id="cs-mail-domain" value="${escapeHtml(cfg.mailDomain || '')}"></div>
        <div class="form-group"><label for="cs-mail-region">Mailgun region</label>
          <select id="cs-mail-region">
            <option value="" ${cfg.mailRegion !== 'eu' ? 'selected' : ''}>US</option>
            <option value="eu" ${cfg.mailRegion === 'eu' ? 'selected' : ''}>EU</option>
          </select>
        </div>
      </div>
      <button type="button" class="btn sm gold" id="cs-save-cfg">Save cloud settings</button>
    </div>

    <div class="card">
      <h3>Secret Manager checklist</h3>
      <p class="section-subcopy">Keys live only in Google Cloud Secret Manager — never in this browser.</p>
      <div class="settings-home-list" style="margin-top:8px">
        <div class="settings-home-row" style="cursor:default"><span class="settings-home-text"><span class="settings-home-title">Functions deployed</span>${aiError ? `<span class="settings-home-sub">${escapeHtml(aiError)}</span>` : ''}</span>${inTestProfile ? pill(false, 'Live', 'Test mode') : pill(Boolean(aiStatus), 'Live', 'Check failed')}</div>
        <div class="settings-home-row" style="cursor:default"><span class="settings-home-text"><span class="settings-home-title">Gemini receipt AI key</span></span>${pill(Boolean(aiStatus?.receiptAi?.geminiApiKey))}</div>
        <div class="settings-home-row" style="cursor:default"><span class="settings-home-text"><span class="settings-home-title">OpenRouter backup key</span></span>${pill(Boolean(aiStatus?.receiptAi?.openRouterApiKey))}</div>
        <div class="settings-home-row" style="cursor:default"><span class="settings-home-text"><span class="settings-home-title">Plaid credentials</span></span>${pill(Boolean(aiStatus?.plaidConfigured))}</div>
        ${mailStatusRow}
      </div>
    </div>
  `;

  host.querySelectorAll('[data-cs-route]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const feature = btn.dataset.csRoute;
      const next = btn.dataset.csNext;
      try {
        await window._fbSaveBackendRoutes({ [feature]: next });
        toast(`Switched ${feature} to ${next === 'cloud' ? 'Firebase Cloud' : 'Legacy Script'}`);
        void renderCloudServices();
      } catch (err) {
        toast(`Could not update route: ${err.message}`, 'err');
      }
    });
  });

  host.querySelector('#cs-copy-sa')?.addEventListener('click', async () => {
    if (!activeSa) return;
    try {
      await navigator.clipboard.writeText(activeSa);
      toast('Copied service account email');
    } catch { toast('Copy the email manually from the box', 'warn'); }
  });

  host.querySelector('#cs-google-connect')?.addEventListener('click', async () => {
    try {
      const { url } = await fetchOAuthUrl('start');
      window.open(url, '_blank', 'noopener');
    } catch (err) { toast(err.message, 'err'); }
  });

  host.querySelector('#cs-google-disconnect')?.addEventListener('click', async () => {
    try {
      await fetchOAuthUrl('disconnect');
      toast('Disconnected Google account');
      void renderCloudServices();
    } catch (err) { toast(err.message, 'err'); }
  });

  host.querySelector('#cs-sheet-save')?.addEventListener('click', async () => {
    const raw = host.querySelector('#cs-sheet-url')?.value || '';
    const spreadsheetId = extractSpreadsheetId(raw);
    if (!spreadsheetId) { toast('Paste a valid Google Sheet URL or ID', 'warn'); return; }
    try {
      await window._fbSaveCloudConfig({ spreadsheetId, spreadsheetUrl: raw.trim() });
      const check = await callCloud('sheets', 'verify', { spreadsheetId });
      toast(`✓ Connected to "${check.sheetName}"`);
      void renderCloudServices();
    } catch (err) { toast(`Sheet check failed: ${err.message}`, 'err'); }
  });

  host.querySelector('#cs-outbox-drain')?.addEventListener('click', async () => {
    try {
      const out = await callCloud('sheets', 'drain');
      toast(out.drained ? `✓ Synced ${out.drained} row(s) to Sheet` : 'No pending rows to sync');
      void renderCloudServices();
    } catch (err) { toast(err.message, 'err'); }
  });

  host.querySelector('#cs-outbox-retry')?.addEventListener('click', async () => {
    try {
      const out = await callCloud('sheets', 'retryFailed');
      toast(`Queued ${out.reset || 0} failed row(s) for retry`);
      void renderCloudServices();
    } catch (err) { toast(err.message, 'err'); }
  });

  host.querySelector('#cs-plaid-import')?.addEventListener('click', async () => {
    const input = host.querySelector('#cs-plaid-json');
    const itemsJson = String(input?.value || '').trim();
    if (!itemsJson) { toast('Paste your PLAID_ITEMS value first', 'warn'); return; }
    try {
      const out = await callCloud('money', 'plaid', { op: 'importItems', itemsJson });
      if (!out.ok) throw new Error(out.error || 'Import failed');
      if (input) input.value = '';
      toast(`✓ Moved ${out.imported} bank connection(s) safely`);
    } catch (err) { toast(err.message, 'err'); }
  });

  host.querySelector('#cs-save-cfg')?.addEventListener('click', async () => {
    try {
      await window._fbSaveCloudConfig({
        geminiModel: host.querySelector('#cs-gemini-model')?.value.trim() || 'gemini-3.8-flash',
        openRouterModel: host.querySelector('#cs-or-model')?.value.trim() || 'openrouter/free',
        plaidEnv: host.querySelector('#cs-plaid-env')?.value || 'production',
        mailProvider: host.querySelector('#cs-mail-provider')?.value || '',
        mailFrom: host.querySelector('#cs-mail-from')?.value.trim() || '',
        mailFromName: host.querySelector('#cs-mail-name')?.value.trim() || 'Lyricalmyrical Inventory',
        mailDomain: host.querySelector('#cs-mail-domain')?.value.trim() || '',
        mailRegion: host.querySelector('#cs-mail-region')?.value || '',
      });
      toast('Saved cloud settings');
    } catch (err) { toast(err.message, 'err'); }
  });
}

export { renderCloudServices };
