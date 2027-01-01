// The app's frame for a publisher and for an author, before any figures are in it.
import { authorIsSignedIn, lockedBook } from '../core/session.js';
import { BOOKS } from '../core/store.js';
import { $ } from '../lib/dom.js';
import { startPhoneApp } from './phone-door.js';
import { applyBookAccentTokens } from '../features/book-accent.js';
import { syncRoleUI, updateRoleToggleButton } from '../features/role-view.js';

// The app's frame for a role, without loading anything (boot does that).
export function showAppShell(role, bookId) {
  $('pw-gate').style.display = 'none';
  $('pw-app').style.display = '';
  if (role === 'author' || authorIsSignedIn()) {
    document.getElementById('main-app').classList.add('author-mode');
    const allOv = $('tab-all-overview');
    if (allOv) { allOv.style.display = 'none'; allOv.classList.remove('active'); }
    $('tab-bar').style.display = '';
    const wm = $('author-watermark'); if (wm) { wm.textContent = BOOKS[bookId || lockedBook()]?.title + ' · Author view'; wm.style.display = ''; }
    const sheetsBtn = $('sheets-tab-btn'); if (sheetsBtn) sheetsBtn.style.display = 'none';
    const websiteTabBtn = $('website-tab-btn'); if (websiteTabBtn) websiteTabBtn.style.display = 'none';
    const backupsBtn = $('backups-tab-btn'); if (backupsBtn) backupsBtn.style.display = 'none';
    const websitePanel = $('tab-website');
    if (websitePanel) {
      websitePanel.style.display = 'none';
      websitePanel.classList.remove('active');
    }
    const openLink = $('sheets-open-link'); if (openLink) openLink.style.display = 'none !important';
    const style = document.getElementById('author-mode-hides') || document.createElement('style');
    style.id = 'author-mode-hides';
    style.textContent = '#sheets-open-link{display:none!important;}#side-sheets-open{display:none!important;}#open-sheet-link{display:none!important;}#d-breakeven-kpi{display:none!important;}#d-breakeven-block{display:none!important;}#d-reimburse-sect{display:none!important;}#d-expenses-sect{display:none!important;}#d-expenses-kpi{display:none!important;}#d-reimburse-kpi{display:none!important;}#danger-zone-sect{display:none!important;}#danger-zone-block{display:none!important;}#import-btn{display:none!important;}#tab-all-overview{display:none!important;}#backups-tab-btn{display:none!important;}#exp-ai-btn{display:none!important;}';
    document.head.appendChild(style);
  } else {
    // Publisher — show the import button
    const importBtn = $('import-btn'); if (importBtn) importBtn.style.display = '';
    const websiteTabBtn = $('website-tab-btn'); if (websiteTabBtn) websiteTabBtn.style.display = '';
    const backupsBtn = $('backups-tab-btn'); if (backupsBtn) backupsBtn.style.display = '';
  }
  updateRoleToggleButton();
  syncRoleUI();
  startPhoneApp();
}

// An artist's own book on its dashboard tab, nothing else (boot, and the
// startup preview before boot).
export function showAuthorBookFrame(bookId) {
  applyBookAccentTokens(bookId);
  $('tab-all-overview').style.display = 'none';
  $('tab-all-overview').classList.remove('active');
  $('tab-bar').style.display = '';
  $('tab-dashboard').style.display = 'block';
  $('tab-dashboard').classList.add('active');
}
