// What came in by itself and waits to be filed: receipts found in the email or snapped, postage labels, and a cost counted
// twice. The list, its reasons and every answer are the review inbox's own (features/review-inbox.js, lib/review-queue.js).
import { now, on } from '../../lib/actions.js';
import { PICKER_CURRENCIES } from '../../lib/money.js';
import { REVIEW_STATE } from '../../lib/review-queue.js';
import { EXPENSE_CATEGORIES } from '../../features/book-expenses.js';
import { receipts } from '../../features/receipts-door.js';
import { reviewQueueSnapshot } from '../../features/review-inbox.js';
import { postageOrderChoices } from '../../features/shipping-orders.js';
import { S, app, big, btn, choose, clear, esc, ic, list, mark, money, note, pageTop, row, sec, shortDate, sums, to, tool } from './kit.js';

const KIND = { receipt: 'A receipt', label: 'A postage label', double: 'Counted twice?' };
const ICON = { receipt: 'slip', label: 'truck', double: 'layers' };
const press = (/** @type {string} */ what, /** @type {string} */ key) => on.click('phoneReview', what, key);
/** @param {any} d */
const sumOf = (d) => (d && !d.amountUnknown && Number(d.amount) > 0 ? money(Number(d.amount), String(d.currency || 'CAD').toUpperCase()) : '');
const ready = (/** @type {any} */ i) => i.kind === 'receipt' && i.state === REVIEW_STATE.ready;

/** @returns {import('./kit.js').Screen} */
export function receiptsScreen() {
  const snap = reviewQueueSnapshot(), { items, rows } = snap, x = items[0], d = x && rows.get(x.key)?.draft, sure = items.filter(ready).length;
  if (!receipts.module()) void receipts.get().then(() => dispatchEvent(new Event('website-link-changed')), () => {});
  return {
    hd: pageTop('Receipts'),
    bd: `${big(items.length ? `${items.length} to file` : 'All filed', items.length ? 'Check one, and the next comes up' : 'Receipts from your email and photos wait here')}
      ${x ? `<div class="card"><p class="sm">${KIND[x.kind] || ''}${d?.date ? `, ${shortDate(d.date)}` : ''}</p><h2 class="in1">${esc(x.title)}</h2>${sumOf(d) ? `<div class="big mid1 in1">${esc(sumOf(d))}</div>` : `<p class="in1 b6">${esc(x.subtitle || '')}</p>`}${d?.category ? `<p class="sm">${esc(d.category)}</p>` : ''}${x.reasons?.[0] ? `<p class="in1 ${x.state === REVIEW_STATE.needsYou ? 'warn b6' : 'sm'}">${esc(x.reasons[0])}</p>` : ''}
        <div class="acts tight">${x.kind === 'receipt' ? btn('Not one', press('discard', x.key), 'i s') : ''}${btn(ready(x) ? 'Fix it' : 'Look at it', to('receipt', x.key), ready(x) ? 'i w s' : 'k w s')}${ready(x) ? btn('File it', press('file', x.key), 'k w s') : ''}</div></div>` : clear('Nothing waiting', 'Snap one, or add a file.')}
      <div class="acts">${btn(`${ic('camera')}Snap`, to('snap'), 'w')}${sure > 1 ? btn(`File ${sure} that are ready`, press('fileAllReady', ''), 'w') : ''}</div>
      ${items.length > 1 ? sec('After that') + list(items.slice(1, 60).map((i) => { const e = rows.get(i.key)?.draft; return row({ t: i.title, d: i.state === REVIEW_STATE.ready ? e?.category || 'Ready to file' : i.reasons?.[0] || i.subtitle || '', warn: i.state === REVIEW_STATE.needsYou, pic: mark(ICON[i.kind] || 'slip'), end: esc(sumOf(e)), act: to('receipt', i.key) }); })) : ''}
      ${sec('Also here')}<div class="apps">${app('Every receipt', 'grid', to('page', 'receipts'))}${app('Look in Gmail', 'mail', to('page', 'receipts'))}${app('Several at once', 'layers', tool('receipts-many'))}</div>`,
  };
}

