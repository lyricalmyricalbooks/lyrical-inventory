// Bank check: every bank or card charge gets an answer, the way bookkeeping
// apps sort a bank feed. Charges sit in "To review" until they match a filed
// receipt, are marked as a business cost, a transfer between the publisher's
// own accounts, or personal. Transfers, remembered e-transfer recipients and
// the publisher's bank rules file themselves (lib/bank-sort.js). Lines come
// from a statement file or from banks connected through Plaid with the
// publisher's own keys in the Sheet script.
//
// What is kept (settings/bankCheck with its lines in settings/bankCheckLines1…, see lib/bank-store.js, plus a copy on this device for offline):
// the lines, receipt links, answers, remembered recipients, bank rules and
// each bank's sync cursor. No bank login or access token is ever in the app.

import { prettyShop, sameShopText } from '../lib/bank-names.js';
import { escapeHtml as esc } from '../lib/html.js';
import { parseStatement, mergeLines, bankSourceName, shopWords, accountLabel, BANK_LOCAL_KEY } from '../lib/bank-match.js';
import { forgetGone, bankCopies, bankRowDoubles, appCostSource } from '../lib/bank-ledger.js';
import { loadBankCloud, saveBankCloud } from '../lib/bank-store.js';
import { sortCharges, chargesToFile, findBankRule, addBankRule, changeBankRule, cleanBankRules, answerOf, recipientLabel, etransferRecipient, mergeBankData, groupReview, receiptsForFiled, HAND_ANSWERS } from '../lib/bank-sort.js';
import { plaidCall, syncBank, openPlaidLink } from '../lib/bank-link-client.js';
import { banksNeedingYou, bankNeedText, bankWantsLogin, bankHealthAlert } from '../lib/bank-health.js';
import { dismissAppAlert, pushAppAlert } from '../lib/app-alert.js';
import { repeatSeries, subscriptionFromSeries, cadenceWord, periodName } from '../lib/bank-recurring.js';
import { spotlight, findByData, trailHtml } from './money-links.js';
import { shopHistory, guessCharge, planReview, shopKey, bankAiPrompt, bankAiSchema, readBankAi, aiExamples, AI_BATCH, ASK_ABOVE_DEFAULT, RECEIPT_WAIT_DAYS } from '../lib/bank-brain.js';
import { comboMatches, partMatches, refundPairs, accountsHeld, monthsHeld, monthCheck } from '../lib/bank-combine.js';
import '../styles/bank-check.css';

const LOCAL_KEY = BANK_LOCAL_KEY;
const APP_NAMES = { shippo: 'Shippo label', chitchats: 'Chit Chats label', canadapost: 'Canada Post label' };
const MAX_LINES = 3000;
const PERIODS = [['30', '30 days'], ['90', '3 months'], ['year', 'This year'], ['all', 'Everything']];

let deps = null, host = null;
let data = { lines: [], links: {}, linkTimes: {}, answers: {}, who: {}, rules: [], cursors: {}, gone: {}, ai: {}, combos: {}, parts: {}, refunds: {}, recon: {}, prefs: {} };
let pile = 'review';         // 'review' | 'done' | 'aside'
let rulesOpen = false;
let splitOpen = '';         // the charge whose "business part" form is open
let offer = null;            // {match, as}: "Always file <shop> as personal?" after an answer
let madeSub = '';            // a subscription just set up from bank charges: "See it in the Tax Centre"
const cannotKeep = new Set();   // charges answered "monthly bill" whose subscription has no period for them
let loadedFor = '';
let plaid = null;            // {configured, env, items} from the script, or null when unknown
let period = '90';
let busy = '';
let message = '';
let aiBusy = false;          // asking the AI about charges nothing else can guess
let aiTried = false;         // asked once this visit (again only by the button)
let aiNote = '';
const pendingCat = new Map(); // a category picked on a charge before its answer
let catFor = '';             // the charge whose category strip is open (after Business, when nothing was guessed)
let monthOpen = false;
let month = null;            // the month check's form: {account, month, start, end, card, result}

const money = (amount, currency) => {
  try { return new Intl.NumberFormat('en-CA', { style: 'currency', currency: currency || 'CAD' }).format(amount); } catch { return `${currency || ''} ${Number(amount).toFixed(2)}`; }
};
const shortDay = iso => {
  const t = new Date(`${iso}T12:00:00`);
  return Number.isNaN(t.getTime()) ? iso : t.toLocaleDateString('en-CA', { month: 'short', day: 'numeric', year: 'numeric' });
};
const uidOf = () => deps?.user()?.uid || '';

function readLocal(uid) {
  try { const saved = JSON.parse(localStorage.getItem(`${LOCAL_KEY}:${uid}`) || 'null'); return saved && typeof saved === 'object' ? saved : null; } catch { return null; }
}
function writeLocal(uid) {
  try { localStorage.setItem(`${LOCAL_KEY}:${uid}`, JSON.stringify(data)); } catch { /* a full or blocked store keeps the copy in memory only */ }
}
const obj = value => (value && typeof value === 'object' && !Array.isArray(value) ? value : {});
function clean(saved) {
  return {
    lines: Array.isArray(saved?.lines) ? saved.lines.slice(0, MAX_LINES) : [],
    links: obj(saved?.links),
    linkTimes: obj(saved?.linkTimes),
    answers: obj(saved?.answers),
    who: obj(saved?.who),
    rules: Array.isArray(saved?.rules) ? saved.rules.slice(0, 500) : [],
    cursors: obj(saved?.cursors),
    gone: obj(saved?.gone),
    ai: obj(saved?.ai),
    combos: obj(saved?.combos),
    parts: obj(saved?.parts),
    refunds: obj(saved?.refunds),
    recon: obj(saved?.recon),
    prefs: obj(saved?.prefs),
  };
}

async function load() {
  const uid = uidOf();
  if (loadedFor === uid) return;
  loadedFor = uid;
  data = clean(readLocal(uid));
  try {
    const saved = typeof window._fbLoadSettings === 'function' ? await loadBankCloud(key => window._fbLoadSettings(key)) : null;
    // Put the saved copy and this device's together, so a choice made here
    // offline survives another device's later save (and the other way round).
    if (saved && uidOf() === uid) { data = clean(mergeBankData(clean(saved), data)); writeLocal(uid); }
  } catch { /* offline: the device copy is used */ }
}

async function save() {
  data.lines = data.lines.slice(0, MAX_LINES);
  writeLocal(uidOf());
  try { if (typeof window._fbSaveSettings === 'function') await saveBankCloud(data, (key, value) => window._fbSaveSettings(key, value)); } catch { /* kept on this device; saved again with the next change */ }
}

function range() {
  const today = new Date();
  const iso = d => d.toISOString().slice(0, 10);
  if (period === 'all') return {};
  if (period === 'year') return { from: `${today.getFullYear()}-01-01` };
  return { from: iso(new Date(today.getTime() - Number(period) * 86400000)) };
}

async function idToken() { return deps.user()?.getIdToken?.(); }

async function loadPlaid() {
  const endpoint = deps.service?.();
  if (!endpoint) { plaid = null; return; }
  try { plaid = await plaidCall({ endpoint, idToken: await idToken(), op: 'status' }); } catch { plaid = null; return; }
  // The app-wide card says the same as this page, so fixing a bank here
  // clears it, and a bank found wanting here is said everywhere.
  if (plaid?.configured) {
    const card = bankHealthAlert(banksNeedingYou(plaid.items));
    if (card) pushAppAlert(card); else dismissAppAlert('bank-health');
  }
}

/** Marks a bank as wanting its login again, from a failed "Get new charges". */
function markNeedsLogin(itemId) {
  if (!plaid?.items) return;
  plaid = { ...plaid, items: plaid.items.map(item => (item.itemId === itemId ? { ...item, needsLogin: true } : item)) };
}

/** "2 bank charges were in your expense ledger twice …" */
function healedText(n) {
  return `${n} bank charge${n === 1 ? ' was' : 's were'} in your expense ledger twice. The extra ${n === 1 ? 'copy is' : 'copies are'} taken out, so each cost is counted once.`;
}

/** "2 shipping-label charges were also in your ledger as bank rows …" */
function labelsText(n) {
  return `${n} card charge${n === 1 ? '' : 's'} for shipping labels ${n === 1 ? 'is' : 'are'} now matched to the label${n === 1 ? '' : 's'} the app already recorded, so the postage is counted once (the card's foreign-transaction fee explains the few cents' difference).`;
}

async function mountBankCheck(element, dependencies) {
  deps = dependencies;
  if (!deps.publisher?.()) { element.innerHTML = '<p class="finder-note">Only the publisher can check the bank.</p>'; return; }
  if (host !== element) {
    host = element;
    host.addEventListener('click', onClick);
    host.addEventListener('change', onChange);
    // Balances typed in the month check survive a redraw (an AI answer arriving).
    host.addEventListener('input', event => {
      const el = event.target;
      if (!month || !el?.matches) return;
      if (el.matches('[data-bank-month-start]')) month.start = el.value;
      else if (el.matches('[data-bank-month-end]')) month.end = el.value;
    });
    host.addEventListener('keydown', event => {
      const input = event.target.closest?.('[data-bank-split-amount]');
      if (event.key !== 'Enter' || !input) return;
      event.preventDefault();
      if (saveSplit(input.dataset.bankSplitAmount)) commit();
    });
  }
  await load();
  render();
  syncLedger().then(done => {
    const parts = [];
    if (done?.healed) parts.push(healedText(done.healed));
    if (done?.labels) parts.push(labelsText(done.labels));
    if (done?.swapped) parts.push(`${done.swapped} receipt${done.swapped === 1 ? '' : 's'} you filed replaced the bank’s row in your expense ledger, so each cost is counted once.`);
    if (!parts.length) return;
    message = parts.join(' ');
    render();
  }).catch(error => console.warn('[bank-check] ledger filing', error));
  loadPlaid().then(render);
  askAiForLeftovers();
}

const ANSWER_WORD = { business: 'Business', personal: 'Personal', transfer: 'Transfer', cash: 'Business cash', split: 'Part business', subscription: 'Monthly bill', none: 'Not needed', refunded: 'Refunded' };
const LEVEL_WORD = { sure: 'Sure', likely: 'Likely', guess: 'A guess' };
const LEVEL_TONE = { sure: 'emerald', likely: 'gold', guess: 'amber' };
const PILES = [['review', 'To review'], ['done', 'Done'], ['aside', 'Set aside']];

/** The publisher's expense categories, when the Tax Centre gave them. */
const categories = () => (Array.isArray(deps?.categories) ? deps.categories : []);

/**
 * What the app knows about each shop, built once per sort: how the publisher
 * answered it before (and how its ledger rows are filed now), for guesses.
 */
let brainCache = null;
function buildBrain() {
  const copies = bankCopies(data.lines, { answers: data.answers, links: data.links });
  brainCache = { history: shopHistory({ lines: data.lines, answers: data.answers, links: data.links, expenses: ledgerCosts(), skip: new Set(copies.keys()) }) };
  return brainCache;
}
const brain = () => brainCache || buildBrain();

/** The best guess for one charge: your rule, your past answers, then hints (bank-brain.js). */
function guessFor(line, rule = null) {
  const allowed = categories().length ? categories() : null;
  const safe = fn => l => { try { return fn(l) || ''; } catch { return ''; } };
  return guessCharge(line, {
    history: brain().history,
    rule,
    allowed,
    sortingRule: safe(l => deps.ruleCategory?.(l.description, l.bankText)),
    habit: safe(l => deps.habitCategory?.(l.description)),
    // The app's word list: only a real category, never its "Other" fallback.
    words: safe(l => { const cat = deps.inferCategory?.(l.description, l.bankText); return cat && cat !== 'Other' ? cat : ''; }),
    ai: data.ai[line.id],
  });
}

/** The category a business charge would file under: the best guess for the shop. */
function categoryFor(line) {
  const g = line ? guessFor(line) : null;
  if (g?.as === 'business' && g.category) return g.category;
  try { return deps.ruleCategory?.(line.description, line.bankText) || deps.habitCategory?.(line.description) || ''; } catch { return ''; }
}

/** The amount above which a charge is always asked about, however sure the guess. */
function askAbove() {
  const n = Number(data.prefs?.main?.askAbove);
  return Number.isFinite(n) && n >= 0 ? n : ASK_ABOVE_DEFAULT;
}

/** The Tax Centre's subscriptions, so a bank charge can be kept as one's proof. */
function subscriptions() {
  try { return deps.subscriptions?.() || []; } catch { return []; }
}

