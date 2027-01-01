// The rows of the page: one charge with its guess, its answers and its match.
import { bankWords } from '../lib/bank-enterprise-view.js';
import { appCostSource } from '../lib/bank-ledger.js';
import { bankSourceName } from '../lib/bank-match.js';
import { prettyShop, sameShopText } from '../lib/bank-names.js';
import { reconciledLineMap } from '../lib/bank-reconcile.js';
import { cadenceWord, periodName } from '../lib/bank-recurring.js';
import { recipientLabel, reviewGroupMeta } from '../lib/bank-sort.js';
import { escapeHtml as esc } from '../lib/html.js';
import { letterHtml } from '../lib/letter-tile.js';
import { askAbove, ledgerCosts, totalOf } from './bank-check-sorting.js';
import { ANSWER_WORD, bank, cannotKeep, categories, memoTextOf, money, pendingCat, shortDay } from './bank-check-state.js';
import { trailHtml } from './money-links.js';

const APP_NAMES = { shippo: 'Shippo label', chitchats: 'Chit Chats label', canadapost: 'Canada Post label' };
const LEVEL_WORD = { sure: 'Sure', likely: 'Likely', guess: 'A guess' };
const LEVEL_TONE = { sure: 'emerald', likely: 'gold', guess: 'amber' };

function guessWords(suggest) {
  if (!suggest) return '';
  if (suggest.as === 'business') return `Business${suggest.category ? ` · ${suggest.category}` : ''}`;
  return ANSWER_WORD[suggest.as] || suggest.as;
}

export function guessNote(suggest, extra = '', { lineId = '', cash = false, compact = false } = {}) {
  if (!suggest) return extra ? `<span class="bank-note">${esc(extra)}</span>` : '';
  const level = suggest.level || (suggest.by === 'rule' ? 'sure' : 'likely');
  const why = suggest.why || (suggest.by === 'rule' ? `Your rule for “${suggest.rule?.match || suggest.rule?.name || ''}”` : 'Your Sorting rules');
  const tip = `${level === 'sure' ? 'Strong history: you answered this the same way before' : level === 'likely' ? 'Some history or your own rules' : 'Little history: check it'} — ${why}${suggest.alt ? ` · or ${suggest.alt}` : ''}`;
  const canPickCat = Boolean(lineId && !cash && suggest.as === 'business' && categories().length);
  const destHtml = canPickCat
    ? `<button type="button" class="bank-cat-trigger" data-bank-diff-cat="${esc(lineId)}" title="Change category">${esc(suggest.category || guessWords(suggest))} <span aria-hidden="true">▾</span></button>`
    : `<span class="bank-guess-as">→ ${esc(guessWords(suggest))}</span>`;
  return `<span class="bank-note bank-guess" title="${esc(tip)}"><span class="chip-status ${LEVEL_TONE[level]} sm">${esc(LEVEL_WORD[level])}</span>
    ${destHtml}${compact ? '' : `<span class="bank-why">${esc(why)}${suggest.alt ? ` · or ${esc(suggest.alt)}` : ''}</span>`}${extra ? `<span class="bank-why bank-why-extra">${esc(extra)}</span>` : ''}</span>`;
}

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

export function comboRow({ line, expenses }) {
  const list = expenses.map(e => `${e.vendor || e.desc || 'Receipt'} · ${money(Number(e.amount), e.currency)} · ${shortDay(e.date)}`);
  return `<li class="bank-row" data-bank-line="${esc(line.id)}">${lineText(line)}
    <div class="bank-match"><span class="bank-match-receipt">${expenses.length} receipts add up to this charge</span>
      <ul class="bank-match-list">${list.map(t => `<li>${esc(t)}</li>`).join('')}</ul></div>
    <span class="bank-actions"><button type="button" class="btn sm gold" data-bank-combo="${esc(line.id)}" data-ids="${esc(expenses.map(e => String(e.id)).join(','))}">That’s it</button>
      <button type="button" class="btn sm quiet" data-bank-combo-no="${esc(line.id)}">Not these</button></span></li>`;
}

