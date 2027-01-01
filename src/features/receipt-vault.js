/** The receipts vault: where every receipt is kept, the gallery and the picture viewer. */
import { now, on } from '../lib/actions.js';
import { BOOKS, states } from '../core/store.js';
import { ensurePdfJs } from '../lib/external-scripts.js';
import { draw } from '../lib/draw.js';
import { pdfSource } from '../lib/external-scripts.js';
import { backfillMissingGmailReceipts, loadReceiptFolderHandle, resolveLocalReceiptFile } from './receipts.js';
import { openM } from '../lib/modal.js';
import { escapeHtml } from '../lib/html.js';
import { fmt } from '../lib/money.js';
import { backfillableGmailExpenses, receiptOwners, summarizeReceiptStorage } from '../lib/receipt-storage.js';
import { _tcLedgerSpecialFilter } from './tax-ledger.js';
import { _tcIsPdfName } from './trip-report.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';
import { isTestBookId } from '../core/test-books.js';
import { readJson, storageRemove, writeJson } from '../data/device.js';

/**
 * Where the receipts live, stated neutrally.
 *
 * This used to nag: "40 receipts waiting to be filed, the oldest 95 days,
 * anything past 14 days is worth bringing down now." That framing came from
 * treating the local folder as the real home and the cloud as a queue to drain.
 * With the cloud as the permanent home, receipts held there are simply stored,
 * and the only thing worth flagging is an expense with no receipt at all — the
 * one an accountant will actually ask about.
 *
 * The folder-unreachable banner and the offline-copies readout are rendered by
 * receipt-folder.js, which owns the folder handle and the cache.
 */
const DISMISSED_NOTICES_KEY = 'lm-dismissed-receipt-notices';

function getDismissedReceiptNotices() {
  return readJson(DISMISSED_NOTICES_KEY, {});
}

function isReceiptNoticeDismissed(key) {
  const map = getDismissedReceiptNotices();
  return !!map[key];
}

function dismissReceiptNotice(key) {
  try {
    const map = getDismissedReceiptNotices();
    map[key] = true;
    if (!writeJson(DISMISSED_NOTICES_KEY, map)) throw new Error('This device could not keep it');
    _tcRenderReceiptStorage();
    if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
      window.showToast('Notice dismissed', 'ok', 3000);
    }
  } catch (e) {
    console.error('Failed to dismiss notice', e);
  }
}

function resetDismissedReceiptNotices() {
  try {
    storageRemove(DISMISSED_NOTICES_KEY);
    _tcRenderReceiptStorage();
    if (typeof window !== 'undefined' && typeof window.showToast === 'function') {
      window.showToast('✓ Dismissed notices restored', 'ok', 3000);
    }
  } catch (e) {
    console.error('Failed to reset notices', e);
  }
}