/** Every cost the bank can match: the Tax Centre's, and each book's own Expenses page. */
function ledgerCosts() {
  let books = [];
  try { books = deps.bookCosts?.() || []; } catch { books = []; }
  return [...deps.expenses(), ...books];
}

function sortInput() {
  buildBrain();   // fresh for this sort: answers and the ledger may have changed
  return { lines: data.lines, expenses: ledgerCosts(), links: data.links, answers: data.answers, who: data.who, rules: data.rules, subscriptions: subscriptions(), category: categoryFor, guess: guessFor, combos: data.combos, parts: data.parts, refunds: data.refunds };
}

function sorted() {
  return sortCharges({ ...sortInput(), ...range() });
}

/** Totals by currency, "$42.58" or "$42.58 + US$10.00". */
function totalOf(lines) {
  const sums = {};
  for (const line of lines) sums[line.currency || 'CAD'] = (sums[line.currency || 'CAD'] || 0) + Math.round(line.amount * 100);
  return Object.entries(sums).map(([currency, sum]) => money(sum / 100, currency)).join(' + ');
}

function render() {
  if (!host) return;
  const banks = plaid?.items || [];
  if (!data.lines.length) {
    host.innerHTML = `<div class="bank-check">
      <div class="bank-empty">
        <p class="bank-hello-title">Sort your bank charges</p>
        <p class="finder-note">Bring in your bank or card charges and give each one an answer. Business costs go into your expense ledger, and transfers, receipts you already filed and your rules sort themselves.</p>
      </div>
      ${renderMessage()}
      ${renderSources(banks)}
    </div>`;
    return;
  }
  const result = sorted();
  const counts = { review: result.review.length + result.confirm.length, done: result.done.length, aside: result.aside.length };
  const total = counts.review + counts.done + counts.aside;
  const sortedCount = counts.done + counts.aside;
  // A bank that wants its login again opens its section, so the fix is on
  // screen when the app-wide card brings the publisher here.
  const wanting = plaid?.configured ? banksNeedingYou(banks) : [];
  const pct = total ? Math.round((sortedCount / total) * 100) : 100;
  host.innerHTML = `
    <div class="bank-check">
      <section class="bank-head" aria-label="Bank charges">
        <div class="bank-tally">
          <p class="bank-tally-title">${counts.review ? `${counts.review} charge${counts.review === 1 ? '' : 's'} need${counts.review === 1 ? 's' : ''} an answer` : 'Every charge has an answer'}</p>
          <div class="bank-bar" role="progressbar" aria-label="Charges sorted" aria-valuemin="0" aria-valuemax="${total}" aria-valuenow="${sortedCount}"><span style="width:${pct}%"></span></div>
          <p class="bank-tally-sub">${sortedCount} of ${total} sorted in these dates</p>
        </div>
        <div class="bank-head-actions">
          ${banks.length ? `<button type="button" class="btn gold" data-bank-sync ${busy ? 'disabled' : ''}>${busy === 'sync' ? 'Getting charges…' : 'Get new charges'}</button>` : ''}
          <label class="btn ${banks.length ? 'quiet' : 'gold'} bank-file-btn"><input type="file" accept=".csv,text/csv,text/plain" data-bank-file hidden ${busy ? 'disabled' : ''}>Add a statement file</label>
        </div>
      </section>
      ${renderMessage()}
      <div class="bank-toolbar">
        <div class="finder-period bank-piles" role="group" aria-label="Which charges to show">
          ${PILES.map(([value, label]) => `<button type="button" class="finder-period-btn" data-bank-pile="${value}" aria-pressed="${pile === value}">${label} <span class="bank-count">${counts[value]}</span></button>`).join('')}
        </div>
        <div class="finder-period bank-periods" role="group" aria-label="Which dates to show">
          ${PERIODS.map(([value, label]) => `<button type="button" class="finder-period-btn" data-bank-period="${value}" aria-pressed="${period === value}">${label}</button>`).join('')}
        </div>
      </div>
      ${pile === 'review' ? renderReview(result) : pile === 'done' ? renderDone(result) : renderAside(result)}
      ${renderRules()}
      ${renderMonth()}
      <details class="finder-failures bank-list bank-more" ${wanting.length ? 'open' : ''}>
        <summary><span class="finder-failures-sum">Banks and statement files</span><span class="finder-failures-hint">${wanting.length ? `<span class="bank-more-need">${esc(wanting.length === 1 ? `${wanting[0].institution} needs you` : `${wanting.length} banks need you`)}</span> · ` : ''}${banks.length ? `${banks.length} bank${banks.length === 1 ? '' : 's'} connected` : 'Connect a bank so charges come in by themselves'} · ${data.lines.length} line${data.lines.length === 1 ? '' : 's'} kept</span></summary>
        <div class="bank-more-body">
          ${renderSources(banks)}
          <p class="bank-foot"><button type="button" class="btn sm quiet" data-bank-clear ${busy ? 'disabled' : ''}>Remove statement lines</button> <span class="finder-note">Connected banks stay connected. Charges still pending at the bank arrive once they post.</span></p>
        </div>
      </details>
    </div>`;
}

function renderMessage() {
  if (!message && !offer) return '<p class="sr-only" role="status"></p>';
  const see = madeSub && deps.openSubscription ? `<button type="button" class="btn sm" data-bank-open-sub="${esc(madeSub)}">Check it in the Tax Centre</button>` : '';
  const as = offer ? (offer.as === 'business' && offer.cat ? `business · ${offer.cat}` : ANSWER_WORD[offer.as].toLowerCase()) : '';
  return `<div class="bank-message" role="status"><span>${esc(message)}</span>${offer ? `<button type="button" class="btn sm" data-bank-rule>Always file “${esc(offer.match)}” as ${esc(as)}</button>` : ''}${see}</div>`;
}

function renderSources(banks) {
  return `<div class="bank-sources">
    <section class="bank-source" aria-labelledby="bank-plaid-title">
      <h4 id="bank-plaid-title">Connected banks and cards</h4>
      ${renderPlaid(banks)}
    </section>
    <section class="bank-source" aria-labelledby="bank-file-title">
      <h4 id="bank-file-title">Statement file</h4>
      <p class="finder-note">Download your account or card activity as a CSV file from your bank’s website. Works with any bank.</p>
      ${data.lines.length ? '' : `<label class="btn gold bank-file-btn"><input type="file" accept=".csv,text/csv,text/plain" data-bank-file hidden ${busy ? 'disabled' : ''}>Add a statement file</label>`}
    </section>
  </div>`;
}

/** Receipt matches past one-to-one, and money back from a shop, offered to confirm (bank-combine.js). */
function extraMatches(result, rest) {
  const pool = result.unmatched.filter(e => !e.recurringId);
  const lines = rest.map(item => item.line);
  const combos = comboMatches(lines.filter(l => !data.combos[l.id]?.no), pool);
  const usedIds = new Set(combos.flatMap(c => c.expenses.map(e => String(e.id))));
  const usedLines = new Set(combos.map(c => c.line.id));
  const parts = partMatches(lines.filter(l => !usedLines.has(l.id)), pool.filter(e => !usedIds.has(String(e.id))))
    .filter(p => !p.lines.some(l => String(data.parts[l.id]?.no || '') === String(p.expense.id)));
  for (const p of parts) p.lines.forEach(l => usedLines.add(l.id));
  // A cost in the books that money back could take out again.
  const claimable = new Set(result.done.filter(item => item.as === 'business' || item.as === 'receipt').map(item => item.line.id));
  const refunds = refundPairs(data.lines, claimable, data.refunds);
  return { combos, parts, refunds, usedLines };
}

function renderReview(result) {
  const { review, confirm } = result;
  const bills = review.filter(item => item.bill);
  const rest0 = review.filter(item => !item.bill);
  const extra = extraMatches(result, rest0);
  const rest = rest0.filter(item => !extra.usedLines.has(item.line.id));
  const plan = planReview(rest, { history: brain().history, askAbove: askAbove() });
  const matches = confirm.length + extra.combos.length + extra.parts.length;
  if (!review.length && !confirm.length && !extra.refunds.length) return emptyPile('All caught up', 'Every charge in these dates has an answer. New charges show up here.');
  const series = repeatSeries(data.lines);
  const ask = plan.ask;
  return `${plan.ready.length ? readyCard(plan.ready) : ''}
    ${bills.length ? section('Is this your monthly bill?', 'Your subscription already counts this cost, so the charge is kept as its proof, not filed twice.', bills.map(billRow)) : ''}
    ${matches ? section('Is this the receipt?', 'This cost may already be in your books. Say yes and the charge is counted once; say no and it gets its own answer.', [...confirm.map(m => matchRow(m, true)), ...extra.combos.map(comboRow), ...extra.parts.map(partRow)]) : ''}
    ${extra.refunds.length ? section('Money back from a shop', 'A refund of a cost in your books. Say yes and the cost comes out of your expenses.', extra.refunds.map(refundRow)) : ''}
    ${ask.length ? section('Needs an answer', 'Business charges go into your expense ledger under the category shown.', [aiLine(ask), ...groupReview(ask).map(group => (group.items.length > 1 ? groupRow(group, series) : reviewRow(group.items[0], series)))].filter(Boolean)) : ''}
    ${plan.waiting.length ? waitingList(plan.waiting) : ''}`;
}

/** "Business · Printing & Production", "Personal". */
function guessWords(suggest) {
  if (!suggest) return '';
  if (suggest.as === 'business') return `Business${suggest.category ? ` · ${suggest.category}` : ''}`;
  return ANSWER_WORD[suggest.as] || suggest.as;
}

/** The guess on a charge: how sure (a coloured chip), what, and why in a few words. */
function guessNote(suggest, extra = '') {
  if (!suggest) return extra ? `<span class="bank-note">${esc(extra)}</span>` : '';
  const level = suggest.level || (suggest.by === 'rule' ? 'sure' : 'likely');
  const why = suggest.why || (suggest.by === 'rule' ? `Your rule for “${suggest.rule?.match || ''}”` : 'Your Sorting rules');
  return `<span class="bank-note bank-guess"><span class="chip-status ${LEVEL_TONE[level]} sm" title="${esc(level === 'sure' ? 'Strong history: you answered this the same way before' : level === 'likely' ? 'Some history or your own rules' : 'Little history: check it')}">${esc(LEVEL_WORD[level])}</span>
    <span class="bank-guess-as">→ ${esc(guessWords(suggest))}</span><span class="bank-why">${esc(why)}${suggest.alt ? ` · or ${esc(suggest.alt)}` : ''}</span>${extra ? `<span class="bank-why bank-why-extra">${esc(extra)}</span>` : ''}</span>`;
}

/** The category a business answer files under, picked before pressing Business. */
function catPick(id, suggest, group = '') {
  const list = categories();
  if (!list.length) return '';
  const chosen = pendingCat.get(group || id) || (suggest?.as === 'business' ? suggest.category : '') || '';
  const attr = group ? `data-bank-cat-group="${esc(group)}"` : `data-bank-cat="${esc(id)}"`;
  return `<label class="bank-cat"><span>Category</span><select ${attr} aria-label="Category if business">
      <option value="">${chosen ? 'Pick one' : 'Pick a category'}</option>
      ${list.map(cat => `<option value="${esc(cat)}"${cat === chosen ? ' selected' : ''}>${esc(cat)}</option>`).join('')}
    </select></label>`;
}

/**
 * The charges sure enough to file together, like QuickBooks' Ready to post:
 * each with what it would be filed as and why, one tap for all of them, and
 * the amount above which the app always asks instead.
 */
function readyCard(items) {
  const n = items.length;
  const rows = items.map(item => `<li class="bank-ready-row" data-bank-line="${esc(item.line.id)}">
      ${lineText(item.line)}
      ${guessNote(item.suggest)}
      <span class="bank-actions bank-actions-quiet"><button type="button" class="btn sm quiet" data-bank-ready-no="${esc(item.line.id)}">Not this</button></span>
    </li>`).join('');
  return `<section class="bank-section bank-ready-card" aria-labelledby="bank-ready-title">
    <header class="bank-section-head"><h4 id="bank-ready-title"><span class="chip-status emerald sm">Sure</span> Ready to file <span class="bank-count">${n}</span></h4>
      <p>You answered these shops the same way before. Check the list, then file ${n === 1 ? 'it' : 'them all'} at once.</p></header>
    <ul class="bank-rows bank-ready-rows">${rows}</ul>
    <footer class="bank-ready-foot">
      <label class="bank-ask-above"><span>Always ask about charges over</span><span class="bank-ask-input"><span aria-hidden="true">$</span><input type="number" inputmode="decimal" min="0" step="1" value="${esc(String(askAbove()))}" data-bank-ask-above aria-label="Always ask about charges over this amount"></span></label>
      <button type="button" class="btn gold" data-bank-ready-all>File ${n === 1 ? 'it' : `all ${n}`}</button>
    </footer>
  </section>`;
}

