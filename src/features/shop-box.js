// A box for a shop that is running out: the mint line on its card, the pop-up
// to check it, and the line on the To-do list. What goes in it is worked out by
// lib/shop-topup.js. Loaded once the books are in. The count only changes when
// the owner presses Send books; postage is a step of its own afterwards.
import { refreshAttentionSurfaces } from './todo-screens.js';
import { BOOKS, activeBook, states } from '../core/store.js';
import { registerActions } from '../lib/actions.js';
import { fmtD } from '../lib/dates.js';
import { escapeHtml as esc } from '../lib/html.js';
import { letterHtml } from '../lib/letter-tile.js';
import { closeM, openM } from '../lib/modal.js';
import { moreIconHtml } from '../lib/more-icons.js';
import { printPage } from '../lib/print-look.js';
import { boxCopies, boxLine, paceWords, planBoxes } from '../lib/shop-topup.js';
import { renderLedger } from './bookshop-ledger.js';
import { renderStores } from './bookshops.js';
import { shipToStore } from './consignment-moves.js';
import { updateDash } from './dashboard.js';
import { today } from '../lib/calendar-day.js';
import { isAuthor } from '../core/session.js';
import { saveState } from '../core/book-saves.js';
import { showToast } from '../lib/toast.js';

const $ = id => document.getElementById(id);
let kept = null, started = false;
let open = null;    // { box, all } while the pop-up is up
const books = () => Object.entries(BOOKS).filter(([id, b]) => b && !b.archived && states[id]).map(([id, b]) => ({ id, title: b.title || id }));

/** Shops that said "not this time" stay quiet until they sell more. Kept on the shop itself, so every device knows. */
function notNow() {
  const out = {};
  for (const { id } of books()) {
    for (const st of states[id].stores || []) {
      const key = String(st?.name || '').trim().toLowerCase();
      if (Number.isFinite(st?.boxNotNow)) out[key] = Math.max(st.boxNotNow, out[key] ?? 0);
    }
  }
  return out;
}

/** Kept for a few seconds: one repaint asks several times. */
function boxesNow() {
  if (isAuthor()) return [];
  if (!kept || Date.now() - kept.at > 3000) kept = { at: Date.now(), boxes: planBoxes({ books: books(), states, notNow: notNow() }).boxes };
  return kept.boxes;
}

/** For the To-do list: every box in one line. */
const boxesWaiting = () => boxesNow().map(({ store, copies }) => ({ store, copies }));

/** Puts the mint line, the button and the phone's pill on each shop's card with a box ready. */
function markBoxes() {
  const boxes = new Map(boxesNow().flatMap(box => box.books.filter(b => b.bookId === activeBook).map(b => [String(b.storeId), box])));
  if (!boxes.size) return;
  for (const card of document.querySelectorAll('#stores-list .store-card')) {
    const button = card.querySelector('[data-send-to]');
    const box = button && boxes.get(button.dataset.sendTo);
    if (!box || card.querySelector('.store-box')) continue;
    card.querySelector('.store-actions').insertAdjacentHTML('beforebegin', `<p class="store-box">${moreIconHtml('shipping')}<span><b>A box is ready.</b> ${esc(boxLine(box))}</span></p>`);
    button.textContent = 'See the box';
    button.dataset.action = 'box.open';
    button.dataset.shop = box.key;
    const pill = card.querySelector('.phone-pill');
    if (pill && !pill.classList.contains('is-red')) { pill.textContent = 'Box ready'; pill.className = 'phone-pill is-green'; }
  }
}

/** One shop's box, or every box in turn when no shop is named. */
function openBox(key = '') {
  kept = null;
  const boxes = boxesNow();
  const box = key ? boxes.find(b => b.key === key) : boxes[0];
  if (!box) { showToast('No box is waiting right now', 'ok'); refresh(); return; }
  open = { box, all: !key };
  $('shop-box-name').textContent = box.store;
  $('shop-box-rows').innerHTML = box.books.map(b => `<label class="bulk-send-row">${letterHtml(b.title)}
    <span class="bulk-send-info"><span class="bulk-send-name">${esc(b.title)}</span><br><span class="bulk-send-meta">${b.left} left there, ${esc(paceWords(b.pace))} · ${b.withYou} with you</span></span>
    <input type="number" class="bulk-send-qty" inputmode="numeric" min="0" max="${b.withYou}" value="${b.qty}" data-on-input="box.count" data-book="${esc(b.bookId)}" aria-label="Copies of ${esc(b.title)}"></label>`).join('');
  const more = !key && boxes.length > 1 ? ` ${boxes.length - 1} more ${boxes.length === 2 ? 'box is' : 'boxes are'} waiting after this one.` : '';
  $('shop-box-more').textContent = `Enough for about two months at the pace they sell.${more}`;
  count();
  openM('shop-box');
}

