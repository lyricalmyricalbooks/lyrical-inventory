// ── MONEY LINKS ─────────────────────────────────────────────────────────
//
// One way for any money page to say "open this exact record": the right page,
// the right sub-tab, scrolled to the row and picked out for a moment. Each
// page registers how to open its own records (registerMoneyOpener), so this
// file imports no screen and adds no import cycle.
//
// Links are plain buttons carrying a money ref (lib/money-trail.js) in a data
// attribute. One click listener handles them all, so a row can be repainted
// any number of times without piling up listeners, and nothing a publisher
// types into a record can ever become code.

import { cleanMoneyRef, encodeMoneyRef, decodeMoneyRef } from '../lib/money-trail.js';
import { BANK_LOCAL_KEY } from '../lib/bank-match.js';
import { bookCostsForBank } from '../lib/bank-ledger.js';
import { sortCharges } from '../lib/bank-sort.js';
import { localDay, localDayPlus } from '../lib/calendar-day.js';
import { OPEN_DEPOSITS_KEY, firstTaxMonth, hasReceipt, monthOfLine, unfinishedMonths } from '../lib/bank-month.js';
import { ledgerFilingStatus, REPORT_VERSION } from '../lib/stripe-fees-report.js';
import { closeM } from '../lib/modal.js';
import { moreIconHtml } from '../lib/more-icons.js';
import { prefersReducedMotion } from '../lib/motion.js';
import { cloud } from '../data/cloud.js';
import { readJson, storageRead } from '../data/device.js';

const openers = new Map();

/** A page says how to open one kind of record: fn(ref) → true when it got there. */
function registerMoneyOpener(to, fn) {
  if (typeof fn === 'function') openers.set(to, fn);
}

let notify = (text) => { try { window.showToast?.(text, 'warn'); } catch { /* no toast yet */ } };
/** Used for "that record is gone"; defaults to the app's toast. */
function setMoneyLinkNotifier(fn) { if (typeof fn === 'function') notify = fn; }

/**
 * Open the page a money ref points at and pick out its row.
 * @param {any} raw a money ref
 * @returns {Promise<boolean>} false when it could not be found
 */
async function openMoneyRecord(raw) {
  const ref = cleanMoneyRef(raw);
  const open = ref && openers.get(ref.to);
  if (!open) return false;
  try {
    const found = await open(ref);
    if (found === false) notify(goneText(ref));
    return found !== false;
  } catch (err) {
    console.error('[money-links] could not open', ref, err);
    notify('Could not open that record. Try again from its own page.');
    return false;
  }
}

function goneText(ref) {
  if (ref.to === 'ledger') return 'That entry is no longer in your ledger.';
  if (ref.to === 'sale') return 'That sale is no longer in History.';
  if (ref.to === 'bookExpense') return 'That expense is no longer on the Expenses tab.';
  if (ref.to === 'bank') return 'That bank charge is no longer on the Bank check.';
  if (ref.to === 'payment') return 'That payment is not in the Stripe list. Press Sync from Stripe to bring it in.';
  return 'That record could not be found.';
}

/**
 * Wait for a row a repaint is about to draw. Screens repaint on the next tick
 * or after an await, so look for a short while rather than once.
 * @param {() => Element | null | undefined} find
 * @param {number} [tries]
 * @returns {Promise<Element | null>}
 */
function whenDrawn(find, tries = 30) {
  return new Promise(resolve => {
    const look = (left) => {
      let el = null;
      try { el = find() || null; } catch { el = null; }
      if (el || left <= 0) { resolve(el); return; }
      setTimeout(() => look(left - 1), 50);
    };
    look(tries);
  });
}

/** Scroll a row into view and pick it out for a moment; opens any fold it sits in. */
function spotlight(el) {
  if (!el) return;
  for (let node = el.parentElement; node; node = node.parentElement) {
    if (node.tagName === 'DETAILS' && !node.open) node.open = true;
  }
  // Scroll two frames later: on a phone, switching screens puts back that
  // screen's old scroll spot on the next frame, which would undo this scroll.
  // A long way off jumps straight there; a smooth glide over many screens is
  // slow and any other scroll cuts it short.
  const go = () => {
    const far = Math.abs(el.getBoundingClientRect().top) > (window.innerHeight || 800) * 1.5;
    el.scrollIntoView({ block: 'center', behavior: far || prefersReducedMotion() ? 'auto' : 'smooth' });
  };
  const raf = window.requestAnimationFrame || (fn => setTimeout(fn, 16));
  raf(() => raf(go));
  el.classList.remove('is-money-spotlit');
  // Restart the fade when the same row is opened twice in a row.
  void (/** @type {HTMLElement} */ (el)).offsetWidth;
  el.classList.add('is-money-spotlit');
  setTimeout(() => el.classList.remove('is-money-spotlit'), 2600);
}