/** New charges from shops that usually send a receipt: held a few days for it. */
function waitingList(items) {
  const rows = items.map(item => `<li class="bank-row" data-bank-line="${esc(item.line.id)}">${lineText(item.line)}
      <span class="bank-note"><span class="chip-status gray sm">Waiting</span> This shop usually sends a receipt. ${item.waitDays ? `Asks again in ${item.waitDays} day${item.waitDays === 1 ? '' : 's'} if none comes.` : 'Asks again tomorrow if none comes.'}</span>
      <span class="bank-actions">${deps.findBankReceipt ? `<button type="button" class="btn sm" data-bank-find="${esc(item.line.id)}">Find the receipt</button>` : ''}
        <button type="button" class="btn sm quiet" data-bank-wait-file="${esc(item.line.id)}">File it now${item.suggest?.category ? ` as ${esc(item.suggest.category)}` : ''}</button></span></li>`);
  return renderList('Waiting for a receipt', `These shops usually send a receipt, so a new charge waits up to ${RECEIPT_WAIT_DAYS} days for it instead of being filed twice.`, rows, '', false);
}

/** "Asking AI about 6 charges…", what it found, or how to switch it on. */
function aiLine(ask) {
  const blank = ask.filter(item => !item.suggest && !item.cash && !item.recipient).length;
  let text = '', button = '';
  if (aiBusy) text = '<span class="spinner" aria-hidden="true"></span> Asking AI to guess the charges with no answer yet…';
  else if (aiNote) text = esc(aiNote);
  else if (blank && deps.hasAppAi?.()) { text = `${blank} charge${blank === 1 ? ' has' : 's have'} no guess yet.`; button = '<button type="button" class="btn sm" data-bank-ask-ai>Ask AI to guess</button>'; }
  else if (blank && deps.readAi) text = 'Add a free Google AI key in Settings › AI and receipts, and the app will guess these too.';
  return text ? `<li class="bank-ai-line" role="status"><span>${text}</span>${button}</li>` : '';
}

/** One charge that paid two or three receipts from the same shop. */
function comboRow({ line, expenses }) {
  const list = expenses.map(e => `${e.vendor || e.desc || 'Receipt'} · ${money(Number(e.amount), e.currency)} · ${shortDay(e.date)}`);
  return `<li class="bank-row" data-bank-line="${esc(line.id)}">${lineText(line)}
    <div class="bank-match"><span class="bank-match-receipt">${expenses.length} receipts add up to this charge</span>
      <ul class="bank-match-list">${list.map(t => `<li>${esc(t)}</li>`).join('')}</ul></div>
    <span class="bank-actions"><button type="button" class="btn sm gold" data-bank-combo="${esc(line.id)}" data-ids="${esc(expenses.map(e => String(e.id)).join(','))}">That’s it</button>
      <button type="button" class="btn sm quiet" data-bank-combo-no="${esc(line.id)}">Not these</button></span></li>`;
}

/** One receipt paid in two or three charges (a deposit and the balance). */
function partRow({ expense, lines }) {
  const receipt = `${expense.vendor || expense.desc || 'Receipt'} · ${money(Number(expense.amount), expense.currency)} · ${shortDay(expense.date)}`;
  return `<li class="bank-row">
    <span class="bank-line"><strong class="bank-shop">${esc(receipt)}</strong><span class="bank-meta">One receipt, paid in ${lines.length} charges</span></span>
    <span class="bank-amount">${esc(money(Number(expense.amount), expense.currency))}</span>
    <div class="bank-match"><ul class="bank-match-list">${lines.map(l => `<li>${esc(`${l.description || 'Charge'} · ${money(l.amount, l.currency)} · ${shortDay(l.date)}`)}</li>`).join('')}</ul></div>
    <span class="bank-actions"><button type="button" class="btn sm gold" data-bank-part="${esc(String(expense.id))}" data-lines="${esc(lines.map(l => l.id).join(','))}">That’s it</button>
      <button type="button" class="btn sm quiet" data-bank-part-no="${esc(String(expense.id))}" data-lines="${esc(lines.map(l => l.id).join(','))}">Not these</button></span></li>`;
}

/** Money back from a shop, beside the charge it gives back. */
function refundRow({ refund, charge }) {
  return `<li class="bank-row">
    <span class="bank-line"><strong class="bank-shop">${esc(refund.description || 'Money back')}</strong><span class="bank-meta">${esc(shortDay(refund.date))} · ${esc(where(refund))}</span></span>
    <span class="bank-amount bank-amount-in">+${esc(money(-refund.amount, refund.currency))}</span>
    <div class="bank-match"><span class="bank-match-receipt">Gives back the ${esc(shortDay(charge.date))} charge · ${esc(money(charge.amount, charge.currency))}</span></div>
    <span class="bank-actions"><button type="button" class="btn sm gold" data-bank-refund="${esc(charge.id)}" data-refund="${esc(refund.id)}">Yes, take the cost out</button>
      <button type="button" class="btn sm quiet" data-bank-refund-no="${esc(charge.id)}" data-refund="${esc(refund.id)}">Not a refund</button></span></li>`;
}

function renderDone({ done, unmatched }) {
  return `${done.length ? section('Done', 'Matched to a receipt or a monthly bill, or filed as a business cost.', done.map(doneRow)) : emptyPile('Nothing done yet', 'Charges you answer as business, and charges that match a receipt, land here.')}
    ${unmatched.length ? renderList('Receipts with no charge', 'Paid in cash, with another card, or the statement is not here yet.', unmatched.slice(0, 50).map(unmatchedRow), '', false, unmatched.length) : ''}`;
}

function renderAside({ aside }) {
  if (!aside.length) return emptyPile('Nothing set aside', 'Transfers between your accounts, personal charges and business cash land here.');
  const cash = aside.filter(item => item.as === 'cash');
  return `${cash.length ? `<div class="bank-ready bank-cashbox" role="note"><p><span class="bank-cashbox-label">Cash box</span><strong>${esc(totalOf(cash.map(item => item.line)))}</strong> taken out for the business in these dates. Keep the receipts for what you buy with it.</p></div>` : ''}
    ${section('Set aside', 'These never need a receipt.', aside.map(asideRow))}`;
}

function section(title, hint, rows) {
  return `<section class="bank-section">
    <header class="bank-section-head"><h4>${esc(title)} <span class="bank-count">${rows.length}</span></h4>${hint ? `<p>${esc(hint)}</p>` : ''}</header>
    <ul class="bank-rows">${rows.join('')}</ul>
  </section>`;
}

function emptyPile(title, text) {
  return `<div class="bank-empty bank-empty-pile"><p class="bank-hello-title">${esc(title)}</p><p class="finder-note">${esc(text)}</p></div>`;
}

function renderPlaid(banks) {
  if (!deps.service?.()) return '<p class="finder-note">Connect your Google Sheet script first (Tax Centre › Gmail Finder shows how).</p>';
  if (plaid === null) return '<p class="finder-note">Checking your Sheet script…</p>';
  if (!plaid.configured) {
    return `<p class="finder-note">Links your bank through Plaid so new charges come in by themselves. Plaid’s Trial plan is free for up to 10 bank connections.</p>
      <details class="bank-setup"><summary>How to set it up</summary><ol>
        <li>Sign up at plaid.com and choose the free Trial plan.</li>
        <li>In Plaid’s dashboard, request Production access for Transactions, then copy your client ID and Production secret.</li>
        <li>In your Google Sheet script, open Project settings › Script properties and add PLAID_CLIENT_ID and PLAID_SECRET with those values.</li>
        <li>Come back here and press Connect a bank or card.</li></ol>
        <p class="finder-note">The keys stay in your script, never in the app. Your Sheet script must be the newest version.</p></details>`;
  }
  const needs = new Map(banksNeedingYou(banks).map(need => [need.itemId, need]));
  return `${banks.length ? `<ul class="bank-banks">${banks.map(item => bankRow(item, needs.get(item.itemId))).join('')}</ul>` : '<p class="finder-note">No bank or card connected yet.</p>'}
    <div class="bank-plaid-actions">
      <button type="button" class="btn ${banks.length ? '' : 'gold'}" data-bank-connect ${busy || banks.length >= 10 ? 'disabled' : ''}>Connect a bank or card</button>
      ${banks.length && !data.lines.length ? `<button type="button" class="btn gold" data-bank-sync ${busy ? 'disabled' : ''}>${busy === 'sync' ? 'Getting charges…' : 'Get new charges'}</button>` : ''}
    </div>
    ${plaid.env === 'sandbox' ? '<p class="finder-note">Test mode: these are Plaid’s sample banks, not real ones.</p>' : ''}`;
}

/**
 * One connected bank: its name, when it was connected or what it needs, and
 * the one button that fixes it (logging in again through Plaid) ahead of
 * Disconnect, so the fix is the obvious choice and not the drastic one.
 */
function bankRow(item, need) {
  const name = esc(item.institution || 'Your bank');
  const accountsText = Array.isArray(item.accounts) && item.accounts.length
    ? item.accounts.map(accountLabel).filter(Boolean).join(' · ')
    : '';
  const note = need
    ? `<span class="bank-bank-need bank-bank-need--${need.kind}" role="status">${esc(bankNeedText(need))}</span>`
    : item.added ? `<span class="finder-note">Connected ${esc(shortDay(item.added))}</span>` : '';
  const fix = need && need.kind !== 'problem' ? (need.kind === 'expiring' ? 'Renew' : 'Log in again') : need ? 'Reconnect' : '';
  return `<li class="${need ? 'bank-bank-wants' : ''}"><span class="bank-bank-text"><strong>${name}</strong>${accountsText ? `<span class="bank-bank-accounts">${esc(accountsText)}</span>` : ''}${note}</span>
      <span class="bank-bank-actions">
        ${fix ? `<button type="button" class="btn sm gold" data-bank-reconnect="${esc(item.itemId)}" ${busy ? 'disabled' : ''}>${busy === `reconnect:${item.itemId}` ? 'Opening…' : fix}</button>` : ''}
        <button type="button" class="btn sm" data-bank-accounts="${esc(item.itemId)}" ${busy ? 'disabled' : ''}>${busy === `accounts:${item.itemId}` ? 'Opening…' : 'Add or change accounts'}</button>
        <button type="button" class="btn sm quiet" data-bank-disconnect="${esc(item.itemId)}" ${busy ? 'disabled' : ''}>Disconnect</button>
      </span></li>`;
}

function renderList(title, hint, rows, empty, open, count = rows.length) {
  return `<details class="finder-failures bank-list" ${open ? 'open' : ''}>
    <summary><span class="finder-failures-sum">${esc(title)} <span class="bank-count">${count}</span></span>${hint ? `<span class="finder-failures-hint">${esc(hint)}</span>` : ''}</summary>
    ${rows.length ? `<ul class="bank-rows">${rows.join('')}</ul>` : `<p class="finder-note bank-list-note">${esc(empty)}</p>`}
  </details>`;
}

function where(line) {
  return line.account || (line.source.startsWith('bank:') ? line.source.slice(5) : 'Statement file');
}

function lineText(line, meta = '') {
  const raw = line.description || 'Charge';
  const pretty = prettyShop(raw) || raw;
  const bankText = sameShopText(raw, pretty) ? '' : ` · ${esc(raw)}`;
  return `<span class="bank-line"><strong class="bank-shop" title="${esc(raw)}">${esc(pretty)}</strong><span class="bank-meta">${meta || `${esc(shortDay(line.date))} · ${esc(where(line))}${bankText}`}</span></span>
    <span class="bank-amount">${esc(money(line.amount, line.currency))}</span>`;
}

/** The answers offered: cash taken out is business float or personal; anything else can also be split. */
const choicesFor = cash => (cash ? ['cash', 'personal'] : ['business', 'personal', 'transfer']);

function answerButtons(line, pick = '', cash = false, extra = '') {
  const choices = choicesFor(cash);
  const name = esc(line.description || 'this charge');
  const split = cash ? '' : `<button type="button" class="bank-seg-btn bank-seg-split" data-bank-split="${esc(line.id)}" aria-expanded="${splitOpen === line.id}">Split…</button>`;
  // A guess is one tap: the guessed answer is the main button, the others stay beside it.
  if (pick && choices.includes(pick)) {
    const others = choices.filter(as => as !== pick);
    return `<span class="bank-actions bank-actions-pick">
      <button type="button" class="btn gold bank-file-guess" data-bank-answer="${pick}" data-line="${esc(line.id)}">File as ${ANSWER_WORD[pick].toLowerCase()}</button>
      <span class="bank-answers bank-seg" role="group" aria-label="Or answer ${name} differently">
        ${others.map(as => `<button type="button" class="bank-seg-btn" data-bank-answer="${as}" data-line="${esc(line.id)}">${ANSWER_WORD[as]}</button>`).join('')}${split}
      </span>${extra}
    </span>`;
  }
  return `<span class="bank-actions">
    <span class="bank-answers bank-seg" role="group" aria-label="What is ${name}?">
      ${choices.map(as => `<button type="button" class="bank-seg-btn" data-bank-answer="${as}" data-line="${esc(line.id)}">${ANSWER_WORD[as]}</button>`).join('')}${split}
    </span>${extra}
  </span>`;
}

