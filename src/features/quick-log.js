// Quick log: say (or type) what happened — "log a gratuity for the Hound" —
// check the card, press Log it.
//
// Nothing is saved until the publisher presses Log it. The sentence is read on
// the phone first (src/lib/quick-log.js: instant, free, works with no signal);
// only a sentence that reader can't make out confidently goes to the AI the
// publisher set up in Settings › AI and receipts, through the same chain the
// receipt scanner uses. Either way the result is the same editable card.
//
// Each entry is saved by the same function its own form uses —
// recordGratuity and writeOrderToLedger (sales-ledger.js), recordBusinessExpense
// (tax-entries.js), shipToStore / recordStoreSale / recordStoreReturn
// (consignment-moves.js), voidHistEntry for a refund — so a spoken entry and a
// typed one can never land differently, and they share the offline queue and
// Sheet sync. Undo reverses them the way the app always does: a sale, gift or
// shop movement is voided (stock back, its expense with it, the Sheet row
// queued for deletion), an expense removed, a refunded sale un-voided.
//
// When the publisher picks the book for an entry whose book wasn't recognised,
// the words they used for it are remembered (Settings, synced) and read as that
// book next time: "hofh" becomes The Hound of Heaven.
//
// Publisher only: the button is hidden for authors, and every entry point
// checks again. Loaded on first use, so it costs nothing at start-up.

import {
  TAX_CENTER,
  isAuthor,
  renderHist,
  renderLedger,
  renderStores,
  saveState,
  showToast,
  switchBook,
  switchTab,
  today,
} from '../main.js';
import { BOOKS, states, activeBook, withActiveBook } from '../core/store.js';
import { recordGratuity, unvoidHistEntry, voidHistEntry, writeOrderToLedger } from './sales-ledger.js';
import { recordStoreReturn, recordStoreSale, shipToStore, voidStoreEntry } from './consignment-moves.js';
import { TC_CATEGORIES, _tcGuessCategory, recordBusinessExpense } from './tax-entries.js';
import { renderTaxCenter, saveTaxCenter } from './taxcentre.js';
import { renderExpenses } from './receipts.js';
import { updateDash } from './dashboard.js';
import { registerActions } from '../lib/actions.js';
import { anyAiReady } from '../lib/claude-chat.js';
import { findExpenseRule } from '../lib/expense-rules.js';
import { escapeHtml } from '../lib/html.js';
import { moneyLinkHtml } from './money-links.js';
import { closeM, openM } from '../lib/modal.js';
import { consignmentSaleAmounts } from '../lib/consignment-fx.js';
import { buildPaymentMeta, fmt, getBookCurrencyCode } from '../lib/money.js';
import {
  QUICK_LOG_AI_SCHEMA, RETURN_CONDITIONS, SALE_CHANNELS, SALE_PAYMENTS, checkQuickLogEntry, describeEntry,
  entriesFromAi, quickLogAiPrompt, readConfidently, readQuickLog, shopInBook,
} from '../lib/quick-log.js';
import '../styles/quick-log.css';

const MODAL = 'quick-log';
const CURRENCIES = ['CAD', 'USD', 'EUR', 'GBP'];

/** Everything on the card right now. */
const QL = {
  text: '',
  entries: [],
  /** 'idle' | 'listening' | 'reading' | 'review' | 'logged' */
  phase: 'idle',
  note: '',
  /** What Log it saved, for Undo: [{ kind: 'hist'|'refund', bookId, num } | { kind: 'ledger', bookId, id } | { kind: 'expense', id }] */
  logged: [],
  busy: false,
};

let recognition = null;
let wired = false;
/**
 * The card drawn inline on the assistant home instead of in the dialog:
 * { body, foot, note, onLogged(logged, problem), onGone(), onAsk(text) }.
 */
let host = null;
/** Bumped on every new or cleared card, so a slow AI answer can't come back to life. */
let readTurn = 0;

const $ = (id) => document.getElementById(id);

// ── Reading ────────────────────────────────────────────────────────────────

function baseCurrency() {
  return String(TAX_CENTER.settings?.baseCurrency || 'CAD').toUpperCase();
}

/** An expense description → its category: the owner's own rules first, then the built-in keywords. */
function categorize(desc) {
  const hit = findExpenseRule(TAX_CENTER.expenseRules, { description: desc }, { allowed: TC_CATEGORIES });
  return hit?.category || _tcGuessCategory(desc) || '';
}

/** Every consignment shop, one row per book that has it ("Type Books" for the Hound and for Altrove). */
function shopList() {
  const out = [];
  for (const bookId of Object.keys(states)) {
    if (!Object.hasOwn(BOOKS, bookId)) continue;
    for (const st of states[bookId]?.stores || []) if (st?.name) out.push({ id: st.id, name: st.name, bookId });
  }
  return out;
}

const MAX_NICKNAMES = 60;

/** Names the publisher taught the card for a book: [{ words, bookId }]. */
function nicknames() {
  const list = TAX_CENTER.settings?.quickLogNames;
  return Array.isArray(list) ? list.filter(n => n && typeof n.words === 'string' && Object.hasOwn(BOOKS, String(n.bookId ?? ''))) : [];
}

/**
 * Remember what the publisher called a book the card didn't recognise, once
 * they've picked the book themselves and logged it. Newest first; a name
 * taught again moves to the new book.
 */
