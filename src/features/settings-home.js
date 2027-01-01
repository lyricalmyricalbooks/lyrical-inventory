// Settings: the All settings list, and moving between its parts.
//
// One row per part of the set-up, with where it stands. Parts kept on this
// screen open their own section; the rest open the screen they still live on.
// Statuses are read from what the other screens already show (the key cards'
// pills, the Sheet badge), so this list can never disagree with them.
import { openNotificationsPanel } from './notifications-panel.js';
import { TEST_PROFILE_ACTIVE } from '../test-profile-boot.js';
import { BOOK_LIST } from '../core/store.js';
import { cloudCostsRow, preloadCloudCosts, renderCloudCosts } from './cloud-costs.js';
import { loadLetterhead } from './letterhead.js';
import { pickProfitBook } from './profit-settings.js';
import { oneMoneyMenu, setMoneyMenu } from './money-nav.js';
import { taxCentre } from './taxcentre-door.js';
import { BACKEND_FEATURES, isCloudRoute } from '../lib/cloud-api.js';
import { draw } from '../lib/draw.js';
import { showToast } from '../lib/toast.js';
import { escapeHtml } from '../lib/html.js';
import { renderConnections } from '../lib/integration-watch.js';
import { moreIconHtml, settingsIconFor } from '../lib/more-icons.js';
import { refreshProblemsCard } from '../lib/problem-report.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { switchTab } from '../core/navigation.js';
import { $ } from '../lib/dom.js';
import { isAuthor } from '../core/session.js';
import { sheetsUrl } from '../core/sheet-address.js';
import { cloudServicesScreen, sheetsTab } from '../core/lazy-screens.js';
import { _cloudStatusCache } from './sheets-connection.js';

let activeSettingsSubTab = 'home';
const SETTINGS_PILL_TONE = { ok: 'is-ready', need: 'is-attention', plain: 'is-idle' };

function settingsPillState(keys) {
  const pills = keys.map((k) => document.getElementById(`tc-service-status-${k}`)).filter(Boolean);
  const ready = pills.filter((p) => p.classList.contains('is-ready')).length;
  const attention = pills.some((p) => p.classList.contains('is-attention'));
  return { ready, total: pills.length, attention };
}

function cloudServicesRowStatus() {
  if (TEST_PROFILE_ACTIVE) return { status: 'Test mode', tone: 'plain' };
  const cloudCount = BACKEND_FEATURES.filter((f) => isCloudRoute(f.key)).length;
  const { loaded, googleConnected, spreadsheetId, spreadsheetUrl, lastError } = _cloudStatusCache;
  if (lastError) return { status: 'Needs attention', tone: 'need' };
  if (!loaded) return { status: 'Open', tone: 'plain' };
  if (!googleConnected && !spreadsheetId && !spreadsheetUrl && cloudCount === 0) {
    return { status: 'Not set up', tone: 'plain' };
  }
  if (!googleConnected) return { status: 'Needs Google', tone: 'need' };
  if (isCloudRoute('sheets') && !spreadsheetId && !spreadsheetUrl) return { status: 'Needs Sheet', tone: 'need' };
  return { status: cloudCount > 0 ? 'Connected' : 'Ready', tone: 'ok' };
}

function settingsHomeGroups() {
  const ship = settingsPillState(['shippo', 'canadapost', 'chitchats', 'zonos']);
  const ai = settingsPillState(['gemini']);
  const cloudAi = TAX_CENTER.settings?.aiProvider !== 'legacy' && isCloudRoute('receiptAi');
  const cloudSheetRoute = isCloudRoute('sheets');
  const cloudLinked = Boolean(_cloudStatusCache.spreadsheetId || _cloudStatusCache.spreadsheetUrl);
  const sheetOn = cloudSheetRoute ? cloudLinked : Boolean(sheetsUrl);
  const sheetStatus = cloudSheetRoute
    ? (cloudLinked ? 'Connected (Cloud)' : 'Not linked')
    : (sheetOn ? 'Connected' : 'Not connected');
  const bookCount = BOOK_LIST.length;
  return [
    {
      label: 'Store & books',
      rows: [
        { title: 'Books and profit', sub: 'Book list, print runs and author profit shares',
          status: bookCount === 1 ? '1 book' : `${bookCount} books`, tone: 'plain', part: 'catalog' },
        { title: 'Stripe', sub: 'Payments, card reader & Stripe fees, on the Stripe screen', status: 'Open', tone: 'plain', screen: 'reconcile' },
        { title: 'Money in the menu', sub: 'One Money page, or Stripe, Expenses and Receipts on their own', status: oneMoneyMenu() ? 'One page' : 'Three pages', tone: 'plain', screen: 'moneymenu' },
        { title: 'BookNet', sub: 'The file that tells bookshops and libraries about your books', status: 'Open', tone: 'plain', screen: 'booknet' },
      ],
    },
    {
      label: 'Connections',
      rows: [
        { title: 'Cloud services', sub: 'Google sign-in, Sheet access and service checks', ...cloudServicesRowStatus(), part: 'cloudservices' },
        { title: 'Google Sheet', sub: cloudSheetRoute ? 'Sync status, full rebuild, and sync log' : 'A copy of every sale and expense',
          status: sheetStatus, tone: sheetOn ? 'ok' : (cloudSheetRoute ? 'need' : 'plain'), part: 'sync' },
        { title: 'Shipping', sub: 'Shippo, Canada Post, Chit Chats and Zonos keys',
          status: ship.total ? `${ship.ready} of ${ship.total} set` : 'Open',
          tone: ship.attention ? 'need' : ship.ready ? 'ok' : 'plain', part: 'shipping' },
        { title: 'AI and receipts', sub: 'Choose a model for Intelligence and receipt scans',
          status: cloudAi ? 'Google Cloud' : ai.ready ? 'Set' : 'Needs a key', tone: cloudAi ? 'plain' : ai.ready ? 'ok' : 'need', part: 'ai' },
      ],
    },
    {
      label: 'Tools',
      rows: [
        { title: 'Letterhead', sub: 'Letters on your own stationery', status: 'Open', tone: 'plain', part: 'letterhead' },
        { title: 'Notifications', sub: 'What the app tells you about, on this device', status: 'Open', tone: 'plain', screen: 'notifications' },
        { title: 'Backups', sub: 'Download or restore snapshots (daily cloud backups run automatically)', status: 'Open', tone: 'plain', screen: 'backups' },
        { title: 'Cloud costs', sub: 'What Google charges for each of your apps', ...cloudCostsRow(), part: 'cloudcosts' },
      ],
    },
  ];
}

