// Website orders: where a book reads differently in the two apps, and which one to keep.
import { screens } from '../core/screens.js';
import { BOOK_LIST, BOOKS } from '../core/store.js';
import { cloud } from '../data/cloud.js';
import { readJson, writeJson } from '../data/device.js';
import { escapeHtml } from '../lib/html.js';
import {
  appBooksForDetails, DETAIL_FIELD_WORDS, detailCompareWords, detailDifferences, detailPatchForApp, detailSignature,
  detailValue, pruneKept,
} from '../lib/link-details.js';
import { isTestBook } from '../lib/test-book.js';
import { isTestProfileActive } from '../lib/test-profile.js';
import { showToast } from '../lib/toast.js';
import { applyBookDetailFromWebsite } from './book-catalogue.js';
import { shopHere, site, titleOf } from './website-link-state.js';

// "Leave as is" on Details that differ from the website: { id: signature },
// on this device and in the app's own settings (settings/websiteKeptDetails),
// so the other devices follow. docs/website-link.md › Book details that differ.
const KEPT_DETAILS_KEY = 'lm-website-kept-details';
const KEPT_DETAILS_SETTING = 'websiteKeptDetails';
const DETAIL_LIST_SHOWN = 6;

// ── Book details that differ from the website ───────────────────────────────
// docs/website-link.md › "Book details in step, and one search". Worked out
// here from websiteLink/catalog.linked and this app's own books; only this
// app's book is ever changed, and only when the owner presses the button.

function keptDetails() {
  return { ...site.keptCloud, ...readJson(KEPT_DETAILS_KEY, {}) };
}

export function loadKeptDetails() {
  if (isTestProfileActive() || typeof cloud.loadSettings !== 'function') return;
  Promise.resolve()
    .then(() => cloud.loadSettings(KEPT_DETAILS_SETTING))
    .then((stored) => {
      site.keptCloud = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {};
      screens.renderWebsiteLinkCard();
      screens.noteWebsiteTodo();
    })
    .catch(() => { /* the device's own copy still applies */ });
}

/** This app's books as the comparison reads them (the test book never takes part). */
function appBooksForCompare() {
  return appBooksForDetails(BOOK_LIST.filter(b => b && !isTestBook(b)));
}

/** Every difference, before the owner's "Leave as is" choices. */
function allDetailDiffs() {
  const linked = site.link.catalog && Array.isArray(site.link.catalog.linked) ? site.link.catalog.linked : null;
  if (!linked) return [];
  return detailDifferences(linked, appBooksForCompare());
}

/** The differences to list: publisher only, those left as they are taken out before the cut to 100. */
export function detailDiffsToShow() {
  if (!shopHere()) return [];
  const linked = site.link.catalog && Array.isArray(site.link.catalog.linked) ? site.link.catalog.linked : null;
  if (!linked) return [];
  return detailDifferences(linked, appBooksForCompare(), keptDetails());
}

const DETAIL_BOOK_FIELD = { title: 'title', author: 'author', isbn: 'isbn', price: 'listPrice' };

export async function useWebsiteDetail(id, button) {
  if (!shopHere() || !id || site.applying.has(id)) return;
  const diff = detailDiffsToShow().find(d => d.id === id);
  if (!diff) { screens.renderWebsiteLinkCard(); return; }
  const patch = detailPatchForApp(diff);
  if (!patch) return;
  site.applying.add(id);
  if (button) button.disabled = true;
  const field = DETAIL_FIELD_WORDS[diff.field] || 'Detail';
  // Re-checked once the latest catalogue is in: another device may have changed it.
  const stillDiffers = (book) => detailValue(diff.field, book[DETAIL_BOOK_FIELD[diff.field]]) === diff.app;
  let res;
  try {
    res = await applyBookDetailFromWebsite(diff.inventoryBookId, patch, stillDiffers);
  } catch (e) {
    console.error('[website link] could not copy the website’s detail', e);
    res = { ok: false, reason: 'error' };
  } finally {
    site.applying.delete(id);
  }
  if (res && res.ok) {
    showToast(`✓ ${field} of ${titleOf(diff.inventoryBookId)} now matches the website`, 'ok', 3600);
  } else if (res && res.reason === 'changed') {
    showToast(`${field} of that book changed meanwhile, so nothing was copied. Check the list again.`, 'warn', 5000);
  } else if (res && res.reason === 'twin') {
    showToast(`“${res.twin}” already has that title. Change one of them in Edit book — your Google Sheet keeps one tab per title.`, 'warn', 6500);
  } else if (res && res.reason === 'catalog') {
    showToast('Couldn’t reach your book list, so nothing was changed. Try again once you’re back online.', 'err', 5000);
  } else {
    showToast('Couldn’t change that book just now. Try again in a moment.', 'err', 4000);
  }
  screens.renderWebsiteLinkCard();
  screens.noteWebsiteTodo();
}