/** After Business on a charge with no guess: the few categories most used, one tap to file under one. */
function categoryStrip(id, suggest) {
  if (catFor !== id) return '';
  const list = categories();
  const first = suggest?.category && list.includes(suggest.category) ? [suggest.category] : [];
  const top = [...first, ...usualCategories().filter(c => !first.includes(c))].slice(0, 5);
  const rest = list.filter(c => !top.includes(c));
  return `<span class="bank-catstrip" role="group" aria-label="File under which category?">
    <span class="bank-catstrip-label">File under</span>
    <span class="bank-catstrip-chips">${top.map(c => `<button type="button" class="bank-chip" data-bank-file-cat="${esc(id)}" data-cat="${esc(c)}">${esc(c)}</button>`).join('')}
      ${rest.length ? `<select class="bank-chip-select" data-bank-file-cat-select="${esc(id)}" aria-label="Another category"><option value="">Another…</option>${rest.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}</select>` : ''}
      <button type="button" class="bank-chip bank-chip-quiet" data-bank-file-cat="${esc(id)}" data-cat="">No category</button></span>
  </span>`;
}

/** The categories used most on filed charges and in the ledger, for the strip. */
function usualCategories() {
  const count = new Map();
  for (const e of ledgerCosts()) if (e?.cat) count.set(e.cat, (count.get(e.cat) || 0) + 1);
  const known = new Set(categories());
  return [...count.entries()].filter(([c]) => known.has(c) && c !== 'Other').sort((a, b) => b[1] - a[1]).map(([c]) => c);
}

function splitForm(line) {
  if (splitOpen !== line.id) return '';
  return `<span class="bank-split">
    <label class="bank-rule-field"><span>Business part of ${esc(money(line.amount, line.currency))}</span>
      <input type="number" inputmode="decimal" step="0.01" min="0.01" max="${esc((line.amount - 0.01).toFixed(2))}" data-bank-split-amount="${esc(line.id)}" placeholder="e.g. ${esc((line.amount / 2).toFixed(2))}"></label>
    <button type="button" class="btn sm gold" data-bank-split-save="${esc(line.id)}">File the business part</button>
    <button type="button" class="btn sm quiet" data-bank-split-cancel>Cancel</button>
  </span>`;
}

/** "Comes every month: 4 charges since Aug 9, 2026" and the button that makes it a subscription. */
function repeatNote(item, series) {
  const found = item && !item.cash && !item.recipient && deps.addSubscriptionFromBank ? series?.get(item.line.id) : null;
  if (!found) return '';
  const word = cadenceWord(found.cadence).toLowerCase();
  return `<span class="bank-repeat"><span class="bank-repeat-text"><span class="chip-status gold sm">↻ ${esc(cadenceWord(found.cadence))}</span> Looks like a ${esc(word === 'monthly' ? 'monthly' : 'regular')} bill: ${found.count} charge${found.count === 1 ? '' : 's'} since ${esc(shortDay(found.first))}.</span>
    <button type="button" class="btn sm" data-bank-make-sub="${esc(item.line.id)}">Make it a ${esc(word === 'monthly' ? 'monthly' : 'recurring')} bill</button></span>`;
}

function groupRow(group, series) {
  const { items, label, key } = group;
  const first = items[0];
  const cash = items.every(item => item.cash);
  const picks = new Set(items.map(item => item.suggest?.as || ''));
  const pick = picks.size === 1 ? [...picks][0] : '';
  const meta = `${esc(shortDay(items[items.length - 1].line.date))} – ${esc(shortDay(first.line.date))} · one answer files all ${items.length}`;
  return `<li class="bank-row bank-group">
    <span class="bank-line"><strong class="bank-shop">${esc(label || 'Charges')} <span class="chip-status gray sm">${items.length} charges</span></strong><span class="bank-meta">${meta}</span></span>
    <span class="bank-amount">${esc(totalOf(items.map(item => item.line)))}</span>
    ${first.recipient ? `<span class="bank-note">E-transfers to ${esc(recipientLabel(first.recipient))}. Your answer is remembered for the next ones.</span>` : guessNote(first.suggest)}
    ${repeatNote(items.find(item => series?.has(item.line.id)), series)}
    ${cash || (first.suggest && first.suggest.as !== 'business') ? '' : catPick(first.line.id, first.suggest, key)}
    <span class="bank-actions">
      <span class="bank-answers bank-seg" role="group" aria-label="What are the ${items.length} charges from ${esc(label || 'this shop')}?">
        ${choicesFor(cash).map(as => `<button type="button" class="bank-seg-btn${pick === as ? ' is-suggested' : ''}" data-bank-group-answer="${as}" data-group="${esc(key)}">${ANSWER_WORD[as]}</button>`).join('')}
      </span>
    </span>

    <details class="bank-group-list"><summary>Answer one by one</summary><ul class="bank-rows">${items.map(item => reviewRow(item)).join('')}</ul></details>
  </li>`;
}

function reviewRow(item, series = null) {
  const { line, suggest, recipient, cash } = item;
  let note = '';
  if (cash) note = 'Cash withdrawal. Business cash goes in your cash box, not your expenses.';
  else if (recipient) note = `E-transfer to ${recipientLabel(recipient)}. Your answer is remembered for the next ones.`;
  else if (item.noReceipt) note = 'This shop usually sends a receipt, and none came.';
  else if (item.held === 'amount') note = `Over ${money(askAbove(), line.currency)}, so the app asks first.`;
  const find = item.noReceipt && deps.findBankReceipt ? `<button type="button" class="btn sm quiet" data-bank-find="${esc(line.id)}">Find the receipt</button>` : '';
  const differently = !cash && suggest?.as === 'business' && categories().length && catFor !== line.id
    ? `<button type="button" class="btn sm quiet bank-diff-cat" data-bank-diff-cat="${esc(line.id)}">Different category</button>` : '';
  return `<li class="bank-row bank-row-review" data-bank-line="${esc(line.id)}">${lineText(line)}
    ${guessNote(suggest, note)}
    ${repeatNote(item, series)}${answerButtons(line, suggest?.as || '', cash, find + differently)}${categoryStrip(line.id, suggest)}${splitForm(line)}</li>`;
}

/** A charge that looks like one of the subscription's charges: keep it as that charge's proof? */
function billRow({ line, bill }) {
  const name = bill.sub?.desc || 'your subscription';
  const cur = bill.sub?.currency || line.currency;
  const due = periodName(bill.period);
  let why;
  if (!bill.posted) why = `Due ${shortDay(bill.charge.date)}. This counts it now, at the bank’s amount, and it is not added again later.`;
  else if (bill.close) why = `Already in your books for ${due}. The bank’s amount replaces the subscription’s guess.`;
  else why = `Your subscription counts ${money(bill.amount, cur)} for ${due}. The charge is kept as its proof and that amount stays.`;
  return `<li class="bank-row bank-bill" data-bank-line="${esc(line.id)}">${lineText(line)}
    <div class="bank-match"><span class="bank-match-receipt"><span class="chip-status gold sm">↻ ${esc(name)}</span> ${esc(due)} · ${esc(money(bill.amount, cur))}</span><span class="bank-meta">${esc(why)}</span>${bill.line ? ledgerTrail(bill.line, 'See this charge in your ledger') : ''}</div>
    <span class="bank-actions"><button type="button" class="btn sm gold" data-bank-bill="${esc(line.id)}" data-sub="${esc(bill.sub.id)}">Yes, it’s this bill</button>
      <button type="button" class="btn sm quiet" data-bank-reject="${esc(line.id)}">Not this one</button></span></li>`;
}

function ledgerText({ expense, filed, category }) {
  if (expense) return `in your expense ledger under ${expense.cat || category || 'Other'}`;
  if (filed) return 'taken out of your expense ledger by hand';
  return 'goes into your expense ledger once the Tax Centre has loaded';
}

/** A short status chip and the reason under it, for Done and Set aside. */
function statusOf(item) {
  const { as, by, rule, recipient } = item;
  const reason = by === 'recipient' ? `You said e-transfers to ${recipientLabel(recipient)} are ${(ANSWER_WORD[as] || '').toLowerCase()}`
    : by === 'rule' ? `Your rule for “${rule.match}”`
      : by === 'pair' ? 'The money arrived in another of your accounts'
        : by === 'bank' ? 'Your bank calls it a transfer or card payment'
          : as === 'none' ? 'Your earlier choice' : 'Your answer';
  if (as === 'business' && item.expense && !item.split && appCostSource(item.expense) && item.expense.bankLine !== item.line.id) {
    // Paid a label the app recorded itself: the label is the cost, this charge its proof.
    const fee = item.line.amount - Number(item.expense.amount);
    const extra = fee > 0.05 ? ` The ${money(fee, item.line.currency)} difference is the card's foreign-transaction fee.` : '';
    return { tone: 'emerald', label: `✓ Paid a ${APP_NAMES[appCostSource(item.expense)]}`, text: `Counted once, as the label already in your ledger.${extra}` };
  }
  if (as === 'business') {
    const tone = item.expense ? 'emerald' : item.filed ? 'gray' : 'amber';
    const label = item.expense ? `✓ In ledger · ${item.expense.cat || item.category || 'Other'}` : item.filed ? 'Taken out of the ledger' : '● Filing…';
    // The chip says where it is; the sentence says why, or what is still to come.
    const text = item.split ? `${money(item.amount, item.line.currency)} of ${money(item.line.amount, item.line.currency)} is business, the rest personal.`
      : item.expense ? `${reason}.` : `Business, ${ledgerText(item)}.`;
    return { tone, label: item.split && item.expense ? `✓ ${money(item.amount, item.line.currency)} in ledger` : label, text };
  }
  if (as === 'copy') {
    const other = data.lines.find(l => l && l.id === item.of);
    const where = other ? (other.account || bankSourceName(other.source)) : 'another list';
    return { tone: 'gray', label: 'Same charge twice', text: `This charge is also here from ${where}${other ? ` (${shortDay(other.date)})` : ''}, so it is counted once, there.` };
  }
  if (as === 'cash') return { tone: 'gold', label: 'Business cash', text: 'Counted in your cash box.' };
  if (as === 'refunded') return { tone: 'gray', label: 'Refunded', text: `The shop gave it back on ${shortDay(item.refund?.date || '')}, so it is not a cost.` };
  if (as === 'subscription') {
    const name = item.sub?.desc || 'a subscription';
    const due = periodName(item.period);
    if (!item.sub) return { tone: 'gray', label: 'Subscription removed', text: 'The subscription this charge paid for is gone. Move it back to answer it again.' };
    if (item.expense) return { tone: 'emerald', label: `✓ Paid ${name}`, text: `Kept as proof of ${due ? `the ${due} charge` : 'its charge'}, so the cost is counted once.${by === 'match' ? ' Linked by itself: this shop is linked to that subscription.' : ''}` };
    if (cannotKeep.has(item.line.id)) return { tone: 'amber', label: `${name} has no charge here`, text: 'Its dates or amount do not cover this charge. Move it back and answer Business if it is a separate cost.' };
    return { tone: 'amber', label: '● Linking…', text: `Goes with your ${name} subscription once the Tax Centre has loaded.` };
  }
  return { tone: 'gray', label: ANSWER_WORD[as] || 'Set aside', text: `${reason}.` };
}

function backButton(line) {
  return `<button type="button" class="btn sm quiet" data-bank-back="${esc(line.id)}">Move back</button>`;
}

/** "Open in your ledger" under a charge that became an expense, or matched a receipt. */
function ledgerTrail(expense, text) {
  if (expense?.bookCost) {
    const label = expense.bookTitle ? `Open it in ${expense.bookTitle} › Expenses` : 'Open it in the book’s Expenses';
    return trailHtml([{ text: label, ref: { to: 'bookExpense', book: String(expense.bookId), id: String(expense.rawId) } }], 'bank-trail');
  }
  return expense?.id != null ? trailHtml([{ text, ref: { to: 'ledger', src: 'businessExpense', id: String(expense.id) } }], 'bank-trail') : '';
}

