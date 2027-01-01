/** Settings for the AI readers and the carriers: saving the keys, testing them, and the status pills. */
import { isCloudRoute } from '../lib/cloud-api.js';
import { draw } from '../lib/draw.js';
import { _geminiClearRest } from '../lib/gemini-quota.js';
import { escapeHtml } from '../lib/html.js';
import { testZonosConnection } from '../lib/zonos.js';
import { friendlyOpenRouterError, openRouterAllowanceNote, testOpenRouterConnection } from '../lib/openrouter-chat.js';
import { checkClaude, claudeMeterLine, claudeStatus, friendlyClaudeError } from '../lib/claude-chat.js';
import {
  VERTEX_DEFAULT_LOCATION, VERTEX_DEFAULT_MODEL, VERTEX_PRESET_MODELS, friendlyVertexError, listVertexModels,
  testVertexModel,
} from '../lib/vertex-chat.js';
import { checkAiKeys } from '../lib/ai-key-check.js';
import {
  testCanadaPostConnection, validateCanadaPostAccount, isValidCustomerNumber, getSavedSheetsUrl,
  diagnoseCanadaPostConnection, inspectCanadaPostCredentials, resolveCanadaPostCredentials,
  migrateCanadaPostCredentials, readCanadaPostCredentialSet, credentialSetIsConfigured, CANADAPOST_CREDENTIAL_FIELDS,
} from '../lib/carriers/canadapost.js';
import { loadTaxCenter, saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';
import { isAuthor } from '../core/session.js';
import { showToast } from '../lib/toast.js';
import { cloud } from '../data/cloud.js';

/* ── Integration connection pills ─────────────────────────────────────────
   Each service header carries a one-word verdict — Connected, Not connected,
   Turned off — so the owner can see at a glance which services are actually
   wired up without opening five panels. Derived from the fields on screen,
   so it stays true the moment a key is typed, saved or cleared. */
const INTEGRATION_PILL_SPECS = [
  { key: 'gemini', fields: ['tc-api-key', 'tc-backup-key'] },
  { key: 'shippo', fields: ['tc-shippo-key'] },
  { key: 'zonos', fields: ['tc-zonos-key'], toggle: 'tc-zonos-enabled' },
  { key: 'chitchats', fields: ['tc-cc-client-id', 'tc-cc-token'], toggle: 'tc-cc-enabled', requireAll: true },
  { key: 'canadapost', fields: ['tc-cp-live-key', 'tc-cp-live-secret', 'tc-cp-test-key', 'tc-cp-test-secret'], toggle: 'tc-cp-enabled', requireAll: false },
  { key: 'stripe', fields: ['stripe-fees-key'] },
];

function refreshIntegrationStatusPills() {
  let connected = 0;
  let total = 0;
  INTEGRATION_PILL_SPECS.forEach(spec => {
    const pill = $(`tc-service-status-${spec.key}`);
    if (!pill) return;
    total += 1;
    const values = spec.fields.map(id => ($(id)?.value || '').trim());
    const vertexReady = spec.key === 'gemini'
      && !!$('tc-vertex-enabled')?.checked
      && !!($('tc-vertex-model')?.value || '').trim();
    const filled = vertexReady || (spec.requireAll ? values.every(Boolean) : values.some(Boolean));
    const partial = !filled && values.some(Boolean);
    const toggleEl = spec.toggle ? $(spec.toggle) : null;
    const turnedOff = !!toggleEl && !toggleEl.checked;

    let cls = 'is-idle';
    let label = 'Not connected';
    if (filled && turnedOff) { cls = 'is-off'; label = 'Turned off'; }
    else if (filled) { cls = 'is-ready'; label = 'Connected'; connected += 1; }
    else if (partial) { cls = 'is-attention'; label = 'Finish setup'; }

    pill.className = `tc-service-status ${cls}`;
    pill.textContent = label;
  });

  const summary = $('tc-integrations-summary');
  if (summary && total) summary.textContent = `${connected} of ${total} services connected`;
}

// One delegated listener keeps the pills honest while the owner types.
let _integrationPillsWired = false;
// The key cards live in Settings (Shipping, AI) and the Tax Centre (Stripe).
function wireIntegrationStatusPills() {
  if (_integrationPillsWired) return;
  const cards = ['settings-shipping-card', 'settings-ai-card', 'tc-stripe-card'].map(id => $(id)).filter(Boolean);
  if (!cards.length) return;
  _integrationPillsWired = true;
  cards.forEach(card => {
    card.addEventListener('input', refreshIntegrationStatusPills);
    card.addEventListener('change', refreshIntegrationStatusPills);
  });
}

// Set when a pre-split configuration is moved into one of the two sets, so the
// card can say which boxes the old key landed in. A publisher whose Sandbox
// toggle was wrong at the time can then move it themselves — nothing else in
// the app can tell a development key from a production one.
let _cpMigrationNotice = '';
function noteCanadaPostMigration(mode) { _cpMigrationNotice = mode; }

/** Which of the two Canada Post modes the Sandbox toggle currently selects. */
function activeCanadaPostMode() {
  const toggle = $('tc-cp-test-mode');
  const isTest = toggle ? toggle.checked : !!TAX_CENTER.settings?.cpTestMode;
  return isTest ? 'test' : 'live';
}

/**
 * The credentials Test Connection and Diagnose should act on.
 *
 * What is typed into the active set's boxes wins over what is saved, so a key
 * can be tried before it is committed; the saved set stands in for anything
 * left blank. Reading the boxes for the INACTIVE mode would test credentials
 * that no request is going to use.
 */
function canadaPostCredentialsUnderTest() {
  const mode = activeCanadaPostMode();
  const saved = readCanadaPostCredentialSet(TAX_CENTER.settings || {}, mode);
  const resolved = resolveCanadaPostCredentials({ ...(TAX_CENTER.settings || {}), cpTestMode: mode === 'test' });
  const typed = (field, fallback) => ($(`tc-cp-${mode}-${field}`)?.value.trim() || fallback || '');
  return {
    mode,
    isTest: mode === 'test',
    apiKey: typed('key', saved.apiKey || resolved.apiKey),
    apiSecret: typed('secret', saved.apiSecret || resolved.apiSecret),
    customerNumber: typed('customer-number', saved.customerNumber || resolved.customerNumber),
    contractId: typed('contract-id', saved.contractId || resolved.contractId),
  };
}

/**
 * Keep the two key panels honest about which one is in use.
 *
 * With both sets on screen the only thing separating "the keys I ship with"
 * from "the keys I rehearse with" is the Sandbox switch, and that switch is
 * further down the card. So the state is written onto the panels themselves —
 * an ACTIVE badge on the selected one, dimmed on the other — and it moves the
 * moment the switch is flipped rather than after a save.
 */
function renderCanadaPostKeySets() {
  const activeMode = activeCanadaPostMode();

  for (const mode of ['live', 'test']) {
    const panel = $(`tc-cp-set-${mode}`);
    const badge = $(`tc-cp-set-${mode}-badge`);
    if (!panel || !badge) continue;

    const isActive = mode === activeMode;
    // Read the boxes, not the saved settings: a key just typed in counts.
    const filled = credentialSetIsConfigured({
      apiKey: $(`tc-cp-${mode}-key`)?.value,
      apiSecret: $(`tc-cp-${mode}-secret`)?.value,
    });

    panel.classList.toggle('is-active', isActive);
    panel.classList.toggle('is-empty', !filled);

    if (isActive && filled) {
      badge.className = 'tc-cp-set-badge is-active';
      badge.textContent = 'In use';
    } else if (isActive) {
      badge.className = 'tc-cp-set-badge is-missing';
      badge.textContent = 'In use — but empty';
    } else if (filled) {
      badge.className = 'tc-cp-set-badge is-idle';
      badge.textContent = 'Saved, not in use';
    } else {
      badge.className = 'tc-cp-set-badge is-idle';
      badge.textContent = 'Not set up';
    }
  }

  renderCanadaPostMigrationNote();
}

/**
 * Say where a pre-split key was put.
 *
 * Nothing here can tell a development key from a production one, so the old
 * single key goes into whichever set the Sandbox switch pointed at when it was
 * saved — and that guess needs checking by someone who knows. Shown once, until
 * the card is next rebuilt.
 */
function renderCanadaPostMigrationNote() {
  const host = $('tc-cp-migration-note');
  if (!host) return;
  if (!_cpMigrationNotice) { host.classList.remove('is-shown'); host.innerHTML = ''; return; }

  const where = _cpMigrationNotice === 'test' ? 'Sandbox keys' : 'Live keys';
  const other = _cpMigrationNotice === 'test' ? 'Live keys' : 'Sandbox keys';
  host.classList.add('is-shown');
  draw(host, `
    <strong>Your existing Canada Post key moved into “${where}”.</strong>
    <span>There is a separate box for each environment now. It went where it did because that is what the
    Sandbox switch was set to — if that key is really your ${other.toLowerCase().replace(' keys', '')} one,
    move it across before you ship.</span>`);
}

/**
 * Put a saved credential into its box and mark the box as showing the truth.
 *
 * The marker is what lets Save clear a field. Save used to write a credential
 * only when the box was non-empty (`if (key) settings.key = key`), so deleting
 * a wrong Canada Post secret or a stale Zonos Account Key was impossible — the
 * old value stayed in Firebase and kept riding on every request, while the card
 * showed an empty box. Without the marker the alternative is worse: a Save
 * triggered before the card was populated would wipe every credential.
 */
function hydrateCredentialField(id, value) {
  const el = $(id);
  if (!el) return;
  el.value = value || '';
  el.dataset.hydrated = '1';
}

/**
 * Read a credential box. Returns undefined — meaning "leave the stored value
 * alone" — when the box was never populated from settings, and '' when the
 * publisher genuinely emptied it.
 */
function readCredentialField(id) {
  const el = $(id);
  if (!el) return undefined;
  if (!el.dataset.hydrated) return el.value.trim() || undefined;
  return el.value.trim();
}

/** "Test Google key": the same free check the weekly test runs. */
async function testGeminiKeyFromSettings() {
  const btn = $('tc-test-gemini-btn');
  const status = $('tc-gemini-test-status');
  const geminiKey = readCredentialField('tc-api-key');
  if (!geminiKey) {
    if (status) status.textContent = 'Paste a Google AI key first.';
    showToast('Paste a Google AI key first', 'warn');
    return false;
  }
  const oldText = btn?.textContent || 'Test Google key';
  if (btn) { btn.disabled = true; btn.textContent = 'Testing…'; }
  if (status) status.textContent = 'Asking Google whether this key still works…';
  try {
    const { gemini } = await checkAiKeys({ geminiKey });
    if (gemini === 'ok') {
      if (status) status.textContent = 'This key works. The app tests it again by itself once a week.';
      showToast('✓ Google AI key works', 'ok');
      return true;
    }
    const msg = gemini === 'refused'
      ? 'Google turned this key down. It may have expired or been deleted. Make a new one in Google AI Studio and paste it here.'
      : 'Couldn’t reach Google just now. Check the internet connection and try again.';
    if (status) status.textContent = msg;
    showToast(gemini === 'refused' ? 'Google AI key refused' : 'Couldn’t reach Google', gemini === 'refused' ? 'err' : 'warn', 6000);
    return false;
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = oldText; }
  }
}

