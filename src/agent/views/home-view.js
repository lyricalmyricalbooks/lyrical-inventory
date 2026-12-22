// The assistant home: one ask box, what needs you, what changed (with Undo),
// and four buttons to the other agent pages. Pure string builders.
import { BOOK_EXPENSE_OP_TYPE } from '../expense-op.js';
import { invoiceAmountOwed } from '../../lib/invoice-payments.js';
import { daysLate, invoiceReminderState } from '../../lib/payment-reminders.js';
import { unbilledSales } from '../../lib/invoice-actions.js';
import { getBookCurrencyCode } from '../../lib/money.js';

const NEEDS_SHOWN = 4;
const DONE_SHOWN = 4;

export const HOME_QUESTIONS = ['What needs doing today?', 'Who owes me money?'];

export const MIC =
  '<svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>';

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

const shortDate = (value) => {
  const d = value ? new Date(value) : null;
  return d && !Number.isNaN(d.getTime()) ? d.toLocaleDateString(undefined, { day: 'numeric', month: 'short' }) : '';
};

/** One row per late invoice, so it says who owes what and can be chased here. */
function overdueRows(bookId, { books, states, today }) {
  const late = (states?.[bookId]?.invoices || []).filter(
    (i) => i?.status === 'sent' && i.dueDate && i.dueDate < today,
  );
  return late
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate))
    .map((inv) => {
      const days = daysLate(inv, today);
      const reminded = invoiceReminderState(inv);
      const email = String(inv.storeEmail || '').trim();
      const currency = inv.currencyCode || inv.currency || books?.[bookId]?.currency || '';
      return {
        title: `${inv.storeName || 'A customer'} owes ${[currency, Number(invoiceAmountOwed(inv)).toFixed(2)].filter(Boolean).join('\u00a0')}`,
        detail: [
          `${inv.num || 'Invoice'} · ${plural(days, 'day', 'days')} late`,
          books?.[bookId]?.title,
          reminded.snoozedUntil && today <= reminded.snoozedUntil ? 'promised to pay' : '',
          reminded.count ? `reminded ${reminded.count === 1 ? 'once' : `${reminded.count} times`}` : '',
          email ? '' : 'no email on file',
        ].filter(Boolean).join(' · '),
        action: email ? 'chase' : 'invoice',
        key: String(inv.id),
        label: email ? (reminded.count ? 'Chase again' : 'Remind') : 'Open',
        also: { action: 'mark-paid', key: String(inv.id), label: 'Mark paid' },
      };
    });
}

/** One row per shop whose sales are on no invoice yet, so it can be billed here. */
function unbilledRows(bookId, { books, states }) {
  const currency = books?.[bookId] ? getBookCurrencyCode(books[bookId]) : '';
  return unbilledSales(states?.[bookId]).map((shop) => ({
    title: `${shop.store.name || 'A shop'} has not been billed`,
    detail: [
      plural(shop.qty, 'copy sold', 'copies sold'),
      [currency, shop.amount.toFixed(2)].filter(Boolean).join('\u00a0'),
      books?.[bookId]?.title,
      shop.oldest ? `oldest sale ${shortDate(shop.oldest + 'T12:00:00')}` : '',
    ].filter(Boolean).join(' · '),
    action: 'make-invoice',
    key: JSON.stringify([bookId, shop.storeId]),
    label: 'Make invoice',
  }));
}

