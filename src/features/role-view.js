// What the frame around a page shows a publisher and an author: the buttons, the line under the title, the figures at the top.
import { renderAll, switchTab } from '../core/navigation.js';
import { authorIsSignedIn, inAuthorPreview, isAuthor, isPublisherSession, toggleAuthorPreview } from '../core/session.js';
import { BOOKS, activeBook, getBook } from '../core/store.js';
import { refreshUpdateBadge, renderUpdatedStamps } from './app-update.js';
import { drawNeedsYou } from './todo-screens.js';
import { exposeToPage } from '../lib/actions.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { showToast } from '../lib/toast.js';
import { screens } from '../core/screens.js';
import { visitRead } from '../data/device.js';

export function updateRoleToggleButton() {
  const btn = $('role-toggle-btn');
  if (!btn) return;
  const canToggle = isPublisherSession() && !!activeBook && activeBook !== 'all';
  if (!canToggle) {
    btn.style.display = 'none';
    return;
  }
  btn.style.display = '';
  btn.textContent = inAuthorPreview(activeBook) ?'Publisher view' : 'Author view';
}

export function updateSubheader() {
  // Brand tag stays a clean, constant "INVENTORY" in every view.
  const sub = $('hdr-sub');
  if (sub) sub.textContent = 'Inventory';

  // Author/book context lives on the tab bar so the brand block stays one line.
  const auth = $('tab-author');
  if (auth) {
    if (isAuthor()) {
      const book = getBook();
      const title = book && book.title ? book.title : 'Your book';
      draw(auth, `<span class="tab-author-dot" aria-hidden="true"></span><span class="tab-author-title">${escapeHtml(title)}</span><span class="tab-author-tag">Author view</span>`);
      auth.title = `${title} · Author view`;
      auth.classList.add('on');
    } else {
      auth.classList.remove('on');
      auth.textContent = '';
    }
  }

  renderUpdatedStamps();
}

// The header can't hold the brand, book switcher, action menus AND the KPI
// stats on one line at laptop widths, so on desktop the stat strip lives on
// the (mostly empty) tab bar instead. On mobile the header is intentionally
// stacked, so the stats stay in their full-width header row.
export function placeKpiStrip() {
  const kpi = document.querySelector('.kpi-cluster');
  if (!kpi) return;
  const tabBar = $('tab-bar');
  const headerRight = document.querySelector('.header-right');
  const hsep = $('kpi-hsep');
  const desktop = window.matchMedia('(min-width:769px)').matches;
  if (desktop && tabBar) {
    if (kpi.parentElement !== tabBar) tabBar.insertBefore(kpi, $('tab-author'));
    if (hsep) hsep.style.display = 'none';
  } else if (headerRight) {
    if (kpi.parentElement !== headerRight) headerRight.insertBefore(kpi, hsep);
    if (hsep) hsep.style.display = '';
  }
}

let _kpiResizeBound = false;

export function bindKpiResize() {
  if (_kpiResizeBound) return;
  _kpiResizeBound = true;
  let t;
  window.addEventListener('resize', () => { clearTimeout(t); t = setTimeout(placeKpiStrip, 150); });
}

export function syncRoleUI() {
  const authorNow = isAuthor();
  window.dispatchEvent(new Event('inventory-role-change'));
  // Publisher app-shell (left sidebar): on only for a publisher session that is
  // NOT currently in author view. Scopes all sidebar CSS; authors/logged-out
  // see the unchanged header + tab bar. (Desktop only — CSS reverts < 861px.)
  const pwApp = document.getElementById('pw-app');
  if (pwApp) pwApp.classList.toggle('pub-shell', !authorNow && isPublisherSession());
  // The Website · Inventory switcher follows the same rule (publisher, own view).
  try { screens.refreshAppSwitch(); } catch (e) { console.warn('[app switch] refresh failed', e); }
  updateSubheader();
  placeKpiStrip();
  bindKpiResize();

  // Publisher-only chrome: hidden in author view, shown (with its normal
  // display value) in publisher view.
  const PUBLISHER_ONLY_IDS = [
    'todo-sidebar-btn', 'website-tab-btn', 'd-qr-btn', 'webanalytics-tab-btn',
    'sidebar-webanalytics-btn', 'shipping-tab-btn', 'bigcartel-tab-btn', 'sidebar-bigcartel-btn',
  ];
  for (const id of PUBLISHER_ONLY_IDS) {
    const el = $(id);
    if (el) el.style.display = authorNow ? 'none' : '';
  }
  // myqr tab is AUTHOR-only
  const myqrTabBtn = $('myqr-tab-btn');
  if (myqrTabBtn) myqrTabBtn.style.display = authorNow ? '' : 'none';

  const wm = $('author-watermark');
  if (wm && isPublisherSession() && activeBook !== 'all' && inAuthorPreview(activeBook)) {
    wm.textContent = `${BOOKS[activeBook].title} · Author view preview`;
    wm.style.display = '';
  } else if (wm && !authorIsSignedIn() &&!(visitRead('lm-unlocked') || '').startsWith('author:')) {
    wm.style.display = 'none';
  }

  // When switching TO author view — redirect away from publisher-only tabs
  const publisherOnlyActive = $('tab-website')?.classList.contains('active')
    || $('tab-taxcenter')?.classList.contains('active')
    || $('tab-receipts')?.classList.contains('active')
    || $('tab-sheets')?.classList.contains('active')
    || $('tab-backups')?.classList.contains('active')
    || $('tab-qrcodes')?.classList.contains('active')
    || $('tab-booknet')?.classList.contains('active')
    || $('tab-reconcile')?.classList.contains('active')
    || $('tab-webanalytics')?.classList.contains('active')
    || $('tab-shipping')?.classList.contains('active')
    || $('tab-bigcartel')?.classList.contains('active');
  if (authorNow && publisherOnlyActive) switchTab('dashboard');

  // When switching BACK to publisher view — redirect away from author-only myqr tab
  if (!authorNow && $('tab-myqr')?.classList.contains('active')) switchTab('dashboard');

  // Invoices section: publisher-only inside the Consignment tab
  screens.renderInvoices();

  // Update badge visibility when changing views (publisher view vs author preview)
  refreshUpdateBadge();

  // Update Profile/Test tabs visibility when changing views
  const profileToggle = $('profile-toggle-group');
  if (profileToggle) {
    profileToggle.style.display = (isPublisherSession() && !authorNow) ? 'inline-flex' : 'none';
  }
}

export function toggleCurrentBookView() {
  if (!isPublisherSession() || !activeBook || activeBook === 'all') return;
  const previewing = toggleAuthorPreview(activeBook);
  updateRoleToggleButton();
  syncRoleUI();
  renderAll();
  drawNeedsYou();
  showToast(
    previewing
      ? `Author view enabled for ${BOOKS[activeBook].title}`
      : `Publisher view restored for ${BOOKS[activeBook].title}`
  );
}

/** Let the page's buttons reach this. */
export function startRoleView() {
  exposeToPage({ toggleCurrentBookView });
}