async function testOpenRouterConnectionFromSettings() {
  const btn = $('tc-test-backup-btn');
  const status = $('tc-backup-test-status');
  const apiKey = readCredentialField('tc-backup-key');
  const oldText = btn?.textContent || 'Test OpenRouter';
  if (!apiKey) {
    if (status) status.textContent = 'Paste an OpenRouter key first.';
    showToast('Paste an OpenRouter key first', 'warn');
    return false;
  }

  if (btn) { btn.disabled = true; btn.textContent = 'Testing…'; }
  if (status) status.textContent = 'Checking the key with OpenRouter…';
  try {
    const result = await testOpenRouterConnection({
      apiKey,
      model: $('tc-backup-model')?.value.trim() || undefined,
    });
    const rawRemaining = result.account?.limit_remaining;
    const remaining = Number(rawRemaining);
    const allowance = rawRemaining != null && Number.isFinite(remaining) ? ` · ${remaining.toFixed(2)} credits remaining` : '';
    const model = result.model ? ` via ${result.model}` : '';
    // How far the backup stretches matters more than that it connected: on an
    // account that has never bought credit it covers about 50 AI requests a
    // day, which one big email scan can use up on the day Gemini runs out.
    const note = openRouterAllowanceNote(result.account);
    if (status) status.textContent = `Connected to OpenRouter${model}${allowance}.${note ? ` ${note}` : ''}`;
    showToast('✓ OpenRouter connected', 'ok');
    return true;
  } catch (error) {
    const message = friendlyOpenRouterError(error);
    if (status) status.textContent = `Could not connect: ${message}`;
    showToast(`OpenRouter: ${message}`, 'err', 6000);
    return false;
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = oldText; }
  }
}