/** Everything waiting on the publisher, most pressing first. */
export function needsYou({ batches = [], records = [], signals = [], books = {}, states = {}, today = '' } = {}) {
  const rows = [];
  for (const x of records) {
    if (x.opType === BOOK_EXPENSE_OP_TYPE && (x.expenseStatus === 'unknown' || x.expenseStatus === 'failed')) {
      rows.push({
        title: x.expenseStatus === 'unknown' ? 'Check whether an expense saved' : 'An expense did not save',
        detail: [x.approvedValues?.desc, x.bookTitle].filter(Boolean).join(' · '),
        action: 'page', key: 'activity', label: 'Check',
      });
    }
  }
  for (const b of batches) {
    const n = (b.items || []).filter((i) => !b.skipped?.includes(i.ref)).length;
    rows.push({
      title: b.summary || 'Proposed changes',
      detail: `${plural(n, 'change', 'changes')} waiting for your OK`,
      action: 'page', key: 'approvals', label: 'Review',
    });
  }
  for (const x of records) {
    if ((x.kind === 'work' || x.kind === 'finding') && x.status === 'open') {
      rows.push({
        title: x.name || 'Prepared work',
        detail: x.step?.reason || x.summary || 'Ready for you to check',
        action: 'page', key: 'approvals', label: 'Review',
      });
    }
  }
  for (const s of signals) {
    if (s.status !== 'blocked' && s.status !== 'warn') continue;
    if (s.id?.startsWith('money-invoice-overdue:')) {
      const each = overdueRows(s.bookId, { books, states, today });
      if (each.length) {
        rows.push(...each);
        continue;
      }
    }
    if (s.id?.startsWith('money-consignment:')) {
      const each = unbilledRows(s.bookId, { books, states });
      if (each.length) {
        rows.push(...each);
        continue;
      }
    }
    // `fix` is the to-do list's own button, which goes straight to the job.
    rows.push({ title: s.label, detail: s.detail, fix: s.fix, action: 'signal', key: s.id, label: 'Look' });
  }
  // Billing is one tap, so one shop is never buried under the late invoices.
  const bill = rows.findIndex((r) => r.action === 'make-invoice');
  const late = rows.findIndex((r) => r.also);
  if (bill > late && late >= 0) rows.splice(late, 0, ...rows.splice(bill, 1));
  return rows;
}

/** An invoice made or marked paid here, with what can still be done about it. */
function invoiceRow(record, when) {
  const row = {
    title: record.title,
    detail: [record.detail, record.kind === 'invoice-made' ? (record.emailed ? 'email opened' : 'not sent yet') : '', when]
      .filter(Boolean).join(' · '),
    action: record.kind === 'invoice-made' ? 'undo-invoice' : 'undo-payment',
    key: record.id,
    label: 'Undo',
  };
  if (record.kind !== 'invoice-made' || record.emailed) return row;
  return { ...row, action: 'email-invoice', label: 'Email it', also: { action: 'undo-invoice', key: record.id, label: 'Undo' } };
}

export const INVOICE_KINDS = ['invoice-made', 'invoice-paid'];

/** A logged batch as one row: what it was, then the rest of the line and when. */
function logRow(record, when) {
  const lines = record.lines || [];
  if (lines.length > 1) {
    return { title: `${lines.length} entries logged`, detail: [lines.join('; '), when].filter(Boolean).join(' · ') };
  }
  const parts = String(lines[0] || record.summary || '').split(' · ');
  return { title: parts.slice(0, 3).join(' · '), detail: [...parts.slice(3), when].filter(Boolean).join(' · ') };
}

/** Agent changes that can still be taken back, newest first. */
export function doneRecently({ records = [], step = '', skip = '' } = {}) {
  const rows = step ? [{ title: step, detail: 'Just now', action: 'undo-step', key: '', label: 'Undo' }] : [];
  for (const x of records) {
    if (rows.length >= DONE_SHOWN) break;
    if (x.undoneAt || x.conflict || x.id === skip) continue;
    if (INVOICE_KINDS.includes(x.kind)) {
      rows.push(invoiceRow(x, shortDate(x.updated)));
      continue;
    }
    if (x.kind === 'quicklog') {
      rows.push({ ...logRow(x, shortDate(x.updated)), action: 'undo-log', key: x.id, label: 'Undo' });
      continue;
    }
    if (x.opType === BOOK_EXPENSE_OP_TYPE && x.expenseStatus === 'verified') {
      const v = x.approvedValues || {};
      rows.push({
        title: `Expense saved: ${v.desc || 'book expense'}`,
        detail: [x.bookTitle, `${v.currency || ''} ${v.amount ?? ''}`.trim(), shortDate(x.updated)].filter(Boolean).join(' · '),
        action: 'undo-expense', key: x.id, label: 'Undo',
      });
    } else if (x.kind === 'receipt' && x.items?.length) {
      rows.push({
        title: x.summary || x.name || 'Shop changes',
        detail: [plural(x.items.length, 'change', 'changes'), shortDate(x.updated)].filter(Boolean).join(' · '),
        action: x.items.every((i) => i.restore?.length) ? 'undo-edits' : 'undo',
        key: x.id, label: 'Undo',
      });
    }
  }
  return rows;
}