function _tcRenderReceiptStorage() {
  const el = $('tc-cloud-backlog');
  const viewBtn = $('tc-view-cloud-btn');
  const exportBtn = $('tc-export-receipts-btn');
  const resetBtn = $('tc-reset-notices-btn');
  if (!el) return;

  const owners = receiptOwners(TAX_CENTER.businessExpenses, states, BOOKS);
  const s = summarizeReceiptStorage(owners.map(o => o.exp));

  if (viewBtn) viewBtn.style.display = s.cloudFiles ? '' : 'none';
  if (exportBtn) exportBtn.style.display = s.totalFiles ? '' : 'none';

  const countBadge = $('tc-vault-gallery-count');
  if (countBadge) countBadge.textContent = String(s.totalFiles || 0);

  if (!s.totalFiles && !s.withoutReceipts) {
    el.style.display = 'none';
    el.innerHTML = '';
    return;
  }

  const isSelected = (type) => _tcLedgerSpecialFilter === type ? ' is-selected-filter' : '';

  // Stat grid tiles
  // What is missing comes first on a computer: it is the only tile that asks for anything.
  const wide = window.matchMedia?.('(min-width: 769px)').matches !== false;
  /** @type {string[]} */
  const tiles = [];
  /** @type {string[]} */
  const missing = [];
  if (s.withoutReceipts) {
    missing.push(`
      <div class="tc-receipt-tile is-warning${isSelected('missing')}" role="button" tabindex="0" ${on.click('tcFilterLedgerByReceiptStorage', 'missing')} data-keys title="Click to filter ledger to expenses missing receipts">
        <div class="tc-tile-icon">⚠️</div>
        <div class="tc-tile-body">
          <div class="tc-tile-num">${s.withoutReceipts.toLocaleString()}</div>
          <div class="tc-tile-label">Missing receipt</div>
          <div class="tc-tile-hint">Add them before you file your taxes</div>
        </div>
        <span class="tc-tile-go" aria-hidden="true">See which ones</span>
      </div>
    `);
  }
  if (wide) tiles.push(...missing);

  tiles.push(`
    <div class="tc-receipt-tile${isSelected('local')}" role="button" tabindex="0" ${on.click('tcFilterLedgerByReceiptStorage', 'local')} data-keys title="Click to filter ledger to expenses stored in your local folder">
      <div class="tc-tile-icon is-mint">📁</div>
      <div class="tc-tile-body">
        <div class="tc-tile-num">${s.localFiles}</div>
        <div class="tc-tile-label">In your folder</div>
        <div class="tc-tile-hint">Saved in the receipts folder on this computer</div>
      </div>
    </div>
  `);

  tiles.push(`
    <div class="tc-receipt-tile ${s.cloudFiles ? 'is-active' : ''}${isSelected('cloud')}" role="button" tabindex="0" ${on.click('tcFilterLedgerByReceiptStorage', 'cloud')} data-keys title="Click to filter ledger to expenses saved in cloud backup">
      <div class="tc-tile-icon is-sky">☁️</div>
      <div class="tc-tile-body">
        <div class="tc-tile-num">${s.cloudFiles}</div>
        <div class="tc-tile-label">Backed up online</div>
        <div class="tc-tile-hint">Stored safely online</div>
      </div>
    </div>
  `);

  if (s.linkedFiles) {
    tiles.push(`
      <div class="tc-receipt-tile${isSelected('linked')}" role="button" tabindex="0" ${on.click('tcFilterLedgerByReceiptStorage', 'linked')} data-keys title="Click to filter ledger to expenses with external receipt links">
        <div class="tc-tile-icon is-lilac">🔗</div>
        <div class="tc-tile-body">
          <div class="tc-tile-num">${s.linkedFiles}</div>
          <div class="tc-tile-label">Web links</div>
        <div class="tc-tile-hint">Receipts saved as a link to another website</div>
        </div>
      </div>
    `);
  }

  if (s.linkOnlyExpenses) {
    tiles.push(`
      <div class="tc-receipt-tile is-notice${isSelected('label')}" role="button" tabindex="0" ${on.click('tcFilterLedgerByReceiptStorage', 'label')} data-keys title="Click to filter ledger to expenses with shipping labels only">
        <div class="tc-tile-icon">🏷️</div>
        <div class="tc-tile-body">
          <div class="tc-tile-num">${s.linkOnlyExpenses}</div>
          <div class="tc-tile-label">Shipping label only</div>
        <div class="tc-tile-hint">Postage with a label but no Shippo receipt yet</div>
        </div>
      </div>
    `);
  }
  if (!wide) tiles.push(...missing);

  // Actionable advisory alerts (dismissible)
  const notices = [];
  const dismissed = getDismissedReceiptNotices();

  const gmailMissing = backfillableGmailExpenses(TAX_CENTER.businessExpenses || []).length;
  // The tile above already counts them; the notice is only worth its room when it can fetch some.
  if (s.withoutReceipts && gmailMissing && !dismissed.missing) {
    notices.push(`
      <div class="tc-receipt-alert is-warn" id="tc-notice-missing">
        <span class="tc-alert-glyph" aria-hidden="true"><svg class="ic" focusable="false"><use href="#ic-alert"/></svg></span>
        <div class="tc-alert-info">
          <strong>${s.withoutReceipts} expense${s.withoutReceipts === 1 ? '' : 's'} without a receipt</strong>
          ${gmailMissing ? `<button type="button" class="btn gold sm tc-alert-cta" data-tc-action="backfill-gmail-receipts">Fetch ${gmailMissing} missing Gmail receipt${gmailMissing === 1 ? '' : 's'}</button>` : ''}
        </div>
        <button class="tc-alert-dismiss" type="button" ${on.click('dismissReceiptNotice', 'missing')} title="Dismiss this notice" aria-label="Dismiss notice">✕</button>
      </div>
    `);
  }
  if (s.linkOnlyExpenses && !dismissed.shippo) {
    notices.push(`
      <div class="tc-receipt-alert is-info" id="tc-notice-shippo">
        <span class="tc-alert-glyph" aria-hidden="true"><svg class="ic" focusable="false"><use href="#ic-link"/></svg></span>
        <div class="tc-alert-info">
          <strong>${s.linkOnlyExpenses} postage expense${s.linkOnlyExpenses === 1 ? ' has' : 's have'} a shipping label but no receipt.</strong>
          <span>Shippo sends a receipt for postage each week. Fetch them here.</span>
          <button type="button" class="btn sm ink tc-alert-cta" ${on.click('findShippoReceipts', now('this'))}>Find my Shippo receipts</button>
        </div>
        <button class="tc-alert-dismiss" type="button" ${on.click('dismissReceiptNotice', 'shippo')} title="Dismiss this notice" aria-label="Dismiss notice">✕</button>
      </div>
    `);
  }

  if (resetBtn) {
    resetBtn.style.display = (dismissed.missing || dismissed.shippo) ? '' : 'none';
  }

  el.className = (s.withoutReceipts || s.linkOnlyExpenses) ? 'tc-cloud-backlog is-stale' : 'tc-cloud-backlog';
  el.innerHTML = `<div class="tc-receipt-stat-head">Where they are</div><div class="tc-receipt-stat-grid">${tiles.join('')}</div>`
    + (notices.length ? `<div class="tc-receipt-alert-stack">${notices.join('')}</div>` : '');
  el.style.display = '';
  const backfillBtn = el.querySelector('[data-tc-action="backfill-gmail-receipts"]');
  if (backfillBtn) {
    backfillBtn.addEventListener('click', async () => {
      const prevText = backfillBtn.textContent;
      backfillBtn.disabled = true;
      backfillBtn.textContent = 'Fetching…';
      try {
        await backfillMissingGmailReceipts();
      } finally {
        if (backfillBtn.isConnected) {
          backfillBtn.disabled = false;
          backfillBtn.textContent = prevText;
        }
      }
    });
  }
}