/** First element matching `selector` whose data attribute `key` equals `value` exactly. */
function findByData(root, selector, key, value) {
  const want = String(value);
  return [...(root || document).querySelectorAll(selector)].find(el => el.dataset[key] === want) || null;
}

/**
 * The bank check's charges and links as this device last saved them, for the
 * trail lines ("From a bank charge · Nov 12, TD"). Null when there are none;
 * nothing here reaches the network.
 */
function bankSnapshot() {
  const uid = cloud.auth?.currentUser?.uid || '';
  if (!uid) return null;
  return readJson(`${BANK_LOCAL_KEY}:${uid}`, null);
}

function openDeposits() {
  return readJson(`${OPEN_DEPOSITS_KEY}:${cloud.auth?.currentUser?.uid || ''}`, {});
}

// The Stripe fees screen keeps its last report on this device (stripe-fees.js).
const STRIPE_FEES_REPORT_KEY = 'lm-stripe-fees-report';

// Matching a year of charges takes a moment, and the menu counts ask often:
// worked out again only when the bank data, the costs or the day changed.
let bankWork = { key: '', value: { bankToSort: 0, bankMonths: [] } };

function bankWorkWaiting(expenses, subscriptions, now) {
  const uid = cloud.auth?.currentUser?.uid || '';
  const costs = expenses.map(e => [e?.id, e?.date, e?.amount, e?.currency, e?.vendor, e?.desc, e?.ref, e?.bankLine, e?.recurringId, e?.deleted, e?.voided, hasReceipt(e)].join('|')).join('\n');
  const key = [localDay(now), storageRead(`${BANK_LOCAL_KEY}:${uid}`), storageRead(`${OPEN_DEPOSITS_KEY}:${uid}`), JSON.stringify(subscriptions), costs].join('\n\n');
  if (key === bankWork.key) return bankWork.value;
  let value = { bankToSort: 0, bankMonths: [] };
  const bank = bankSnapshot();
  if (bank && Array.isArray(bank.lines) && bank.lines.length) {
    try {
      const { lines, links = {}, answers = {}, who = {}, rules = [], splits = {}, combos = {}, parts = {}, refunds = {}, noReceipt = {}, reconciliations = {} } = bank;
      const recent = localDayPlus(-90, now);
      const charges = sortCharges({ lines, expenses, links, answers, who, rules, subscriptions, splits, combos, parts, refunds, from: `${firstTaxMonth(now)}-01` });
      const open = [...charges.review, ...charges.confirm].filter(item => item.line.date >= recent);
      const bankMonths = unfinishedMonths({ lines, charges, openDeposits: openDeposits(), noReceipt, reconciliations, now })
        .map(m => ({ ...m, recent: open.filter(item => monthOfLine(item.line) === m.month).length }));
      value = { bankToSort: open.length, bankMonths };
    } catch (error) { console.warn('[money-links] bank work', error); }
  }
  bankWork = { key, value };
  return value;
}

/**
 * Money work waiting, for the To-do list and the menu counts:
 *  - bankToSort: bank charges from the last 90 days with no answer yet
 *  - bankMonths: ended months of the bank check with something left, newest
 *    first; `recent` is how many of its charges bankToSort already counts
 *  - feeYears: past years whose Stripe card fees aren't in the ledger, or are
 *    out of date ("2025"); the running year is left alone until it ends
 * Reads only what this device saved; nothing reaches the network.
 */
function moneyWorkWaiting(businessExpenses = [], { states = {}, books = {}, subscriptions = [], now = new Date() } = {}) {
  const { bankToSort, bankMonths } = bankWorkWaiting([...businessExpenses, ...bookCostsForBank(states, books)], subscriptions, now);
  const feeYears = [];
  try {
    const report = readJson(STRIPE_FEES_REPORT_KEY, null);
    if (report && report.version === REPORT_VERSION && Array.isArray(report.years)) {
      const thisYear = now.getFullYear();
      report.years.filter(y => Number(y) < thisYear).forEach((year) => {
        const late = Object.entries(report.byYear?.[year] || {})
          .some(([cur, entry]) => ['missing', 'stale'].includes(ledgerFilingStatus(entry, year, cur, businessExpenses).state));
        if (late) feeYears.push(String(year));
      });
    }
  } catch { /* no report on this device */ }
  return { bankToSort, bankMonths, feeYears };
}