/**
 * Claude's row in Settings › AI and receipts. "Ask Claude first" only means
 * something while Claude is on, and the status line shows this month's spend
 * (from the website, which keeps the one shared meter). Asking for the meter
 * sends nothing to Anthropic and costs nothing.
 */
let claudeStatusAsked = 0;
async function refreshClaudeSettings() {
  const on = !!$('tc-claude-on')?.checked;
  const first = $('tc-claude-first');
  if (first) first.disabled = !on;
  const btn = $('tc-claude-check-btn');
  if (btn) btn.disabled = !on;
  const status = $('tc-claude-status');
  if (!status) return;
  if (!on) { status.textContent = 'Off. Gemini and OpenRouter work as before.'; status.classList.remove('tc-status-warn'); return; }
  if (Date.now() - claudeStatusAsked < 60_000 && !/^Off\./.test(status.textContent)) return;
  claudeStatusAsked = Date.now();
  status.textContent = 'Checking Claude on your website…';
  try {
    const meter = await claudeStatus();
    status.textContent = claudeMeterLine(meter);
    status.classList.toggle('tc-status-warn', !!meter?.rest || !meter?.configured);
    if (btn) btn.textContent = meter?.rest === 'credits' || meter?.rest === 'limit' ? 'Try again' : 'Check Claude';
  } catch (error) {
    status.textContent = `Could not check Claude: ${friendlyClaudeError(error)}.`;
  }
}

/** Check Claude / Try again: clears a pause on the website, then one tiny request. */
async function checkClaudeFromSettings() {
  const btn = $('tc-claude-check-btn');
  const status = $('tc-claude-status');
  const oldText = btn?.textContent || 'Check Claude';
  if (btn) { btn.disabled = true; btn.textContent = 'Checking…'; }
  if (status) status.textContent = 'Asking Claude through your website…';
  try {
    const meter = await checkClaude();
    if (status) { status.textContent = `Claude answered. ${claudeMeterLine(meter)}`; status.classList.remove('tc-status-warn'); }
    if (btn) btn.textContent = 'Check Claude';
    showToast('✓ Claude is ready', 'ok');
    return true;
  } catch (error) {
    const message = friendlyClaudeError(error);
    if (status) status.textContent = `Claude could not answer: ${message}.`;
    if (btn) btn.textContent = oldText;
    showToast(`Claude: ${message}`, 'err', 6000);
    return false;
  } finally {
    if (btn) btn.disabled = !$('tc-claude-on')?.checked;
  }
}

let _vertexCatalog = VERTEX_PRESET_MODELS.map((m) => ({ ...m }));

function syncVertexModelSelect(modelId) {
  const sel = $('tc-vertex-model-select');
  const note = $('tc-vertex-model-note');
  if (!sel) return;
  const id = String(modelId || '').trim();
  const match = Array.from(sel.options).find((o) => o.value === id && o.value !== '__custom__');
  sel.value = match ? id : '__custom__';
  if (note) {
    const info = _vertexCatalog.find((m) => m.id === id);
    note.textContent = info?.note || 'Custom Model Garden ID. Click Test model to confirm it is enabled in this region.';
  }
}

function handleVertexModelSelect() {
  const sel = $('tc-vertex-model-select');
  const input = $('tc-vertex-model');
  if (!sel || !input) return;
  if (sel.value !== '__custom__') {
    input.value = sel.value;
    const info = _vertexCatalog.find((m) => m.id === sel.value);
    if (info?.defaultLocation && $('tc-vertex-location')) {
      $('tc-vertex-location').value = info.defaultLocation;
    }
    syncVertexModelSelect(sel.value);
  } else {
    input.focus();
  }
  refreshIntegrationStatusPills();
}