export function partRow({ expense, lines }) {
  const receipt = `${expense.vendor || expense.desc || 'Receipt'} · ${money(Number(expense.amount), expense.currency)} · ${shortDay(expense.date)}`;
  return `<li class="bank-row">
    <span class="bank-line"><strong class="bank-shop">${esc(receipt)}</strong><span class="bank-meta">One receipt, paid in ${lines.length} charges</span></span>
    <span class="bank-amount">${esc(money(Number(expense.amount), expense.currency))}</span>
    <div class="bank-match"><ul class="bank-match-list">${lines.map(l => `<li>${esc(`${l.description || 'Charge'} · ${money(l.amount, l.currency)} · ${shortDay(l.date)}`)}</li>`).join('')}</ul></div>
    <span class="bank-actions"><button type="button" class="btn sm gold" data-bank-part="${esc(String(expense.id))}" data-lines="${esc(lines.map(l => l.id).join(','))}">That’s it</button>
      <button type="button" class="btn sm quiet" data-bank-part-no="${esc(String(expense.id))}" data-lines="${esc(lines.map(l => l.id).join(','))}">Not these</button></span></li>`;
}

export function refundRow({ refund, charge }) {
  return `<li class="bank-row">
    <span class="bank-line"><strong class="bank-shop">${esc(refund.description || 'Money back')}</strong><span class="bank-meta">${esc(shortDay(refund.date))} · ${esc(where(refund))}</span></span>
    <span class="bank-amount bank-amount-in">+${esc(money(-refund.amount, refund.currency))}</span>
    <div class="bank-match"><span class="bank-match-receipt">Gives back the ${esc(shortDay(charge.date))} charge · ${esc(money(charge.amount, charge.currency))}</span></div>
    <span class="bank-actions"><button type="button" class="btn sm gold" data-bank-refund="${esc(charge.id)}" data-refund="${esc(refund.id)}">Yes, take the cost out</button>
      <button type="button" class="btn sm quiet" data-bank-refund-no="${esc(charge.id)}" data-refund="${esc(refund.id)}">Not a refund</button></span></li>`;
}

export function section(title, hint, rows, count = rows.length) {
  return `<section class="bank-section">
    <header class="bank-section-head"><h4>${esc(title)} <span class="bank-count">${count}</span></h4>${hint ? `<p>${esc(hint)}</p>` : ''}</header>
    <ul class="bank-rows">${rows.join('')}</ul>
  </section>`;
}

export function sectionWithAction(title, hint, rows, actionHtml = '', count = rows.length) {
  return `<section class="bank-section">
    <header class="bank-section-head bank-section-head-cta">
      <div class="bank-ready-head-copy"><h4>${esc(title)} <span class="bank-count">${count}</span></h4>${hint ? `<p>${esc(hint)}</p>` : ''}</div>
      ${actionHtml}
    </header>
    <ul class="bank-rows">${rows.join('')}</ul>
  </section>`;
}

export function emptyPile(title, text) {
  return `<div class="bank-empty bank-empty-pile"><p class="bank-hello-title">${esc(title)}</p><p class="finder-note">${esc(text)}</p></div>`;
}

export function renderList(title, hint, rows, empty, open, count = rows.length) {
  return `<details class="finder-failures bank-list" ${open ? 'open' : ''}>
    <summary><span class="finder-failures-sum">${esc(title)} <span class="bank-count">${count}</span></span>${hint ? `<span class="finder-failures-hint">${esc(hint)}</span>` : ''}</summary>
    ${rows.length ? `<ul class="bank-rows">${rows.join('')}</ul>` : `<p class="finder-note bank-list-note">${esc(empty)}</p>`}
  </details>`;
}

