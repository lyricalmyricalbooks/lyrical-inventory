// Website orders: the books only the website has, and adding or linking them.
import { screens } from '../core/screens.js';
import { BOOKS } from '../core/store.js';
import { cloud } from '../data/cloud.js';
import { readJson, writeJson } from '../data/device.js';
import { escapeHtml } from '../lib/html.js';
import { fmt, getSym } from '../lib/money.js';
import { isTestBook } from '../lib/test-book.js';
import { isTestProfileActive } from '../lib/test-profile.js';
import { showToast } from '../lib/toast.js';
import { bookPrefill, buildAppTodo, prunableKeys, recentLinkRequests, shopBookName, shopBooksToOffer, todoSignature } from '../lib/website-todo.js';
import { openAddBookFromWebsite } from './book-form.js';
import { chip } from './website-link-cards.js';
import { denied, online, shopHere, site } from './website-link-state.js';

// "Add to the app" requests this device made, kept until the website has them
// ({ key: { inventoryBookId, at, state: 'sending' | 'sent' | 'rules' } }).
const LINK_ASKS_KEY = 'lm-website-link-requests';
// "Not a book for the app", remembered here too, so a refusal by old rules
// (or a write still waiting offline) never brings the book back on this device.
const SHOP_DISMISSED_KEY = 'lm-website-shop-dismissed';
const SHOP_LIST_SHOWN = 6;

function linkAsks() {
  return readJson(LINK_ASKS_KEY, {});
}

function saveLinkAsks(map) {
  // Requests the website has answered long ago aren't needed here any more.
  const cutoff = Date.now() - 60 * 24 * 60 * 60 * 1000;
  Object.keys(map).forEach((k) => { if (!(Date.parse(map[k] && map[k].at) > cutoff)) delete map[k]; });
  writeJson(LINK_ASKS_KEY, map);
}

function serverMap(field) {
  const m = site.link.app && site.link.app[field];
  return m && typeof m === 'object' ? m : {};
}

/** Books set aside, on the website link and on this device. */
function dismissedKeys() {
  return { ...serverMap('dismissedShopBooks'), ...readJson(SHOP_DISMISSED_KEY, {}) };
}

/** The website's books to offer here (lib/website-todo.js shopBooksToOffer). */
export function offeredShopBooks() {
  if (!site.link.catalog) return [];
  return shopBooksToOffer(site.link.catalog, {
    dismissed: dismissedKeys(),
    requested: { ...serverMap('linkRequests'), ...linkAsks() },
  });
}

function findShopBook(key) {
  const books = (site.link.catalog && Array.isArray(site.link.catalog.books)) ? site.link.catalog.books : [];
  return shopBooksToOffer({ books }, {}).find(b => b.key === key) || null;
}

/** "Add to the app": the Add new book form, filled in from the website. */
export function addShopBook(key) {
  if (!shopHere()) return;
  const book = findShopBook(key);
  if (!book) { showToast('That book is no longer on the website’s list', 'warn'); screens.renderWebsiteLinkCard(); return; }
  openAddBookFromWebsite(bookPrefill(book), key);
}

/**
 * The Add new book form filled from website edition `key` was saved as
 * `bookId`: ask the website to link the two. Called by the form's save only
 * after the book is in the catalogue; a cancelled form never gets here.
 */
export function noteBookAddedFromWebsite(key, bookId) {
  if (!key || !bookId || !shopHere()) return;
  const asks = linkAsks();
  asks[key] = { inventoryBookId: String(bookId), at: new Date().toISOString(), state: 'sending' };
  saveLinkAsks(asks);
  screens.renderWebsiteLinkCard();
  screens.noteWebsiteTodo();
  sendLinkRequest(key, { announce: true });
}

function sendLinkRequest(key, { announce = false } = {}) {
  const asks = linkAsks();
  const ask = asks[key];
  if (!ask || ask.state !== 'sending' || site.asking.has(key) || typeof cloud.requestWebsiteLink !== 'function') return;
  site.asking.add(key);
  if (announce) {
    showToast(online()
      ? '✓ Book added. The website links it to this book on its next check.'
      : '✓ Book added. The link is sent to the website once you’re back online.', 'ok', 5000);
  }
  const drop = prunableKeys(serverMap('linkRequests'), { adding: 1 });
  Promise.resolve()
    .then(() => cloud.requestWebsiteLink(key, { inventoryBookId: ask.inventoryBookId, at: ask.at }, drop))
    .then(() => {
      const now = linkAsks();
      if (now[key]) { now[key].state = 'sent'; saveLinkAsks(now); }
    })
    .catch((e) => {
      if (denied(e)) {
        // The rules on the database don't allow this yet: the website's own
        // matcher still pairs the new book by its ISBN or exact title.
        const now = linkAsks();
        if (now[key]) { now[key].state = 'rules'; saveLinkAsks(now); }
        showToast('Saved in this app. The website will offer to match it under New books to match.', 'warn', 6500);
      } else {
        console.warn('[website link] link request not sent yet', e);
      }
    })
    .finally(() => { site.asking.delete(key); screens.renderWebsiteLinkCard(); });
}