function learnNicknames(entries) {
  const taught = entries.filter(e => e.bookPicked && e.bookWords && Object.hasOwn(BOOKS, String(e.bookId ?? '')));
  if (!taught.length) return;
  let list = nicknames();
  for (const e of taught) {
    const words = String(e.bookWords).toLowerCase().trim();
    // A book's own title needs no nickname.
    if (!words || String(BOOKS[e.bookId].title || '').toLowerCase() === words) continue;
    list = [{ words, bookId: e.bookId }, ...list.filter(n => n.words !== words)];
  }
  if (!TAX_CENTER.settings) TAX_CENTER.settings = {};
  TAX_CENTER.settings.quickLogNames = list.slice(0, MAX_NICKNAMES);
  saveTaxCenter();
}

function readContext() {
  return { books: BOOKS, today: today(), activeBookId: activeBook, baseCurrency: baseCurrency(), categorize, categories: TC_CATEGORIES, shops: shopList(), nicknames: nicknames() };
}

/** The unit cost a gifted copy is expensed at: what the Log Gratuity form pre-fills. */
function unitCost(bookId) {
  const book = BOOKS[bookId];
  if (!book) return 0;
  return Math.round(((Number(book.productionCost) || 0) / (Number(book.maxPrint) || 1)) * 100) / 100;
}

async function askAi(text) {
  const ctx = readContext();
  const { readWithAppAi } = await import('./receipts.js');
  const out = await readWithAppAi([{ text: quickLogAiPrompt(text, ctx) }], { schema: QUICK_LOG_AI_SCHEMA, maxOutputTokens: 2048 });
  let answer = null;
  try { answer = JSON.parse(String(out?.text || '').replace(/^```(?:json)?\s*|\s*```$/g, '')); } catch { answer = null; }
  return entriesFromAi(answer, ctx);
}

/**
 * Read the sentence into entries: on the phone first, the AI only when the
 * phone's reading is unsure and an AI is set up and reachable. A failed AI
 * read falls back to whatever the phone made of it, so the card still opens.
 */
async function readSentence(text, {localOnly=false} = {}) {
  const said = String(text || '').trim();
  if (!said) { QL.note = 'Say or type what happened first.'; render(); return; }
  QL.text = said;
  const turn = ++readTurn;
  const local = readQuickLog(said, readContext());
  let entries = local.entries;
  let note = '';
  if (!readConfidently(local)) {
    const aiReady = anyAiReady(TAX_CENTER.settings);
    const online = typeof navigator === 'undefined' || navigator.onLine !== false;
    if (!localOnly && aiReady && online) {
      QL.phase = 'reading'; QL.note = 'Working out the rest of that…'; render();
      try {
        const fromAi = await askAi(said);
        if (turn !== readTurn) return; // cancelled or replaced while reading
        if (fromAi.length) entries = fromAi;
        else if (!entries.length) note = 'Nothing to log was found in that. Try something like "gratuity for the Hound".';
      } catch (e) {
        if (turn !== readTurn) return;
        console.warn('Quick log: the AI reader failed', e);
        note = entries.length ? 'The AI reader could not be reached, so check what was read below.' : 'That could not be read just now. Try saying it more simply, or open the full form.';
      }
    } else if (!entries.length) {
      note = online
        ? 'That could not be read. Try something like "gratuity for the Hound", or set up an AI key in Settings › AI and receipts for longer sentences.'
        : 'No signal, so only simple sentences can be read. Try "gratuity for the Hound" or "sold 2 Hound for 25 each".';
    } else if (local.unread.length) {
      note = `Not understood: "${local.unread.join('", "')}". Check the rest below.`;
    }
  }
  QL.entries = entries.map(e => ({ ...e, include: true }));
  QL.phase = QL.entries.length ? 'review' : 'idle';
  QL.note = note;
  render();
}

// ── Listening ──────────────────────────────────────────────────────────────

function speechApi() {
  return typeof window !== 'undefined' ? (window.SpeechRecognition || window.webkitSpeechRecognition || null) : null;
}

function stopListening() {
  try { recognition?.stop(); } catch { /* already stopped */ }
}

function startListening() {
  const SR = speechApi();
  if (!SR) {
    QL.note = 'This browser can\'t listen. Type it instead, or use the microphone on your keyboard.';
    render();
    $('ql-text')?.focus();
    return;
  }
  if (QL.phase === 'listening') { stopListening(); return; }
  const rec = new SR();
  recognition = rec;
  rec.lang = (typeof navigator !== 'undefined' && navigator.language) || 'en-CA';
  rec.interimResults = true;
  rec.continuous = false;
  rec.maxAlternatives = 1;
  let finalText = '';
  let failed = false;
  rec.onresult = (ev) => {
    let interim = '';
    for (let i = ev.resultIndex; i < ev.results.length; i++) {
      const r = ev.results[i];
      if (r.isFinal) finalText += r[0].transcript;
      else interim += r[0].transcript;
    }
    const box = $('ql-text');
    if (box) box.value = (finalText + interim).trim();
  };
  rec.onerror = (ev) => {
    failed = true;
    const why = ev?.error;
    QL.note = why === 'not-allowed' || why === 'service-not-allowed'
      ? 'The microphone is blocked for this app. Allow it in your browser\'s site settings, or type instead.'
      : why === 'no-speech' ? 'Nothing was heard. Tap the microphone and try again.'
        : why === 'network' ? 'Listening needs a connection on this device. Type it instead; simple sentences still work offline.'
          : why === 'aborted' ? '' : 'Listening stopped. Try again, or type it instead.';
  };
  rec.onend = () => {
    recognition = null;
    if (QL.phase === 'listening') QL.phase = QL.entries.length ? 'review' : 'idle';
    const heard = (finalText || $('ql-text')?.value || '').trim();
    if (!failed && heard) { readSentence(heard); return; }
    render();
  };
  QL.phase = 'listening';
  QL.note = 'Listening… say what happened, like "gratuity for the Hound".';
  render();
  try { rec.start(); } catch (e) {
    console.warn('Quick log: could not start listening', e);
    QL.phase = 'idle';
    QL.note = 'Listening could not start. Type it instead.';
    render();
  }
}