async function refreshVertexModelsFromSettings() {
  const btn = $('tc-vertex-refresh-btn');
  const status = $('tc-vertex-status');
  const sel = $('tc-vertex-model-select');
  const location = $('tc-vertex-location')?.value || VERTEX_DEFAULT_LOCATION;
  const oldText = btn?.textContent || 'Refresh models';
  if (btn) { btn.disabled = true; btn.textContent = 'Refreshing…'; }
  if (status) status.textContent = 'Checking Model Garden models on your Google Cloud project…';
  try {
    const out = await listVertexModels(location);
    if (Array.isArray(out?.models) && out.models.length) {
      _vertexCatalog = out.models;
      if (sel) {
        const current = $('tc-vertex-model')?.value.trim() || VERTEX_DEFAULT_MODEL;
        sel.innerHTML = '';
        for (const m of _vertexCatalog) {
          const opt = document.createElement('option');
          opt.value = m.id;
          opt.textContent = m.label || m.id;
          sel.appendChild(opt);
        }
        const custom = document.createElement('option');
        custom.value = '__custom__';
        custom.textContent = 'Custom Model Garden ID…';
        sel.appendChild(custom);
        syncVertexModelSelect(current);
      }
    }
    if (status) {
      status.textContent = out?.liveError
        ? out.liveError
        : `Loaded ${_vertexCatalog.length} models from Google Cloud Model Garden.`;
    }
    showToast(`✓ Loaded ${_vertexCatalog.length} Model Garden models`, 'ok');
  } catch (err) {
    const msg = friendlyVertexError(err);
    if (status) status.textContent = `Could not refresh models: ${msg}`;
    showToast(`Model Garden: ${msg}`, 'err', 5000);
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = oldText; }
  }
}

async function testVertexModelFromSettings() {
  const btn = $('tc-vertex-test-btn');
  const status = $('tc-vertex-status');
  const model = $('tc-vertex-model')?.value.trim() || VERTEX_DEFAULT_MODEL;
  const location = $('tc-vertex-location')?.value || VERTEX_DEFAULT_LOCATION;
  const oldText = btn?.textContent || 'Test model';
  if (btn) { btn.disabled = true; btn.textContent = 'Testing…'; }
  if (status) status.textContent = `Testing ${model} in ${location}…`;
  try {
    const res = await testVertexModel({ model, location });
    if (res?.ok) {
      const ms = res.latencyMs ? ` (${res.latencyMs} ms)` : '';
      if (status) {
        status.textContent = `✓ Connected to ${res.model || model} in ${location}${ms}. No API key needed.`;
        status.classList.remove('tc-status-warn');
      }
      showToast(`✓ ${res.model || model} is ready`, 'ok');
      return true;
    }
    const msg = friendlyVertexError(res?.error || 'Test failed.');
    if (status) {
      status.textContent = msg;
      status.classList.add('tc-status-warn');
    }
    showToast(msg, 'err', 6000);
    return false;
  } catch (err) {
    const msg = friendlyVertexError(err);
    if (status) {
      status.textContent = msg;
      status.classList.add('tc-status-warn');
    }
    showToast(`Model Garden: ${msg}`, 'err', 6000);
    return false;
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = oldText; }
  }
}

// Settings › AI and receipts action handlers (see lib/actions.js; main.js registers them).
const claudeSettingsActions = {
  'tc.claudeOn': () => refreshClaudeSettings(),
  'tc.claudeCheck': () => checkClaudeFromSettings(),
  'tc.vertexToggle': () => refreshIntegrationStatusPills(),
  'tc.vertexSelect': () => handleVertexModelSelect(),
  'tc.vertexTest': () => testVertexModelFromSettings(),
  'tc.vertexRefresh': () => refreshVertexModelsFromSettings(),
};

async function saveTaxCenterSettings() {
  if (isAuthor()) return;
  // Shipping and AI each have their own Save; show progress on the one pressed.
  const pressed = document.activeElement;
  const btn = (pressed?.matches?.('#tc-save-shipping-btn, #tc-save-config-btn') && pressed) || $('tc-save-config-btn');
  const oldText = btn ? btn.textContent : 'Save';
  if (btn) { btn.textContent = 'Saving...'; btn.disabled = true; }

  const vertexEnabledEl = $('tc-vertex-enabled');
  const aiProvider = vertexEnabledEl ? (vertexEnabledEl.checked ? 'vertex' : 'legacy') : undefined;
  const vertexModel = $('tc-vertex-model')?.value.trim();
  const vertexLocation = $('tc-vertex-location')?.value || VERTEX_DEFAULT_LOCATION;
  const vertexPdfFallback = $('tc-vertex-pdf-fallback') ? $('tc-vertex-pdf-fallback').checked : undefined;
  const geminiKey = $('tc-api-key')?.value.trim() || '';
  const openRouterKey = readCredentialField('tc-backup-key');
  const openRouterModel = $('tc-backup-model')?.value.trim();
  const zonosApiKey = readCredentialField('tc-zonos-key');
  const ccClientId = readCredentialField('tc-cc-client-id');
  const ccToken = readCredentialField('tc-cc-token');
  const ccEnabled = $('tc-cc-enabled') ? $('tc-cc-enabled').checked : true;

  const zonosAccountKey = readCredentialField('tc-zonos-account-key');
  const zonosEnabled = $('tc-zonos-enabled') ? $('tc-zonos-enabled').checked : true;
  const requireZonosUsPrepay = $('tc-zonos-strict-prepay') ? $('tc-zonos-strict-prepay').checked : true;

  const cpSets = {};
  for (const mode of ['live', 'test']) {
    cpSets[mode] = {
      apiKey: readCredentialField(`tc-cp-${mode}-key`),
      apiSecret: readCredentialField(`tc-cp-${mode}-secret`),
      customerNumber: readCredentialField(`tc-cp-${mode}-customer-number`),
      contractId: readCredentialField(`tc-cp-${mode}-contract-id`),
    };
  }
  const cpTestMode = $('tc-cp-test-mode') ? $('tc-cp-test-mode').checked : false;
  const cpEnabled = $('tc-cp-enabled') ? $('tc-cp-enabled').checked : true;

  try {
    await loadTaxCenter();
    if (!TAX_CENTER.settings) TAX_CENTER.settings = {};
    // A different Google key has its own allowance, so a spent one says
    // nothing about it: ask Google first again rather than going to the backup.
    if (geminiKey !== (TAX_CENTER.settings.geminiKey || '')) _geminiClearRest();
    TAX_CENTER.settings.geminiKey = geminiKey;
    // undefined means the box was never populated from settings, so the stored
    // value stands; '' means it was deliberately emptied and must be cleared.
    const put = (key, value) => { if (value !== undefined) TAX_CENTER.settings[key] = value; };
    put('shippoKey', readCredentialField('tc-shippo-key'));
    put('aiProvider', aiProvider);
    put('vertexModel', vertexModel || VERTEX_DEFAULT_MODEL);
    put('vertexLocation', vertexLocation);
    put('vertexPdfFallback', vertexPdfFallback);
    put('openRouterKey', openRouterKey);
    put('openRouterModel', openRouterModel);
    if ($('tc-claude-on')) TAX_CENTER.settings.claudeOn = $('tc-claude-on').checked;
    if ($('tc-claude-first')) TAX_CENTER.settings.claudeFirst = $('tc-claude-first').checked;
    put('zonosApiKey', zonosApiKey);
    put('zonosAccountKey', zonosAccountKey);
    put('ccClientId', ccClientId);
    put('ccToken', ccToken);
    TAX_CENTER.settings.ccEnabled = ccEnabled;
    TAX_CENTER.settings.ccTestMode = !!$('tc-cc-test-mode')?.checked;
    TAX_CENTER.settings.zonosEnabled = zonosEnabled;
    TAX_CENTER.settings.requireZonosUsPrepay = requireZonosUsPrepay;

    // Migrate first, so a set the publisher just typed into is not overwritten
    // by legacy values that were only ever a stand-in for it.
    migrateCanadaPostCredentials(TAX_CENTER.settings);
    for (const [mode, values] of Object.entries(cpSets)) {
      const fields = CANADAPOST_CREDENTIAL_FIELDS[mode];
      put(fields.apiKey, values.apiKey);
      put(fields.apiSecret, values.apiSecret);
      put(fields.customerNumber, values.customerNumber);
      put(fields.contractId, values.contractId);
    }
    TAX_CENTER.settings.cpTestMode = cpTestMode;
    TAX_CENTER.settings.cpEnabled = cpEnabled;

    await saveTaxCenter();
    if (aiProvider && typeof cloud.saveCloudConfig === 'function') {
      await cloud.saveCloudConfig({
        aiProvider,
        vertexModel: vertexModel || VERTEX_DEFAULT_MODEL,
        vertexLocation,
        ...(vertexPdfFallback !== undefined ? { vertexPdfFallback } : {}),
      }).catch((err) => console.warn('Could not sync Model Garden settings to cloudConfig', err));
    }
    // The split is persisted now, so the "your key moved" note has served its
    // purpose and should not reappear on every visit.
    _cpMigrationNotice = '';
    refreshIntegrationStatusPills();
    renderCanadaPostKeySets();
    showToast('✓ Settings saved to Firebase');
  } catch (e) {
    console.error(e);
    showToast('⚠ Failed to save settings', 'err');
  }

  if (btn) { btn.textContent = oldText; btn.disabled = false; }
}

