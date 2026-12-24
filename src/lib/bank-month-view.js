// The month on the bank check, drawn: the four steps, what the app is sure of,
// what only the owner knows, the receipts that are missing and the statements to
// check. Pure HTML; bank-check.js answers the buttons.

import { bankDay } from './bank-day.js';
import { fromCents } from './cents.js';
import { escapeHtml as esc } from './html.js';
import { letterHtml } from './letter-tile.js';
import { moreIconHtml } from './more-icons.js';
import { accountOf } from './bank-combine.js';

const PREVIEW = 3;
const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;
const money = (amount, currency = 'CAD') => {
  try { return new Intl.NumberFormat('en-CA', { style: 'currency', currency }).format(amount); } catch { return `${currency} ${Number(amount).toFixed(2)}`; }
};
const from = line => (/\be-?transfer\b/i.test(line.description || '') ? 'e-transfer' : accountOf(line).name);
const signed = line => (line.amount < 0 ? `+${money(-line.amount, line.currency)}` : money(line.amount, line.currency));
const AS = { personal: 'Personal', transfer: 'Transfer', cash: 'Business cash' };

/** The black, white and small words of the four steps. */
export function monthSteps(plan, active, currency) {
  const step = (id, title, count, left, done) => `<button type="button" class="bm-step" data-bank-step="${id}" aria-pressed="${active === id}">
      <span class="bm-step-name">${title}</span>
      ${count ? `<strong>${count}</strong>` : `<strong class="bm-step-ok">${moreIconHtml('check')}</strong>`}
      <span class="bm-step-note">${esc(count ? left : done)}</span></button>`;
  const left = plan.accountsOpen;
  return `<div class="bm-steps" role="group" aria-label="Steps to close the month">
    ${step('yes', 'Say yes', plan.yes.length, 'the app is sure', 'nothing waiting')}
    ${step('tell', 'Tell me', plan.tell.count, 'only you know', 'all answered')}
    ${step('receipts', 'Receipts missing', plan.receipts.length, `${money(fromCents(plan.receiptCents), currency)} of costs`, 'none missing')}
    ${step('statement', 'Check statement', left, plan.ended ? `${left === 1 ? 'account' : 'accounts'} to match` : `after ${bankDay(plan.to)}`, 'all matched')}
  </div>`;
}

/** What a yes would do, in two short lines. */
export function yesWords(y) {
  if (y.kind === 'refund') return ['Refund', `Pays back your ${bankDay(y.charge.date)} charge`];
  if (y.kind === 'hint') return y.row.hint.chargeId ? ['Refund', 'Pays back a charge, and settles both'] : [y.row.hint.label, y.row.hint.why];
  if (y.kind === 'match') {
    const { label, sublabel, ids = [] } = y.row.bestMatch;
    const sales = ids.filter(id => id.startsWith('consale:')).length;
    if (sales) return [plural(sales, 'consignment sale', 'consignment sales'), `Also marks ${sales === 1 ? 'it' : sales === 2 ? 'both' : 'them'} paid by the shop`];
    const card = y.row.bestMatch.items.every(i => i.card);
    const [what, ...rest] = label.split(' · ');
    const one = card && !/^\d/.test(what);
    // Titles, then what was taken off: the dates of the sales are noise here.
    const fees = String(sublabel || '').split(' · ').at(-1);
    return one ? ['1 card sale', [what, fees].join(', ')] : [what, [rest.join(' · '), fees].filter(Boolean).join(', ')];
  }
  const { as, category, why } = y.item.suggest;
  return [as === 'business' ? category || 'Business' : AS[as] || as, why || 'Same as before'];
}

const head = (title, sub, action = '') => `<header class="bm-head"><div><h4>${title}</h4><p>${sub}</p></div>${action}</header>`;
const nameCell = (name, meta) => `<span class="bm-name"><b>${esc(name)}</b><small>${esc(meta)}</small></span>`;
const seeAll = (step, n) => (n > PREVIEW ? `<button type="button" class="btn sm" data-bank-step="${step}">See all ${n}</button>` : '');

export const yesLabel = n => (n ? `Yes to ${n === 1 ? 'this one' : `all ${n}`}` : 'Nothing ticked');