// ── The card ───────────────────────────────────────────────────────────────

const TYPE_LABEL = { gratuity: 'Gratuity', sale: 'Sale', expense: 'Expense', dropoff: 'Drop-off', shopsale: 'Shop sale', shopreturn: 'Shop return', refund: 'Refund' };
const TYPE_PILL = { gratuity: 'gray', sale: 'green', expense: 'amber', dropoff: 'blue', shopsale: 'green', shopreturn: 'blue', refund: 'red' };
/** Entries that take copies out of stock on hand. */
const TAKES_STOCK = new Set(['gratuity', 'sale', 'dropoff']);

/**
 * Each entry's checks, counting copies already claimed by rows above it on the
 * card (stock, and each shop's shelf) and sales already taken back by an
 * earlier refund. The sale a refund found and the shop an entry names are kept
 * on the entry, so Log it saves exactly what the card showed.
 */
function checkAll() {
  const pending = {};
  const skipSales = [];
  return QL.entries.map(e => {
    const result = e.include
      ? checkQuickLogEntry(e, { books: BOOKS, states, today: today(), pendingQty: pending, skipSales, fmtMoney: fmt })
      : { blocking: [], notes: [] };
    e.saleNum = result.sale?.num || '';
    e.storeId = result.store?.id || '';
    if (!e.include) return result;
    const qty = Number(e.qty) || 1;
    if (TAKES_STOCK.has(e.type) && e.bookId) pending[e.bookId] = (pending[e.bookId] || 0) + qty;
    if ((e.type === 'shopsale' || e.type === 'shopreturn') && result.store) {
      const key = `shop:${e.bookId}:${result.store.id}`;
      pending[key] = (pending[key] || 0) + qty;
    }
    if (result.sale) skipSales.push(result.sale.num);
    if (e.type === 'gratuity' && e.expense && e.bookId && !unitCost(e.bookId)) {
      result.notes.push('This book has no production cost yet, so the gift will be logged without an expense.');
    }
    const book = Object.hasOwn(BOOKS, String(e.bookId ?? '')) ? BOOKS[e.bookId] : null;
    if (e.type === 'shopsale' && result.store?.currency && book && result.store.currency !== getBookCurrencyCode(book)) {
      result.notes.push(`${result.store.name} usually sells in ${result.store.currency}. This is logged in ${getBookCurrencyCode(book)}; open the full form for another currency.`);
    }
    if (e.type === 'shopsale' && result.store && !result.blocking.length && book) {
      const price = e.price == null || e.price === '' ? Number(book.listPrice) || 0 : Number(e.price);
      const due = consignmentSaleAmounts({ qty, unitPrice: price, commission: result.store.rate, saleCur: getBookCurrencyCode(book), bookCur: getBookCurrencyCode(book) });
      if (due) (result.info = result.info || []).push(`${result.store.name} keeps ${result.store.rate}%, so ${fmt(due.due, book.currency)} is ${e.paid === 'paid' ? 'paid' : 'owed'} to you.`);
    }
    return result;
  });
}

function bookOptions(selected) {
  const list = Object.values(BOOKS).filter(b => b?.id).sort((a, b) => String(a.title).localeCompare(String(b.title)));
  return `<option value=""${selected ? '' : ' selected'}>Pick a book</option>`
    + list.map(b => `<option value="${escapeHtml(b.id)}"${b.id === selected ? ' selected' : ''}>${escapeHtml(b.title)}</option>`).join('');
}

/** The book's consignment shops, with the shop that was said kept even when it isn't one of them. */
function shopOptions(bookId, selected) {
  const stores = Object.hasOwn(states, String(bookId ?? '')) ? states[bookId]?.stores || [] : [];
  const names = stores.map(st => st.name);
  const said = selected && !shopInBook(stores, selected) ? [selected] : [];
  const current = shopInBook(stores, selected)?.name || selected || '';
  return `<option value=""${current ? '' : ' selected'}>Pick a shop</option>`
    + [...said, ...names].map(n => `<option value="${escapeHtml(n)}"${n === current ? ' selected' : ''}>${escapeHtml(n)}${said.includes(n) ? ' (not on this book\'s list)' : ''}</option>`).join('');
}

const opts = (values, selected, labels = {}) => values.map(v => `<option value="${escapeHtml(v)}"${v === selected ? ' selected' : ''}>${escapeHtml(labels[v] ?? v)}</option>`).join('');

function field(i, f, label, control) {
  const id = `ql-${i}-${f}`;
  return `<div class="form-group ql-field"><label for="${id}">${label}</label>${control.replace('{id}', id).replace('{attrs}', `data-on-change="ql.field" data-i="${i}" data-f="${f}"`)}</div>`;
}