function statusRow(item, extra = '') {
  const status = statusOf(item);
  const trail = item.as === 'business' ? ledgerTrail(item.expense, item.expense && appCostSource(item.expense) && item.expense.bankLine !== item.line.id ? 'Open the label in your ledger' : 'Open the expense in your ledger')
    : item.as === 'subscription' ? ledgerTrail(item.expense, 'Open the charge in your ledger') : '';
  return `<li class="bank-row" data-bank-line="${esc(item.line.id)}">${lineText(item.line)}
    <div class="bank-note"><span class="chip-status ${status.tone} sm">${esc(status.label)}</span> ${esc(status.text)}${trail}</div>
    <span class="bank-actions bank-actions-quiet">${extra}${backButton(item.line)}</span></li>`;
}

function doneRow(item) {
  if (item.as === 'receipt') return matchRow(item, false);
  // Only rows this screen made: a receipt found for one takes its place.
  const find = deps.findBankReceipt && item.as === 'business' && !item.split && item.expense?.bankLine === item.line.id
    ? `<button type="button" class="btn sm" data-bank-find="${esc(item.line.id)}">Find the receipt</button>` : '';
  return statusRow(item, find);
}

function asideRow(item) { return statusRow(item); }

function matchRow({ line, expense, expenses, why, subscription, combo, part }, ask) {
  const short = subscription ? 'Your subscription in the ledger, at a slightly different amount. If it is, the charge is not filed twice.' : why;
  const receipt = combo ? expenses.map(e => `${e.vendor || e.desc || 'Receipt'} ${money(Number(e.amount), e.currency)}`).join(' + ')
    : `${expense.vendor || expense.desc || 'Receipt'} · ${money(Number(expense.amount), expense.currency)} · ${shortDay(expense.date)}`;
  if (combo || part) {
    return `<li class="bank-row" data-bank-line="${esc(line.id)}">${lineText(line)}
      <div class="bank-match"><span class="bank-match-receipt"><span class="chip-status emerald sm">✓ ${combo ? 'Receipts' : 'Part of a receipt'}</span> ${esc(receipt)}</span><span class="bank-meta">${esc(short)}</span>${ledgerTrail(expense, 'Open the receipt in your ledger')}</div>
      <span class="bank-actions bank-actions-quiet"><button type="button" class="btn sm quiet" data-bank-undo-${combo ? 'combo' : 'part'}="${esc(line.id)}">Undo</button></span></li>`;
  }
  const undo = data.links[line.id] && data.links[line.id] !== 'nomatch';
  return `<li class="bank-row" data-bank-line="${esc(line.id)}">${lineText(line)}
    <div class="bank-match"><span class="bank-match-receipt">${ask ? '' : '<span class="chip-status emerald sm">✓ Receipt</span> '}${esc(receipt)}</span><span class="bank-meta">${esc(short)}</span>${ledgerTrail(expense, ask ? 'See this receipt in your ledger' : 'Open the receipt in your ledger')}</div>
    ${ask ? `<span class="bank-actions"><button type="button" class="btn sm gold" data-bank-confirm="${esc(line.id)}" data-expense="${esc(expense.id)}">That’s it</button>
      <button type="button" class="btn sm quiet" data-bank-reject="${esc(line.id)}">Not this one</button></span>`
    : (undo ? `<span class="bank-actions bank-actions-quiet"><button type="button" class="btn sm quiet" data-bank-undo="${esc(line.id)}">Undo</button></span>` : '')}</li>`;
}

function unmatchedRow(expense) {
  return `<li class="bank-row"><span class="bank-line"><strong class="bank-shop">${esc(expense.vendor || expense.desc || 'Receipt')}</strong><span class="bank-meta">${esc(shortDay(expense.date))}</span></span>
    <span class="bank-amount">${esc(money(Number(expense.amount), expense.currency))}</span></li>`;
}

function renderRules() {
  const rules = cleanBankRules(data.rules);
  return `<details class="finder-failures bank-list bank-rules" ${rulesOpen ? 'open' : ''}>
    <summary><span class="finder-failures-sum">Your bank rules <span class="bank-count">${rules.length}</span></span><span class="finder-failures-hint">Words in a charge and how to file it. Your own answer always wins.</span></summary>
    ${rules.length ? `<ul class="bank-rows">${rules.map(rule => `<li class="bank-row">
      <span class="bank-line"><strong class="bank-shop">${esc(rule.match)} → ${esc(ANSWER_WORD[rule.as])}${rule.cat ? ` · ${esc(rule.cat)}` : ''}</strong><span class="bank-meta">${rule.auto ? 'Files these charges by itself' : 'Only suggests, you confirm'}</span></span>
      <span class="bank-actions bank-actions-quiet"><button type="button" class="btn sm quiet" data-bank-rule-auto="${esc(rule.id)}">${rule.auto ? 'Only suggest' : 'File by itself'}</button>
      <button type="button" class="btn sm quiet" data-bank-rule-remove="${esc(rule.id)}">Remove</button></span></li>`).join('')}</ul>` : '<p class="finder-note bank-list-note">No rules yet. After you answer a charge, the app offers to remember the shop.</p>'}
    <div class="bank-rule-add">
      <label class="bank-rule-field"><span>Words in the charge</span><input type="text" data-bank-rule-match maxlength="80" placeholder="e.g. Presto" autocomplete="off"></label>
      <label class="bank-rule-field"><span>File as</span><select data-bank-rule-as>${['personal', 'business', 'transfer'].map(as => `<option value="${as}">${ANSWER_WORD[as]}</option>`).join('')}</select></label>
      <button type="button" class="btn sm" data-bank-rule-add>Add rule</button>
    </div>
  </details>`;
}

async function run(kind, task) {
  if (busy) return;
  busy = kind; message = ''; render();
  try { message = (await task()) || ''; } catch (error) { message = error?.message || 'Something went wrong. Try again.'; } finally { busy = ''; render(); }
}

async function onChange(event) {
  const t = event.target;
  if (t.matches?.('[data-bank-file-cat-select]')) {
    const id = t.dataset.bankFileCatSelect;
    if (t.value) { pendingCat.set(id, t.value); catFor = ''; answer(id, 'business'); await commit(); }
    return;
  }
  if (t.matches?.('[data-bank-cat]')) { if (t.value) pendingCat.set(t.dataset.bankCat, t.value); else pendingCat.delete(t.dataset.bankCat); return; }
  if (t.matches?.('[data-bank-cat-group]')) { if (t.value) pendingCat.set(t.dataset.bankCatGroup, t.value); else pendingCat.delete(t.dataset.bankCatGroup); return; }
  if (t.matches?.('[data-bank-ask-above]')) {
    const n = Math.round(Number(t.value));
    if (Number.isFinite(n) && n >= 0) { data.prefs.main = { askAbove: n, at: Date.now() }; message = `Charges over ${money(n)} are always asked about.`; await save(); render(); }
    return;
  }
  if (t.matches?.('[data-bank-month-account], [data-bank-month-month], [data-bank-month-kind]')) {
    const accountChanged = t.matches('[data-bank-month-account]');
    readMonthInputs();
    if (accountChanged) { const ms = monthsHeld(data.lines, month.account); if (!ms.includes(month.month)) month.month = ms[0] || month.month; }
    // A month checked before brings its balances back.
    const saved = data.recon[`${month.account}|${month.month}`];
    if (!t.matches('[data-bank-month-kind]')) { month.start = saved?.start ?? ''; month.end = saved?.end ?? ''; if (saved) month.card = !!saved.card; }
    month.result = null;
    render();
    return;
  }
  const input = event.target.closest('[data-bank-file]');
  if (!input?.files?.length) return;
  const file = input.files[0];
  await run('file', async () => {
    if (file.size > 8 * 1024 * 1024) return 'That file is too large for a statement. Download a shorter period from your bank.';
    const { lines, problem } = parseStatement(await file.text(), { fileName: file.name, currency: 'CAD' });
    if (problem) return problem;
    const before = data.lines.length;
    data.lines = mergeLines(data.lines, lines);
    await save();
    const added = data.lines.length - before;
    period = 'all';
    if (!added) return `Every line in ${file.name} was already here.`;
    deps.onBankUpdated?.();
    // Charges your connected bank already sent: set aside as copies, counted once.
    const fresh = new Set(lines.map(l => l.id));
    const copies = [...bankCopies(data.lines, { answers: data.answers, links: data.links }).keys()].filter(id => fresh.has(id)).length;
    const note = copies ? ` ${copies} of them ${copies === 1 ? 'was' : 'were'} already here from your connected bank, so ${copies === 1 ? 'it is' : 'they are'} set aside as copies and counted once.` : '';
    return `Added ${added} charge${added === 1 ? '' : 's'} from ${file.name}.${note}`;
  });
}

/** Show the change straight away, then save it. */
async function commit() {
  render();
  await save();
  const done = await syncLedger().catch(error => { console.warn('[bank-check] ledger filing', error); return null; });
  if (done && (done.filed || done.removed || done.swapped || done.kept || done.healed || done.labels)) {
    const parts = [];
    if (done.filed) parts.push(`${done.filed} charge${done.filed === 1 ? '' : 's'} filed in your expense ledger`);
    // Said already when you just answered it; counted when the charges linked by themselves.
    if (done.kept && !/kept as/.test(message)) parts.push(`${done.kept} kept as proof of ${done.kept === 1 ? 'a subscription charge' : 'subscription charges'}`);
    if (done.removed && !/refunded/.test(message)) parts.push(`${done.removed} taken back out of it`);
    if (done.swapped) parts.push(`${done.swapped} bank row${done.swapped === 1 ? '' : 's'} replaced by the receipt you filed`);
    if (done.labels) parts.push(labelsText(done.labels).replace(/\.$/, ''));
    if (done.healed) parts.push(`${done.healed} extra ${done.healed === 1 ? 'copy' : 'copies'} of a bank charge taken out, so each cost is counted once`);
    message = [message, `${parts.join(', ')}.`].filter(Boolean).join(' ');
    render();
  }
}

let filing = false;

/**
 * Keep the expense ledger in step with the answers: every charge filed as
 * Business (by you, a rule or a remembered recipient) gets a ledger row, and a
 * row this screen made comes out again when its charge stops being Business
 * (Move back, a removed rule). A row the publisher deleted from the ledger by
 * hand is never filed again. Waits until the Tax Centre has loaded, so a
 * device copy can't add rows twice.
 */