// ── Receipts vault Visual Gallery & Lightbox ────────────────────────────────
let _tcVaultViewMode = 'overview';
let _tcGallerySearch = '';
let _tcGalleryCategory = 'all';
let _tcGalleryPage = 0;
const TC_GALLERY_PAGE_SIZE = 12;

function tcSetVaultView(mode) {
  _tcVaultViewMode = mode === 'gallery' ? 'gallery' : 'overview';
  const btnOverview = $('btn-vault-view-overview');
  const btnGallery = $('btn-vault-view-gallery');
  const secOverview = $('tc-vault-overview-view');
  const secGallery = $('tc-vault-gallery-view');

  if (btnOverview && btnGallery && secOverview && secGallery) {
    if (_tcVaultViewMode === 'gallery') {
      btnGallery.classList.add('active');
      btnOverview.classList.remove('active');
      secGallery.style.display = '';
      secOverview.style.display = 'none';
      _tcRenderReceiptGallery();
    } else {
      btnOverview.classList.add('active');
      btnGallery.classList.remove('active');
      secOverview.style.display = '';
      secGallery.style.display = 'none';
      _tcRenderReceiptStorage();
    }
  }
}

function tcGallerySearchInput(v) {
  _tcGallerySearch = (v || '').trim().toLowerCase();
  _tcGalleryPage = 0;
  _tcRenderReceiptGallery();
}

function tcGalleryFilterChange() {
  const catSel = $('tc-gallery-category');
  _tcGalleryCategory = catSel ? catSel.value : 'all';
  _tcGalleryPage = 0;
  _tcRenderReceiptGallery();
}