function entryFields(e, i) {
  if (e.type === 'expense') {
    const curs = CURRENCIES.includes(e.currency) ? CURRENCIES : [e.currency, ...CURRENCIES];
    return [
      field(i, 'amount', 'Amount', `<input type="number" id="{id}" {attrs} inputmode="decimal" min="0" step="0.01" value="${e.amount ?? ''}" placeholder="0.00">`),
      field(i, 'currency', 'Currency', `<select id="{id}" {attrs}>${opts(curs, e.currency)}</select>`),
      field(i, 'description', 'What for', `<input type="text" id="{id}" {attrs} maxlength="120" value="${escapeHtml(e.description || '')}" placeholder="e.g. postage">`),
      field(i, 'category', 'Category', `<select id="{id}" {attrs}>${opts(TC_CATEGORIES, e.category)}</select>`),
      field(i, 'date', 'Date', `<input type="date" id="{id}" {attrs} value="${escapeHtml(e.date || today())}" max="${today()}">`),
    ].join('');
  }
  const bookField = field(i, 'bookId', 'Book', `<select id="{id}" {attrs}>${bookOptions(e.bookId)}</select>`);
  const copiesField = field(i, 'qty', 'Copies', `<input type="number" id="{id}" {attrs} inputmode="numeric" min="1" step="1" value="${Number(e.qty) || 1}">`);
  const dateField = field(i, 'date', 'Date', `<input type="date" id="{id}" {attrs} value="${escapeHtml(e.date || today())}" max="${today()}">`);
  const common = [bookField, copiesField];
  if (e.type === 'refund') {
    return [
      bookField,
      field(i, 'saleDate', 'Day of the sale', `<input type="date" id="{id}" {attrs} value="${escapeHtml(e.saleDate || '')}" max="${today()}">`),
    ].join('');
  }
  if (e.type === 'dropoff' || e.type === 'shopsale' || e.type === 'shopreturn') {
    const shopField = field(i, 'shopName', 'Shop', `<select id="{id}" {attrs}>${shopOptions(e.bookId, e.shopName)}</select>`);
    const book = BOOKS[e.bookId];
    const extra = e.type === 'shopsale' ? [
      field(i, 'price', 'Shop price each', `<input type="number" id="{id}" {attrs} inputmode="decimal" min="0" step="0.01" value="${e.price ?? ''}" placeholder="${book ? escapeHtml(Number(book.listPrice || 0).toFixed(2)) + ' (list)' : 'list price'}">`),
      field(i, 'paid', 'Payment', `<select id="{id}" {attrs}>${opts(['pending', 'paid'], e.paid || 'pending', { pending: 'Owed to you', paid: 'Already paid' })}</select>`),
    ] : e.type === 'shopreturn' ? [
      field(i, 'condition', 'Condition', `<select id="{id}" {attrs}>${opts(RETURN_CONDITIONS, e.condition || RETURN_CONDITIONS[0])}</select>`),
    ] : [];
    return [bookField, shopField, copiesField, ...extra, dateField].join('');
  }
  if (e.type === 'gratuity') {
    const cost = unitCost(e.bookId);
    return [
      ...common,
      field(i, 'pile', 'Whose copies', `<select id="{id}" {attrs}>${opts(['publisher', 'author'], e.pile, { publisher: "Publisher's pile", author: "Author's pile" })}</select>`),
      field(i, 'recipient', 'Given to', `<input type="text" id="{id}" {attrs} maxlength="60" value="${escapeHtml(e.recipient || '')}" placeholder="optional">`),
      field(i, 'date', 'Date', `<input type="date" id="{id}" {attrs} value="${escapeHtml(e.date || today())}" max="${today()}">`),
      `<label class="ql-include ql-toggle"><input type="checkbox" data-on-change="ql.field" data-i="${i}" data-f="expense"${e.expense ? ' checked' : ''}><span>Also book it as a marketing expense${cost && e.bookId ? ` (${escapeHtml(fmt(cost, BOOKS[e.bookId]?.currency))} a copy)` : ''}</span></label>`,
    ].join('');
  }
  const book = BOOKS[e.bookId];
  return [
    ...common,
    field(i, 'price', 'Price each', `<input type="number" id="{id}" {attrs} inputmode="decimal" min="0" step="0.01" value="${e.price ?? ''}" placeholder="${book ? escapeHtml(Number(book.listPrice || 0).toFixed(2)) + ' (list)' : 'list price'}">`),
    field(i, 'channel', 'Where', `<select id="{id}" {attrs}>${opts(SALE_CHANNELS, e.channel)}</select>`),
    field(i, 'payment', 'Paid by', `<select id="{id}" {attrs}>${opts(['', ...SALE_PAYMENTS], e.payment || '', { '': 'Not said' })}</select>`),
    field(i, 'date', 'Date', `<input type="date" id="{id}" {attrs} value="${escapeHtml(e.date || today())}" max="${today()}">`),
  ].join('');
}

function entryHtml(e, i, check) {
  const many = QL.entries.length > 1;
  const money = (e.type === 'sale' || e.type === 'expense' || e.type === 'shopsale' || e.type === 'refund') && e.include;
  return `<section class="ql-entry${e.include ? '' : ' is-skipped'}${check.blocking.length ? ' needs-you' : ''}" aria-label="${escapeHtml(TYPE_LABEL[e.type])} ${i + 1}">
    <div class="ql-entry-head">
      <span class="pill ${TYPE_PILL[e.type] || 'gray'}">${TYPE_LABEL[e.type]}</span>
      <span class="ql-entry-line">${escapeHtml(describeEntry(e, BOOKS, fmt))}</span>
      ${many ? `<label class="ql-include"><input type="checkbox" data-on-change="ql.include" data-i="${i}"${e.include ? ' checked' : ''}> Log this</label>` : ''}
    </div>
    ${e.include ? `<div class="ql-fields">${entryFields(e, i)}</div>` : ''}
    ${check.blocking.map(t => `<p class="ql-check is-block" role="alert">${escapeHtml(t)}</p>`).join('')}
    ${check.notes.map(t => `<p class="ql-check">${escapeHtml(t)}</p>`).join('')}
    ${(check.info || []).map(t => `<p class="ql-check is-money">${escapeHtml(t)}</p>`).join('')}
    ${money && !check.blocking.length ? '<p class="ql-check is-money">Money is involved. Worth a second look.</p>' : ''}
  </section>`;
}