async function syncLedger() {
  if (filing || !deps?.fileBankExpense || !deps.saveLedger || (deps.ledgerReady && !deps.ledgerReady())) return null;
  filing = true;
  try {
    let result = sortCharges(sortInput());
    let filed = 0, removed = 0, swapped = 0, kept = 0, healed = 0;
    // About to add rows: read the latest books and bank answers first, so a
    // charge another device filed since this one loaded is found, not filed again.
    if ((chargesToFile(result).length || result.done.some(item => item.as === 'subscription' && !item.expense)) && deps.refreshLedger) {
      try {
        const fresh = await deps.refreshLedger();
        if (fresh === false && deps.ledgerReady && !deps.ledgerReady()) return null;
        loadedFor = '';
        await load();
        result = sortCharges(sortInput());
      } catch (error) { console.warn('[bank-check] could not read the latest books', error); }
    }
    // One bank charge, one ledger row: take out rows filed twice for a charge.
    for (const { lineId, keep, drop } of bankRowDoubles(ledgerCosts(), data.links)) {
      for (const row of drop) if (deps.removeBankExpense?.(lineId, row.id)) healed++;
      const link = data.links[lineId];
      if (keep.bankLine === lineId && String(link) !== String(keep.id)) setLink(lineId, String(keep.id));
    }
    if (healed) result = sortCharges(sortInput());
    // A receipt filed since (the Gmail finder, a scan, the form) takes the place
    // of the row this screen made, so the cost is counted once.
    let labels = 0;
    for (const swap of receiptsForFiled({ sorted: result, expenses: ledgerCosts(), links: data.links })) {
      if (!swap.bankExpense) { setLink(swap.line.id, String(swap.receipt.id)); labels++; continue; }
      if (deps.removeBankExpense?.(swap.line.id, swap.bankExpense.id)) {
        setLink(swap.line.id, String(swap.receipt.id));
        if (swap.app) labels++; else swapped++;
      }
    }
    if (swapped || labels) result = sortCharges(sortInput());
    // Only a charge still held (or one the bank itself took back) can be
    // unfiled: an old charge that aged off the end of the list keeps its row.
    const held = new Set(data.lines.map(l => l && l.id));
    const judged = id => held.has(id) || id in data.gone;
    const business = new Set(result.done.filter(item => item.as === 'business').map(item => item.line.id));
    const bills = result.done.filter(item => item.as === 'subscription');
    const billIds = new Set(bills.map(item => item.line.id));
    // A charge that stopped being a monthly bill (Move back, Not this one) is
    // let go by the subscription's charge, which stays: the subscription counts it.
    for (const [id, link] of Object.entries(data.links)) {
      if (!judged(id) || billIds.has(id) || !link || link === 'none' || link === 'nomatch') continue;
      const row = deps.expenses().find(e => e && String(e.id) === String(link) && e.bankLine === id && e.recurringId);
      if (row && deps.releaseBankFromSubscription?.(id, row.id)) { setLink(id, undefined); removed++; }
    }
    // A monthly bill goes with its subscription's charge for that period. A row
    // this screen filed for it before, as Business, gives way so it is counted once.
    if (deps.keepBankWithSubscription) {
      for (const item of bills) {
        if (item.expense || !item.sub) continue;
        const line = item.line;
        const link = data.links[line.id];
        const filedRow = link && link !== 'none' && link !== 'nomatch' ? deps.expenses().find(e => e && String(e.id) === String(link) && e.bankLine === line.id && !e.recurringId) : null;
        const entry = await deps.keepBankWithSubscription({ line, subId: item.subId });
        if (!entry) { cannotKeep.add(line.id); continue; }
        cannotKeep.delete(line.id);
        if (filedRow && deps.removeBankExpense?.(line.id, filedRow.id)) removed++;
        setLink(line.id, String(entry.id));
        kept++;
      }
    }
    for (const item of chargesToFile(result)) {
      const line = item.line;
      const desc = line.description || 'Bank charge';
      const entry = await deps.fileBankExpense({
        bankLine: line.id, desc: item.split ? `${desc} (business part)` : desc, cat: item.category || 'Other',
        currency: line.currency || 'CAD', amount: item.split ? item.amount : line.amount, date: line.date,
        paidWith: line.account || bankSourceName(line.source),
      });
      if (entry) { setLink(line.id, String(entry.id)); filed++; }
    }
    const expenses = deps.expenses();
    // A charge set aside as a copy of another: its row was the cost counted twice.
    const copyIds = new Set(result.aside.filter(item => item.as === 'copy').map(item => item.line.id));
    for (const [id, link] of Object.entries(data.links)) {
      if (!judged(id)) continue;
      if (business.has(id) || billIds.has(id) || !link || link === 'none' || link === 'nomatch') continue;
      const row = expenses.find(e => e && String(e.id) === String(link) && e.bankLine === id && !e.recurringId);
      if (row && deps.removeBankExpense?.(id, row.id)) { setLink(id, undefined); if (copyIds.has(id)) healed++; else removed++; }
    }
    if (filed || removed || swapped || kept || healed || labels) { await deps.saveLedger(); await save(); render(); }
    return { filed, removed, swapped, kept, healed, labels };
  } finally {
    filing = false;
  }
}

function setLink(id, value) {
  if (value === undefined) delete data.links[id]; else data.links[id] = value;
  data.linkTimes[id] = Date.now();
}

function lineById(id) { return data.lines.find(line => line.id === id); }

/** The publisher's bank rule for a charge, or null. */
const findRuleFor = line => findBankRule(data.rules, line);

/** "This charge is that subscription's bill": kept as its proof, never filed beside it. */
function answerBill(id, subId) {
  const line = lineById(id);
  const sub = subscriptions().find(s => s && String(s.id) === String(subId));
  if (!line || !sub) return false;
  data.answers[id] = { as: 'subscription', subId: String(sub.id), at: Date.now() };
  if (data.links[id] === 'none' || data.links[id] === 'nomatch') setLink(id, undefined);
  if (splitOpen === id) splitOpen = '';
  offer = null; madeSub = '';
  message = `${line.description || 'The charge'} is kept as proof of your ${sub.desc || 'subscription'} charge, so it is counted once.`;
  return true;
}

/** The subscription charge a charge in To review looks like, or null. */
function billFor(id) {
  return sorted().review.find(item => item.line.id === id)?.bill || null;
}

/** The publisher's answer on one charge, and what to offer next. */
function answer(id, as, bill = billFor(id), cat = pendingCat.get(id) || '') {
  const line = lineById(id);
  if (!line || !HAND_ANSWERS.includes(as) || as === 'split') return;
  // What the app guessed before this answer: a different answer is a correction,
  // and a correction is what a rule is offered for.
  const guessed = as === 'business' || as === 'personal' || as === 'transfer' ? guessFor(line, findRuleFor(line)) : null;
  if (as === 'business' && !cat && guessed?.as === 'business') cat = guessed.category || '';
  pendingCat.delete(id);
  // Business on a subscription's bill would count it twice: keep it with the
  // subscription instead, and say so. "Not this one" first files it on its own.
  if (as === 'business' && bill) {
    answerBill(id, bill.sub.id);
    message = `${line.description || 'This charge'} is your ${bill.sub.desc || 'subscription'} bill, which the subscription already counts. It is kept as that charge’s proof instead of being filed twice. If it is a separate cost, Move it back and press Not this one.`;
    return;
  }
  madeSub = '';
  const now = Date.now();
  data.answers[id] = as === 'business' && cat ? { as, cat, at: now } : { as, at: now };
  if (splitOpen === id) splitOpen = '';
  if (data.links[id] === 'none') setLink(id, undefined);   // the old "Not needed" gives way to the answer
  offer = null;
  const recipient = etransferRecipient(line);
  if (recipient) {
    data.who[recipient] = { as, at: now };
    message = `Filed as ${ANSWER_WORD[as].toLowerCase()}. E-transfers to ${recipientLabel(recipient)} will be filed the same way from now on. Use Move back to change that.`;
    return;
  }
  message = `${line.description || 'The charge'} filed as ${as === 'business' && cat ? `business, under ${cat}` : ANSWER_WORD[as].toLowerCase()}.`;
  if (as === 'cash') return;   // each withdrawal is asked about: no rule for cash
  const shop = String(line.description || '').trim().slice(0, 40);
  const existing = cleanBankRules(data.rules).find(r => r.match.toLowerCase() === shop.toLowerCase());
  const same = existing && existing.as === as && existing.auto && (as !== 'business' || !cat || existing.cat === cat);
  if (shop.replace(/[^a-z]/gi, '').length >= 2 && !same) {
    offer = { match: shop, as, cat: as === 'business' ? cat : '' };
    // Said plainly when the app had it wrong, so the rule reads as the fix.
    const corrected = guessed && (guessed.as !== as || (as === 'business' && cat && guessed.category && guessed.category !== cat));
    if (corrected) message += ' The app guessed differently, so it will learn from this.';
  }
}

/** Put a filed charge back in "To review". */
function moveBack(id) {
  const line = lineById(id);
  if (!line) return;
  const now = Date.now();
  offer = null;
  // Marked refunded by mistake: undo the refund and leave the charge filed as before.
  const refundId = data.refunds[id]?.by;
  if (refundId) {
    data.refunds[id] = { no: refundId, at: now };
    message = `${line.description || 'The charge'} is no longer marked refunded and is back in your expenses.`;
    return;
  }
  // A charge set aside as a copy of another: you say it is a charge of its own.
  if (bankCopies(data.lines, { answers: data.answers, links: data.links }).has(id)) {
    data.answers[id] = { as: 'review', at: now, notCopy: true };
    message = `${line.description || 'The charge'} is back in To review as a charge of its own.`;
    return;
  }
  const recipient = etransferRecipient(line);
  const own = answerOf(data.answers, id);
  if (data.links[id] === 'none') setLink(id, undefined);
  if (HAND_ANSWERS.includes(own) || own === 'subscription') {
    cannotKeep.delete(id);
    data.answers[id] = { as: '', at: now };
    if (recipient && answerOf(data.who, recipient) === own) data.who[recipient] = { as: '', at: now };
    message = `${line.description || 'The charge'} is back in To review.`;
    return;
  }
  if (recipient && answerOf(data.who, recipient)) {
    data.who[recipient] = { as: '', at: now };
    message = `E-transfers to ${recipientLabel(recipient)} are back in To review, and the app will ask about them again.`;
    return;
  }
  // Filed by a rule, a matching transfer or the bank's label: hold this one for an answer.
  data.answers[id] = { as: 'review', at: now };
  message = `${line.description || 'The charge'} is back in To review.`;
}

/** One answer for every charge in a shop group (or to one e-transfer recipient). */
function answerGroup(key, as) {
  const group = groupReview(sorted().review).find(g => g.key === key);
  if (!group || !HAND_ANSWERS.includes(as) || as === 'split') return;
  const first = group.items[0];
  const cat = as === 'business' ? (pendingCat.get(key) || (first.suggest?.as === 'business' ? first.suggest.category : '') || '') : '';
  pendingCat.delete(key);
  for (const item of group.items) answer(item.line.id, as, item.bill || null, cat);
  if (first.recipient) return;
  message = `${group.items.length} charges from ${group.label || 'this shop'} filed as ${cat ? `business, under ${cat}` : ANSWER_WORD[as].toLowerCase()}.`;
  // The words the charges share, so the rule covers every branch or order number.
  const shop = shopWords(first.line.description).slice(0, 40);
  offer = as !== 'cash' && shop.replace(/[^a-z]/gi, '').length >= 2 ? { match: shop, as, cat } : null;
}

const splitInput = id => [...host.querySelectorAll('[data-bank-split-amount]')].find(el => el.dataset.bankSplitAmount === id) || null;

/** "Part business": only the amount given goes into the ledger. */
function saveSplit(id) {
  const line = lineById(id);
  const input = splitInput(id);
  const part = Math.round(Number(String(input?.value || '').replace(',', '.')) * 100) / 100;
  if (!line) return false;
  if (!(part > 0 && part < line.amount)) {
    message = `Type the business part: more than zero and less than ${money(line.amount, line.currency)}. If all of it is business, press Business.`;
    render();
    splitInput(id)?.focus();
    return false;
  }
  data.answers[id] = { as: 'split', amount: part, at: Date.now() };
  if (data.links[id] === 'none') setLink(id, undefined);
  splitOpen = ''; offer = null;
  message = `${money(part, line.currency)} of ${line.description || 'the charge'} filed as business. The rest is personal.`;
  return true;
}

/**
 * "Make it a monthly bill": a subscription in the Tax Centre from the shop's
 * charges in the bank, starting on the first one, and every one of those
 * charges kept as its proof. Charges already answered personal, a transfer,
 * cash or split keep that answer: your own choice wins.
 */
async function makeSubscription(id) {
  const series = repeatSeries(data.lines).get(id);
  if (!series || !deps.addSubscriptionFromBank) return;
  if (deps.ledgerReady && !deps.ledgerReady()) { message = 'The Tax Centre is still loading. Try again in a moment.'; render(); return; }
  const record = subscriptionFromSeries(series, { cat: categoryFor(lineById(id)) });
  let sub = null;
  try { sub = await deps.addSubscriptionFromBank(record); } catch (error) { console.warn('[bank-check] subscription', error); }
  if (!sub?.id) { message = 'Could not add the subscription. Check your connection and try again.'; render(); return; }
  const now = Date.now();
  let count = 0;
  for (const lineId of series.ids) {
    if (['personal', 'transfer', 'cash', 'split'].includes(answerOf(data.answers, lineId))) continue;
    data.answers[lineId] = { as: 'subscription', subId: String(sub.id), at: now };
    if (data.links[lineId] === 'none' || data.links[lineId] === 'nomatch') setLink(lineId, undefined);
    count++;
  }
  offer = null; madeSub = String(sub.id);
  const how = cadenceWord(sub.frequency || series.cadence).toLowerCase();
  message = sub.existing
    ? `${sub.desc} was already one of your subscriptions. ${count} bank charge${count === 1 ? ' is' : 's are'} now kept as its proof, so each is counted once.`
    : `${sub.desc} is now a subscription in the Tax Centre (${how}, from ${shortDay(series.first)}). ${count} bank charge${count === 1 ? ' is' : 's are'} kept as its proof, so each is counted once.`;
  await commit();
}

/** Search Gmail for a charge's receipt: the shop's name, a few days either side. */
async function findReceipt(id) {
  const line = lineById(id);
  if (!line || !deps.findBankReceipt) return;
  const day = offset => new Date(Date.parse(`${line.date}T12:00:00Z`) + offset * 86400000).toISOString().slice(0, 10);
  const query = (shopWords(line.description) || line.description || '').split(' ').slice(0, 3).join(' ');
  const opened = await deps.findBankReceipt({ query, from: day(-5), to: day(3) });
  if (!opened) { message = 'Could not open the Gmail finder. Open the Gmail Finder tab and search for the shop there.'; render(); }
}