function _tcAllReceiptItems() {
  const items = [];
  const baseCurrency = TAX_CENTER.settings?.baseCurrency || 'CAD';

  // Business Expenses
  (TAX_CENTER.businessExpenses || []).forEach(e => {
    const files = (Array.isArray(e.receiptFiles) && e.receiptFiles.length) ? e.receiptFiles : (e.receipt ? [e.receipt] : []);
    files.forEach(ref => {
      if (!ref || typeof ref !== 'string') return;
      items.push({
        sourceType: 'businessExpense',
        id: e.id,
        desc: e.desc || 'Expense',
        date: e.date || '',
        cat: e.cat || 'Other',
        amount: e.baseAmount != null ? e.baseAmount : (e.amount || 0),
        currency: baseCurrency,
        origAmount: e.amount || 0,
        origCurrency: e.currency || 'CAD',
        receiptRef: ref,
        trip: e.trip || ''
      });
    });
  });

  // Book Expenses
  Object.keys(BOOKS).forEach(bid => {
    if (isTestBookId(bid)) return;
    const s = states[bid];
    if (!s || !s.expenses) return;
    const bTitle = BOOKS[bid]?.title || '';
    s.expenses.forEach(e => {
      const files = (Array.isArray(e.receiptFiles) && e.receiptFiles.length) ? e.receiptFiles : (e.receipt ? [e.receipt] : []);
      files.forEach(ref => {
        if (!ref || typeof ref !== 'string') return;
        items.push({
          sourceType: 'bookExpense',
          bookId: bid,
          id: e.id,
          desc: `${e.desc || 'Expense'} (${bTitle})`,
          date: e.date || '',
          cat: e.cat || 'Project Expense',
          amount: e.baseAmount != null ? e.baseAmount : (e.amount || 0),
          currency: baseCurrency,
          origAmount: e.origAmount != null ? e.origAmount : (e.amount || 0),
          origCurrency: e.origCurrency || e.currency || 'CAD',
          receiptRef: ref,
          trip: ''
        });
      });
    });
  });

  // Sort latest date first
  // ⚡ Bolt: Optimize date string sorting by bypassing slow localeCompare
  items.sort((a, b) => { const aDate = a.date || ''; const bDate = b.date || ''; return bDate < aDate ? -1 : (bDate > aDate ? 1 : 0); });
  return items;
}

function _tcRenderReceiptGallery() {
  const grid = $('tc-gallery-grid');
  const countBadge = $('tc-vault-gallery-count');
  if (!grid) return;

  const allItems = _tcAllReceiptItems();
  if (countBadge) countBadge.textContent = String(allItems.length);

  // Populate category select options if empty
  const catSel = $('tc-gallery-category');
  if (catSel && catSel.options.length <= 1) {
    const cats = Array.from(new Set(allItems.map(i => i.cat).filter(Boolean))).sort();
    draw(catSel, '<option value="all">All Categories</option>' + cats.map(c => `<option value="${escapeHtml(c)}">${escapeHtml(c)}</option>`).join(''));
  }

  // Filter items
  let filtered = allItems;
  if (_tcGalleryCategory && _tcGalleryCategory !== 'all') {
    filtered = filtered.filter(i => i.cat === _tcGalleryCategory);
  }
  if (_tcGallerySearch) {
    filtered = filtered.filter(i => `${i.desc} ${i.cat} ${i.trip} ${i.date} ${i.receiptRef}`.toLowerCase().includes(_tcGallerySearch));
  }

  const baseCurrency = TAX_CENTER.settings?.baseCurrency || 'CAD';
  const totalPages = Math.max(1, Math.ceil(filtered.length / TC_GALLERY_PAGE_SIZE));
  if (_tcGalleryPage >= totalPages) _tcGalleryPage = totalPages - 1;
  if (_tcGalleryPage < 0) _tcGalleryPage = 0;

  const pageStart = _tcGalleryPage * TC_GALLERY_PAGE_SIZE;
  const pageItems = filtered.slice(pageStart, pageStart + TC_GALLERY_PAGE_SIZE);

  window._tcGalleryRenderedItems = filtered;

  if (pageItems.length === 0) {
    draw(grid, `<div class="empty-state" style="grid-column:1/-1;padding:40px 20px;">
      <div class="e-icon">🗂</div>
      <div>${_tcGallerySearch || _tcGalleryCategory !== 'all' ? 'No receipts match your search filter' : 'No receipts attached yet. Drop receipts when logging expenses.'}</div>
    </div>`);
    const pg = $('tc-gallery-pagination');
    if (pg) pg.innerHTML = '';
    return;
  }

  draw(grid, pageItems.map((item, idx) => {
    const isPdf = _tcIsPdfName(item.receiptRef);
    const globalIdx = pageStart + idx;
    const isCloud = item.receiptRef.startsWith('cloud://');
    const isLocal = item.receiptRef.startsWith('local://');
    const storageBadge = isCloud
      ? '<span class="pill blue" style="font-size:12.5px;">☁️ Cloud</span>'
      : isLocal
        ? '<span class="pill green" style="font-size:12.5px;">📁 Local</span>'
        : '<span class="pill gray" style="font-size:12.5px;">🔗 Link</span>';

    const thumbHtml = isPdf
      ? `<div class="tc-gallery-pdf-badge"><span style="font-size:28px;">📄</span><span style="font-size:12.5px;font-weight:700;margin-top:4px;">PDF DOCUMENT</span></div>`
      : `<div class="tc-gallery-img-thumb"><span style="font-size:28px;">🧾</span></div>`;

    return `
      <div class="tc-gallery-card" role="button" tabindex="0" ${on.click('openReceiptLightbox', globalIdx)} data-keys title="Click to preview receipt: ${escapeHtml(item.desc)}">
        <div class="tc-gallery-thumb-wrap">
          ${thumbHtml}
          <div class="tc-gallery-card-badges">
            ${storageBadge}
          </div>
        </div>
        <div class="tc-gallery-card-body">
          <div class="tc-gallery-card-title">${escapeHtml(item.desc)}</div>
          <div class="tc-gallery-card-meta">
            <span>📅 ${escapeHtml(item.date || '—')}</span>
            <span>•</span>
            <span style="color:var(--os-text-bad);font-weight:700;">-${fmt(item.amount, baseCurrency)}</span>
          </div>
          <div style="font-size:12.5px;color:var(--os-muted);margin-top:2px;">${escapeHtml(item.cat)}</div>
        </div>
      </div>
    `;
  }).join(''));

  // Render pagination controls
  const pgWrap = $('tc-gallery-pagination');
  if (pgWrap) {
    if (totalPages <= 1) {
      pgWrap.innerHTML = '';
    } else {
      draw(pgWrap, `
        <div style="display:flex;justify-content:space-between;align-items:center;font-size:13px;color:var(--os-muted);">
          <span>Showing ${pageStart + 1}–${Math.min(pageStart + TC_GALLERY_PAGE_SIZE, filtered.length)} of ${filtered.length} receipts</span>
          <div style="display:flex;gap:6px;">
            <button class="btn sm" type="button" ${on.click('setTcGalleryPage', _tcGalleryPage - 1)} ${_tcGalleryPage === 0 ? 'disabled' : ''}>‹ Prev</button>
            <span style="padding:4px 8px;font-family:var(--os-font);">${_tcGalleryPage + 1} / ${totalPages}</span>
            <button class="btn sm" type="button" ${on.click('setTcGalleryPage', _tcGalleryPage + 1)} ${_tcGalleryPage === totalPages - 1 ? 'disabled' : ''}>Next ›</button>
          </div>
        </div>
      `);
    }
  }
}