const rowHtml = (r, primary, esc, btn, fixHtml) => {
  const main = r.fix && fixHtml ? fixHtml(r.fix, `btn sys-target ag-fix ${primary ? 'gold' : 'ghost'}`) : btn(r.action, r.label, r.key, primary);
  return `<li class="ag-row"><div class="ag-row-what"><strong>${esc(r.title)}</strong>${r.detail ? `<span>${esc(r.detail)}</span>` : ''}</div>${
    r.also ? `<div class="ag-row-acts">${main}${btn(r.also.action, r.also.label, r.also.key)}</div>` : main
  }</li>`;
};

export function renderAskHtml({ esc, btn, followUp = false }) {
  const questions = HOME_QUESTIONS.map(
    (q) => `<button type="button" class="ag-chip sys-target" data-agent="ask-question" data-key="${esc(q)}">${esc(q)}</button>`,
  ).join('');
  return `<div class="ag-card ag-ask">
    <form class="ag-ask-row" id="ag-ask-form">
      <input id="ag-ask" type="text" enterkeyhint="send" autocomplete="off" aria-label="Ask, or tell me what happened" placeholder="${followUp ? 'Ask a follow-up' : 'Ask, or tell me what happened'}">
      <button type="button" class="btn ghost sys-target ag-mic" data-agent="voice" data-key="home" aria-label="Speak" title="Speak">${MIC}</button>
      ${btn('ask', 'Ask', 'home', true)}
    </form>
    <div class="ag-filter-bar" role="group" aria-label="Quick asks">${questions}<button type="button" class="ag-chip sys-target" data-agent="log" data-key="home">Log a sale or expense</button></div>
  </div>`;
}

// `quiet`: something else on the screen already holds the one black button.
export function renderNeedsHtml({ rows = [], ready = true, esc, btn, fixHtml, quiet = false }) {
  if (!ready) {
    return '<h2>Needs you</h2><div class="ag-list"><p class="ag-row-note" role="status">Loading your records…</p></div>';
  }
  if (!rows.length) {
    return '<h2>Needs you</h2><div class="ag-list"><div class="ag-row-note"><strong>Nothing needs you right now</strong><span>Stock, invoices and receipts look fine.</span></div></div>';
  }
  const more = rows.length > NEEDS_SHOWN
    ? `<div class="ag-list-more">${btn('route', 'See your whole to-do list', 'todo')}</div>`
    : '';
  return `<h2>Needs you <span class="ag-count">${rows.length}</span></h2>
    <ul class="ag-list">${rows.slice(0, NEEDS_SHOWN).map((r, i) => rowHtml(r, i === 0 && !quiet, esc, btn, fixHtml)).join('')}</ul>${more}`;
}

export function renderDoneHtml({ rows = [], esc, btn }) {
  if (!rows.length) return '';
  return `<h2>Done recently</h2><ul class="ag-list">${rows.map((r) => rowHtml(r, false, esc, btn)).join('')}</ul>`;
}

/** What was just saved, under the ask box. */
export function renderLoggedHtml({ record, esc, btn }) {
  if (INVOICE_KINDS.includes(record.kind)) {
    return `<h2>Saved</h2><ul class="ag-list">${rowHtml(invoiceRow(record, ''), true, esc, btn)}</ul>`;
  }
  const row = { ...logRow(record, 'just now'), action: 'undo-log', key: record.id, label: 'Undo' };
  return `<h2>Logged</h2><ul class="ag-list">${rowHtml(row, false, esc, btn)}</ul>`;
}

export function renderLinksHtml({ btn }) {
  return `<nav class="ag-links" aria-label="More assistant pages">${btn('page', 'Goals', 'goals')}${btn('bulk', 'Bulk edits')}${btn('page', 'All activity', 'activity')}${btn('page', 'Settings', 'settings')}</nav>`;
}