/** The charges in Ready to file right now, as the screen shows them. */
function readyItems() {
  const result = sorted();
  const rest = result.review.filter(item => !item.bill);
  const extra = extraMatches(result, rest);
  return planReview(rest.filter(item => !extra.usedLines.has(item.line.id)), { history: brain().history, askAbove: askAbove() }).ready;
}

/**
 * Ask the AI (the publisher's own free Google key, or their backup) about the
 * charges nothing else could guess: one question for up to 30 shops, each shop
 * asked once and its answer used for all its charges. Only the shop's wording,
 * the amount and the bank's shop type go out. A guess files nothing; it shows
 * as "A guess" with the AI's reason. Skipped offline and without a key.
 */
async function askAiForLeftovers(force = false) {
  if (aiBusy || (aiTried && !force) || !deps?.readAi || !deps.hasAppAi?.() || (typeof navigator !== 'undefined' && navigator.onLine === false)) return;
  const list = categories();
  if (!list.length || !data.lines.length) return;
  const result = sorted();
  const shops = new Map();
  for (const item of result.review) {
    if (item.bill || item.cash || item.recipient || data.ai[item.line.id]) continue;
    if (item.suggest && !(item.suggest.level === 'guess' && item.suggest.by === 'words')) continue;
    const key = shopKey(item.line) || item.line.id;
    if (!shops.has(key)) shops.set(key, []);
    shops.get(key).push(item.line);
  }
  if (!shops.size) { if (force) { aiNote = 'Every charge already has a guess.'; render(); } return; }
  aiTried = true; aiBusy = true; render();
  const groups = [...shops.values()].slice(0, AI_BATCH);
  const asked = groups.map(g => g[0]);
  try {
    const out = await deps.readAi([{ text: bankAiPrompt(asked, { categories: list, examples: aiExamples(brain().history) }) }], { schema: bankAiSchema(list), maxOutputTokens: 4096 });
    const found = readBankAi(out?.text ?? out, asked, list);
    const now = Date.now();
    let n = 0;
    for (const group of groups) {
      const g = found[group[0].id];
      if (!g) continue;
      for (const line of group) { data.ai[line.id] = { ...g, at: now }; n++; }
    }
    aiNote = n ? `AI guessed ${n} charge${n === 1 ? '' : 's'}. They are marked “A guess”: check each one before you answer.` : 'The AI had no guess for these charges.';
    await save();
  } catch (error) {
    console.warn('[bank-check] AI guess', error);
    aiNote = `The AI could not guess right now${error?.message ? ` (${String(error.message).slice(0, 120)})` : ''}. Your rules and past answers still work.`;
  } finally {
    aiBusy = false;
    render();
  }
}

/** The month check's form, filled with the newest account and last whole month. */
function monthForm() {
  const accounts = accountsHeld(data.lines);
  if (!accounts.length) return null;
  if (!month || !accounts.some(a => a.key === month.account)) {
    const first = accounts[0];
    const months = monthsHeld(data.lines, first.key);
    const thisMonth = new Date().toISOString().slice(0, 7);
    const pick = months.find(m => m < thisMonth) || months[0] || thisMonth;
    const saved = data.recon[`${first.key}|${pick}`];
    month = { account: first.key, month: pick, card: saved ? !!saved.card : first.card, start: saved?.start ?? '', end: saved?.end ?? '', result: null };
  }
  return { accounts, months: monthsHeld(data.lines, month.account) };
}

const monthName = ym => {
  const t = new Date(`${ym}-15T12:00:00`);
  return Number.isNaN(t.getTime()) ? ym : t.toLocaleDateString('en-CA', { month: 'long', year: 'numeric' });
};

function readMonthInputs() {
  if (!month || !host) return;
  const val = sel => host.querySelector(sel)?.value;
  const acct = val('[data-bank-month-account]'); if (acct) month.account = acct;
  const ym = val('[data-bank-month-month]'); if (ym) month.month = ym;
  const kind = val('[data-bank-month-kind]'); if (kind) month.card = kind === 'card';
  month.start = val('[data-bank-month-start]') ?? month.start;
  month.end = val('[data-bank-month-end]') ?? month.end;
}

/** Does this month add up to the statement? Saved, so the month shows as checked. */
function runMonthCheck() {
  readMonthInputs();
  if (!month) return;
  const start = Number(String(month.start).replace(/[$,\s]/g, ''));
  const end = Number(String(month.end).replace(/[$,\s]/g, ''));
  if (String(month.start).trim() === '' || String(month.end).trim() === '' || !Number.isFinite(start) || !Number.isFinite(end)) {
    month.result = { problem: 'Type the opening and closing balance from your statement.' };
    render(); return;
  }
  const result = sorted();
  const open = new Set([...result.review, ...result.confirm].map(item => item.line.id));
  const copies = bankCopies(data.lines, { answers: data.answers, links: data.links });
  month.result = monthCheck(data.lines, { account: month.account, month: month.month, start, end, card: month.card }, { copies, open });
  data.recon[`${month.account}|${month.month}`] = { start, end, card: month.card, adds: month.result.adds, at: Date.now() };
  monthOpen = true;
  save();
  render();
}

function monthResult(r, currency = 'CAD') {
  if (!r) return '';
  if (r.problem) return `<p class="bank-month-result bank-month-result--warn" role="status">${esc(r.problem)}</p>`;
  const name = monthName(month.month);
  if (r.adds) {
    const left = r.open ? `<span>${r.open} charge${r.open === 1 ? '' : 's'} in ${esc(name)} still need${r.open === 1 ? 's' : ''} an answer.</span> <button type="button" class="btn sm" data-bank-month-review="1">Answer ${r.open === 1 ? 'it' : 'them'}</button>` : `<span>Every charge in ${esc(name)} has an answer.</span>`;
    return `<div class="bank-month-result bank-month-result--${r.open ? 'warn' : 'ok'}" role="status"><strong><span class="chip-status ${r.open ? 'gold' : 'emerald'} sm">${r.open ? 'Adds up' : '✓ Checked'}</span> ${esc(name)} adds up to your statement.</strong> ${left}</div>`;
  }
  const off = money(Math.abs(r.difference), currency);
  const lines = [];
  for (const [i, cause] of r.causes.entries()) {
    const l = r.suspects[i];
    if (cause === 'extra' && l) lines.push(`The ${l.description || 'charge'} on ${shortDay(l.date)} (${money(Math.abs(l.amount), l.currency)}) may not be on this statement, or the app holds it twice.`);
    else if (cause === 'date' && l) lines.push(`The ${l.description || 'charge'} on ${shortDay(l.date)} (${money(Math.abs(l.amount), l.currency)}) is just outside ${name}. Your statement may count it in this month.`);
    else if (cause === 'missing') lines.push(`Your statement shows ${off} more going out than the app holds. A charge may be missing: press Get new charges, or add this month’s statement file.`);
    else lines.push(`The app holds ${off} more going out than your statement. Look for money in that is missing here, such as a refund or a deposit, or a charge in the wrong month.`);
  }
  return `<div class="bank-month-result bank-month-result--warn" role="status"><strong><span class="chip-status amber sm">Off by ${esc(off)}</span> ${esc(name)} does not add up yet.</strong>
    <span class="bank-meta">Statement: ${esc(money(r.expected, currency))} out · held here: ${esc(money(r.held, currency))} out, ${r.count} line${r.count === 1 ? '' : 's'}.</span>
    <ul class="bank-month-causes">${lines.map(t => `<li>${esc(t)}</li>`).join('')}</ul></div>`;
}

/** The month check: a statement's opening and closing balance against what the app holds. */
function renderMonth() {
  const form = monthForm();
  if (!form) return '';
  const { accounts, months } = form;
  const checked = Object.entries(data.recon).filter(([, v]) => v && v.adds).map(([k]) => k);
  const acctName = key => accounts.find(a => a.key === key)?.name || 'Account';
  const done = checked.slice(-6).reverse().map(k => { const [a, m] = [k.slice(0, k.lastIndexOf('|')), k.slice(k.lastIndexOf('|') + 1)]; return `${monthName(m)} · ${acctName(a)}`; });
  return `<details class="finder-failures bank-list bank-month" ${monthOpen ? 'open' : ''}>
    <summary><span class="finder-failures-sum">Month check</span><span class="finder-failures-hint">${done.length ? `✓ ${esc(done[0])}${done.length > 1 ? ` and ${done.length - 1} more` : ''}` : 'Does each month add up to your statement?'}</span></summary>
    <div class="bank-month-body">
      <p class="finder-note">Type the opening and closing balance from your statement. The app checks the charges it holds add up to the same change, and points at what is off.</p>
      <div class="bank-month-form">
        <label class="bank-rule-field"><span>Account</span><select data-bank-month-account>${accounts.map(a => `<option value="${esc(a.key)}"${a.key === month.account ? ' selected' : ''}>${esc(a.name)}</option>`).join('')}</select></label>
        <label class="bank-rule-field"><span>Month</span><select data-bank-month-month>${months.map(m => `<option value="${esc(m)}"${m === month.month ? ' selected' : ''}>${esc(monthName(m))}</option>`).join('')}</select></label>
        <label class="bank-rule-field"><span>Kind</span><select data-bank-month-kind><option value="bank"${month.card ? '' : ' selected'}>Bank account</option><option value="card"${month.card ? ' selected' : ''}>Credit card</option></select></label>
        <label class="bank-rule-field"><span>${month.card ? 'Owing at the start' : 'Opening balance'}</span><input type="text" inputmode="decimal" data-bank-month-start value="${esc(String(month.start ?? ''))}" placeholder="0.00" autocomplete="off"></label>
        <label class="bank-rule-field"><span>${month.card ? 'Owing at the end' : 'Closing balance'}</span><input type="text" inputmode="decimal" data-bank-month-end value="${esc(String(month.end ?? ''))}" placeholder="0.00" autocomplete="off"></label>
        <button type="button" class="btn gold" data-bank-month-check>Check ${esc(monthName(month.month).split(' ')[0])}</button>
      </div>
      ${monthResult(month.result)}
      <p class="finder-note">Charges still pending at the bank are counted once they post.</p>
    </div>
  </details>`;
}