/** A box that saves into the waiting receipt as soon as it is left. @param {string} key @param {string} name @param {string} label @param {string} value @param {string} more */
const into = (key, name, label, value, more = '') => `<label class="fld"><span>${label}</span><input autocomplete="off" ${on.change('phoneReviewField', key, name, now('value'))} value="${esc(value)}" ${more}></label>`;
const intoOne = (/** @type {string} */ key, /** @type {string} */ name, /** @type {string} */ label, /** @type {[string, string][]} */ list, /** @type {string} */ value) => `<label class="fld"><span>${label}</span><select ${on.change('phoneReviewField', key, name, now('value'))}>${value ? '' : '<option value="" selected disabled>Choose one</option>'}${list.map(([v, t]) => `<option value="${esc(v)}"${v === value ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select></label>`;
const same = (/** @type {string[]} */ l) => /** @type {[string, string][]} */ ([...new Set(l.filter(Boolean))].map((x) => [x, x]));

/** What a receipt is when it belongs to a subscription or a postage label. @param {any} item @param {string} key */
function questions({ subscription: sub, shippo }, key) {
  const out = [];
  if (sub?.choosable) out.push(intoOne(key, 'subscriptionId', 'Which subscription is it for?', sub.choices.map((/** @type {any} */ c) => [c.subId, c.label]), sub.ambiguous ? '' : sub.subId));
  if (sub?.needsAnswer) {
    const o = [['keep', `Proof for that charge, and keep ${sub.chargeMoney}`], sub.amountDiffers && ['receipt', `Proof, and it was ${sub.receiptMoney} this time`], sub.canChangePrice && ['price', `Proof, and it costs ${sub.receiptMoney} from now on`], ['separate', 'A separate purchase']].filter((x) => !!x);
    out.push(`<p class="b6 pad">What is it?</p>${o.map(([v, t]) => `<button type="button" class="pick" ${on.click('phoneReviewField', key, 'subscriptionAmount', v)} aria-pressed="${sub.answer === v}"><span class="box">${ic('check')}</span><span class="m b6">${esc(t)}</span></button>`).join('')}`);
  }
  if (shippo && (shippo.needsChoice || shippo.manual || shippo.candidates.length > 1)) {
    const has = new Set(shippo.selectedRefs || []);
    out.push(`<p class="b6 pad">${shippo.candidates.length ? 'Which postage label is it for?' : 'No postage label in your books matches it.'}</p>${shippo.candidates.map((/** @type {any} */ c) => `<button type="button" class="pick" ${on.click('phoneReviewLabel', key, c.ref)} aria-pressed="${has.has(c.ref)}"><span class="box">${ic('check')}</span><span class="m"><span class="b6 blk">${esc(c.desc)}</span><span class="sm blk">${esc(c.date || '')}</span></span><span class="num b6">${esc(c.money)}</span></button>`).join('')}`);
  }
  return out.join('');
}

/** @param {string} key @returns {import('./kit.js').Screen} */
export function receiptScreen(key) {
  const r = reviewQueueSnapshot().rows.get(key);
  if (!r) return { hd: pageTop(''), bd: clear('This one is done', 'Go back for the next.') };
  const { item, draft: d } = r, why = (item.reasons || []).map((/** @type {string} */ x) => note(esc(x), item.state === REVIEW_STATE.needsYou ? 'hot' : '')).join('');
  if (item.kind === 'double') {
    return { hd: pageTop('Counted twice?'), bd: `${big(esc(item.title), esc(item.subtitle || ''))}${why}<div class="card">${sums(item.facts.map((/** @type {any} */ [k, v]) => [esc(k), esc(v)]))}</div>`, ft: btn('They’re different', press('keepApart', key), 'w') + btn('Merge them', press('merge', key), 'k w') };
  }
  if (item.kind === 'label') {
    const orders = postageOrderChoices(), at = `label:${key}`, chosen = S.pick[at] ?? (r.entry?.suggestedOrder || '');
    return {
      hd: pageTop('A postage label'),
      bd: `${big(esc(item.title), esc(item.subtitle || ''))}${why}${item.facts.length ? `<div class="card">${sums(item.facts.map((/** @type {any} */ [k, v]) => [esc(k), esc(v)]))}</div><div class="in1"></div>` : ''}
        ${item.needsAmount ? `<div class="acts">${btn('Put the amount in', tool('label-amount', key), 'w')}</div>` : ''}
        ${item.needsOrder ? `<div class="in1">${choose('Which order was it for?', at, [['', orders.length ? 'Choose an order' : 'No website orders yet'], ...orders.map((o) => /** @type {[string, string]} */ ([o.number, `${o.number}, ${o.name}`]))], chosen)}</div><div class="acts">${btn('Not a website order', press('setAside', key), 'w s')}${btn('The order is missing', tool('label-order', key), 'w s')}</div>` : ''}
        ${item.needsAmount ? `<div class="acts">${btn('Take this label away', press('removeLabel', key), 'w s')}</div>` : ''}`,
      ft: item.needsOrder ? btn('It goes with this order', on.click('phoneReviewOrder', key, chosen), 'k w', !chosen) : '',
    };
  }
  const code = String(d?.currency || 'CAD').toUpperCase(), missing = d?.amountUnknown || !(Number(d?.amount) > 0), sub = item.subscription, shippo = item.shippo;
  const urls = (Array.isArray(d?.receiptUrls) && d.receiptUrls.length ? d.receiptUrls : [d?.receipt]).filter((/** @type {any} */ u) => /^https?:/i.test(String(u || '')));
  const known = new Set(['Vendor', 'Date', 'Amount', 'Category']), facts = item.facts.filter((/** @type {any} */ [k]) => !known.has(k));
  const blocked = item.state === REVIEW_STATE.needsYou || !!shippo?.needsChoice, done = sub?.covered || shippo?.status === 'already-attached' || (item.duplicate && !sub && !shippo);
  return {
    hd: pageTop(esc(item.title)),
    bd: `${item.attachError ? note(`It couldn’t be filed yet. ${esc(item.attachError)}`, 'hot') : why || note('Everything is filled in, and nothing in your books matches it.', 'ok')}
      ${into(key, 'vendor', 'Who you paid', d?.vendor || '')}
      <div class="half">${into(key, 'amount', 'Total', missing ? '' : Number(d.amount).toFixed(2), 'inputmode="decimal"')}${intoOne(key, 'currency', 'In', same([...PICKER_CURRENCIES, code]), code)}</div>
      ${into(key, 'date', 'The day on it', d?.date || '', 'type="date"')}
      ${intoOne(key, 'category', 'What for', same([...EXPENSE_CATEGORIES, d?.category]), d?.category || '')}
      ${questions(item, key)}
      ${facts.length || urls.length ? sec('On the receipt') : ''}${facts.length ? `<div class="card">${sums(facts.map((/** @type {any} */ [k, v]) => [esc(k), esc(v)]))}</div>` : ''}${urls.length ? list(urls.map((/** @type {string} */ u) => `<a class="row wr lo" href="${esc(u)}" target="_blank" rel="noopener noreferrer">${ic('slip')}<span class="m t">See the receipt</span>${ic('link', 'g')}</a>`)) : ''}
      <div class="acts">${sub && !sub.needsAnswer ? btn('It’s a separate purchase', press('separate', key), 'w s') : ''}${item.separateFrom ? btn(`It’s part of ${esc(item.separateFrom)}`, press('unseparate', key), 'w s') : ''}${shippo ? btn('It’s a separate charge', press('shippoSeparate', key), 'w s') : ''}${item.separateFromShippo ? btn('Match it to a label', press('shippoUnsplit', key), 'w s') : ''}</div>`,
    ft: btn('Not needed', press('discard', key), 'w') + btn(done ? 'I have it already' : sub || shippo ? 'Keep as proof' : 'File it', press('file', key), 'k w', blocked),
  };
}
