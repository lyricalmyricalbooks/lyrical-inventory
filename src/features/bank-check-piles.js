// The lists of charges: the ones to review, the ones done and the ones set aside.
import { planReview, RECEIPT_WAIT_DAYS, splitPersonalFirst } from '../lib/bank-brain.js';
import { repeatSeries } from '../lib/bank-recurring.js';
import { groupReview, sortReviewGroups } from '../lib/bank-sort.js';
import { escapeHtml as esc } from '../lib/html.js';
import {
  asideRow, billRow, comboRow, doneRow, emptyPile, groupRow, guessNote, lineText, matchRow, partRow, refundRow,
  renderList, reviewRow, section, sectionWithAction, unmatchedRow,
} from './bank-check-rows.js';
import { askAbove, brain, extraMatches, totalOf } from './bank-check-sorting.js';
import { bank, READY_PREVIEW_COUNT } from './bank-check-state.js';

/** `inMonth`: the month's own step two, which has said yes to the sure ones already. */
export function renderReview(result, { inMonth = false, why = new Map() } = {}) {
  const { review, confirm } = result;
  const bills = review.filter(item => item.bill);
  const rest0 = review.filter(item => !item.bill);
  const extra = extraMatches(result, rest0);
  const rest = rest0.filter(item => !extra.usedLines.has(item.line.id));
  const plan = planReview(rest, { history: brain().history, askAbove: askAbove() });
  const matches = confirm.length + extra.combos.length + extra.parts.length;
  if (!inMonth && !review.length && !confirm.length && !extra.refunds.length) return emptyPile('All caught up', 'Every charge in these dates has an answer. New charges show up here.');
  const series = repeatSeries(bank.data.lines);
  // In the month, a sure one the app won't do by itself is asked about here, with the reason.
  const ask = [...plan.ask, ...(inMonth ? plan.ready.filter(item => why.has(item.line.id)) : [])].map(item => (why.has(item.line.id) ? { ...item, why: why.get(item.line.id) } : item));
  const { possibleBusiness, likelyPersonal } = splitPersonalFirst(ask);
  const renderAskRows = list => (bank.groupShops
    ? sortReviewGroups(groupReview(list), bank.sortState).map(group => (group.items.length > 1 ? groupRow(group, series) : reviewRow(group.items[0], series)))
    : list.map(item => reviewRow(item, series)));
  const kbHint = ask.length ? '<p class="bank-kb-hint">Shortcuts: J / K move · P / B / T sort · Enter details · U undo</p>' : '';
  const sweepBtn = likelyPersonal.length
    ? `<button type="button" class="btn sm" data-bank-sweep-personal>Mark ${likelyPersonal.length} as Personal</button>`
    : '';
  const bizRows = possibleBusiness.length ? [aiLine(ask), ...renderAskRows(possibleBusiness)].filter(Boolean) : [];
  const personalRows = likelyPersonal.length ? [...(possibleBusiness.length ? [] : [aiLine(ask)]), ...renderAskRows(likelyPersonal)].filter(Boolean) : [];
  return `${plan.ready.length && !inMonth ? readyCard(plan.ready) : ''}
    ${bills.length ? section('Is this your monthly bill?', 'Your subscription already counts this cost, so the charge is kept as its proof, not filed twice.', bills.map(billRow)) : ''}
    ${matches ? section('Is this the receipt?', 'This cost may already be in your books. Say yes and the charge is counted once; say no and it gets its own answer.', [...confirm.map(m => matchRow(m, true)), ...extra.combos.map(comboRow), ...extra.parts.map(partRow)]) : ''}
    ${extra.refunds.length && !inMonth ? section('Money back from a shop', 'A refund of a cost in your books. Say yes and the cost comes out of your expenses.', extra.refunds.map(refundRow)) : ''}
    ${bizRows.length ? section('Possible business', 'Look at these one at a time.', bizRows, possibleBusiness.length) : ''}
    ${personalRows.length ? sectionWithAction('Probably personal', 'Nothing here looks like a business cost.', personalRows, sweepBtn, likelyPersonal.length) : ''}
    ${ask.length ? kbHint : ''}
    ${plan.waiting.length ? waitingList(plan.waiting) : ''}`;
}