async function onClick(event) {
  if (event.target.closest('.bank-rules > summary')) { rulesOpen = !rulesOpen; return; }
  if (event.target.closest('.bank-month > summary')) { monthOpen = !monthOpen; return; }
  const target = event.target.closest('button');
  if (!target || target.disabled) return;
  const ds = target.dataset;
  if (ds.bankPeriod) { period = ds.bankPeriod; render(); return; }
  if (ds.bankPile) { pile = ds.bankPile; message = ''; offer = null; madeSub = ''; render(); return; }
  if (ds.bankConfirm) { setLink(ds.bankConfirm, ds.expense); message = ''; offer = null; await commit(); return; }
  if (ds.bankReject) {
    const wasBill = !!target.closest('.bank-bill');
    setLink(ds.bankReject, 'nomatch');
    message = wasBill ? 'That subscription is no longer offered for this charge. It is back in Needs an answer.' : 'That receipt is no longer offered for this charge. It is back in Needs an answer.';
    offer = null; await commit(); return;
  }
  if (ds.bankBill) { if (answerBill(ds.bankBill, ds.sub)) await commit(); return; }
  if (ds.bankMakeSub) { await makeSubscription(ds.bankMakeSub); return; }
  if (ds.bankOpenSub) { deps.openSubscription?.(ds.bankOpenSub); return; }
  if (ds.bankUndo) { setLink(ds.bankUndo, undefined); message = ''; offer = null; await commit(); return; }
  if (ds.bankFileCat !== undefined) { pendingCat.set(ds.bankFileCat, ds.cat || ''); if (!ds.cat) pendingCat.delete(ds.bankFileCat); catFor = ''; answer(ds.bankFileCat, 'business'); await commit(); return; }
  if (ds.bankDiffCat) { catFor = catFor === ds.bankDiffCat ? '' : ds.bankDiffCat; render(); return; }
  if (ds.bankAnswer) {
    // Business with nothing guessed asks which category first, in one short strip, so the long dropdown is not on every row.
    if (ds.bankAnswer === 'business' && categories().length && !billFor(ds.line)) {
      const item = sorted().review.find(it => it.line.id === ds.line);
      if (item && !item.cash && !item.suggest?.category && !pendingCat.get(ds.line)) { catFor = ds.line; render(); return; }
    }
    catFor = '';
    answer(ds.line, ds.bankAnswer); await commit(); return;
  }
  if (ds.bankGroupAnswer) { answerGroup(ds.group, ds.bankGroupAnswer); await commit(); return; }
  if (ds.bankSplit) {
    splitOpen = splitOpen === ds.bankSplit ? '' : ds.bankSplit; render();
    splitInput(ds.bankSplit)?.focus();
    return;
  }
  if ('bankSplitCancel' in ds) { splitOpen = ''; render(); return; }
  if (ds.bankSplitSave) { if (saveSplit(ds.bankSplitSave)) await commit(); return; }
  if (ds.bankFind) { await findReceipt(ds.bankFind); return; }
  if (ds.bankBack) { moveBack(ds.bankBack); await commit(); return; }
  if ('bankReadyAll' in ds) {
    const now = Date.now();
    const items = readyItems();
    for (const item of items) {
      const { as, category } = item.suggest;
      data.answers[item.line.id] = as === 'business' && category ? { as, cat: category, at: now } : { as, at: now };
    }
    message = `${items.length} charge${items.length === 1 ? '' : 's'} filed. Use Move back in Done on any that are wrong.`; offer = null;
    await commit(); return;
  }
  if (ds.bankReadyNo) {
    // Held for a closer look: it moves down to Needs an answer, with its guess.
    data.answers[ds.bankReadyNo] = { as: 'review', at: Date.now() };
    message = 'Moved to Needs an answer.'; offer = null;
    await commit(); return;
  }
  if (ds.bankWaitFile) {
    const item = sorted().review.find(x => x.line.id === ds.bankWaitFile);
    answer(ds.bankWaitFile, 'business', null, item?.suggest?.as === 'business' ? item.suggest.category : '');
    await commit(); return;
  }
  if (ds.bankCombo) {
    const ids = String(ds.ids || '').split(',').filter(Boolean);
    data.combos[ds.bankCombo] = { ids, at: Date.now() };
    message = `Matched to ${ids.length} receipts, so the charge is counted once.`; offer = null;
    await commit(); return;
  }
  if (ds.bankComboNo) { data.combos[ds.bankComboNo] = { no: true, at: Date.now() }; message = 'Those receipts are no longer offered for this charge.'; offer = null; await commit(); return; }
  if (ds.bankUndoCombo) { data.combos[ds.bankUndoCombo] = { at: Date.now() }; message = 'Back in To review.'; offer = null; await commit(); return; }
  if (ds.bankPart) {
    const now = Date.now();
    const ids = String(ds.lines || '').split(',').filter(Boolean);
    for (const id of ids) data.parts[id] = { of: ds.bankPart, at: now };
    message = `The ${ids.length} charges are matched to one receipt, so it is counted once.`; offer = null;
    await commit(); return;
  }
  if (ds.bankPartNo) {
    const now = Date.now();
    for (const id of String(ds.lines || '').split(',').filter(Boolean)) data.parts[id] = { no: ds.bankPartNo, at: now };
    message = 'That receipt is no longer offered for these charges.'; offer = null;
    await commit(); return;
  }
  if (ds.bankUndoPart) {
    const of = data.parts[ds.bankUndoPart]?.of;
    const now = Date.now();
    for (const [id, entry] of Object.entries(data.parts)) if (id === ds.bankUndoPart || (of && entry?.of === of)) data.parts[id] = { at: now };
    message = 'Back in To review.'; offer = null;
    await commit(); return;
  }
  if (ds.bankRefund) {
    const charge = lineById(ds.bankRefund);
    data.refunds[ds.bankRefund] = { by: ds.refund, at: Date.now() };
    // A cost the publisher filed by hand stays theirs to change: say where it is.
    const link = data.links[ds.bankRefund];
    const row = link && link !== 'none' && link !== 'nomatch' ? ledgerCosts().find(e => String(e.id) === String(link)) : null;
    message = row && row.bankLine !== ds.bankRefund
      ? `${charge?.description || 'The charge'} is marked refunded. Your receipt for it is still in your expense ledger: open it there to remove it.`
      : `${charge?.description || 'The charge'} is marked refunded and taken out of your expenses.`;
    offer = null; await commit(); return;
  }
  if (ds.bankRefundNo) { data.refunds[ds.bankRefundNo] = { no: ds.refund, at: Date.now() }; message = 'Not offered as a refund again.'; offer = null; await commit(); return; }
  if ('bankAskAi' in ds) { aiNote = ''; await askAiForLeftovers(true); return; }
  if ('bankMonthCheck' in ds) { runMonthCheck(); return; }
  if (ds.bankMonthReview) { pile = 'review'; period = 'all'; render(); host.querySelector('.bank-toolbar')?.scrollIntoView?.({ block: 'start', behavior: 'smooth' }); return; }
  if ('bankRule' in ds && offer) {
    const added = addBankRule(data.rules, { match: offer.match, as: offer.as, cat: offer.cat, auto: true });
    if (added.error) message = added.error;
    else { data.rules = added.rules; message = `Rule added: charges with “${added.rule.match}” are filed as ${added.rule.cat ? `business, under ${added.rule.cat},` : ANSWER_WORD[added.rule.as].toLowerCase()} by themselves. Your rules are listed under the charges.`; }
    offer = null; await commit(); return;
  }
  if ('bankRuleAdd' in ds) {
    const match = host.querySelector('[data-bank-rule-match]')?.value || '';
    const as = host.querySelector('[data-bank-rule-as]')?.value || '';
    const added = addBankRule(data.rules, { match, as, auto: true });
    rulesOpen = true; offer = null;
    if (added.error) { message = added.error; render(); return; }
    data.rules = added.rules;
    message = `Rule added: charges with “${added.rule.match}” are filed as ${ANSWER_WORD[added.rule.as].toLowerCase()} by themselves.`;
    await commit(); return;
  }
  if (ds.bankRuleAuto) {
    const rule = cleanBankRules(data.rules).find(r => String(r.id) === ds.bankRuleAuto);
    if (rule) data.rules = changeBankRule(data.rules, rule.id, { auto: !rule.auto });
    rulesOpen = true; message = ''; offer = null; await commit(); return;
  }
  if (ds.bankRuleRemove) {
    const rule = cleanBankRules(data.rules).find(r => String(r.id) === ds.bankRuleRemove);
    if (rule) data.rules = changeBankRule(data.rules, rule.id, { removed: true });
    rulesOpen = true; offer = null; message = rule ? `Rule for “${rule.match}” removed. Charges it filed are back in Needs an answer.` : ''; await commit(); return;
  }
  if ('bankClear' in ds) {
    if (deps.confirm && !(await deps.confirm('Remove every statement line? Your receipts are not touched, your bank rules stay, and connected banks can send their charges again.'))) return;
    data = clean({ rules: data.rules, who: data.who });
    offer = null; await save(); message = 'Statement lines removed.'; render(); return;
  }
  if ('bankConnect' in ds) {
    await run('connect', async () => {
      const endpoint = deps.service();
      const { linkToken } = await plaidCall({ endpoint, idToken: await idToken(), op: 'linkToken' });
      const picked = await openPlaidLink(linkToken);
      if (!picked) return '';
      plaid = { ...plaid, ...(await plaidCall({ endpoint, idToken: await idToken(), op: 'exchange', ...picked })) };
      return `${picked.institution || 'Your bank'} is connected. Press Get new charges to bring in its activity.`;
    });
    return;
  }
  if ('bankSync' in ds) {
    await run('sync', async () => {
      const endpoint = deps.service();
      const token = await idToken();
      const before = data.lines.length;
      let unfinished = false;
      const wantLogin = [];
      for (const item of plaid?.items || []) {
        let got;
        try {
          got = await syncBank({ endpoint, idToken: token, item, cursor: data.cursors[item.itemId] || '', lines: data.lines });
        } catch (error) {
          // One bank wanting its login again mustn't stop the others, nor
          // come back as Plaid's code: say which bank, and show the fix.
          if (!bankWantsLogin(error)) throw error;
          markNeedsLogin(item.itemId);
          wantLogin.push(item.institution || 'Your bank');
          continue;
        }
        data.lines = mergeLines([], got.lines);
        data.gone = forgetGone(data.gone, got.gone);
        data.cursors[item.itemId] = got.cursor;
        unfinished ||= !got.done;
        await save();
      }
      if (wantLogin.length) {
        const card = bankHealthAlert(banksNeedingYou(plaid?.items));
        if (card) pushAppAlert(card);
      }
      const loginNote = wantLogin.length ? ` ${wantLogin.join(' and ')} ${wantLogin.length === 1 ? 'wants' : 'want'} you to log in again first: press Log in again next to ${wantLogin.length === 1 ? 'it' : 'each'} above.` : '';
      const added = data.lines.length - before;
      const ledger = await syncLedger().catch(() => null);
      if (added > 0) { aiTried = false; setTimeout(() => askAiForLeftovers(), 0); deps.onBankUpdated?.(); }
      const filedNote = ledger?.filed ? ` ${ledger.filed} business charge${ledger.filed === 1 ? '' : 's'} filed in your expense ledger.` : '';
      return `${added > 0 ? `${added} new charge${added === 1 ? '' : 's'} came in.` : 'No new charges.'}${filedNote}${unfinished ? ' There are more: press Get new charges again.' : ''}${loginNote}`;
    });
    return;
  }
  if (ds.bankReconnect) {
    const item = (plaid?.items || []).find(x => x.itemId === ds.bankReconnect);
    const name = item?.institution || 'Your bank';
    await run(`reconnect:${ds.bankReconnect}`, async () => {
      const endpoint = deps.service();
      // Plaid's update mode: the same bank link, logged in again. Nothing is
      // exchanged afterwards and its charges carry on from where they were.
      const { linkToken } = await plaidCall({ endpoint, idToken: await idToken(), op: 'linkToken', itemId: ds.bankReconnect });
      const done = await openPlaidLink(linkToken);
      if (!done) return '';
      await loadPlaid();
      const still = banksNeedingYou(plaid?.items).find(need => need.itemId === ds.bankReconnect);
      return still && still.kind === 'login'
        ? `${name} still wants you to log in. Try again, or Disconnect and connect it fresh.`
        : `${name} is connected again. Press Get new charges to bring in what it missed.`;
    });
    return;
  }
  if (ds.bankAccounts) {
    const item = (plaid?.items || []).find(x => x.itemId === ds.bankAccounts);
    const name = item?.institution || 'Your bank';
    if (!plaid?.accountSelection) {
      message = 'Update your Google Sheet script to the newest version first (Tax Centre › Connect your Google Sheet) so you can add a credit card to an existing bank.';
      render();
      return;
    }
    await run(`accounts:${ds.bankAccounts}`, async () => {
      const endpoint = deps.service();
      const token = await idToken();
      const { linkToken } = await plaidCall({ endpoint, idToken: token, op: 'linkToken', itemId: ds.bankAccounts, accountSelection: true });
      const done = await openPlaidLink(linkToken);
      if (!done) return '';
      await plaidCall({ endpoint, idToken: token, op: 'refresh', itemId: ds.bankAccounts }).catch(() => {});
      await loadPlaid();
      return `Updated accounts for ${name}. Press Get new charges to bring in charges from any card or account you added (if a new card is still loading at the bank, try again in a minute).`;
    });
    return;
  }
  if (ds.bankDisconnect) {
    const item = (plaid?.items || []).find(x => x.itemId === ds.bankDisconnect);
    if (deps.confirm && !(await deps.confirm(`Disconnect ${item?.institution || 'this bank'}? Charges already here stay. Plaid’s Trial does not give the connection slot back.`))) return;
    await run('disconnect', async () => {
      plaid = { ...plaid, ...(await plaidCall({ endpoint: deps.service(), idToken: await idToken(), op: 'remove', itemId: ds.bankDisconnect })) };
      delete data.cursors[ds.bankDisconnect];
      await save();
      return `${item?.institution || 'The bank'} is disconnected.`;
    });
  }
}

function pileOf(result, id) {
  const has = list => list.some(item => item.line?.id === id);
  if (has(result.review) || has(result.confirm)) return 'review';
  if (has(result.done)) return 'done';
  if (has(result.aside)) return 'aside';
  return '';
}

/**
 * Show one charge, from a link on another page: its pile, wider dates when
 * it is older than the ones picked, scrolled to and picked out.
 * @param {string} id
 * @returns {boolean} false when the charge is not here
 */
function focusBankLine(id) {
  if (!host || !lineById(id)) return false;
  let where = pileOf(sorted(), id);
  if (!where && period !== 'all') { period = 'all'; where = pileOf(sorted(), id); }
  if (!where) return false;
  pile = where; message = ''; offer = null;
  render();
  const el = findByData(host, '[data-bank-line]', 'bankLine', id);
  if (!el) return false;
  spotlight(el);
  return true;
}

export { mountBankCheck, focusBankLine };