/** "Open" beside a logged line: the sale in History or the expense in the ledger. */
function loggedLink(l) {
  if ((l.kind === 'hist' || l.kind === 'refund') && l.bookId && l.num) return ` ${moneyLinkHtml({ to: 'sale', book: l.bookId, id: l.num }, 'Open', 'ql-open')}`;
  if (l.kind === 'expense' && l.id != null) return ` ${moneyLinkHtml({ to: 'ledger', src: 'businessExpense', id: String(l.id) }, 'Open', 'ql-open')}`;
  return '';
}

function render() {
  if (host) { renderInline(); return; }
  const body = $('ql-body');
  const foot = $('ql-foot');
  if (!body || !foot) return;
  const listening = QL.phase === 'listening';
  const reading = QL.phase === 'reading';
  const mic = $('ql-mic');
  if (mic) {
    mic.classList.toggle('is-listening', listening);
    mic.setAttribute('aria-pressed', String(listening));
    mic.setAttribute('aria-label', listening ? 'Stop listening' : 'Speak');
    mic.title = listening ? 'Stop listening' : 'Speak';
    mic.hidden = QL.phase === 'logged';
  }
  const input = $('ql-input-row');
  if (input) input.hidden = QL.phase === 'logged';
  const read = $('ql-read');
  if (read) read.disabled = listening || reading;
  const note = $('ql-note');
  if (note) { note.textContent = QL.note; note.hidden = !QL.note; }

  if (QL.phase === 'logged') {
    body.innerHTML = `<div class="ql-done" role="status">
      <p class="ql-done-head">Logged ${QL.logged.length === 1 ? '1 entry' : `${QL.logged.length} entries`}.</p>
      <ul class="ql-done-list">${QL.logged.map(l => `<li>${escapeHtml(l.line)}${loggedLink(l)}</li>`).join('')}</ul>
      <p class="ql-done-hint">Made a mistake? Undo takes it straight back out.</p>
    </div>`;
    foot.innerHTML = `<button type="button" class="btn" data-action="ql.undo"${QL.busy ? ' disabled' : ''}>Undo</button>
      <button type="button" class="btn" data-action="ql.again">Log another</button>
      <button type="button" class="btn gold" data-action="ql.close">Done</button>`;
    return;
  }

  if (!QL.entries.length) {
    body.innerHTML = reading ? '<p class="ql-empty" aria-busy="true">Reading…</p>' : `<div class="ql-empty">
      <p>Tap the microphone and say what happened, or type it. For example:</p>
      <ul class="ql-examples">
        <li>Gratuity for the Hound</li>
        <li>Sold two Altrove at the fair for 25 each, cash</li>
        <li>Spent 18 dollars on postage yesterday</li>
        <li>Dropped off 5 Hound at Type Books</li>
        <li>Refund the Hound I sold yesterday</li>
      </ul>
      <p class="ql-empty-foot">You'll see exactly what will be logged before anything is saved.</p>
    </div>`;
    foot.innerHTML = '<button type="button" class="btn" data-action="ql.close">Cancel</button>';
    return;
  }

  const checks = checkAll();
  const chosen = QL.entries.filter(e => e.include);
  const blocked = checks.some(c => c.blocking.length);
  body.innerHTML = QL.entries.map((e, i) => entryHtml(e, i, checks[i])).join('');
  const single = QL.entries.length === 1;
  foot.innerHTML = `${single ? '<button type="button" class="btn ql-full" data-action="ql.fullForm">Open full form</button>' : ''}
    <button type="button" class="btn" data-action="ql.close">Cancel</button>
    <button type="button" class="btn gold" data-action="ql.log"${(!chosen.length || blocked || QL.busy) ? ' disabled' : ''}>${QL.busy ? 'Logging…' : chosen.length > 1 ? `Log ${chosen.length}` : 'Log it'}</button>`;
}

/** The same card under the assistant's ask box: check it, Log it or Cancel. */
function renderInline() {
  const { body, foot, note } = host;
  const reading = QL.phase === 'reading';
  note.textContent = QL.note;
  note.hidden = !QL.note;
  const checks = checkAll();
  const chosen = QL.entries.filter(e => e.include);
  const blocked = checks.some(c => c.blocking.length);
  body.innerHTML = reading ? '<p class="ql-empty" aria-busy="true">Reading…</p>' : QL.entries.map((e, i) => entryHtml(e, i, checks[i])).join('');
  foot.innerHTML = `${reading ? '' : `<button type="button" class="btn gold" data-action="ql.log"${(!chosen.length || blocked || QL.busy) ? ' disabled' : ''}>${QL.busy ? 'Logging…' : chosen.length > 1 ? `Log ${chosen.length}` : 'Log it'}</button>`}
    <button type="button" class="btn" data-action="ql.close"${QL.busy ? ' disabled' : ''}>Cancel</button>
    ${reading ? '' : '<button type="button" class="btn tx ql-ask" data-action="ql.askInstead">This is a question</button>'}`;
}

/** Take the card out of the home screen, leaving its state for the caller. */
function detach() {
  const old = host;
  host = null;
  if (!old) return null;
  old.body.innerHTML = '';
  old.foot.innerHTML = '';
  old.note.textContent = '';
  old.note.hidden = true;
  return old;
}