function readyCard(items) {
  const n = items.length;
  const hidden = !bank.readyExpanded && n > READY_PREVIEW_COUNT ? n - READY_PREVIEW_COUNT : 0;
  const shown = hidden ? items.slice(0, READY_PREVIEW_COUNT) : items;
  const rows = shown.map(item => `<li class="bank-ready-row" data-bank-line="${esc(item.line.id)}">
      ${lineText(item.line)}
      ${guessNote(item.suggest, '', { compact: true })}
      <span class="bank-actions bank-actions-quiet"><button type="button" class="btn sm quiet" data-bank-ready-no="${esc(item.line.id)}">Not this</button></span>
    </li>`).join('');
  return `<section class="bank-section bank-ready-card" aria-labelledby="bank-ready-title">
    <header class="bank-section-head bank-ready-head">
      <div class="bank-ready-head-copy">
        <h4 id="bank-ready-title"><span class="chip-status emerald sm">Sure</span> Ready to file <span class="bank-count">${n}</span></h4>
        <p>You answered these shops the same way before.</p>
      </div>
      <button type="button" class="btn gold" data-bank-ready-all>File ${n === 1 ? 'it' : `all ${n}`}</button>
    </header>
    <ul class="bank-rows bank-ready-rows">${rows}</ul>
    <footer class="bank-ready-foot">
      <label class="bank-ask-above"><span>Always ask about charges over</span><span class="bank-ask-input"><span aria-hidden="true">$</span><input type="number" inputmode="decimal" min="0" step="1" value="${esc(String(askAbove()))}" data-bank-ask-above aria-label="Always ask about charges over this amount"></span></label>
      ${n > READY_PREVIEW_COUNT ? `<button type="button" class="btn sm quiet" data-bank-ready-toggle aria-expanded="${bank.readyExpanded}">${hidden ? `Show all ${n} (+${hidden} more)` : 'Show fewer'}</button>` : ''}
    </footer>
  </section>`;
}

function waitingList(items) {
  const rows = items.map(item => `<li class="bank-row" data-bank-line="${esc(item.line.id)}">${lineText(item.line)}
      <span class="bank-note"><span class="chip-status gray sm">Waiting</span> This shop usually sends a receipt. ${item.waitDays ? `Asks again in ${item.waitDays} day${item.waitDays === 1 ? '' : 's'} if none comes.` : 'Asks again tomorrow if none comes.'}</span>
      <span class="bank-actions">${bank.deps.findBankReceipt ? `<button type="button" class="btn sm" data-bank-find="${esc(item.line.id)}">Find the receipt</button>` : ''}
        <button type="button" class="btn sm quiet" data-bank-wait-file="${esc(item.line.id)}">File it now${item.suggest?.category ? ` as ${esc(item.suggest.category)}` : ''}</button></span></li>`);
  return renderList('Waiting for a receipt', `These shops usually send a receipt, so a new charge waits up to ${RECEIPT_WAIT_DAYS} days for it instead of being filed twice.`, rows, '', false);
}

function aiLine(ask) {
  const blank = ask.filter(item => !item.suggest && !item.cash && !item.recipient).length;
  let text = '', button = '';
  if (bank.aiBusy) text = '<span class="spinner" aria-hidden="true"></span> Asking AI to guess the charges with no answer yet…';
  else if (bank.aiNote) text = esc(bank.aiNote);
  else if (blank && bank.deps.hasAppAi?.()) { text = `${blank} charge${blank === 1 ? ' has' : 's have'} no guess yet.`; button = '<button type="button" class="btn sm" data-bank-ask-ai>Ask AI to guess</button>'; }
  else if (blank && bank.deps.readAi) text = 'Add a free Google AI key in Settings › AI and receipts, and the app will guess these too.';
  return text ? `<li class="bank-ai-line" role="status"><span>${text}</span>${button}</li>` : '';
}

export function renderDone({ done, unmatched }) {
  return `${done.length ? section('Done', 'In your books.', done.map(doneRow)) : emptyPile('Nothing done yet', 'Charges you answer as business, and charges that match a receipt, land here.')}
    ${unmatched.length ? renderList('Receipts with no charge', 'Paid in cash or with another card.', unmatched.slice(0, 50).map(unmatchedRow), '', false, unmatched.length) : ''}`;
}

export function renderAside({ aside }) {
  if (!aside.length) return emptyPile('Nothing set aside', 'Transfers between your accounts, personal charges and business cash land here.');
  const cash = aside.filter(item => item.as === 'cash');
  return `${cash.length ? `<div class="bank-ready bank-cashbox" role="note"><p><span class="bank-cashbox-label">Cash box</span><strong>${esc(totalOf(cash.map(item => item.line)))}</strong> taken out for the business in these dates. Keep the receipts for what you buy with it.</p></div>` : ''}
    ${section('Set aside', 'These never need a receipt.', aside.map(asideRow))}`;
}
