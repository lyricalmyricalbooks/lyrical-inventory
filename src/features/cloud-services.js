// Lazy-loaded Folio screen: Settings › Cloud services
// Manages the Firebase Cloud Functions v2 backend:
//   - Top status summary strip (Google account, Cloud Sheet, Email, Backend keys)
//   - One-click Google Account OAuth for Gmail & Open Call
//   - Google Sheet ID, service-account sharing email, and outbox controls
//   - Non-secret Cloud settings (server-side AI models, Plaid env, mail provider)
//   - Secret Manager readiness checklist (never displays secret values)
//   - Collapsed Advanced / legacy drawer: per-feature rollback switches & PLAID_ITEMS import
import '../styles/pages/cloud-services.css';
import { escapeHtml } from '../lib/html.js';
import { moreIconHtml } from '../lib/more-icons.js';
import { isTestProfileActive } from '../lib/test-profile.js';
import {
  BACKEND_FEATURES,
  GOOGLE_AUTH_URL,
  callCloud,
  extractSpreadsheetId,
  loadBackendRoutes,
} from '../lib/cloud-api.js';
import { cloud } from '../data/cloud.js';

function toast(msg, kind) {
  if (typeof window.showToast === 'function') window.showToast(msg, kind);
}

function pill(state, label) {
  const tone = state === 'ok' ? 'is-ready' : state === 'warn' ? 'is-attention' : 'is-idle';
  return `<span class="tc-service-status ${tone}">${escapeHtml(label)}</span>`;
}