function setTcGalleryPage(p) {
  _tcGalleryPage = p;
  _tcRenderReceiptGallery();
}

// Lightbox state
let _tcLightboxState = {
  items: [],
  index: 0,
  zoom: 1,
  rotate: 0,
};

async function openReceiptLightbox(index) {
  const items = window._tcGalleryRenderedItems || _tcAllReceiptItems();
  if (!items || !items[index]) return;

  _tcLightboxState = {
    items,
    index,
    zoom: 1,
    rotate: 0,
  };

  openM('tc-receipt-lightbox');
  await _tcRenderLightboxContent();
}

async function _tcRenderLightboxContent() {
  const { items, index, zoom, rotate } = _tcLightboxState;
  const item = items[index];
  if (!item) return;

  const titleEl = $('tc-lightbox-title');
  const metaEl = $('tc-lightbox-meta');
  const counterEl = $('tc-lightbox-counter');
  if (titleEl) titleEl.textContent = item.desc || 'Receipt preview';
  if (metaEl) {
    metaEl.innerHTML = `
      <span>📅 ${escapeHtml(item.date || '—')}</span> &nbsp;·&nbsp;
      <span>🏷️ ${escapeHtml(item.cat || '')}</span> &nbsp;·&nbsp;
      <strong style="color:var(--os-text-bad);font-family:var(--os-font);">-${fmt(item.amount, item.currency || 'CAD')}</strong>
    `;
  }
  if (counterEl) counterEl.textContent = `${index + 1} / ${items.length}`;

  const prevBtn = $('tc-lightbox-prev-btn');
  const nextBtn = $('tc-lightbox-next-btn');
  if (prevBtn) prevBtn.disabled = (index <= 0);
  if (nextBtn) nextBtn.disabled = (index >= items.length - 1);

  const imgEl = $('tc-lightbox-img');
  const canvasEl = $('tc-lightbox-canvas');
  const loadEl = $('tc-lightbox-loading');
  const extLink = $('tc-lightbox-open-external');
  const viewport = $('tc-lightbox-viewport');

  if (viewport) {
    viewport.style.transform = `scale(${zoom}) rotate(${rotate}deg)`;
  }

  if (loadEl) loadEl.style.display = 'block';
  if (imgEl) imgEl.style.display = 'none';
  if (canvasEl) canvasEl.style.display = 'none';

  const ref = item.receiptRef;
  const isPdf = _tcIsPdfName(ref);

  try {
    let resolvedUrl = '';
    let blob = null;

    if (ref.startsWith('local://')) {
      const path = ref.replace('local://', '');
      const handle = await loadReceiptFolderHandle();
      if (handle) {
        blob = await resolveLocalReceiptFile(handle, path);
        if (blob) resolvedUrl = URL.createObjectURL(blob);
      }
    } else if (/^https?:\/\//i.test(ref)) {
      resolvedUrl = ref;
    }

    if (extLink) {
      extLink.href = resolvedUrl || '#';
      extLink.style.display = resolvedUrl ? '' : 'none';
    }

    if (isPdf) {
      if (!blob && resolvedUrl) {
        const res = await fetch(resolvedUrl);
        blob = await res.blob();
      }
      if (blob) {
        const pdfjsLib = await ensurePdfJs();
        const buf = await blob.arrayBuffer();
        const doc = await pdfjsLib.getDocument(pdfSource(buf)).promise;
        const page = await doc.getPage(1);
        const vp = page.getViewport({ scale: 1.5 });
        if (canvasEl) {
          canvasEl.width = vp.width;
          canvasEl.height = vp.height;
          await page.render({ canvasContext: canvasEl.getContext('2d'), viewport: vp }).promise;
          canvasEl.style.display = 'block';
        }
        if (loadEl) loadEl.style.display = 'none';
      } else {
        throw new Error('PDF file could not be retrieved');
      }
    } else if (resolvedUrl) {
      if (imgEl) {
        imgEl.src = resolvedUrl;
        imgEl.onload = () => {
          if (loadEl) loadEl.style.display = 'none';
          imgEl.style.display = 'block';
        };
        imgEl.onerror = () => {
          if (loadEl) {
            loadEl.style.display = 'block';
            draw(loadEl, '<div class="e-icon">⚠️</div><div>Image preview could not be displayed</div>');
          }
        };
      }
    } else {
      throw new Error('No receipt resource available');
    }
  } catch (err) {
    if (loadEl) {
      loadEl.style.display = 'block';
      draw(loadEl, `<div class="e-icon">⚠️</div><div>Could not load preview (${escapeHtml(err.message || 'File offline')})</div>`);
    }
  }
}

