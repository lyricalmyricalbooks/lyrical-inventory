// Website orders: drawing what needs the owner, what came in, and how the link is doing.
import { BOOKS, states } from '../core/store.js';
import { readJson } from '../data/device.js';
import { countWebsiteOrdersNotSent, openOnWebsiteHtml } from '../lib/app-switch.js';
import { escapeHtml } from '../lib/html.js';
import { fmt, fmtD, getSym, normalizeCurrencyCode } from '../lib/money.js';
import { promisedPreorders } from '../lib/website-link.js';
import { cornerIconHtml, coverHtml } from './bento.js';
import { ago, copies, online, quietSince, site, titleOf, UNLINKED_KEY, websiteRowsByOrder } from './website-link-state.js';

// ── The card ───────────────────────────────────────────────────────────────

export function chip(tone, glyph, word) {
  return `<span class="wl-chip is-${tone}"><span aria-hidden="true">${glyph}</span> ${escapeHtml(word)}</span>`;
}

function rowSummary(row, bookId) {
  if (!row) return '';
  const book = BOOKS[bookId];
  const cur = book ? book.currency : getSym('CAD');
  const qty = Number(row.qty) || 0;
  const bits = [
    fmtD(row.date),
    `${qty} × ${fmt(Number(row.price) || 0, cur)}`,
    row.num ? `order ${row.num}` : '',
    row.shipName || row.shipEmail || '',
    row.voided ? 'voided' : '',
  ].filter(Boolean);
  return bits.join(' · ');
}

const REASON_WORDS = {
  weak: (r) => {
    const c = r.candidates[0] || {};
    const what = c.sameEmail && c.sameAmount ? 'the same customer email and amount'
      : c.sameEmail ? 'the same customer email' : 'the same amount';
    return `${r.candidates.length > 1 ? 'Sales' : 'A sale'} of ${titleOf(r.bookId)} within three days of this order, with the same copies and ${what}, ${r.candidates.length > 1 ? 'are already in your books. Is one of them this order?' : 'is already in your books. Is it this order?'}`;
  },
  qty: (r, plan) => `Your books have this order under ${titleOf(r.bookId)}, but with ${copies(Number(r.candidates[0].row.qty) || 0)}. The website sold ${copies(plannedSold(plan, r.bookId))}.`,
  voided: (r) => `You voided this order’s sale of ${titleOf(r.bookId)} here, but the website says it is still paid for.`,
  several: (r) => `More than one sale of ${titleOf(r.bookId)} has this order number. Pick the one that is this order, or add the website’s as a separate sale.`,
  book: (r, plan) => `This order is also recorded under “${titleOf(r.bookId)}”, which the website didn’t sell on it${plan.unlinked.length ? ' — it may be a copy the website hasn’t linked to a book here yet' : ''}.`,
  rate: (r) => `${titleOf(r.bookId)} is priced in ${r.currency}, and the exchange rate for ${fmtD(r.day)} couldn’t be loaded yet, so its price can’t be worked out. It tries again by itself when you’re online.`,
  'refund-currency': (r) => `The website refunded part of this order in ${r.currency || 'another currency'}, and this app can’t tell what that is in Canadian dollars, so the sale’s money can’t be worked out. Check the refund on the website.`,
  'unknown-book': () => 'The website sold a book that isn’t in your catalogue here any more. Check the book links on the website.',
  version: () => 'This order came from a newer version of the website. Reload this app to update it, and the order comes in by itself.',
  status: () => 'The website sent a payment state this app doesn’t know yet. Reload the app to update it.',
  empty: () => 'The website sent an order with nothing in it.',
};

function plannedSold(plan, bookId) {
  const doc = site.docs.get(plan.orderId);
  const b = doc && doc.web && doc.web.books && doc.web.books[bookId];
  return Math.floor(Number(b && b.sold)) || 0;
}