async function testShippoConnectionHandler() {
  const keyInput = $('tc-shippo-key');
  const statusEl = $('tc-shippo-status');
  const testBtn = $('tc-shippo-test-btn');
  const rawVal = keyInput ? keyInput.value.trim() : '';
  const apiKey = (rawVal && !rawVal.startsWith('••')) ? rawVal : (TAX_CENTER.settings?.shippoKey || '');

  if (!apiKey) {
    showToast('⚠ Please enter your Shippo API key first', 'warn');
    if (keyInput) keyInput.focus();
    return;
  }

  if (testBtn) { testBtn.disabled = true; testBtn.textContent = 'Testing…'; }
  if (statusEl) {
    draw(statusEl, '<span style="color:var(--os-second);">Testing connection to Shippo API…</span>');
  }

  try {
    const resp = await fetch('https://api.goshippo.com/addresses/?results=1', {
      headers: { Authorization: `ShippoToken ${apiKey}` }
    });
    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      throw new Error(`HTTP ${resp.status}${text ? `: ${text.slice(0, 120)}` : ''}`);
    }
    const isTestKey = apiKey.startsWith('shippo_test_');
    const modeLabel = isTestKey ? 'Test mode (shippo_test_)' : 'Live mode';
    if (statusEl) {
      draw(statusEl, `<span style="color:var(--os-text-good);font-weight:600;">✓ Connected to Shippo (${escapeHtml(modeLabel)})</span> <span style="color:var(--os-muted);font-size:12.5px;">(${new Date().toLocaleTimeString()})</span>`);
    }
    showToast(`✓ Shippo connected (${modeLabel})`);
    if (!TAX_CENTER.settings) TAX_CENTER.settings = {};
    TAX_CENTER.settings.shippoKey = apiKey;
    TAX_CENTER.settings.shippoLastTestAt = new Date().toISOString();
    await saveTaxCenter().catch(() => {});
  } catch (err) {
    if (statusEl) {
      draw(statusEl, `<span style="color:var(--os-text-bad);font-weight:600;">⚠ Connection failed: ${escapeHtml(err.message)}</span>`);
    }
    showToast(`⚠ Shippo connection failed: ${err.message}`, 'err');
  } finally {
    if (testBtn) { testBtn.disabled = false; testBtn.textContent = 'Test Connection'; }
  }
}