function tcLightboxZoom(delta) {
  _tcLightboxState.zoom = Math.max(0.5, Math.min(3.0, _tcLightboxState.zoom + delta));
  const viewport = $('tc-lightbox-viewport');
  if (viewport) viewport.style.transform = `scale(${_tcLightboxState.zoom}) rotate(${_tcLightboxState.rotate}deg)`;
}

function tcLightboxRotate() {
  _tcLightboxState.rotate = (_tcLightboxState.rotate + 90) % 360;
  const viewport = $('tc-lightbox-viewport');
  if (viewport) viewport.style.transform = `scale(${_tcLightboxState.zoom}) rotate(${_tcLightboxState.rotate}deg)`;
}

function tcLightboxReset() {
  _tcLightboxState.zoom = 1;
  _tcLightboxState.rotate = 0;
  const viewport = $('tc-lightbox-viewport');
  if (viewport) viewport.style.transform = `scale(1) rotate(0deg)`;
}

function tcLightboxNav(dir) {
  const newIndex = _tcLightboxState.index + dir;
  if (newIndex >= 0 && newIndex < _tcLightboxState.items.length) {
    _tcLightboxState.index = newIndex;
    _tcLightboxState.zoom = 1;
    _tcLightboxState.rotate = 0;
    _tcRenderLightboxContent();
  }
}

export {
  DISMISSED_NOTICES_KEY, _tcAllReceiptItems, _tcRenderReceiptGallery, _tcRenderReceiptStorage, _tcVaultViewMode,
  dismissReceiptNotice, getDismissedReceiptNotices, isReceiptNoticeDismissed, openReceiptLightbox,
  resetDismissedReceiptNotices, setTcGalleryPage, tcGalleryFilterChange, tcGallerySearchInput, tcLightboxNav,
  tcLightboxReset, tcLightboxRotate, tcLightboxZoom, tcSetVaultView,
};