function where(line) {
  return line.account || (line.source.startsWith('bank:') ? line.source.slice(5) : 'Statement file');
}

export function lineText(line, meta = '') {
  const raw = line.description || 'Charge';
  const pretty = prettyShop(raw) || raw;
  const bankText = sameShopText(raw, pretty) || !bankWords(raw, pretty) ? '' : ` · ${esc(raw)}`;
  const memo = memoTextOf(line.id);
  const memoBit = memo ? ` · Memo: ${esc(memo)}` : '';
  const locked = reconciledLineMap(bank.data.reconciliations).get(String(line.id));
  const reconChip = locked ? '<span class="chip-status emerald sm bank-recon-badge" title="Locked in reconciliation">R</span>' : '';
  return `<span class="bank-line has-letter"><input type="checkbox" class="bank-row-chk" data-bank-select="${esc(line.id)}" aria-label="Select ${esc(pretty)}" ${bank.selectedIds.has(line.id) ? 'checked' : ''}>${letterHtml(pretty)}
      <strong class="bank-shop" title="${esc(raw)}">
        <span class="bank-shop-text">${esc(pretty)}${reconChip ? ` ${reconChip}` : ''}</span>
      </strong>
      <span class="bank-meta">${meta || `${esc(shortDay(line.date))} · ${esc(where(line))}${bankText}${memoBit}`}</span>
    </span>
    <span class="bank-amount">${esc(money(line.amount, line.currency))}</span>`;
}

const choicesFor = cash => (cash ? ['cash', 'personal'] : ['personal', 'business', 'transfer']);

function answerButtons(line, pick = '', cash = false, { noReceipt = false, extra = '' } = {}) {
  const choices = choicesFor(cash);
  const name = esc(line.description || 'this charge');
  const menuOpen = bank.openMenuId === line.id;
  const moreMenu = `<span class="bank-menu-wrap">
    <button type="button" class="btn sm quiet bank-menu-trigger" data-bank-menu-toggle="${esc(line.id)}" aria-expanded="${menuOpen}" aria-haspopup="menu" aria-label="More actions for ${name}">⋯</button>
    ${menuOpen ? `<div class="bank-more-menu" role="menu" aria-label="More actions">
      ${cash ? '' : `<button type="button" class="bank-menu-item" role="menuitem" data-bank-split="${esc(line.id)}">Split business / personal…</button>`}
      ${cash ? '' : `<button type="button" class="bank-menu-item" role="menuitem" data-bank-inspect="${esc(line.id)}" data-bank-open-split="1">Multi-category / Book split…</button>`}
      ${!cash && categories().length ? `<button type="button" class="bank-menu-item" role="menuitem" data-bank-diff-cat="${esc(line.id)}">Change category…</button>` : ''}
      ${noReceipt && bank.deps.findBankReceipt ? `<button type="button" class="bank-menu-item" role="menuitem" data-bank-find="${esc(line.id)}">Find the receipt</button>` : ''}
      <button type="button" class="bank-menu-item bank-menu-sep" role="menuitem" data-bank-inspect="${esc(line.id)}">Details / Match…</button>
    </div>` : ''}
  </span>`;
  if (pick && choices.includes(pick)) {
    const others = choices.filter(as => as !== pick);
    return `<span class="bank-actions bank-actions-pick">
      <button type="button" class="btn sm gold bank-file-guess" data-bank-answer="${pick}" data-line="${esc(line.id)}">File as ${ANSWER_WORD[pick].toLowerCase()}</button>
      <span class="bank-answers bank-seg" role="group" aria-label="Or answer ${name} differently">
        ${others.map(as => `<button type="button" class="bank-seg-btn" data-bank-answer="${as}" data-line="${esc(line.id)}">${ANSWER_WORD[as]}</button>`).join('')}
      </span>${moreMenu}${extra}
    </span>`;
  }
  return `<span class="bank-actions">
    <span class="bank-answers bank-seg" role="group" aria-label="What is ${name}?">
      ${choices.map(as => `<button type="button" class="bank-seg-btn" data-bank-answer="${as}" data-line="${esc(line.id)}">${ANSWER_WORD[as]}</button>`).join('')}
    </span>${moreMenu}${extra}
  </span>`;
}