async function testZonosConnectionHandler() {
  const keyInput = $('tc-zonos-key');
  const statusEl = $('tc-zonos-status');
  const testBtn = $('tc-zonos-test-btn');
  const apiKey = keyInput?.value.trim() || TAX_CENTER.settings?.zonosApiKey || '';

  if (!apiKey) {
    showToast('⚠ Please enter your Zonos Live API Key first', 'warn');
    if (keyInput) keyInput.focus();
    return;
  }

  if (testBtn) { testBtn.disabled = true; testBtn.textContent = 'Testing...'; }
  if (statusEl) {
    draw(statusEl, '<span style="color:var(--os-second);">Testing connection to Zonos GraphQL API...</span>');
  }

  try {
    const result = await testZonosConnection(apiKey);
    if (result.ok) {
      if (statusEl) {
        draw(statusEl, `<span style="color:var(--os-text-good);font-weight:600;">✓ Connected to Zonos API successfully!</span> <span style="color:var(--os-muted);font-size:12.5px;">(${new Date().toLocaleTimeString()})</span>`);
      }
      showToast('✓ Connected to Zonos API successfully');
      if (!TAX_CENTER.settings) TAX_CENTER.settings = {};
      TAX_CENTER.settings.zonosApiKey = apiKey;
      TAX_CENTER.settings.zonosLastTestAt = new Date().toISOString();
      await saveTaxCenter().catch(() => {});
    } else {
      if (statusEl) {
        draw(statusEl, `<span style="color:var(--os-text-bad);font-weight:600;">⚠ Connection failed: ${escapeHtml(result.error || 'Check API key')}</span>`);
      }
      showToast(`⚠ Zonos connection failed: ${result.error || 'Check key'}`, 'err');
    }
  } catch (err) {
    if (statusEl) {
      draw(statusEl, `<span style="color:var(--os-text-bad);font-weight:600;">⚠ Error: ${escapeHtml(err.message)}</span>`);
    }
    showToast(`⚠ Zonos error: ${err.message}`, 'err');
  } finally {
    if (testBtn) { testBtn.disabled = false; testBtn.textContent = 'Test Connection'; }
  }
}

/**
 * Canada Post answers every credential problem with the same E002 code, so a
 * failed test cannot say which of its several causes applies. This tries the
 * key against both gateways, with and without the customer number, and reports
 * which combination Canada Post actually accepts — turning "authentication
 * failure" into a specific instruction.
 */
async function diagnoseCanadaPostHandler() {
  const statusEl = $('tc-cp-status');
  const btn = $('tc-cp-diagnose-btn');

  const { mode, isTest, apiKey, apiSecret, customerNumber, contractId } = canadaPostCredentialsUnderTest();
  const keyInput = $(`tc-cp-${mode}-key`);

  if (!apiKey.trim() || !apiSecret.trim()) {
    showToast(`⚠ Enter your ${isTest ? 'sandbox' : 'live'} Canada Post key and password first`, 'warn');
    keyInput?.focus();
    return;
  }

  // Shape problems are free to detect and are the likeliest cause of an E002
  // on a key that looks correct, so surface them before any network call.
  const inspection = inspectCanadaPostCredentials({ apiKey, apiSecret, customerNumber });
  if (inspection.findings.length && statusEl) {
    draw(statusEl, `
      <div style="padding:10px 12px;background:var(--os-inset);border-radius:var(--os-r-field);font-size:11.5px;color:var(--os-second);line-height:1.55;">
        <strong>Found a problem with what is typed in:</strong>
        <ul style="margin:6px 0 0;padding-left:18px;">
          ${inspection.findings.map(f => `<li>${escapeHtml(f)}</li>`).join('')}
        </ul>
        <div style="margin-top:6px;color:var(--os-muted);">Checking with Canada Post anyway…</div>
      </div>
    `);
  } else if (statusEl) {
    draw(statusEl, '<span style="color:var(--os-second);">Trying your key against both Canada Post gateways… this takes a few seconds.</span>');
  }

  if (btn) { btn.disabled = true; btn.textContent = 'Diagnosing...'; }
  try {
    const result = await diagnoseCanadaPostConnection({
      apiKey,
      apiSecret,
      customerNumber,
      contractId,
      isTest
    });

    const tone = result.ok
      ? { bg: 'var(--os-mint)', label: 'var(--os-text-good)' }
      : { bg: 'var(--os-red)', label: 'var(--os-text-bad)' };

    const rows = (result.attempts || []).map(a => `
      <tr>
        <td style="padding:3px 10px 3px 0;color:var(--os-muted);">${a.sandbox ? 'Sandbox' : 'Live'}</td>
        <td style="padding:3px 10px 3px 0;color:var(--os-muted);">${a.withCustomer ? 'with customer #' : 'no customer #'}</td>
        <td style="padding:3px 0;color:${a.ok ? 'var(--os-text-good)' : 'var(--os-muted)'};">
          ${a.ok ? `accepted — ${a.quoteCount} service${a.quoteCount === 1 ? '' : 's'}` : escapeHtml(a.error.slice(0, 90))}
        </td>
      </tr>
    `).join('');

    const steps = (result.steps || []).length
      ? `<ol style="margin:8px 0 0;padding-left:18px;line-height:1.55;">${result.steps.map(t => `<li style="margin-bottom:4px;">${escapeHtml(t)}</li>`).join('')}</ol>`
      : '';

    const findings = inspection.findings.length
      ? `<ul style="margin:8px 0 0;padding-left:18px;line-height:1.55;">${inspection.findings.map(f => `<li>${escapeHtml(f)}</li>`).join('')}</ul>`
      : '';

    if (statusEl) {
      draw(statusEl, `
        <div style="padding:10px 12px;background:${tone.bg};border-radius:var(--os-r-field);font-size:11.5px;color:var(--os-second);line-height:1.55;">
          <strong style="color:${tone.label};">${escapeHtml(result.headline)}</strong>
          ${findings}
          ${steps}
          <details style="margin-top:8px;">
            <summary style="cursor:pointer;color:var(--os-muted);font-size:10.5px;">What was tried</summary>
            <table class="tnum" style="margin-top:5px;font-size:10.5px;border-collapse:collapse;">${rows}</table>
          </details>
        </div>
      `);
    }
    showToast(result.ok ? '✓ Canada Post connection works' : '⚠ ' + result.headline, result.ok ? 'ok' : 'warn');
  } catch (err) {
    if (statusEl) {
      draw(statusEl, `<span style="color:var(--os-text-bad);font-weight:600;">⚠ Diagnosis failed: ${escapeHtml(err.message)}</span>`);
    }
    showToast(`⚠ Diagnosis failed: ${err.message}`, 'err');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = 'Diagnose'; }
  }
}