/** Link requests saved here that the website link doesn't have yet: send them again. */
export function resendLinkRequests() {
  if (!shopHere() || !site.linkFromServer || !online()) return;
  const server = serverMap('linkRequests');
  Object.entries(linkAsks()).forEach(([key, ask]) => {
    if (ask && ask.state === 'sending' && !(server[key] && server[key].inventoryBookId === ask.inventoryBookId)) sendLinkRequest(key);
  });
}

/** "Not a book for the app": set aside here and on the website link, with an Undo on the card. */
export function dismissShopBook(key, button) {
  if (!shopHere() || !key) return;
  const book = findShopBook(key);
  const at = new Date().toISOString();
  const local = readJson(SHOP_DISMISSED_KEY, {});
  local[key] = at;
  writeJson(SHOP_DISMISSED_KEY, local);
  site.setAside = [{ key, name: book ? shopBookName(book) : 'That book' }, ...site.setAside.filter(x => x.key !== key)].slice(0, 3);
  if (button) button.disabled = true;
  screens.renderWebsiteLinkCard();
  screens.noteWebsiteTodo();
  showToast(`${book ? shopBookName(book) : 'That book'} won’t be offered again. Undo is on the Website orders card.`, 'ok', 4000);
  if (typeof cloud.setShopBookDismissed !== 'function') return;
  const drop = prunableKeys(serverMap('dismissedShopBooks'), { keepDays: 0, adding: 1 });
  Promise.resolve()
    .then(() => cloud.setShopBookDismissed(key, at, drop))
    .catch((e) => {
      // Still remembered on this device, so the book stays set aside here.
      if (!denied(e)) console.warn('[website link] could not set the book aside on the website link', e);
    });
}

export function undoDismissShopBook(key) {
  if (!shopHere() || !key) return;
  const local = readJson(SHOP_DISMISSED_KEY, {});
  delete local[key];
  writeJson(SHOP_DISMISSED_KEY, local);
  site.setAside = site.setAside.filter(x => x.key !== key);
  screens.renderWebsiteLinkCard();
  screens.noteWebsiteTodo();
  showToast('Back on the list', 'ok', 2400);
  if (typeof cloud.setShopBookDismissed !== 'function') return;
  Promise.resolve()
    .then(() => cloud.setShopBookDismissed(key, null))
    .catch((e) => { if (!denied(e)) console.warn('[website link] could not undo setting the book aside', e); });
}

/**
 * Keep websiteLink/app.todo — what waits here, for the website's admin alerts —
 * in step with this app's To-do list. Written only when what it says changed,
 * compared with the server's copy, never on every render.
 */
export function publishAppTodo(todo) {
  if (!site.started || site.appTodoRefused || isTestProfileActive() || !window.IS_PUBLISHER) return;
  if (!site.linkFromServer || !site.ordersSeen || typeof cloud.writeAppTodo !== 'function') return;
  if (site.appTodoSig === null) site.appTodoSig = site.link.app && site.link.app.todo ? todoSignature(site.link.app.todo) : '';
  const next = buildAppTodo({
    needYou: todo.needYou,
    storageMissing: todo.storageMissing,
    oldStorageBooks: [...site.blockedBooks].filter(id => BOOKS[id] && !isTestBook(BOOKS[id])).length,
    problem: todo.problem,
  });
  const sig = todoSignature(next);
  if (sig === site.appTodoSig) return;
  const before = site.appTodoSig;
  site.appTodoSig = sig;
  Promise.resolve()
    .then(() => cloud.writeAppTodo(next))
    .catch((e) => {
      if (denied(e)) { site.appTodoRefused = true; return; } // rules not deployed yet: try again after a reload
      if (site.appTodoSig === sig) site.appTodoSig = before; // try again with the next change
      console.warn('[website link] could not send the to-do list to the website', e);
    });
}

const SHOP_STATE_WORDS = { draft: 'Draft on the website', scheduled: 'Scheduled on the website' };
const ASK_CHIPS = {
  linked: ['positive', '✓', 'Linked'],
  refused: ['critical', '✕', 'Not linked'],
  rules: ['neutral', '◌', 'To match on the website'],
  offline: ['neutral', '◌', 'Offline'],
  waiting: ['active', '●', 'Sent'],
};