/** Draw it again, but only while it is the part of Settings being looked at. */
export function refreshSettingsHome() {
  if (activeSettingsSubTab === 'home' && $('tab-sheets')?.classList.contains('active')) renderSettingsHome();
}

function renderSettingsHome() {
  const list = document.getElementById('settings-home-list');
  if (!list) return;
  // Fill the key cards first so their pills, which the rows read, are current.
  // If their file is still on its way, the list is drawn again when it is here.
  if (taxCentre.module()) taxCentre.call('_tcRenderStatusHeaders');
  else taxCentre.get().then(renderSettingsHome, () => {});
  draw(list, settingsHomeGroups().map((group) => `
    <section class="settings-home-group" aria-label="${escapeHtml(group.label)}">
      <h3 class="settings-home-group-label">${escapeHtml(group.label)}</h3>
      <div class="card settings-home-list">
        ${group.rows.map((r) => `
          <button type="button" class="settings-home-row" data-action="settings.go" ${r.part ? `data-part="${r.part}"` : `data-screen="${r.screen}"`}>
            <span class="settings-home-ic" aria-hidden="true">${moreIconHtml(settingsIconFor(r.part || r.screen))}</span>
            <span class="settings-home-text"><span class="settings-home-title">${escapeHtml(r.title)}</span><span class="settings-home-sub">${escapeHtml(r.sub)}</span></span>
            ${r.status === 'Open' ? '' : `<span class="tc-service-status ${SETTINGS_PILL_TONE[r.tone]}">${escapeHtml(r.status)}</span>`}
            <span class="settings-home-chev" aria-hidden="true">›</span>
          </button>`).join('')}
      </div>
    </section>`).join(''));
  renderConnections();
  void refreshProblemsCard();
  // Last month's total on the Cloud costs row, once it has loaded.
  if (cloudCostsRow().status === 'Open') {
    void preloadCloudCosts().then(() => {
      if (activeSettingsSubTab === 'home' && cloudCostsRow().status !== 'Open') renderSettingsHome();
    });
  }
}

/** Open Settings at one part, e.g. from the Shipping screen's "Change in Settings". */
function openSettingsSection(sub = 'home', focusId = '') {
  if (isAuthor()) return;
  switchTab('sheets');
  switchSettingsSubTab(sub);
  if (focusId) setTimeout(() => document.getElementById(focusId)?.focus(), 60);
}

const settingsActions = {
  // A row on Settings › All settings: a part of this screen, or another screen.
  'settings.go': (el) => {
    const { part, screen } = el.dataset;
    if (part) switchSettingsSubTab(part);
    else if (screen === 'notifications') openNotificationsPanel();
    else if (screen === 'moneymenu') { setMoneyMenu(!oneMoneyMenu()); renderSettingsHome(); showToast(oneMoneyMenu() ? 'The menu has one Money page' : 'The menu has Stripe, Expenses and Receipts again'); }
    else if (screen) switchTab(screen);
  },
  'settings.open': (el) => openSettingsSection(el.dataset.part || 'home'),
  'profit.pick': (el) => pickProfitBook(el.dataset.book),
};

function switchSettingsSubTab(subTabName) {
  activeSettingsSubTab = subTabName;
  const sheetBadge = $('sheets-badge2');
  if (sheetBadge) sheetBadge.hidden = subTabName === 'cloudservices';
  const subTabs = ['home', 'profit', 'catalog', 'shipping', 'ai', 'sync', 'letterhead', 'cloudcosts', 'cloudservices'];
  subTabs.forEach(tab => {
    const btn = document.getElementById('btn-subtab-' + tab);
    const sec = document.getElementById('settings-sec-' + tab);
    if (btn && sec) {
      if (tab === subTabName) {
        btn.classList.add('active');
        sec.style.display = 'block';
      } else {
        btn.classList.remove('active');
        sec.style.display = 'none';
      }
    }
  });
  if (subTabName === 'sync') {
    sheetsTab.call('updateSheetsTabUI');
  }
  if (subTabName === 'letterhead') loadLetterhead();
  // Cloud costs has no tab of its own (it opens from All settings), so All settings stays lit as the way back.
  if (subTabName === 'cloudcosts') {
    document.getElementById('btn-subtab-home')?.classList.add('active');
    void renderCloudCosts();
  }
  if (subTabName === 'cloudservices') {
    document.getElementById('btn-subtab-home')?.classList.add('active');
    void cloudServicesScreen.call('renderCloudServices');
  }
  if (subTabName === 'home') renderSettingsHome();
  if (subTabName === 'shipping' || subTabName === 'ai') taxCentre.call('_tcRenderStatusHeaders');
}

export {
  activeSettingsSubTab,
  openSettingsSection,
  renderSettingsHome,
  settingsActions,
  switchSettingsSubTab,
};