export function renderYes(plan, off) {
  if (!plan.yes.length) return calm('Nothing to say yes to', 'When the app is sure what a line is, it waits for you here.');
  const on = plan.yes.filter(y => !off.has(y.id)).length;
  return `<section class="bm-card">${head('The app is sure of these', 'Untick anything that looks wrong.', `<button type="button" class="btn gold" data-bank-yes-all ${on ? '' : 'disabled'}>${yesLabel(on)}</button>`)}
    <ul class="bm-rows bm-yes">${plan.yes.map(y => {
    const [what, detail] = yesWords(y);
    return `<li data-bank-line="${esc(y.id)}"><input type="checkbox" data-bank-yes-pick="${esc(y.id)}" aria-label="Include ${esc(y.name)}, ${esc(signed(y.line))}" ${off.has(y.id) ? '' : 'checked'}>
      ${letterHtml(y.name)}${nameCell(y.name, `${bankDay(y.line.date)} · ${from(y.line)}`)}
      <span class="bm-what"><b>${esc(what)}</b><small>${esc(detail)}</small></span>
      <strong class="bm-sum${y.line.amount < 0 ? ' is-in' : ''}">${esc(signed(y.line))}</strong>
      <button type="button" class="btn sm" data-bank-yes-no="${esc(y.id)}" aria-label="Not this: ${esc(y.name)}">Not this</button></li>`;
  }).join('')}</ul></section>`;
}

/** The first few questions, short enough to answer without leaving the page. */
export function renderTellPreview(plan) {
  const { tell } = plan;
  if (!tell.count) return '';
  const quick = tell.ask.map(({ line, cash, name }) => ({ line, name, meta: from(line),
    buttons: (cash ? [['cash', 'Business cash'], ['personal', 'Personal']] : [['business', 'Business'], ['personal', 'Personal']])
      .map(([as, word]) => `<button type="button" class="btn sm" data-bank-answer="${as}" data-line="${esc(line.id)}">${word}</button>`).join('') }));
  const look = word => `<button type="button" class="btn sm" data-bank-step="tell">${word}</button>`;
  const rest = [
    ...tell.deposits.map(r => ({ line: r.line, name: r.payee, meta: r.bestMatch?.label || r.hint?.label || 'Money in', buttons: look('Tell me what it is') })),
    ...[...tell.bills, ...tell.confirm, ...tell.combos].map(x => ({ line: x.line, name: x.name, meta: x.bill ? 'Is this your monthly bill?' : 'Is this the receipt?', buttons: look('Have a look') })),
    ...tell.parts.map(p => ({ line: p.lines[0], name: p.name, meta: 'Is this the receipt?', buttons: look('Have a look') })),
  ];
  return `<section class="bm-card">${head('Only you know', 'Your answer is remembered for next time.', seeAll('tell', tell.count))}
    <ul class="bm-rows bm-short">${[...quick, ...rest].slice(0, PREVIEW).map(r => `<li data-bank-line="${esc(r.line.id)}">${letterHtml(r.name)}${nameCell(r.name, `${bankDay(r.line.date)} · ${r.meta}`)}
      <strong class="bm-sum${r.line.amount < 0 ? ' is-in' : ''}">${esc(signed(r.line))}</strong><span class="bm-acts">${r.buttons}</span></li>`).join('')}</ul></section>`;
}

/** @param {{ all?: boolean, canFind?: boolean, currency?: string }} o */
/** The emailed receipt that looks like this cost's: seen first, added only on a yes. */
const foundRow = (r, f, busy) => `<div class="bm-found"><span class="bm-name"><b>Looks like this email</b><small>${esc([f.vendor, bankDay(f.date), money(f.amount, f.currency)].join(' · '))}${f.subject ? `<br>“${esc(f.subject)}”` : ''}</small></span>
      <span class="bm-found-acts"><button type="button" class="btn sm gold" data-bank-found-yes="${esc(r.id)}" ${busy ? 'disabled' : ''} aria-label="Yes, add this receipt to ${esc(r.name)}">${busy ? 'Adding…' : 'Yes, add it'}</button>
        <a class="btn sm" href="${esc(f.url)}" target="_blank" rel="noopener noreferrer" aria-label="Open the email from ${esc(f.vendor)} in Gmail">Open email</a>
        <button type="button" class="btn sm" data-bank-found-no="${esc(r.id)}" ${busy ? 'disabled' : ''} aria-label="Not the receipt for ${esc(r.name)}">Not this</button></span></div>`;