/** Words that open a question or a request, which the assistant answers instead. */
const ASKING = /^\s*(who|what|how|when|where|why|which|do|does|did|can|could|is|are|am|was|were|will|would|should|show|list|tell|find|check|draft|remind|send|help|any|give me|please)\b/i;

/** Whether a sentence in the ask box reads as something that happened, to be logged. */
export function looksLikeLog(text) {
  const said = String(text || '').trim();
  if (isAuthor() || !said || /\?\s*$/.test(said) || ASKING.test(said)) return false;
  return readQuickLog(said, readContext()).entries.length > 0;
}

/** Read a sentence and draw its card in `target`. Nothing is saved until Log it. */
export async function draftInline(target, text) {
  if (isAuthor()) return false;
  if (QL.busy) throw Error('Still saving the last entry. Try again in a moment.');
  wire();
  // The dialog's copy of the card would share field ids with this one.
  const modalBody = $('ql-body');
  if (modalBody) modalBody.innerHTML = '';
  detach();
  resetCard();
  host = target;
  await readSentence(text);
  return true;
}

/** Drop the home screen's card, if there is one. */
export function cancelInline() {
  const old = detach();
  if (!old) return;
  resetCard();
  old.onGone?.();
}

// ── Saving and undoing ─────────────────────────────────────────────────────

/** Repaint the screens a save can change; a repaint that fails must not look like a failed save. */
function repaint({ expenses = false, tax = false, shops = false } = {}) {
  for (const fn of [renderHist, updateDash, shops && renderStores, shops && renderLedger, expenses && renderExpenses, tax && renderTaxCenter]) {
    if (typeof fn !== 'function') continue;
    try { fn(); } catch (err) { setTimeout(() => { throw err; }, 0); }
  }
}

async function saveEntry(e, i) {
  if (e.type === 'gratuity') {
    const expenseEach = e.expense ? unitCost(e.bookId) : 0;
    const done = await recordGratuity(e.bookId, { qty: e.qty, ref: e.recipient || '', notes: 'Quick log', date: e.date, gratSource: e.pile, expenseEach });
    if (!done.ok) throw new Error(`Not enough copies of ${BOOKS[e.bookId]?.title || 'that book'} on hand`);
    return { kind: 'hist', bookId: e.bookId, num: done.row.num, expensed: !!done.expense };
  }
  if (e.type === 'sale') {
    const book = BOOKS[e.bookId];
    const qty = Math.max(1, parseInt(e.qty, 10) || 1);
    const price = e.price == null || e.price === '' ? Number(book.listPrice) || 0 : Number(e.price);
    if ((states[e.bookId]?.stock ?? 0) < qty) throw new Error(`Not enough copies of ${book.title} on hand`);
    // The same row the order form writes for a publisher's own sale.
    const notes = [e.payment ? `Paid by ${e.payment.toLowerCase()}` : '', 'Quick log', 'Payment directly to publisher'].filter(Boolean).join(' · ');
    const num = `MAN-${Date.now()}${i ? `-${i}` : ''}`;
    writeOrderToLedger(e.bookId, { num, chan: e.channel || 'In Person', qty, price, notes, payment: buildPaymentMeta({ book, qty, unitPrice: price }), enteredBy: 'Publisher', date: e.date });
    return { kind: 'hist', bookId: e.bookId, num };
  }
  if (e.type === 'dropoff' || e.type === 'shopsale' || e.type === 'shopreturn') {
    const st = shopInBook(states[e.bookId]?.stores, e.shopName);
    if (!st || st.id !== e.storeId) throw new Error(`${e.shopName || 'That shop'} isn't in ${BOOKS[e.bookId]?.title || 'that book'}'s consignment list`);
    const qty = Math.max(1, parseInt(e.qty, 10) || 1);
    if (e.type === 'dropoff') {
      if ((states[e.bookId]?.stock ?? 0) < qty) throw new Error(`Not enough copies of ${BOOKS[e.bookId].title} on hand`);
      const entry = shipToStore(e.bookId, st.id, { qty, date: e.date, notes: 'Quick log' });
      return { kind: 'ledger', bookId: e.bookId, id: entry.id, shops: true };
    }
    if (qty > (Number(st.outstanding) || 0)) throw new Error(`${st.name} doesn't have ${qty} of ${BOOKS[e.bookId].title}`);
    if (e.type === 'shopreturn') {
      const { entry } = recordStoreReturn(e.bookId, st.id, { qty, date: e.date, cond: e.condition || RETURN_CONDITIONS[0], notes: 'Quick log' });
      return { kind: 'ledger', bookId: e.bookId, id: entry.id, shops: true };
    }
    const book = BOOKS[e.bookId], code = getBookCurrencyCode(book);
    const price = e.price == null || e.price === '' ? Number(book.listPrice) || 0 : Number(e.price);
    const amounts = consignmentSaleAmounts({ qty, unitPrice: price, commission: st.rate, saleCur: code, bookCur: code });
    const { entry } = recordStoreSale(e.bookId, st.id, { qty, amountDue: amounts.due, paid: e.paid === 'paid' ? 'paid' : 'pending', date: e.date, notes: 'Quick log' });
    return { kind: 'ledger', bookId: e.bookId, id: entry.id, shops: true };
  }
  if (e.type === 'refund') {
    const s = states[e.bookId], book = BOOKS[e.bookId];
    const row = s?.hist?.find(h => h.num === e.saleNum && !h.voided);
    if (!row) throw new Error(`The ${book?.title || ''} sale to take back was not found`);
    withActiveBook(e.bookId, () => voidHistEntry(s, book, row));
    row.voidedReason = 'Refunded from Quick log';
    saveState(e.bookId);
    return { kind: 'refund', bookId: e.bookId, num: row.num };
  }
  const { entry } = await recordBusinessExpense({ desc: String(e.description).trim(), cat: e.category || 'Other', currency: e.currency || baseCurrency(), amount: Number(e.amount), date: e.date });
  return { kind: 'expense', id: entry.id };
}