export function keepDetail(id) {
  if (!shopHere() || !id) return;
  const diff = allDetailDiffs().find(d => d.id === id);
  if (!diff) { screens.renderWebsiteLinkCard(); return; }
  const sig = detailSignature(diff);
  const local = readJson(KEPT_DETAILS_KEY, {});
  delete local[id];
  local[id] = sig;
  writeJson(KEPT_DETAILS_KEY, pruneKept(local));
  screens.renderWebsiteLinkCard();
  screens.noteWebsiteTodo();
  showToast(`Left as is. It comes back here only if the website or this app changes that ${(DETAIL_FIELD_WORDS[diff.field] || 'detail').toLowerCase()}.`, 'ok', 4000);
  if (typeof cloud.saveSettings !== 'function' || isTestProfileActive()) return;
  // Merged with what the other devices saved, so no device's choice is lost.
  Promise.resolve()
    // Strict: when the other devices' choices can't be read, don't save over them.
    .then(() => (typeof cloud.loadSettings === 'function' ? cloud.loadSettings(KEPT_DETAILS_SETTING, { strict: true }) : null))
    .then((stored) => {
      const merged = { ...(stored && typeof stored === 'object' && !Array.isArray(stored) ? stored : {}) };
      delete merged[id];
      merged[id] = sig;
      site.keptCloud = pruneKept(merged);
      return cloud.saveSettings(KEPT_DETAILS_SETTING, site.keptCloud);
    })
    .catch((e) => console.warn('[website link] “Leave as is” kept on this device only for now', e));
}

function detailItemHtml(d) {
  const id = escapeHtml(d.id);
  const field = DETAIL_FIELD_WORDS[d.field] || d.field;
  const book = (BOOKS[d.inventoryBookId] && BOOKS[d.inventoryBookId].title) || d.title;
  const busy = site.applying.has(d.id);
  const use = d.shop
    ? `<button class="btn gold sm" type="button" data-wl-action="detail-use" data-id="${id}"${busy ? ' disabled' : ''} aria-label="Use the website’s ${escapeHtml(field.toLowerCase())} for ${escapeHtml(book)}">Use the website’s</button>`
    : '';
  return `<li class="wl-item wl-detail-item">
      <div class="wl-detail-copy">
        <div class="wl-item-head"><strong class="wl-shop-title">${escapeHtml(book)}</strong><span class="wl-detail-field">${escapeHtml(field)}</span></div>
        <span class="wl-sub wl-detail-values">${escapeHtml(detailCompareWords(d))}</span>
        ${d.shop ? '' : '<span class="wl-sub">The website has nothing here, so there is nothing to copy. Fill it in on the website, or leave it.</span>'}
      </div>
      <div class="wl-actions wl-shop-actions">
        ${use}
        <button class="btn sm" type="button" data-wl-action="detail-keep" data-id="${id}" aria-label="Leave the ${escapeHtml(field.toLowerCase())} of ${escapeHtml(book)} as is">Leave as is</button>
      </div>
    </li>`;
}

export function detailDiffsHtml() {
  if (!shopHere()) return '';
  const diffs = detailDiffsToShow();
  if (!diffs.length) return '';
  const shown = site.detailsOpen ? diffs : diffs.slice(0, DETAIL_LIST_SHOWN);
  const more = diffs.length - shown.length;
  return `<div class="wl-section" id="wl-detail-diffs" tabindex="-1">
      <h4 class="wl-subhead">Details that differ from the website <span class="wl-count wl-mono">${diffs.length}</span></h4>
      <p class="wl-note">Books linked to the website whose title, author, ISBN or price say something different there. Use the website’s changes the book in this app only; the website is never changed from here. Leave as is keeps yours, until either side changes.</p>
      <ul class="wl-list">${shown.map(detailItemHtml).join('')}</ul>
      ${more > 0 || (site.detailsOpen && diffs.length > DETAIL_LIST_SHOWN)
        ? `<div class="wl-actions"><button class="btn sm" type="button" data-wl-action="detail-more" aria-expanded="${site.detailsOpen}">${site.detailsOpen ? 'Show fewer' : `Show ${more} more`}</button></div>` : ''}
    </div>`;
}