export function renderReceipts(plan, { all = false, canFind = true, currency = 'CAD', found = new Map(), adding = '' } = {}) {
  const sorted = [...plan.receipts.filter(r => found.has(r.id)), ...plan.receipts.filter(r => !found.has(r.id))];
  const rows = all ? sorted : sorted.slice(0, PREVIEW);
  if (!rows.length) return all ? calm('Every cost has its receipt', 'Business costs with nothing to show for them are listed here.') : '';
  const total = all ? ` ${esc(money(fromCents(plan.receiptCents), currency))} in all.` : '';
  const action = all ? (canFind && rows.length - found.size > 1 ? `<button type="button" class="btn${found.size ? '' : ' gold'}" data-bank-find-all>${found.size ? 'Find the rest in email' : 'Find them all in email'}</button>` : '') : seeAll('receipts', plan.receipts.length);
  return `<section class="bm-card">${head('Receipts missing', `${found.size ? `${found.size === 1 ? 'One looks' : `${found.size} look`} like ${found.size === 1 ? 'an email' : 'emails'} you already have.` : 'Business costs with nothing to show for them.'}${total}`, action)}
    <ul class="bm-rows bm-short${all ? ' is-wide' : ''}">${rows.map(r => `<li${found.has(r.id) ? ' class="is-found"' : ''} data-bank-line="${esc(r.id)}">${letterHtml(r.name)}${nameCell(r.name, `${bankDay(r.line.date)} · ${r.cat}`)}
      <strong class="bm-sum">${esc(money(fromCents(r.cents), r.line.currency))}</strong>
      ${found.has(r.id) ? foundRow(r, found.get(r.id), adding === r.id) : `<span class="bm-acts">${canFind ? `<button type="button" class="btn sm" data-bank-find="${esc(r.id)}" aria-label="Find the receipt from ${esc(r.name)} in email">Find in email</button>` : ''}
        <label class="btn sm bank-file-btn"><input type="file" accept="image/*,application/pdf" data-bank-attach-receipt="${esc(r.id)}" aria-label="Add a photo of the receipt from ${esc(r.name)}">Add photo</label>
        ${all ? `<button type="button" class="btn sm quiet" data-bank-no-receipt="${esc(r.id)}" aria-label="There is no receipt from ${esc(r.name)}">There isn’t one</button>` : ''}</span>`}</li>`).join('')}</ul></section>`;
}

export function renderStatements(plan) {
  if (!plan.accounts.length) return calm('No accounts this month', 'Accounts with lines in this month are checked here.');
  const sub = plan.ended ? 'Copy the closing balance from each statement and the app tells you if anything is missing.' : `This month runs to ${bankDay(plan.to)}. Its statement comes after that.`;
  return `<section class="bm-card">${head('Check each statement', esc(sub))}
    <ul class="bm-rows bm-short is-wide">${plan.accounts.map(a => `<li>${letterHtml(a.name)}${nameCell(a.name, `${plural(a.count, 'line', 'lines')} this month${a.through ? ` · matched to ${bankDay(a.through)}` : ''}`)}
      <span class="bm-acts">${a.matched ? '<span class="chip-status emerald sm">✓ Matched</span>' : `<button type="button" class="btn sm" data-bank-month-match="${esc(a.name)}">Check this statement</button>`}</span></li>`).join('')}</ul></section>`;
}

/** Asked for once, when Stripe won't say what is in a payout. */
export function renderStripeAsk() {
  return `<section class="bm-card bm-stripe">${head('Let the app see inside your Stripe payouts', 'It then knows exactly which sales are in each one. On your Stripe key, set Balance and Payouts to Read.', '<a class="btn" href="https://dashboard.stripe.com/apikeys" target="_blank" rel="noopener">Open Stripe</a>')}</section>`;
}

export function calm(title, text) {
  return `<div class="bank-empty bank-empty-pile"><p class="bank-hello-title">${esc(title)}</p><p class="finder-note">${esc(text)}</p></div>`;
}

/** Month arrows, new charges, and everything used less often in one menu. */
export function monthActions({ months, month, name, canSync, busy, piles }) {
  const at = months.indexOf(month);
  const go = (m, arrow) => (m ? `<button type="button" class="btn quiet" data-bank-show-month="${m}">${arrow(esc(name(m)))}</button>` : '');
  return `${go(months[at - 1], n => `‹ ${n}`)}${go(months[at + 1], n => `${n} ›`)}
    ${canSync ? `<button type="button" class="btn gold" data-bank-sync ${busy ? 'disabled' : ''}>${busy === 'sync' ? 'Getting charges…' : 'Get new charges'}</button>` : ''}
    <button type="button" class="btn quiet" popovertarget="bank-more-views">More</button>
    <div id="bank-more-views" class="cl-menu" popover>
      ${piles.map(([value, label, note]) => `<button type="button" class="cl-menu-item" data-bank-pile="${value}"><span>${label}<small>${note}</small></span></button>`).join('')}
      <label class="cl-menu-item bank-file-btn"><input type="file" accept=".csv,text/csv,text/plain" data-bank-file ${busy ? 'disabled' : ''}><span>Add a statement file<small>A CSV from your bank</small></span></label>
    </div>`;
}