const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

/** Attributes that make a button open a record: `<button type="button" ${moneyRefAttrs(ref)}>`. */
function moneyRefAttrs(ref) {
  const text = encodeMoneyRef(ref);
  return text ? `data-money-ref="${esc(text)}"` : '';
}

/** A small link-style button that opens a record. */
function moneyLinkHtml(ref, label, cls = '', icon = '') {
  const attrs = moneyRefAttrs(ref);
  if (!attrs) return esc(label);
  return `<button type="button" class="money-link${cls ? ` ${cls}` : ''}" ${attrs}>${icon}${esc(label)}</button>`;
}

/** The icon of the page a step opens. */
const GOES_TO = { ledger: 'tax', stripeFees: 'tax', payment: 'payments', sale: 'history', bookExpense: 'expenses', payout: 'save', invoice: 'mail', bank: 'table' };

/**
 * The quiet line under a money row: where it came from, where it went. Steps
 * with a ref open that record; steps with an href open outside the app.
 * @param {Array<{text: string, ref?: any, href?: string}>} steps
 */
function trailHtml(steps, cls = '') {
  const items = (steps || []).filter(s => s && s.text).map(step => {
    if (step.ref && encodeMoneyRef(step.ref)) return `<li>${moneyLinkHtml(step.ref, step.text, 'money-trail-link', cls === 'cl-menu-trail' ? moreIconHtml(GOES_TO[step.ref.to] || 'link') : '')}</li>`;
    if (step.href) return `<li><a class="money-link money-trail-link" href="${esc(step.href)}" target="_blank" rel="noopener">${esc(step.text)}</a></li>`;
    return `<li><span class="money-trail-text">${esc(step.text)}</span></li>`;
  });
  return items.length ? `<ul class="money-trail${cls ? ` ${cls}` : ''}" aria-label="Where this money came from and went">${items.join('')}</ul>` : '';
}

/**
 * The same steps behind a ⋯ button, for a row that has no room for the line.
 * @param {string} id a page-wide id for the menu
 * @param {string} label what the button says to a screen reader
 */
function trailMenuHtml(steps, id, label) {
  const trail = trailHtml(steps, 'cl-menu-trail');
  if (!trail) return '';
  const menu = esc(id.replace(/[^\w-]/g, '_'));
  return `<button type="button" class="row-more" popovertarget="${menu}" aria-label="${esc(label)}">⋯</button><div class="cl-menu" id="${menu}" popover>${trail}</div>`;
}

// Pop-ups that sit over the page are closed before leaving for another page;
// the inline workspaces that reuse pop-up markup are left alone.
function closeOverlayAround(el) {
  const overlay = el.closest('[id^="m-"]');
  if (!overlay || overlay.classList.contains('email-import-workspace') || overlay.classList.contains('fk-workspace')) return;
  if (overlay.style.display === 'none') return;
  closeM(overlay.id.slice(2));
}

function onMoneyLinkClick(event) {
  const el = /** @type {HTMLElement | null} */ (event.target instanceof Element ? event.target.closest('[data-money-ref]') : null);
  if (!el) return;
  const ref = decodeMoneyRef(el.dataset.moneyRef);
  if (!ref) return;
  event.preventDefault();
  event.stopPropagation();
  /** @type {any} */ (el.closest('[popover]'))?.hidePopover?.();
  closeOverlayAround(el);
  void openMoneyRecord(ref);
}

let started = false;
/** Listen for money links anywhere in the app. Called once by main.js at start-up. */
function initMoneyLinks() {
  if (started || typeof document === 'undefined') return;
  started = true;
  document.addEventListener('click', onMoneyLinkClick);
  window.openMoneyRecord = openMoneyRecord;
}

export {
  moneyWorkWaiting,
  initMoneyLinks,
  registerMoneyOpener,
  setMoneyLinkNotifier,
  openMoneyRecord,
  whenDrawn,
  spotlight,
  findByData,
  bankSnapshot,
  moneyRefAttrs,
  moneyLinkHtml,
  trailHtml,
  trailMenuHtml,
};