function categoryStrip(id, suggest) {
  if (bank.catFor !== id) return '';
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

function usualCategories() {
  const count = new Map();
  for (const e of ledgerCosts()) if (e?.cat) count.set(e.cat, (count.get(e.cat) || 0) + 1);
  const known = new Set(categories());
  return [...count.entries()].filter(([c]) => known.has(c) && c !== 'Other').sort((a, b) => b[1] - a[1]).map(([c]) => c);
}

function splitForm(line) {
  if (bank.splitOpen !== line.id) return '';
  return `<span class="bank-split">
    <label class="bank-rule-field"><span>Business part of ${esc(money(line.amount, line.currency))}</span>
      <input type="number" inputmode="decimal" step="0.01" min="0.01" max="${esc((line.amount - 0.01).toFixed(2))}" data-bank-split-amount="${esc(line.id)}" placeholder="e.g. ${esc((line.amount / 2).toFixed(2))}"></label>
    <button type="button" class="btn sm gold" data-bank-split-save="${esc(line.id)}">File the business part</button>
    <button type="button" class="btn sm quiet" data-bank-inspect="${esc(line.id)}" data-bank-open-split="1">Multi-category / Book split…</button>
    <button type="button" class="btn sm quiet" data-bank-split-cancel>Cancel</button>
  </span>`;
}

function repeatNote(item, series) {
  const found = item && !item.cash && !item.recipient && bank.deps.addSubscriptionFromBank ? series?.get(item.line.id) : null;
  if (!found) return '';
  const word = cadenceWord(found.cadence).toLowerCase();
  return `<span class="bank-repeat"><span class="bank-repeat-text"><span class="chip-status gold sm">↻ ${esc(cadenceWord(found.cadence))}</span> Looks like a ${esc(word === 'monthly' ? 'monthly' : 'regular')} bill: ${found.count} charge${found.count === 1 ? '' : 's'} since ${esc(shortDay(found.first))}.</span>
    <button type="button" class="btn sm" data-bank-make-sub="${esc(item.line.id)}">Make it a ${esc(word === 'monthly' ? 'monthly' : 'recurring')} bill</button></span>`;
}

export function groupRow(group, series) {
  const { items, key } = group;
  const first = items[0];
  const label = first.recipient ? group.label : prettyShop(group.label) || group.label;
  const cash = items.every(item => item.cash);
  const picks = new Set(items.map(item => item.suggest?.as || ''));
  const pick = picks.size === 1 ? [...picks][0] : '';
  const gMeta = reviewGroupMeta(group);
  const dateSpan = gMeta.minDate && gMeta.maxDate && gMeta.minDate !== gMeta.maxDate
    ? `${esc(shortDay(gMeta.minDate))} – ${esc(shortDay(gMeta.maxDate))}`
    : esc(shortDay(gMeta.maxDate || first.line.date));
  const meta = `${dateSpan} · one answer files all ${items.length}`;
  const allSelected = items.every(item => bank.selectedIds.has(item.line.id));
  const kbCls = items.some(item => item.line.id === bank.activeLineId) ? ' is-kb-focus' : '';
  return `<li class="bank-row bank-group${kbCls}" data-bank-group="${esc(key)}">
    <span class="bank-line has-letter"><input type="checkbox" class="bank-row-chk" data-bank-select-group="${esc(key)}" aria-label="Select all ${items.length} charges from ${esc(label || 'this shop')}" ${allSelected ? 'checked' : ''}>${letterHtml(label || 'Charges')}
      <strong class="bank-shop">
        <span class="bank-shop-text">${esc(label || 'Charges')} <span class="chip-status gray sm">${items.length} charges</span></span>
      </strong>
      <span class="bank-meta">${meta}</span>
    </span>
    <span class="bank-amount">${esc(totalOf(items.map(item => item.line)))}</span>
    ${first.recipient ? `<span class="bank-note">E-transfers to ${esc(recipientLabel(first.recipient))}. Your answer is remembered for the next ones.</span>` : guessNote(first.suggest, '', { compact: true })}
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

export function reviewRow(item, series = null) {
  const { line, suggest, recipient, cash } = item;
  let note = '';
  if (cash) note = 'Cash withdrawal. Business cash goes in your cash box, not your expenses.';
  else if (recipient) note = `E-transfer to ${recipientLabel(recipient)}. Your answer is remembered for the next ones.`;
  else if (item.noReceipt) note = 'This shop usually sends a receipt, and none came.';
  else if (item.held === 'amount') note = `Over ${money(askAbove(), line.currency)}, so the app asks first.`;
  else if (item.why) note = `${item.why}.`;
  const kbCls = bank.activeLineId === line.id ? ' is-kb-focus' : '';
  return `<li class="bank-row bank-row-review${kbCls}" data-bank-line="${esc(line.id)}">${lineText(line)}
    ${guessNote(suggest, note, { lineId: line.id, cash, compact: true })}
    ${repeatNote(item, series)}${answerButtons(line, suggest?.as || '', cash, { noReceipt: Boolean(item.noReceipt) })}${categoryStrip(line.id, suggest)}${splitForm(line)}</li>`;
}

export function billRow({ line, bill }) {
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

function statusOf(item) {
  const { as, by, rule, recipient } = item;
  const reason = by === 'recipient' ? `You said e-transfers to ${recipientLabel(recipient)} are ${(ANSWER_WORD[as] || '').toLowerCase()}`
    : by === 'rule' ? `Your rule for “${rule.match || rule.name || ''}”`
      : by === 'pair' ? 'The money arrived in another of your accounts'
        : by === 'bank' ? 'Your bank calls it a transfer or card payment'
          : as === 'none' ? 'Your earlier choice' : 'Your answer';
  if (as === 'business' && item.expense && !item.split && !item.multiSplit && appCostSource(item.expense) && item.expense.bankLine !== item.line.id) {
    const fee = item.line.amount - Number(item.expense.amount);
    const extra = fee > 0.05 ? ` The ${money(fee, item.line.currency)} difference is the card's foreign-transaction fee.` : '';
    return { tone: 'emerald', label: `✓ Paid a ${APP_NAMES[appCostSource(item.expense)]}`, text: `Counted once, as the label already in your ledger.${extra}` };
  }
  if (as === 'business') {
    if (item.multiSplit && item.splitRows?.length) {
      const splitLabel = item.filed ? `✓ In ledger · ${item.splitRows.length} splits` : `● Filing ${item.splitRows.length} splits…`;
      const summary = item.splitRows.map(s => `${s.cat || 'Other'} (${money(s.amount, item.line.currency)})`).join(', ');
      return { tone: item.filed ? 'emerald' : 'amber', label: splitLabel, text: summary };
    }
    const tone = item.expense ? 'emerald' : item.filed ? 'gray' : 'amber';
    const label = item.expense ? `✓ In ledger · ${item.expense.cat || item.category || 'Other'}` : item.filed ? 'Taken out of the ledger' : '● Filing…';
    const text = item.split ? `${money(item.amount, item.line.currency)} of ${money(item.line.amount, item.line.currency)} is business, the rest personal.`
      : item.expense ? `${reason}.` : `Business, ${ledgerText(item)}.`;
    return { tone, label: item.split && item.expense ? `✓ ${money(item.amount, item.line.currency)} in ledger` : label, text };
  }
  if (as === 'copy') {
    const other = bank.data.lines.find(l => l && l.id === item.of);
    const whereName = other ? (other.account || bankSourceName(other.source)) : 'another list';
    return { tone: 'gray', label: 'Same charge twice', text: `This charge is also here from ${whereName}${other ? ` (${shortDay(other.date)})` : ''}, so it is counted once, there.` };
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
  const inspectBtn = `<button type="button" class="btn sm quiet" data-bank-inspect="${esc(item.line.id)}">Details</button>`;
  return `<li class="bank-row" data-bank-line="${esc(item.line.id)}">${lineText(item.line)}
    <div class="bank-note"><span class="chip-status ${status.tone} sm">${esc(status.label)}</span> ${esc(status.text)}${trail}</div>
    <span class="bank-actions bank-actions-quiet">${inspectBtn}${extra}${backButton(item.line)}</span></li>`;
}

export function doneRow(item) {
  if (item.as === 'receipt') return matchRow(item, false);
  const find = bank.deps.findBankReceipt && item.as === 'business' && !item.split && item.expense?.bankLine === item.line.id
    ? `<button type="button" class="btn sm" data-bank-find="${esc(item.line.id)}">Find the receipt</button>` : '';
  return statusRow(item, find);
}

export function asideRow(item) { return statusRow(item); }

export function matchRow({ line, expense, expenses, why, subscription, combo, part }, ask) {
  const short = subscription ? 'Your subscription in the ledger, at a slightly different amount. If it is, the charge is not filed twice.' : why;
  const receipt = combo ? expenses.map(e => `${e.vendor || e.desc || 'Receipt'} ${money(Number(e.amount), e.currency)}`).join(' + ')
    : `${expense.vendor || expense.desc || 'Receipt'} · ${money(Number(expense.amount), expense.currency)} · ${shortDay(expense.date)}`;
  if (combo || part) {
    return `<li class="bank-row" data-bank-line="${esc(line.id)}">${lineText(line)}
      <div class="bank-match"><span class="bank-match-receipt"><span class="chip-status emerald sm">✓ ${combo ? 'Receipts' : 'Part of a receipt'}</span> ${esc(receipt)}</span><span class="bank-meta">${esc(short)}</span>${ledgerTrail(expense, 'Open the receipt in your ledger')}</div>
      <span class="bank-actions bank-actions-quiet"><button type="button" class="btn sm quiet" data-bank-undo-${combo ? 'combo' : 'part'}="${esc(line.id)}">Undo</button></span></li>`;
  }
  const undo = bank.data.links[line.id] && bank.data.links[line.id] !== 'nomatch';
  return `<li class="bank-row" data-bank-line="${esc(line.id)}">${lineText(line)}
    <div class="bank-match"><span class="bank-match-receipt">${ask ? '' : '<span class="chip-status emerald sm">✓ Receipt</span> '}${esc(receipt)}</span><span class="bank-meta">${esc(short)}</span>${ledgerTrail(expense, ask ? 'See this receipt in your ledger' : 'Open the receipt in your ledger')}</div>
    ${ask ? `<span class="bank-actions"><button type="button" class="btn sm gold" data-bank-confirm="${esc(line.id)}" data-expense="${esc(expense.id)}">That’s it</button>
      <button type="button" class="btn sm quiet" data-bank-reject="${esc(line.id)}">Not this one</button></span>`
    : (undo ? `<span class="bank-actions bank-actions-quiet"><button type="button" class="btn sm quiet" data-bank-undo="${esc(line.id)}">Undo</button></span>` : '')}</li>`;
}

export function unmatchedRow(expense) {
  return `<li class="bank-row"><span class="bank-line"><strong class="bank-shop">${esc(expense.vendor || expense.desc || 'Receipt')}</strong><span class="bank-meta">${esc(shortDay(expense.date))}</span></span>
    <span class="bank-amount">${esc(money(Number(expense.amount), expense.currency))}</span></li>`;
}