/** What is typed for each book, with the ones that can't be sent. */
function picked() {
  return [...document.querySelectorAll('#shop-box-rows .bulk-send-qty')].map((el) => {
    const row = open.box.books.find(b => b.bookId === el.dataset.book);
    const qty = el.value.trim() === '' ? 0 : Number(el.value);
    const ok = Number.isInteger(qty) && qty >= 0 && qty <= (Number(states[row.bookId]?.stock) || 0);
    el.setAttribute('aria-invalid', String(!ok));
    return { ...row, qty, ok };
  });
}

function count() {
  if (!open) return;
  const rows = picked(), wrong = rows.find(r => !r.ok), n = wrong ? 0 : boxCopies(rows);
  const button = $('shop-box-send');
  button.textContent = n ? `Send ${n} ${n === 1 ? 'book' : 'books'}` : 'Send books';
  button.disabled = !n;
  $('shop-box-print').disabled = !n;
  $('shop-box-note').textContent = wrong ? `Type a whole number up to ${Number(states[wrong.bookId]?.stock) || 0} for ${wrong.title}.` : 'Nothing leaves your count until you press Send books.';
}

/** Done with this box: the next one follows when they were opened from the To-do list. */
function finish(all, said) {
  open = null;
  closeM('shop-box');
  showToast(said, 'ok', 5000);
  refresh();
  if (all && boxesNow().length) openBox();
}

function sendBox() {
  if (!open) return;
  const rows = picked();
  if (rows.some(r => !r.ok)) { count(); return; }
  const going = rows.filter(r => r.qty > 0), n = boxCopies(going);
  if (!n) return;
  const { box, all } = open;
  open = null;    // a second press finds nothing to send
  for (const r of going) shipToStore(r.bookId, r.storeId, { qty: r.qty, date: today(), notes: 'Box to top up the shelf' });
  finish(all, `✓ ${n} ${n === 1 ? 'book' : 'books'} sent to ${box.store}. Postage is under Shipping.`);
}

function notThisTime() {
  if (!open) return;
  const { box, all } = open;
  for (const { bookId, storeId } of box.books) {
    const st = (states[bookId]?.stores || []).find(x => String(x.id) === String(storeId));
    if (st) { st.boxNotNow = box.sold; saveState(bookId); }
  }
  finish(all, `No box for ${box.store} until they sell more`);
}

function refresh() {
  kept = null;
  for (const draw of [renderStores, renderLedger, updateDash, refreshAttentionSurfaces]) {
    try { draw(); } catch (error) { console.warn('[shop-box]', error); }
  }
}

function printBox() {
  const rows = open ? picked().filter(r => r.ok && r.qty > 0) : [];
  if (!rows.length) return;
  const st = (states[rows[0].bookId]?.stores || []).find(x => String(x.id) === String(rows[0].storeId)) || {};
  const to = [st.contact, st.address, [st.city, st.region, st.postal].filter(Boolean).join(' '), st.country].filter(Boolean);
  const win = window.open('', '_blank');
  if (!win) { showToast('Allow pop-ups to print the packing list', 'warn'); return; }
  win.document.write(printPage({
    title: `Packing list for ${open.box.store}`, heading: open.box.store, when: 'Packing list', about: fmtD(today()),
    body: `${to.length ? `<p>${to.map(esc).join('<br>')}</p>` : ''}
      <table><thead><tr><th>Book</th><th class="n">Copies</th></tr></thead><tbody>${rows.map(r => `<tr><td><strong>${esc(r.title)}</strong></td><td class="n">${r.qty}</td></tr>`).join('')}</tbody>
      <tfoot><tr><td>In the box</td><td class="n">${boxCopies(rows)}</td></tr></tfoot></table>`,
  }));
  win.document.close();
  setTimeout(() => { try { win.focus(); win.print(); } catch { /* closed already */ } }, 350);
}

/** main.js calls it when the books are in, again after another sign-in. */
function startShopBoxes() {
  kept = null;
  if (!started) registerActions({
    'box.open': el => openBox(el.dataset.shop), 'box.count': count, 'box.send': sendBox, 'box.not': notThisTime, 'box.print': printBox,
  });
  started = true;
  refreshAttentionSurfaces();
  markBoxes();
}

export { boxesWaiting, markBoxes, openBox, startShopBoxes };