async function logAll() {
  if (QL.busy || isAuthor()) return;
  const checks = checkAll();
  if (checks.some(c => c.blocking.length)) { render(); return; }
  const chosen = QL.entries.filter(e => e.include);
  if (!chosen.length) return;
  QL.busy = true; render();
  const logged = [];
  const failed = [];
  for (let i = 0; i < chosen.length; i++) {
    const e = chosen[i];
    try {
      const done = await saveEntry(e, i);
      logged.push({ ...done, at: i, line: describeEntry(e, BOOKS, fmt) });
    } catch (err) {
      console.error('Quick log: could not log', e, err);
      failed.push(err?.message || 'Could not be saved');
    }
  }
  QL.busy = false;
  repaint({ expenses: logged.some(l => l.expensed), tax: logged.some(l => l.kind === 'expense'), shops: logged.some(l => l.shops) });
  try { learnNicknames(chosen.filter((e, i) => logged.some(l => l.at === i))); } catch (err) { console.warn('Quick log: could not remember a book name', err); }
  if (!logged.length) {
    QL.note = `Nothing was logged: ${failed.join('; ')}.`;
    render();
    return;
  }
  QL.logged = logged;
  QL.phase = 'logged';
  QL.note = failed.length ? `${failed.length} could not be logged: ${failed.join('; ')}.` : '';
  if (host) {
    const { note } = QL;
    const old = detach();
    resetCard();
    await old.onLogged?.(logged, note);
  } else render();
  showToast(logged.length === 1 ? '✓ Logged' : `✓ ${logged.length} entries logged`);
}

/**
 * Take back exactly the rows a Log it saved (`logged`), the way the app always
 * does, and nothing else. Returns how many came back out.
 */
export function takeBack(logged) {
  if (isAuthor()) return 0;
  const touchedBooks = new Set();
  let expenses = false;
  let shops = false;
  let undone = 0;
  // Newest first, so a drop-off and a sale from the same shop come off in the reverse order they went on.
  for (const l of [...(logged || [])].reverse()) {
    if (l.kind === 'ledger') {
      const row = states[l.bookId]?.ledger?.find(x => x.id === l.id && !x.voided);
      if (!row) continue;
      voidStoreEntry(l.bookId, row);
      row.voidedReason = 'Undone from Quick log';
      touchedBooks.add(l.bookId);
      shops = true;
      undone++;
    } else if (l.kind === 'refund') {
      const s = states[l.bookId], book = BOOKS[l.bookId];
      const row = s?.hist?.find(h => h.num === l.num && h.voided);
      if (!row) continue;
      withActiveBook(l.bookId, () => unvoidHistEntry(s, book, row));
      delete row.voidedReason;
      touchedBooks.add(l.bookId);
      undone++;
    } else if (l.kind === 'hist') {
      const s = states[l.bookId], book = BOOKS[l.bookId];
      const row = s?.hist?.find(h => h.num === l.num && !h.voided);
      if (!row) continue;
      withActiveBook(l.bookId, () => voidHistEntry(s, book, row));
      row.voidedReason = 'Undone from Quick log';
      touchedBooks.add(l.bookId);
      undone++;
    } else {
      const list = TAX_CENTER.businessExpenses || [];
      const at = list.findIndex(x => x && x.id === l.id);
      if (at === -1) continue;
      list.splice(at, 1);
      expenses = true;
      undone++;
    }
  }
  for (const id of touchedBooks) saveState(id);
  if (expenses) saveTaxCenter();
  repaint({ expenses: true, tax: expenses, shops });
  return undone;
}

/**
 * How many of `logged`'s rows this device doesn't hold at all (voided ones still
 * count as held): not synced yet, or removed by hand.
 */
export function missingRows(logged) {
  const has = l => {
    if (l.kind === 'ledger') return states[l.bookId]?.ledger?.some(x => x.id === l.id);
    if (l.kind === 'expense') return (TAX_CENTER.businessExpenses || []).some(x => x && x.id === l.id);
    return states[l.bookId]?.hist?.some(h => h.num === l.num);
  };
  return (logged || []).filter(l => !has(l)).length;
}

async function undoAll() {
  if (QL.busy || !QL.logged.length) return;
  QL.busy = true; render();
  const undone = takeBack(QL.logged);
  QL.busy = false;
  showToast(undone ? `Undone: ${undone === 1 ? '1 entry' : `${undone} entries`} taken back out` : 'Nothing left to undo', undone ? 'ok' : 'warn');
  // Back to the card as it was, so a misheard word can be fixed and logged again.
  QL.logged = [];
  QL.phase = QL.entries.length ? 'review' : 'idle';
  QL.note = undone ? 'Taken back out. Fix anything below and log it again, or cancel.' : '';
  render();
}

// ── Open full form: the regular form, already filled in ───────────────────

function setValue(id, value) {
  const el = $(id);
  if (!el) return;
  if (el.type === 'checkbox') el.checked = !!value;
  else el.value = value;
  el.dispatchEvent(new Event(el.tagName === 'SELECT' || el.type === 'checkbox' ? 'change' : 'input', { bubbles: true }));
}