function reasonActions(plan, r) {
  const o = escapeHtml(plan.orderId);
  const b = escapeHtml(r.bookId || '');
  const later = `<button class="btn sm" type="button" data-wl-action="later" data-order="${o}">Decide later</button>`;
  if (['weak', 'qty', 'voided', 'several', 'book'].includes(r.reason)) {
    const same = (r.candidates || []).map((c, i, all) => `<button class="btn sm ink" type="button" data-wl-action="same" data-order="${o}" data-book="${b}" data-key="${escapeHtml(c.key)}">${all.length > 1 ? `Same sale as #${i + 1} — link them` : 'Same sale — link them'}</button>`).join('');
    const different = `<button class="btn sm" type="button" data-wl-action="different" data-order="${o}" data-book="${b}">${r.reason === 'book' ? 'Different sales — keep that one' : 'Different sales — add it'}</button>`;
    return `${same}${different}${later}`;
  }
  if (r.reason === 'rate') return `<button class="btn sm ink" type="button" data-wl-action="retry">Try again</button>${later}`;
  return later;
}

function reviewItemHtml(plan) {
  const reasons = plan.reasons.map(r => {
    const words = (REASON_WORDS[r.reason] || REASON_WORDS.empty)(r, plan);
    const cands = (r.candidates || []).length
      ? `<ol class="wl-candidates">${r.candidates.map(c => `<li>Already in your books: <span class="wl-mono">${escapeHtml(rowSummary(c.row, r.bookId))}</span></li>`).join('')}</ol>`
      : '';
    return `<div class="wl-reason"><p class="wl-why">${escapeHtml(words)}</p>${cands}<div class="wl-actions">${reasonActions(plan, r)}</div></div>`;
  }).join('');
  return `<li class="wl-item is-needs-you">
      <div class="wl-item-head">${chip('needs-you', '!', 'Needs you')}<strong class="wl-num">${escapeHtml(plan.num || plan.orderId)}</strong><span class="wl-sub">${escapeHtml([plan.customer, fmtD(plan.day)].filter(Boolean).join(' · '))}</span>${openOnWebsiteHtml(plan.orderId)}</div>
      ${reasons}
    </li>`;
}

export function factsHtml() {
  const rowsByOrder = websiteRowsByOrder();
  let orders = 0;
  rowsByOrder.forEach(rows => { if (rows.some(r => !r.voided)) orders++; });
  const lastImport = site.lastImportAt || (site.link.app && site.link.app.lastImportAt) || '';
  const lastFeed = site.lastFeedAt || (site.link.app && site.link.app.lastFeedAt) || '';
  const heartbeat = site.link.website && site.link.website.at;
  const fact = (icon, tone, label, value, sub = '') => `<div class="wl-fact">${cornerIconHtml(icon, tone)}<dt>${escapeHtml(label)}</dt><dd class="wl-mono">${escapeHtml(value)}</dd>${sub ? `<dd class="wl-fact-sub">${escapeHtml(sub)}</dd>` : ''}</div>`;
  const run = site.lastRun ? [
    site.lastRun.added ? `${site.lastRun.added} added` : '',
    site.lastRun.linked ? `${site.lastRun.linked} linked` : '',
    site.lastRun.updated ? `${site.lastRun.updated} updated` : '',
  ].filter(Boolean).join(' · ') : '';
  return `<dl class="wl-facts">
      ${fact('orders', 'mint', 'Last brought in', lastImport ? ago(lastImport) : 'Not yet', run)}
      ${fact('globe', 'sky', 'Website orders', String(orders))}
      ${fact('books', 'lilac', 'Stock sent to the website', lastFeed ? ago(lastFeed) : 'Not yet')}
      ${fact('clock', 'apricot', 'Website last checked in', heartbeat ? ago(heartbeat) : 'Not yet', !heartbeat ? 'It checks in every few minutes once it’s connected.' : quietSince() ? 'That’s too long: it normally checks in every five minutes.' : '')}
    </dl>`;
}

/** The newest website orders in the books, as short rows with the book's cover. */
export function latestOrdersHtml() {
  const newest = (rows) => rows.reduce((at, r) => { const t = String(r.recordedAt || r.date || ''); return t > at ? t : at; }, '');
  const latest = [...websiteRowsByOrder()].map(([id, rows]) => ({ id, rows, at: newest(rows) }))
    .sort((a, b) => (a.at < b.at ? 1 : -1)).slice(0, 5);
  if (!latest.length) return '';
  const bookIds = Object.keys(BOOKS);
  const items = latest.map(({ id, rows }) => {
    const first = rows.find(r => r.shipName) || rows[0];
    const live = rows.filter(r => !r.voided);
    const doc = site.docs.get(id);
    const toSend = countWebsiteOrdersNotSent({ docs: doc ? [doc] : [], rows }) > 0;
    const pill = !live.length ? '<span class="pill gray">Refunded</span>' : toSend ? '<span class="pill amber">To send</span>' : '';
    const what = rows.map(r => `${titleOf(r._bookId)}${r.qty > 1 ? ` × ${r.qty}` : ''}`).join(', ');
    // Books can be in different currencies, so each currency keeps its own total.
    const byCur = new Map();
    live.forEach(r => { const c = normalizeCurrencyCode(r.cur, 'CAD'); byCur.set(c, (byCur.get(c) || 0) + (Number(r.price) || 0) * (Number(r.qty) || 0)); });
    const money = [...byCur].map(([c, n]) => fmt(n, getSym(c))).join(' + ');
    return `<li class="wl-latest-row">${coverHtml(BOOKS[rows[0]._bookId], Math.max(0, bookIds.indexOf(rows[0]._bookId)))}
        <div class="wl-latest-what"><strong>${escapeHtml(what)}</strong><span>${escapeHtml([first.shipName, fmtD(first.date)].filter(Boolean).join(' · '))}</span></div>
        ${pill}<span class="wl-latest-sum">${escapeHtml(money || '—')}</span>${openOnWebsiteHtml(id, { label: first.num || 'Open' })}</li>`;
  }).join('');
  return `<section class="wl-latest" aria-labelledby="wl-latest-h"><h4 id="wl-latest-h">Latest orders</h4><ul>${items}</ul></section>`;
}

export function reviewHtml() {
  const shown = site.review.filter(p => !site.later.has(p.orderId));
  const setAside = site.review.length - shown.length;
  if (!site.review.length) return '';
  const later = setAside
    ? `<p class="wl-note">${escapeHtml(`${setAside} set aside for now — they come back when you reopen the app.`)} <button class="btn sm" type="button" data-wl-action="unlater">Show them again</button></p>`
    : '';
  if (!shown.length) return `<div class="wl-section">${later}</div>`;
  return `<div class="wl-section">
      <h4 class="wl-subhead">Needs you <span class="wl-count wl-mono">${shown.length}</span></h4>
      <p class="wl-note">Nothing is added for these until you choose. Your choice is remembered with the order.</p>
      <ul class="wl-list">${shown.map(reviewItemHtml).join('')}</ul>
      ${later}
    </div>`;
}

/** Books with website pre-orders still to send: copies of the print run already spoken for. */
export function promisedHtml() {
  const books = Object.keys(BOOKS)
    .map(id => ({ id, ...promisedPreorders(((states[id] || {}).hist) || []) }))
    .filter(b => b.copies > 0)
    .sort((a, b) => b.copies - a.copies);
  if (!books.length) return '';
  const items = books.map(b => `<li>${escapeHtml(`${titleOf(b.id)}: ${copies(b.copies)} promised to ${b.orders} pre-order${b.orders === 1 ? '' : 's'}`)}</li>`).join('');
  return `<div class="wl-section">
      <h4 class="wl-subhead">Pre-orders promised</h4>
      <p class="wl-note">Copies pre-ordered on the website and not sent yet. They’re already taken off on hand, so plan the print run with them in mind.</p>
      <ul class="wl-points">${items}</ul>
    </div>`;
}

export function blockedHtml() {
  const ids = [...site.blockedBooks].filter(id => BOOKS[id]);
  const waiting = site.waitingOnLoad
    ? `<p class="wl-note">${escapeHtml(`${site.waitingOnLoad} order${site.waitingOnLoad === 1 ? ' is' : 's are'} waiting for a book that didn’t load. Reload once you’re online.`)}</p>`
    : '';
  if (!ids.length) return waiting ? `<div class="wl-section">${waiting}</div>` : '';
  return `<div class="wl-section">
      <h4 class="wl-subhead">Still in the old storage</h4>
      <p class="wl-note">${escapeHtml(`The website can’t follow these books’ stock yet, and their website orders wait: ${ids.map(titleOf).join(', ')}. Books move to the new storage by themselves when the app opens online; one that stays here has a copy in both storages, so it isn’t moved automatically in case the newer copy is lost. Send us its name and we’ll move it for you.`)}</p>
      ${waiting}
    </div>`;
}

export function unlinkedHtml() {
  const map = readJson(UNLINKED_KEY, {});
  const entries = Object.values(map);
  const qty = entries.reduce((n, e) => n + (Number(e && e.qty) || 0), 0);
  if (!qty) return '';
  const titles = [...new Set(entries.flatMap(e => (e && e.titles) || []))].slice(0, 3);
  return `<div class="wl-section wl-unlinked">
      <p class="wl-note">${chip('active', '●', 'Not linked')} ${escapeHtml(`${copies(qty)} sold on the website ${qty === 1 ? 'isn’t' : 'aren’t'} linked to a book here${titles.length ? ` (${titles.join(', ')})` : ''}. Link them in the website’s admin under Inventory › Inventory app link.`)}</p>
      <button class="card-x" type="button" data-wl-action="hide-unlinked" aria-label="Close the note about copies that aren’t linked" title="Comes back when another order has copies that aren’t linked">✕</button>
    </div>`;
}

export function testsHtml() {
  if (!site.tests.length) return '';
  const items = site.tests.map(plan => {
    const doc = site.docs.get(plan.orderId);
    const preview = (plan.preview || []).filter(p => p.copies > 0)
      .map(p => `${copies(p.copies)} of ${titleOf(p.bookId)}`).join(' and ') || 'nothing (no linked books)';
    const reply = doc && doc.shipmentReply && doc.shipmentReply.result === 'checked'
      ? `<p class="wl-reply">${chip('neutral', '●', 'Website answered')} ${escapeHtml(doc.shipmentReply.reason || '')}</p>`
      : '';
    return `<li class="wl-item">
        <div class="wl-item-head">${chip('neutral', '◌', 'Rehearsal')}<strong class="wl-num">${escapeHtml(plan.num || plan.orderId)}</strong><span class="wl-sub">${escapeHtml(fmtD(plan.day))}</span></div>
        <p class="wl-why">${escapeHtml(`Would take ${preview} off your stock.`)}</p>
        ${reply}
        <div class="wl-actions"><button class="btn sm" type="button" data-wl-action="rehearse" data-order="${escapeHtml(plan.orderId)}">Rehearse the postage</button></div>
        <button class="card-x wl-item-x" type="button" data-wl-action="clear-test" data-order="${escapeHtml(plan.orderId)}" aria-label="Clear rehearsal order ${escapeHtml(plan.num || plan.orderId)}" title="Comes back if the website sends it again">✕</button>
      </li>`;
  }).join('');
  return `<div class="wl-section">
      <h4 class="wl-subhead">Rehearsal orders</h4>
      <p class="wl-note">Test orders from the website. They are shown here and never added to your books.</p>
      <ul class="wl-list">${items}</ul>
    </div>`;
}

export function statusLine() {
  if (site.watchError) return { tone: 'critical', glyph: '✕', word: 'Not connected', text: site.watchError };
  if (site.publishError) return { tone: 'critical', glyph: '!', word: 'Needs a look', text: site.publishError };
  if (site.importError) return { tone: 'critical', glyph: '!', word: 'Needs a look', text: site.importError };
  if (!online()) return { tone: 'neutral', glyph: '◌', word: 'Offline', text: 'Website orders come in when you’re back online.' };
  const quiet = quietSince();
  if (quiet) return { tone: 'critical', glyph: '!', word: 'Website quiet', text: `The website last checked in ${ago(quiet)}. Until it does again, new website orders don’t reach you and the website’s stock isn’t updated. Open the website’s admin › Inventory › Inventory app link to see why.` };
  if (!site.ordersSeen) return { tone: 'neutral', glyph: '◌', word: 'Checking', text: 'Looking for orders from your website…' };
  if (site.running) return { tone: 'active', glyph: '●', word: 'Working', text: 'Bringing in website orders…' };
  if (site.docsFromCache) return { tone: 'neutral', glyph: '◌', word: 'Checking', text: 'Checking the website’s orders with the cloud…' };
  const shown = site.review.filter(p => !site.later.has(p.orderId)).length;
  if (shown) return { tone: 'needs-you', glyph: '!', word: 'Needs you', text: `${shown} website order${shown === 1 ? ' needs' : 's need'} you below.` };
  // Anything still waiting is said plainly, never "up to date".
  const waiting = [];
  const setAside = site.review.length - shown;
  if (setAside) waiting.push(`${setAside} set aside for later`);
  const blocked = [...site.blockedBooks].filter(id => BOOKS[id]).length;
  if (blocked) waiting.push(`${blocked} book${blocked === 1 ? '' : 's'} still in the old storage`);
  if (site.waitingOnLoad) waiting.push(`${site.waitingOnLoad} waiting for a book to load`);
  if (site.refusedMarks) waiting.push(`${site.refusedMarks} not confirmed by the cloud yet — trying again`);
  if (site.moreWaiting) waiting.push(`${site.moreWaiting} more coming in`);
  if (waiting.length) return { tone: 'active', glyph: '!', word: 'Needs a look', text: `Website orders: ${waiting.join(' · ')}.` };
  return { tone: 'positive', glyph: '✓', word: 'Up to date', text: 'Every website order is in your books.' };
}