function shopBookItemHtml(b) {
  const k = escapeHtml(b.key);
  const name = shopBookName(b);
  const cover = b.cover
    ? `<img class="wl-shop-cover" src="${escapeHtml(b.cover)}" alt="" width="40" height="56" loading="lazy" decoding="async" referrerpolicy="no-referrer">`
    : '<span class="wl-shop-cover is-empty" aria-hidden="true">📖</span>';
  const meta = [b.author, b.isbn ? `ISBN ${b.isbn}` : ''].filter(Boolean).join(' · ');
  const price = b.price == null ? 'No price yet' : fmt(b.price, getSym('CAD'));
  const state = SHOP_STATE_WORDS[b.status] ? chip('neutral', '◌', SHOP_STATE_WORDS[b.status]) : '';
  return `<li class="wl-item wl-shop-item">
      ${cover}
      <div class="wl-shop-copy">
        <strong class="wl-shop-title">${escapeHtml(name)}</strong>
        ${meta ? `<span class="wl-sub">${escapeHtml(meta)}</span>` : ''}
        <span class="wl-shop-price"><span class="wl-mono">${escapeHtml(price)}</span>${state}</span>
      </div>
      <div class="wl-actions wl-shop-actions">
        <button class="btn gold sm" type="button" data-wl-action="shop-add" data-key="${k}" aria-label="Add ${escapeHtml(name)} to the app">Add to the app</button>
        <button class="btn sm" type="button" data-wl-action="shop-dismiss" data-key="${k}" aria-label="${escapeHtml(name)} is not a book for the app">Not a book for the app</button>
      </div>
    </li>`;
}

export function shopBooksHtml() {
  if (!shopHere()) return '';
  const books = offeredShopBooks();
  const asks = recentLinkRequests({
    requests: serverMap('linkRequests'),
    replies: (site.link.website && site.link.website.linkReplies) || {},
    local: linkAsks(),
  }).map(a => ({ ...a, ...(!online() && linkAsks()[a.key] && linkAsks()[a.key].state === 'sending'
    ? { state: 'offline', text: 'Saved in this app. It’s sent to the website once you’re back online.' } : {}) }));
  const undo = site.setAside.filter(x => dismissedKeys()[x.key]);
  if (!site.link.catalog && !asks.length && !undo.length) return '';

  const shown = site.shopOpen ? books : books.slice(0, SHOP_LIST_SHOWN);
  const more = books.length - shown.length;
  const list = books.length
    ? `<ul class="wl-list">${shown.map(shopBookItemHtml).join('')}</ul>
       ${more > 0 || site.shopOpen && books.length > SHOP_LIST_SHOWN
          ? `<div class="wl-actions"><button class="btn sm" type="button" data-wl-action="shop-more" aria-expanded="${site.shopOpen}">${site.shopOpen ? 'Show fewer' : `Show ${more} more`}</button></div>` : ''}`
    : (site.link.catalog ? `<p class="wl-note">${chip('positive', '✓', 'All here')} Every printed book on your website is in this app.</p>` : '');
  const undoHtml = undo.length
    ? `<ul class="wl-list">${undo.map(x => `<li class="wl-item wl-shop-undo"><span>${escapeHtml(`${x.name} won’t be offered again.`)}</span><button class="btn sm" type="button" data-wl-action="shop-undo" data-key="${escapeHtml(x.key)}">Undo</button></li>`).join('')}</ul>`
    : '';
  const asksHtml = asks.length
    ? `<h4 class="wl-subhead">Added from the website</h4>
       <ul class="wl-list">${asks.map(a => {
         const [tone, glyph, word] = ASK_CHIPS[a.state] || ASK_CHIPS.waiting;
         const title = (BOOKS[a.inventoryBookId] && BOOKS[a.inventoryBookId].title) || a.inventoryBookId || 'A book';
         return `<li class="wl-item"><div class="wl-item-head">${chip(tone, glyph, word)}<strong class="wl-shop-title">${escapeHtml(title)}</strong></div><p class="wl-reply">${escapeHtml(a.text)}</p></li>`;
       }).join('')}</ul>`
    : '';
  return `<div class="wl-section" id="wl-shop-books" tabindex="-1">
      <h4 class="wl-subhead">On the website, not in this app yet${books.length ? ` <span class="wl-count wl-mono">${books.length}</span>` : ''}</h4>
      ${books.length ? '<p class="wl-note">Printed books your website sells that this app doesn’t have. Add to the app opens the Add new book form filled in from the website: add the print run, check the rest and save. Nothing is added until you do.</p>' : ''}
      ${list}
      ${undoHtml}
      ${asksHtml}
    </div>`;
}