async function testCanadaPostConnectionHandler() {
  const statusEl = $('tc-cp-status');
  const testBtn = $('tc-cp-test-btn');

  // Test the set the Sandbox toggle selects — that is the one requests use.
  const { mode, isTest, apiKey, apiSecret, customerNumber } = canadaPostCredentialsUnderTest();
  const keyInput = $(`tc-cp-${mode}-key`);
  const secretInput = $(`tc-cp-${mode}-secret`);
  const customerInput = $(`tc-cp-${mode}-customer-number`);

  if (!apiKey || !apiSecret) {
    const which = isTest ? 'sandbox' : 'live';
    showToast(`⚠ Enter both the ${which} Canada Post Client ID and Secret first`, 'warn');
    if (!apiKey && keyInput) keyInput.focus();
    else if (!apiSecret && secretInput) secretInput.focus();
    return;
  }

  // Live and sandbox look identical once connected, so state the target account up front.
  const audit = validateCanadaPostAccount({ apiKey, apiSecret, customerNumber, isTest });
  if (customerNumber && !isValidCustomerNumber(customerNumber)) {
    showToast(`⚠ Canada Post customer number must be 7 to 10 digits (got ${customerNumber.replace(/\D/g, '').length})`, 'warn');
    customerInput?.focus();
    return;
  }

  const sheetsUrl = getSavedSheetsUrl();
  const isOnlineWeb = typeof window !== 'undefined' && window.location && window.location.protocol && window.location.protocol.startsWith('http') && !window.location.hostname.includes('localhost');
  if (!sheetsUrl && isOnlineWeb) {
    if (statusEl) {
      draw(statusEl, `
        <div style="padding:10px 12px;background:var(--os-inset);border-radius:var(--os-r-field);font-size:11.5px;color:var(--os-second);line-height:1.5;">
          <strong>Setup Required: Google Sheets Web App Connection</strong><br>
          Canada Post Web Services does not permit direct cross-origin requests from web browsers. Requests must be securely routed through your Google Sheet backend.<br>
          <div style="margin-top:6px;">
            Please open the <strong>Settings</strong> tab ➔ <strong>Connect your Google Sheet</strong>, paste your Web App URL, and ensure it is deployed with the latest code.
          </div>
        </div>
      `);
    }
    showToast('⚠ Connect your Google Sheet in Settings first to proxy Canada Post requests', 'warn');
    return;
  }

  if (testBtn) { testBtn.disabled = true; testBtn.textContent = 'Testing...'; }
  if (statusEl) {
    draw(statusEl, '<span style="color:var(--os-second);">Connecting to Canada Post Web Services...</span>');
  }

  try {
    const result = await testCanadaPostConnection({
      apiKey,
      apiSecret,
      customerNumber,
      isTest
    });

    await sayItWorked({ statusEl, mode, isTest, apiKey, apiSecret, customerNumber, audit, result });
  } catch (err) {
    sayWhyItFailed(statusEl, customerNumber, err);
    showToast(`⚠ Canada Post error: ${err.message}`, 'err');
  } finally {
    if (testBtn) { testBtn.disabled = false; testBtn.textContent = 'Test Connection'; }
  }
}

/** Says the connection works. */
async function sayItWorked({ statusEl, mode, isTest, apiKey, apiSecret, customerNumber, audit, result }) {
  if (result.ok) {
    if (statusEl) {
      const modePill = audit.environment.mode === 'live'
        ? '<span class="pill green sm">Live Production Mode</span>'
        : '<span class="pill gold sm">Sandbox Test Mode</span>';
      const notes = [...audit.errors, ...audit.warnings]
        .map(n => `<div style="color:var(--os-muted);font-size:12.5px;margin-top:3px;">${escapeHtml(n)}</div>`)
        .join('');
      draw(statusEl, `
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span style="color:var(--os-text-good);font-weight:600;">✓ Connected to Canada Post! (${result.servicesCount} services quoted)</span>
            ${modePill}
            <span class="tnum" style="color:var(--os-muted);font-size:12.5px;font-family:var(--os-font);">${escapeHtml(audit.environment.hostname)}</span>
            <span style="color:var(--os-muted);font-size:12.5px;">(${new Date().toLocaleTimeString()})</span>
          </div>
          <div style="color:var(--os-muted);font-size:12.5px;margin-top:3px;">Labels will be billed to customer number <span class="tnum">${escapeHtml(audit.customerNumber || '—')}</span>.</div>
          ${notes}
        `);
    }
    showToast(`✓ Connected to Canada Post — ${audit.environment.label}`);
    if (!TAX_CENTER.settings) TAX_CENTER.settings = {};
    // Save into the set that was tested. Writing the shared slot would put a
    // sandbox key where live shipping reads from, or the reverse.
    const fields = CANADAPOST_CREDENTIAL_FIELDS[mode];
    TAX_CENTER.settings[fields.apiKey] = apiKey;
    TAX_CENTER.settings[fields.apiSecret] = apiSecret;
    if (customerNumber) TAX_CENTER.settings[fields.customerNumber] = customerNumber;
    TAX_CENTER.settings.cpTestMode = isTest;
    TAX_CENTER.settings[mode === 'test' ? 'cpTestKeyVerifiedAt' : 'cpLiveKeyVerifiedAt'] = new Date().toISOString();
    TAX_CENTER.settings.cpLastTestAt = new Date().toISOString();
    await saveTaxCenter().catch(() => {});
  }
}