async function fetchOAuthUrl(op = 'start') {
  const token = typeof cloud.getIdToken === 'function' ? await cloud.getIdToken() : '';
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

function syncMailFieldVisibility(host) {
  const provider = host.querySelector('#cs-mail-provider')?.value || '';
  const hasThirdParty = Boolean(provider);
  const isMailgun = provider === 'mailgun';
  host.querySelectorAll('[data-cs-mail-extra]').forEach((el) => {
    el.hidden = !hasThirdParty;
  });
  host.querySelectorAll('[data-cs-mailgun-extra]').forEach((el) => {
    el.hidden = !isMailgun;
  });
}

async function renderCloudServices() {
  const host = document.getElementById('cs-body');
  if (!host) return;
  const wasAdvancedOpen = Boolean(host.querySelector('#cs-advanced-legacy')?.open);
  host.innerHTML = '<div class="cs-card"><p class="cs-card-lead">Loading cloud status…</p></div>';

  const inTestProfile = isTestProfileActive();
  let aiError = '';
  let sheetError = '';
  const [rawRoutes, rawCfg, oauthStatus, aiStatus, sheetStatus] = await Promise.all([
    loadBackendRoutes().catch(() => ({})),
    cloud.readCloudConfig?.().catch(() => null),
    cloud.readOpsState?.('googleOAuthStatus').catch(() => null),
    inTestProfile ? null : callCloud('money', 'aistatus').catch((err) => { aiError = err?.message || 'Unavailable'; return null; }),
    inTestProfile ? null : callCloud('sheets', 'status').catch((err) => { sheetError = err?.message || 'Unavailable'; return null; }),
  ]);

  const routes = rawRoutes && typeof rawRoutes === 'object' ? rawRoutes : {};
  const cfg = rawCfg || {};

  const googleConnected = Boolean(oauthStatus?.connected);
  const sheetLinked = Boolean(cfg.spreadsheetId || cfg.spreadsheetUrl);
  const activeSa = sheetStatus?.serviceAccount || '';
  const mailMode = aiStatus?.mailMode || 'gmail';
  const mailProvider = cfg.mailProvider || '';
  const showMailExtra = Boolean(mailProvider);
  const showMailgunExtra = mailProvider === 'mailgun';
  const cloudCount = BACKEND_FEATURES.filter((f) => routes[f.key] === 'cloud').length;

  const vertexActive = Boolean(aiStatus?.vertex?.enabled && aiStatus?.vertex?.model);
  const receiptReady = vertexActive || Boolean(aiStatus?.receiptAi?.geminiApiKey || aiStatus?.receiptAi?.openRouterApiKey);
  const sheetProblem = Boolean(sheetError || sheetStatus?.failed || sheetStatus?.lastError);

  const { summaryHtml, testNoticeHtml, mailStatusRow, routesHtml } = statusPieces({ inTestProfile, sheetError, oauthStatus, aiStatus, sheetStatus, routes, googleConnected, sheetLinked, mailMode, mailProvider, vertexActive, receiptReady, sheetProblem });

  drawCloudServices({ host, wasAdvancedOpen, inTestProfile, aiError, sheetError, oauthStatus, aiStatus, sheetStatus, cfg, googleConnected, sheetLinked, activeSa, mailMode, mailProvider, showMailExtra, showMailgunExtra, cloudCount, vertexActive, summaryHtml, testNoticeHtml, mailStatusRow, routesHtml });

  wireCloudServices(host, activeSa);
}

/** Draws the page. */
function drawCloudServices({ host, wasAdvancedOpen, inTestProfile, aiError, sheetError, oauthStatus, aiStatus, sheetStatus, cfg, googleConnected, sheetLinked, activeSa, mailMode, mailProvider, showMailExtra, showMailgunExtra, cloudCount, vertexActive, summaryHtml, testNoticeHtml, mailStatusRow, routesHtml }) {
  host.innerHTML = `
    <div class="cs-stack">
      ${testNoticeHtml}
      ${summaryHtml}

      <div class="cs-card">
        <div class="cs-head">
          <div class="cs-head-copy">
            <h3>Google account</h3>
            <p class="cs-card-lead">${googleConnected
              ? `Connected as ${escapeHtml(oauthStatus.email || 'publisher')}.`
              : 'Connect once to scan receipts, answer Open Call and send email.'}</p>
            ${oauthStatus?.lastError ? `<p class="cs-error">${escapeHtml(oauthStatus.lastError)}</p>` : ''}
          </div>
          <div class="cs-head-actions">
            ${pill(inTestProfile ? 'idle' : googleConnected ? 'ok' : 'warn', inTestProfile ? 'Test mode' : googleConnected ? 'Connected' : 'Disconnected')}
            ${googleConnected
              ? '<button type="button" class="btn sm" id="cs-google-disconnect">Disconnect</button>'
              : '<button type="button" class="btn sm gold" id="cs-google-connect">Connect Google</button>'}
          </div>
        </div>
      </div>

      <div class="cs-card">
        <div class="cs-head">
          <div class="cs-head-copy">
            <h3>Google Sheet sync</h3>
          </div>
          <button type="button" class="btn sm" data-action="settings.open" data-part="sync">Open Sync log</button>
        </div>
        <details class="cs-details is-inner" ${sheetLinked ? '' : 'open'}>
          <summary class="cs-details-summary">
            <span class="cs-details-title"><strong>${sheetLinked ? 'Check or change Sheet' : 'Connect a Sheet'}</strong></span>
            <span class="cs-details-chev" aria-hidden="true">›</span>
          </summary>
          <div class="cs-details-body">
          <p class="cs-card-lead">Share your sheet with this address as an Editor, then paste its link.</p>
        <div class="cs-form-stack">
          <div class="form-group">
            <label for="cs-sa-email">Share with this address</label>
            <div class="cs-input-row">
              <input id="cs-sa-email" readonly value="${escapeHtml(activeSa)}" placeholder="${escapeHtml(inTestProfile ? 'Switch to your main shop profile to view' : (sheetError ? `Could not load (${sheetError})` : 'Unavailable — deploy sheets function'))}">
              <button type="button" class="btn sm" id="cs-copy-sa" ${activeSa ? '' : 'disabled'}>Copy</button>
            </div>
            ${activeSa && !sheetStatus?.dedicatedSaEnabled ? '<p class="cs-note">Currently using the default Compute Engine account. Switch to a dedicated least-privilege account later if you want tighter permissions.</p>' : ''}
          </div>
          <div class="form-group">
            <label for="cs-sheet-url">Google Sheet URL or ID</label>
            <input id="cs-sheet-url" placeholder="https://docs.google.com/spreadsheets/d/..." value="${escapeHtml(cfg.spreadsheetUrl || cfg.spreadsheetId || '')}">
          </div>
        </div>
        <div class="cs-actions">
          <button type="button" class="btn sm gold" id="cs-sheet-save">Verify &amp; save Sheet</button>
        </div>
          </div>
        </details>
        <div class="cs-actions">
          <button type="button" class="btn sm" id="cs-outbox-drain" ${sheetStatus?.pending ? '' : 'hidden'}>Sync pending (${sheetStatus ? Number(sheetStatus.pending || 0) : '—'})</button>
          <button type="button" class="btn sm" id="cs-outbox-retry" ${sheetStatus?.failed ? '' : 'hidden'}>Retry failed (${sheetStatus ? Number(sheetStatus.failed || 0) : '—'})</button>
        </div>
      </div>

      <details class="cs-details">
        <summary class="cs-details-summary">
          <span class="cs-details-title"><strong>Bank, email and AI settings</strong><span>Manage providers and backup models</span></span>
          <span class="cs-details-chev" aria-hidden="true">›</span>
        </summary>
        <div class="cs-details-body">
        <div class="cs-grid">
          <div class="form-group"><label for="cs-gemini-model">Server Gemini model</label><input id="cs-gemini-model" value="${escapeHtml(cfg.geminiModel || 'gemini-3.8-flash')}"></div>
          <div class="form-group"><label for="cs-or-model">Server OpenRouter backup model</label><input id="cs-or-model" value="${escapeHtml(cfg.openRouterModel || 'openrouter/free')}"></div>
          <div class="form-group"><label for="cs-plaid-env">Plaid environment</label>
            <select id="cs-plaid-env">
              <option value="production" ${cfg.plaidEnv !== 'sandbox' ? 'selected' : ''}>Production</option>
              <option value="sandbox" ${cfg.plaidEnv === 'sandbox' ? 'selected' : ''}>Sandbox</option>
            </select>
          </div>
          <div class="form-group"><label for="cs-mail-provider">Mail provider</label>
            <select id="cs-mail-provider">
              <option value="" ${!mailProvider ? 'selected' : ''}>Gmail API (default)</option>
              ${['resend', 'brevo', 'sendgrid', 'mailgun', 'postmark'].map((p) => `<option value="${p}" ${mailProvider === p ? 'selected' : ''}>${p}</option>`).join('')}
            </select>
            ${mailMode !== 'transactional' ? '<p class="cs-note">Gmail OAuth is active. Pick a third-party provider only if <code>MAIL_API_KEY</code> and <code>USE_TRANSACTIONAL_MAIL=true</code> are configured on the backend.</p>' : ''}
          </div>
          <div class="form-group" data-cs-mail-extra ${showMailExtra ? '' : 'hidden'}><label for="cs-mail-from">From email</label><input id="cs-mail-from" value="${escapeHtml(cfg.mailFrom || '')}"></div>
          <div class="form-group" data-cs-mail-extra ${showMailExtra ? '' : 'hidden'}><label for="cs-mail-name">From name</label><input id="cs-mail-name" value="${escapeHtml(cfg.mailFromName || 'Lyricalmyrical Inventory')}"></div>
          <div class="form-group" data-cs-mailgun-extra ${showMailgunExtra ? '' : 'hidden'}><label for="cs-mail-domain">Mailgun domain</label><input id="cs-mail-domain" value="${escapeHtml(cfg.mailDomain || '')}"></div>
          <div class="form-group" data-cs-mailgun-extra ${showMailgunExtra ? '' : 'hidden'}><label for="cs-mail-region">Mailgun region</label>
            <select id="cs-mail-region">
              <option value="" ${cfg.mailRegion !== 'eu' ? 'selected' : ''}>US</option>
              <option value="eu" ${cfg.mailRegion === 'eu' ? 'selected' : ''}>EU</option>
            </select>
          </div>
        </div>
        <div class="cs-actions">
          <button type="button" class="btn sm gold" id="cs-save-cfg">Save cloud settings</button>
        </div>
        <div class="cs-note-row">
          <p>Choose the model for Intelligence and receipt scans.</p>
          <button type="button" class="btn sm" data-action="settings.open" data-part="ai">AI and receipts</button>
        </div>
        </div>
      </details>

      <div class="cs-card">
        <h3>Service checks</h3>

        <div class="cs-list">
          <div class="settings-home-row"><span class="settings-home-text"><span class="settings-home-title">Cloud connection</span>${aiError ? `<span class="settings-home-sub">${escapeHtml(aiError)}</span>` : ''}</span>${pill(inTestProfile ? 'idle' : aiStatus ? 'ok' : 'warn', inTestProfile ? 'Test mode' : aiStatus ? 'Live' : 'Check failed')}</div>
          ${vertexActive ? `<div class="settings-home-row"><span class="settings-home-text"><span class="settings-home-title">AI model</span><span class="settings-home-sub">${escapeHtml(aiStatus.vertex.model)} (${escapeHtml(aiStatus.vertex.location || 'global')})</span></span>${pill('ok', 'Selected')}</div>` : ''}
          ${vertexActive ? '' : `<div class="settings-home-row"><span class="settings-home-text"><span class="settings-home-title">Receipt reading</span><span class="settings-home-sub">Reads receipts found in your email.</span></span>${pill(inTestProfile ? 'idle' : aiStatus?.receiptAi?.geminiApiKey ? 'ok' : 'warn', inTestProfile ? 'Test mode' : aiStatus?.receiptAi?.geminiApiKey ? 'Ready' : 'Not set')}</div>
          <div class="settings-home-row"><span class="settings-home-text"><span class="settings-home-title">Backup reader</span><span class="settings-home-sub">Steps in when the first one is busy.</span></span>${pill(inTestProfile ? 'idle' : aiStatus?.receiptAi?.openRouterApiKey ? 'ok' : 'warn', inTestProfile ? 'Test mode' : aiStatus?.receiptAi?.openRouterApiKey ? 'Ready' : 'Not set')}</div>`}
          <div class="settings-home-row"><span class="settings-home-text"><span class="settings-home-title">Bank link</span><span class="settings-home-sub">Brings new charges into Bank check.</span></span>${pill(inTestProfile ? 'idle' : aiStatus?.plaidConfigured ? 'ok' : 'warn', inTestProfile ? 'Test mode' : aiStatus?.plaidConfigured ? 'Ready' : 'Not set')}</div>
          ${mailStatusRow}
        </div>
      </div>

      <details class="cs-details" id="cs-advanced-legacy" ${wasAdvancedOpen ? 'open' : ''}>
        <summary class="cs-details-summary">
          <span class="cs-details-title">
            <strong>Older setup</strong>
            <span>${cloudCount} of ${BACKEND_FEATURES.length} parts run online</span>
          </span>
          <span class="cs-details-chev" aria-hidden="true">›</span>
        </summary>
        <div class="cs-details-body">
          <div class="cs-subsection">
            <h4>Where each part runs</h4>
            <p class="cs-card-lead">You can switch any part back at any time.</p>
            <div class="cs-list">${routesHtml}</div>
          </div>
          <div class="cs-subsection">
            <h4>Move existing bank connections (one-time)</h4>
            <p class="cs-card-lead">Paste the <code>PLAID_ITEMS</code> value from your legacy script properties once. Existing bank IDs stay identical so no transactions are duplicated.</p>
            <div class="cs-form-stack">
              <div class="form-group">
                <label for="cs-plaid-json">PLAID_ITEMS JSON</label>
                <textarea id="cs-plaid-json" rows="3" placeholder='[{"itemId":"...","token":"access-...","institution":"..."}]'></textarea>
              </div>
            </div>
            <div class="cs-actions">
              <button type="button" class="btn sm gold" id="cs-plaid-import">Move bank connections</button>
            </div>
          </div>
        </div>
      </details>
    </div>
  `;
}

/** The pieces at the top of the page: how things stand, and what runs where. */
function statusPieces({ inTestProfile, sheetError, oauthStatus, aiStatus, sheetStatus, routes, googleConnected, sheetLinked, mailMode, mailProvider, vertexActive, receiptReady, sheetProblem }) {
  const summaryHtml = `
    <div class="cs-tiles" aria-label="Cloud status summary">
      <div class="cs-tile ${inTestProfile ? '' : googleConnected ? 'is-ok' : 'is-warn'}">
        <span class="cs-tile-ic" aria-hidden="true">${moreIconHtml('user')}</span><span class="cs-tile-label">Google account</span>
        <span class="cs-tile-value">${inTestProfile ? 'Test mode' : googleConnected ? 'Connected' : 'Needs sign-in'}</span>
        <span class="cs-tile-sub">${inTestProfile ? 'Paused in sandbox' : escapeHtml(googleConnected ? (oauthStatus?.email || 'Gmail & Open Call active') : 'Connect for Gmail & Open Call')}</span>
      </div>
      <div class="cs-tile ${inTestProfile ? '' : sheetLinked && !sheetProblem ? 'is-ok' : 'is-warn'}">
        <span class="cs-tile-ic" aria-hidden="true">${moreIconHtml('table')}</span><span class="cs-tile-label">Google Sheet</span>
        <span class="cs-tile-value">${inTestProfile ? 'Simulated' : sheetError ? 'Check failed' : sheetProblem ? 'Needs you' : sheetLinked ? 'Linked' : 'Not linked'}</span>
        <span class="cs-tile-sub">${inTestProfile ? 'Using local mock sheet' : sheetError ? 'Sync status unavailable' : sheetStatus?.lastError ? escapeHtml(sheetStatus.lastError) : sheetStatus ? `${Number(sheetStatus.pending || 0)} pending · ${Number(sheetStatus.failed || 0)} failed` : (sheetLinked ? 'Saved in Cloud config' : 'Paste your Sheet URL below')}</span>
      </div>
      <div class="cs-tile ${inTestProfile ? '' : (mailMode === 'transactional' ? Boolean(aiStatus?.mailConfigured) : googleConnected) ? 'is-ok' : 'is-warn'}">
        <span class="cs-tile-ic" aria-hidden="true">${moreIconHtml('mail')}</span><span class="cs-tile-label">Email</span>
        <span class="cs-tile-value">${inTestProfile ? 'Test mode' : mailMode === 'transactional' ? escapeHtml(mailProvider || 'Transactional') : 'Gmail'}</span>
        <span class="cs-tile-sub">${mailMode === 'transactional' ? 'Using Secret Manager mail key' : 'Uses your Google account'}</span>
      </div>
      <div class="cs-tile ${inTestProfile ? '' : receiptReady ? 'is-ok' : 'is-warn'}">
        <span class="cs-tile-ic" aria-hidden="true">${moreIconHtml('camera')}</span><span class="cs-tile-label">Receipt scanning</span>
        <span class="cs-tile-value">${inTestProfile ? 'Test mode' : !aiStatus ? 'Check failed' : vertexActive ? 'Google Cloud' : receiptReady ? 'Configured' : 'Setup needed'}</span>
        <span class="cs-tile-sub">${inTestProfile ? 'Live checks skipped' : vertexActive ? escapeHtml(aiStatus.vertex.model) : 'AI and receipts'}</span>
      </div>
    </div>`;

  const testNoticeHtml = inTestProfile
    ? `<div class="cs-notice">
        <div class="cs-notice-icon" aria-hidden="true">!</div>
        <div>
          <h3>Test Profile active</h3>
          <p>Live Cloud Functions aren’t called in the Test Profile so your real shop stays safe. Switch back to your main shop profile to connect Google, share your Sheet, or check live Cloud status.</p>
        </div>
      </div>`
    : '';

  const mailStatusRow = mailMode === 'transactional'
    ? `<div class="settings-home-row"><span class="settings-home-text"><span class="settings-home-title">Transactional mail key</span><span class="settings-home-sub">Stored in Google Cloud Secret Manager.</span></span>${pill(inTestProfile ? 'idle' : aiStatus?.mailConfigured ? 'ok' : 'warn', inTestProfile ? 'Test mode' : aiStatus?.mailConfigured ? 'Ready' : 'Not set')}</div>`
    : `<div class="settings-home-row"><span class="settings-home-text"><span class="settings-home-title">Email</span><span class="settings-home-sub">Sent from your shop’s Gmail.</span></span>${pill(inTestProfile ? 'idle' : googleConnected ? 'ok' : 'warn', inTestProfile ? 'Test mode' : googleConnected ? 'Connected' : 'Connect Google')}</div>`;

  const routesHtml = BACKEND_FEATURES.map((f) => {
    const onCloud = routes[f.key] === 'cloud';
    return `
      <div class="settings-home-row">
        <span class="settings-home-text">
          <span class="settings-home-title">${escapeHtml(f.label)}</span>
          <span class="settings-home-sub">${escapeHtml(f.hint)}</span>
        </span>
        <button type="button" class="btn sm ${onCloud ? 'gold' : ''}" data-cs-route="${escapeHtml(f.key)}" data-cs-next="${onCloud ? 'appsScript' : 'cloud'}">
          ${onCloud ? 'Online' : 'Old script'}
        </button>
      </div>`;
  }).join('');
  return { summaryHtml, testNoticeHtml, mailStatusRow, routesHtml };
}

/** What each button on the page does. */
function wireCloudServices(host, activeSa) {
  host.querySelector('#cs-mail-provider')?.addEventListener('change', () => {
    syncMailFieldVisibility(host);
  });

  host.querySelectorAll('[data-cs-route]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const feature = btn.dataset.csRoute;
      const next = btn.dataset.csNext;
      try {
        await cloud.saveBackendRoutes({ [feature]: next });
        toast(`Switched ${feature} to ${next === 'cloud' ? 'Firebase Cloud' : 'Legacy Script'}`);
        await window._refreshCloudStatus?.();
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
      await window._refreshCloudStatus?.();
      void renderCloudServices();
    } catch (err) { toast(err.message, 'err'); }
  });

  host.querySelector('#cs-sheet-save')?.addEventListener('click', async () => {
    const raw = host.querySelector('#cs-sheet-url')?.value || '';
    const spreadsheetId = extractSpreadsheetId(raw);
    if (!spreadsheetId) { toast('Paste a valid Google Sheet URL or ID', 'warn'); return; }
    try {
      const check = await callCloud('sheets', 'verify', { spreadsheetId });
      if (!check?.ok || check.spreadsheetId !== spreadsheetId) throw new Error('Could not confirm access to this Sheet.');
      await cloud.saveCloudConfig({ spreadsheetId, spreadsheetUrl: raw.trim() });
      toast(`✓ Connected to "${check.sheetName}"`);
      await window._refreshCloudStatus?.();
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
      await cloud.saveCloudConfig({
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
      void window._refreshCloudStatus?.();
    } catch (err) { toast(err.message, 'err'); }
  });
}

export { renderCloudServices };