function openFullForm() {
  const e = QL.entries[0];
  if (!e) return;
  closeQuickLog();
  if (e.type === 'expense') {
    switchTab('taxcenter');
    if (typeof window.switchTaxCenterSubTab === 'function') window.switchTaxCenterSubTab('ledger');
    setValue('tc-exp-desc', e.description || '');
    setValue('tc-exp-amount', e.amount ?? '');
    setValue('tc-exp-cur', e.currency || baseCurrency());
    setValue('tc-exp-date', e.date || today());
    const cat = $('tc-exp-cat');
    if (cat && e.category) { cat.value = e.category; cat.dataset.handPicked = '1'; }
    $('tc-exp-desc')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
    return;
  }
  if (e.bookId && e.bookId !== activeBook) switchBook(e.bookId);
  // Shop movements have their forms on each shop's card; a refund is a void in History.
  if (e.type === 'dropoff' || e.type === 'shopsale' || e.type === 'shopreturn') { switchTab('consignment'); return; }
  if (e.type === 'refund') { switchTab('history'); return; }
  switchTab('manual');
  if (e.type === 'gratuity') {
    setValue('g-qty', Number(e.qty) || 1);
    setValue('g-ref', e.recipient || '');
    setValue('g-date', e.date || today());
    setValue('g-source', e.pile || 'publisher');
    if (e.expense) setValue('g-expense-cb', true);
    if (typeof window.toggleGratuityExpense === 'function' && e.expense) window.toggleGratuityExpense();
    $('man-gift-sect')?.scrollIntoView({ block: 'start', behavior: 'smooth' });
  } else {
    setValue('m-qty', Number(e.qty) || 1);
    if (e.price != null && e.price !== '') setValue('m-price', Number(e.price).toFixed(2));
    setValue('m-chan', e.channel || 'In Person');
    setValue('m-payment-type', 'Payment directly to publisher');
    if (e.payment) setValue('m-notes', `Paid by ${e.payment.toLowerCase()}`);
    $('m-qty')?.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }
}

// ── Wiring ─────────────────────────────────────────────────────────────────

/** A field on the card changed: store it as the right type and redraw the checks. */
function onField(el) {
  const e = QL.entries[Number(el.dataset.i)];
  if (!e) return;
  const f = el.dataset.f;
  if (f === 'expense') e.expense = el.checked;
  else if (f === 'qty') e.qty = Math.max(1, Math.min(999, parseInt(el.value, 10) || 1));
  else if (f === 'price' || f === 'amount') e[f] = el.value === '' ? null : Math.max(0, Number(el.value) || 0);
  else e[f] = el.value;
  if (f === 'bookId') { delete e.assumedBook; e.bookPicked = !!el.value; e.missing = el.value ? [] : ['book']; }
  if (f === 'description' && !e.categoryPicked) e.category = categorize(e.description) || e.category;
  if (f === 'category') e.categoryPicked = true;
  render();
}

function wire() {
  if (wired) return;
  wired = true;
  registerActions({
    'ql.listen': () => startListening(),
    'ql.read': () => readSentence($('ql-text')?.value || ''),
    'ql.field': el => onField(el),
    'ql.include': el => { const e = QL.entries[Number(el.dataset.i)]; if (e) { e.include = el.checked; render(); } },
    'ql.log': () => logAll(),
    'ql.undo': () => undoAll(),
    'ql.again': () => resetCard({ focus: true }),
    'ql.fullForm': () => openFullForm(),
    'ql.close': () => closeQuickLog(),
    'ql.askInstead': () => { const ask = host?.onAsk; const said = QL.text; cancelInline(); return ask?.(said); },
  });
  // Enter reads what was typed (Shift+Enter is a new line).
  $('ql-text')?.addEventListener('keydown', (ev) => {
    if (ev.key === 'Enter' && !ev.shiftKey && !ev.isComposing) { ev.preventDefault(); readSentence(ev.target.value); }
  });
  $(`m-${MODAL}`)?.addEventListener('modal-close', () => stopListening());
}

function resetCard({ focus = false } = {}) {
  readTurn++;
  QL.text = ''; QL.entries = []; QL.logged = []; QL.phase = 'idle'; QL.note = ''; QL.busy = false;
  const box = $('ql-text');
  if (box) box.value = '';
  render();
  if (focus) setTimeout(() => box?.focus(), 0);
}

/**
 * Open Quick log. `listen` starts the microphone straight away (the header
 * button does, where the browser can listen); otherwise the text box has focus.
 */
function openQuickLog({ listen = true } = {}) {
  if (isAuthor()) return;
  wire();
  // A card waiting on the assistant home moves into the dialog.
  detach()?.onGone?.();
  if (QL.phase !== 'review') resetCard();
  else render();
  openM(MODAL);
  const canListen = !!speechApi();
  const mic = $('ql-mic');
  if (mic) mic.title = canListen ? 'Speak' : 'This browser can\'t listen. Type instead.';
  if (listen && canListen && QL.phase === 'idle') startListening();
  else setTimeout(() => $('ql-text')?.focus(), 0);
}

function closeQuickLog() {
  if (host) { cancelInline(); return; }
  stopListening();
  closeM(MODAL);
  // A finished log starts fresh next time; an unfinished card is kept, so a
  // stray tap outside doesn't lose what was said.
  if (QL.phase === 'logged') resetCard();
}

export { openQuickLog, closeQuickLog, readSentence, logAll, undoAll, QL as _quickLogState };