/** Says what went wrong and what to do about it. */
function sayWhyItFailed(statusEl, customerNumber, err) {
  if (statusEl) {
    const isAuthFail = /E002|Authentication Failure|unauthorized|HTTP 401|rejected these credentials|invalid_client/i.test(err.message);
    const isEntitlement = /HTTP 403|refused this request|entitlement/i.test(err.message);
    const isStaleScript = /invalid client ID or secret|not subscribed to this API|invalid_scope|Missing scope/i.test(err.message);
    const isCors = /CORS|Google Sheet is not connected|Browser CORS restriction/i.test(err.message);
    let extraHint = '';
    if (isStaleScript) {
      // The "invalid client ID or secret" wording can now only come from a
      // Google Apps Script deployment older than v31, which guessed the
      // authentication method from the shape of the key and gave up before
      // it ever reached Canada Post.
      extraHint = isCloudRoute('shipping')
        ? `
          <div style="margin-top:6px;padding:8px 10px;background:var(--os-inset);border-radius:var(--os-r-field);font-size:12.5px;color:var(--os-second);line-height:1.45;">
            <strong>Check your Canada Post API credentials.</strong><br>
            Make sure the OAuth Client ID and Secret match the selected environment (Sandbox vs Live) and that Rating and Shipping scopes are enabled.
          </div>
        `
        : `
          <div style="margin-top:6px;padding:8px 10px;background:var(--os-inset);border-radius:var(--os-r-field);font-size:12.5px;color:var(--os-second);line-height:1.45;">
            <strong>Your legacy Google Sheet script is out of date.</strong><br>
            This error comes from the older script itself, not from Canada Post. Open <strong>Settings ➔ Google Sheet ➔ Legacy Apps Script setup &amp; code</strong>, copy the latest script and redeploy it, then test again.
          </div>
        `;
    } else if (isAuthFail) {
      extraHint = `
          <div style="margin-top:6px;padding:8px 10px;background:var(--os-red);border-radius:var(--os-r-field);font-size:12.5px;color:var(--os-second);line-height:1.45;">
            <strong>Canada Post refused this key and password.</strong><br>
            • Development / test keys only work with the <strong>Sandbox Environment</strong> toggle <strong>ON</strong>; production keys only work with it <strong>OFF</strong>. Try flipping it.<br>
            • The password must be the <strong>API password</strong> from the Canada Post Developer Program — not the password you sign in to canadapost.ca with.<br>
            • Copy both values again with no leading or trailing spaces.
          </div>
        `;
    } else if (isEntitlement) {
      extraHint = `
          <div style="margin-top:6px;padding:8px 10px;background:var(--os-red);border-radius:var(--os-r-field);font-size:12.5px;color:var(--os-second);line-height:1.45;">
            <strong>The key is valid but this account cannot quote rates.</strong><br>
            Sign in to the Canada Post Developer Program and confirm the account has the Rating and Shipping services enabled, and that customer number <span class="tnum">${escapeHtml(customerNumber || '—')}</span> belongs to it.
          </div>
        `;
    } else if (isCors) {
      extraHint = isCloudRoute('shipping')
        ? `
          <div style="margin-top:6px;padding:8px 10px;background:var(--os-inset);border-radius:var(--os-r-field);font-size:12.5px;color:var(--os-second);line-height:1.45;">
            <strong>Cloud shipping proxy unavailable:</strong><br>
            Canada Post blocks direct browser calls. Check that Firebase Cloud shipping is ready under <strong>Settings ➔ Cloud services</strong> and try again.
          </div>
        `
        : `
          <div style="margin-top:6px;padding:8px 10px;background:var(--os-inset);border-radius:var(--os-r-field);font-size:12.5px;color:var(--os-second);line-height:1.45;">
            <strong>Backend proxy required:</strong><br>
            Canada Post blocks direct browser calls. Enable Firebase Cloud shipping in <strong>Settings ➔ Cloud services</strong> (or connect your legacy script under <strong>Settings ➔ Google Sheet</strong>).
          </div>
        `;
    }
    draw(statusEl, `<span style="color:var(--os-text-bad);font-weight:600;">⚠ Error: ${escapeHtml(err.message)}</span>${extraHint}`);
  }
}

async function testChitChatsConnectionHandler() {
  const statusEl = $('tc-cc-status');
  const testBtn = $('tc-cc-test-btn');
  if (!statusEl || !testBtn) return;
  const clientId = $('tc-cc-client-id')?.value.trim();
  const token = $('tc-cc-token')?.value.trim();

  if (!clientId || !token) {
    statusEl.className = 'tc-status-msg tc-status-err';
    statusEl.innerHTML = '⚠ Client ID and Token are required to test connection.';
    return;
  }

  testBtn.disabled = true;
  testBtn.innerHTML = '<span class="spinner"></span>Testing…';
  statusEl.className = 'tc-status-msg';
  statusEl.innerHTML = 'Connecting to Chit Chats API…';

  try {
    const { verifyChitChatsConnection } = await import('../lib/carriers/chitchats.js');
    const result = await verifyChitChatsConnection({ clientId, token, isTest: !!$('tc-cc-test-mode')?.checked });
    if (result.ok) {
      statusEl.className = 'tc-status-msg tc-status-ok';
      statusEl.textContent = `✓ ${$('tc-cc-test-mode')?.checked ? 'Staging' : 'Live'} account authenticated. Save Config to keep these settings.`;
    } else {
      statusEl.className = 'tc-status-msg tc-status-err';
      statusEl.textContent = `⚠ Connection failed: ${result.error}`;
    }
  } catch (err) {
    statusEl.className = 'tc-status-msg tc-status-err';
    statusEl.textContent = `⚠ Error: ${err.message}`;
  } finally {
    testBtn.disabled = false;
    testBtn.innerHTML = 'Test Connection';
  }
}

export {
  claudeSettingsActions, diagnoseCanadaPostHandler, hydrateCredentialField, noteCanadaPostMigration,
  refreshClaudeSettings, refreshIntegrationStatusPills, renderCanadaPostKeySets, saveTaxCenterSettings,
  syncVertexModelSelect, testCanadaPostConnectionHandler, testChitChatsConnectionHandler, testGeminiKeyFromSettings,
  testOpenRouterConnectionFromSettings, testShippoConnectionHandler, testZonosConnectionHandler,
  wireIntegrationStatusPills,
};
