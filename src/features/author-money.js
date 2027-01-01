// Money an author is holding, as each side sees it: the author's "Money to send to your publisher" banner with its Pay buttons
// and thank-you, and the publisher's list of sales awaiting transfer. The links are made in author-links.js; what a payment does
// to the books is in author-settling.js.
import { activeBook, getBook, getState } from '../core/store.js';
import {
  authorSettlementDue, ensureTransferLinks, payableTransfers, settlementLinkFor, transferBundleFor, transferPayUrl,
} from './author-links.js';
import { on } from '../lib/actions.js';
import { localDay } from '../lib/calendar-day.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { confirmDialog } from '../lib/modal.js';
import { fmt, fmtD, isDirectToArtistSale, roundCents, transferAmount, transferQtyLabel } from '../lib/money.js';
import { payLinkLetter } from '../lib/pay-link-letter.js';
import { readJson, storageRemove, writeJson } from '../data/device.js';
import { settleByHandMenu } from '../lib/settle-up-view.js';
import { switchTab } from '../core/navigation.js';
import { $ } from '../lib/dom.js';
import { isAuthor, isPublisherSession } from '../core/session.js';
import { showToast } from '../lib/toast.js';
import { getReconStripeKey } from '../core/stripe-memory.js';
import { screens } from '../core/screens.js';

// ── What this device knows was paid

// Per-device memory of "Stripe confirmed this payment" (Stripe's redirect back
// after a successful payment) so an author who has paid isn't shown the same
// Pay button again while the publisher's app catches up. Expires after 3 days.
// v2: only Stripe's post-payment redirect writes here (v1 counted a mere tap).
const PAID_TAP_KEY = 'lm-author-paid-v2';
const PAID_TAP_TTL = 3 * 86400000;
function readPaidTaps() {
  return readJson(PAID_TAP_KEY, {});
}
function recentlyPaidTransfer(id) {
  const at = readPaidTaps()[String(id)];
  return !!at && Date.now() - at < PAID_TAP_TTL;
}
function notePaidTransfer(id, alsoIds = []) {
  const taps = readPaidTaps();
  const now = Date.now();
  [id, ...alsoIds].forEach(x => { taps[String(x)] = now; });
  for (const k of Object.keys(taps)) if (now - taps[k] > PAID_TAP_TTL) delete taps[k];
  writeJson(PAID_TAP_KEY, taps);
  setTimeout(() => { try { renderArtistTransfers(); } catch (_) { /* app still loading */ } }, 400);
}

// Stripe redirects here after a successful payment (?transfer_paid=id.id).
// Remember those sales as paid on this device and tidy the address bar.
function consumeTransferPaidReturn() {
  let params;
  try { params = new URLSearchParams(location.search); } catch (_) { return; }
  const raw = params.get('transfer_paid');
  if (!raw) return;
  const ids = raw.split('.').map(x => x.trim()).filter(Boolean);
  if (ids.length) {
    notePaidTransfer(ids[0], ids.slice(1));
    setTimeout(() => showThanksPopup({ stamp: 'Paid', title: 'Payment sent!', body: 'Stripe has your payment. Your publisher’s app will mark it received shortly — nothing more to do.' }), 1200);
  }
  params.delete('transfer_paid');
  const q = params.toString();
  try { history.replaceState(null, '', `${location.pathname}${q ? `?${q}` : ''}${location.hash}`); } catch (_) { /* old browser */ }
}

/** Once, as the app starts: pick up a payment Stripe has just sent the author back from. */
export function startAuthorMoney() {
  storageRemove('lm-author-paid-taps');
  consumeTransferPaidReturn();
  // The return lands in the tab Stripe opened; refresh any other open tab too.
  window.addEventListener('storage', e => { if (e.key === PAID_TAP_KEY) { try { renderArtistTransfers(); } catch (_) { /* still loading */ } } });
}

// The author paid a settle-up link on this device and the publisher's app
// hasn't recorded it yet. Matched on any settle-up payment, not on this amount:
// a new sale changes the amount, and a fresh Pay button then would invite them
// to pay twice. A settlement or receipt written after the payment absorbs it.
function unrecordedSettlementPayment(s) {
  let tapAt = 0;
  for (const [k, at] of Object.entries(readPaidTaps())) {
    if (k.startsWith('settle-') && Date.now() - at < PAID_TAP_TTL) tapAt = Math.max(tapAt, at);
  }
  if (!tapAt) return false;
  let absorbedAt = Number(s?.transferReceipts?.[0]?.at) || 0;
  for (const p of s?.artistPayouts || []) {
    if (p.settlement && !p.voided) absorbedAt = Math.max(absorbedAt, Number(p.recordedAt) || 0);
  }
  return tapAt > absorbedAt;
}

// What the author's money card offers for a net payment that is theirs to
// make: the exact-amount link, and whether they have just paid it.
export function settlementPayState(s, due) {
  return { link: settlementLinkFor(s, due), paid: !!due?.payable && unrecordedSettlementPayment(s) };
}

// ── The thank-you

// Most recent "publisher received your payment" within the last 14 days.
function latestTransferReceipt(s) {
  const r = Array.isArray(s?.transferReceipts) ? s.transferReceipts[0] : null;
  return r && Date.now() - Number(r.at) < 14 * 86400000 ? r : null;
}
// Pop a one-time thank-you on the author's device the first time it sees a receipt.
const RECEIPT_SEEN_KEY = 'lm-author-receipts-seen';
function announceTransferReceipt(r, cur) {
  let seen = [];
  seen = readJson(RECEIPT_SEEN_KEY, []);
  if (!Array.isArray(seen) || seen.includes(r.chargeId)) return;
  seen = [r.chargeId, ...seen].slice(0, 30);
  writeJson(RECEIPT_SEEN_KEY, seen);
  showThanksPopup({
    stamp: 'Received',
    date: fmtD(localDay(r.at)),
    title: 'Thank you!',
    amount: fmt(r.amount, cur),
    body: `Your publisher has your payment${r.count ? ` for ${r.count} ${r.count === 1 ? 'sale' : 'sales'}` : ''}. Nothing more to send.`,
  });
}

// Riso thank-you card: a stamped paper slip over the page. One at a time;
// Esc, the button or a click outside closes it, and focus returns to where it was.
function showThanksPopup({ stamp = 'Paid', date = '', title = 'Thank you!', amount = '', body = '' } = {}) {
  document.getElementById('thanks-riso')?.remove();
  const back = /** @type {HTMLElement | null} */ (document.activeElement);
  const wrap = document.createElement('div');
  wrap.className = 'overlay thanks-overlay';
  wrap.id = 'thanks-riso';
  wrap.innerHTML = `<div class="thanks-riso" role="dialog" aria-modal="true" aria-labelledby="thanks-riso-title" aria-describedby="thanks-riso-body">
      <div class="thanks-stamp" aria-hidden="true"><span>${escapeHtml(stamp)}${date ? `<small>${escapeHtml(date)}</small>` : ''}</span></div>
      <h2 class="thanks-title" id="thanks-riso-title">${escapeHtml(title)}</h2>
      ${amount ? `<div class="thanks-sum">${escapeHtml(amount)}</div>` : ''}
      <p class="thanks-body" id="thanks-riso-body">${escapeHtml(body)}</p>
      <button type="button" class="btn gold lg thanks-close">Lovely, close</button>
    </div>`;
  const close = () => {
    wrap.remove();
    document.removeEventListener('keydown', onKey);
    try { back?.focus?.(); } catch (_) { /* element gone */ }
  };
  const onKey = e => { if (e.key === 'Escape') close(); };
  const closeButton = /** @type {HTMLElement} */ (wrap.querySelector('.thanks-close'));
  wrap.addEventListener('click', e => { if (e.target === wrap) close(); });
  closeButton.addEventListener('click', close);
  document.addEventListener('keydown', onKey);
  document.body.appendChild(wrap);
  closeButton.focus();
}

// ── The link the publisher pays the author back through

// Publisher → author: "please add the link I should pay you back through".
// Opens an email with plain steps and a link that drops the author straight
// onto the payment-link box; falls back to copying the message.
export function askAuthorForPayLink() {
  const book = getBook();
  const { subject, body } = payLinkLetter(book);
  const to = (book.authorEmail || '').trim();
  if (to) {
    window.location.href = `mailto:${encodeURIComponent(to)}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`;
    return;
  }
  const done = () => showToast('No author email saved for this book — message copied, paste it to them', 'warn', 5000);
  if (navigator.clipboard?.writeText) navigator.clipboard.writeText(`${subject}\n\n${body}`).then(done).catch(() => showToast('Add the author’s email in the book settings to send this', 'warn', 5000));
  else showToast('Add the author’s email in the book settings to send this', 'warn', 5000);
}

// Author arrived from that email (?setup=paylink): open Expenses and put the
// cursor in the payment-link box, then tidy the address bar.
export function openPayLinkSetupIfAsked() {
  let params;
  try { params = new URLSearchParams(location.search); } catch (_) { return; }
  if (params.get('setup') !== 'paylink') return;
  params.delete('setup');
  const q = params.toString();
  try { history.replaceState(null, '', `${location.pathname}${q ? `?${q}` : ''}${location.hash}`); } catch (_) { /* old browser */ }
  setTimeout(goToPayLinkSetup, 600);
}

// Author: jump to the "Your payment link" box and put the cursor in it.
export function goToPayLinkSetup() {
  try { switchTab('expenses'); } catch (_) { return; }
  const card = $('artist-payment-link-card');
  const input = $('artist-pay-link-input');
  card?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  input?.focus();
  showToast('Paste your PayPal.me link or Interac email here, then press Save', 'ok', 5000);
}

// Approve an author's direct-to-artist sale straight from its transfer card.
// Confirms first: approving writes the sale into the ledger and stock.
export async function approvePendingTransferSale(subKey) {
  const sub = window.authorSubmissions[activeBook]?.sales?.[subKey];
  if (!sub) { showToast('This sale was already handled', 'warn'); return; }
  let raw = {};
  try { raw = typeof sub.data === 'string' ? JSON.parse(sub.data) : (sub.data || {}); } catch (_) { /* shown generically */ }
  const book = getBook();
  const amt = (Number(raw.qty) || 0) * (Number(raw.price) || 0);
  const ok = await confirmDialog(
    `Approve this sale?\n\n${Number(raw.qty) || '?'} × ${book.title}${amt ? ` · ${fmt(amt, book.currency)}` : ''}${raw.date ? ` · ${fmtD(raw.date)}` : ''}\n\n` +
    'It will be added to your sales and stock, and the author will be asked to send you the money.',
    { okLabel: 'Approve sale' },
  );
  if (!ok) return;
  await window.approveSubmission('sales', subKey);
}

// ── The author's banner

// The author's single place to pay: one headline ("to send now"), then one row per sale with its own action.
const bannerActions = banner => /** @type {HTMLElement | null} */ (banner.querySelector('.metric-banner-actions'));

function openBanner(banner, amount, quiet) {
  banner.style.display = '';
  banner.classList.add('apb-riso');
  banner.classList.toggle('is-due', !quiet); // apricot only when there is money to send
  banner.querySelector('.metric-banner-label').textContent = 'Money to send to your publisher';
  $('apb-amount').textContent = amount;
  $('apb-amount').classList.toggle('is-quiet', quiet);
}

function setBannerPay(url, label, hint) {
  const btn = /** @type {HTMLAnchorElement} */ ($('apb-pay-btn'));
  btn.href = url;
  btn.target = '_blank';
  btn.rel = 'noopener';
  btn.textContent = label;
  btn.onclick = null;
  $('apb-link-hint').textContent = hint;
}

// The author's banner when money runs both ways. One headline — the same net
// figure as the publisher's Settle up panel — one Stripe button for exactly
// that, and the sales listed underneath as what it covers.
function renderAuthorSettlementBanner(banner, s, settle, transfers, cur) {
  const b = settle.balance;
  const money = n => fmt(n, cur);
  const { link, paid } = settlementPayState(s, settle);
  openBanner(banner, settle.payable ? money(b.amount) : 'Nothing to send', !settle.payable);

  let detail;
  if (settle.plan.error) {
    detail = 'Your publisher is checking an earlier payment. Nothing to send until they have.';
  } else if (settle.payable) {
    const parts = [];
    if (b.heldGross > 0) parts.push(`You collected ${money(b.heldGross)} and keep your ${money(b.heldShare)} share`);
    if (b.otherDebt > 0) parts.push(`${parts.length ? 'plus' : 'You owe'} ${money(b.otherDebt)} for other things`);
    if (b.overpaid > 0) parts.push(`plus ${money(b.overpaid)} you were paid ahead of your earnings`);
    if (b.royaltiesOwed > 0) parts.push(`the ${money(b.royaltiesOwed)} your publisher owes you comes off`);
    if (b.expensesOwed > 0) parts.push(`${b.royaltiesOwed > 0 ? 'and so does' : 'the'} ${money(b.expensesOwed)} in expenses they owe you back${b.royaltiesOwed > 0 ? '' : ' comes off'}`);
    detail = `${parts.join(', ')} — so you send ${money(b.amount)}. One payment settles both sides.`;
    detail = detail.charAt(0).toUpperCase() + detail.slice(1);
    if (paid) detail = '✓ Paid — thank you! It clears once your publisher\'s app records it.';
    else if (!link) detail += ' Your payment link is on its way — your publisher\'s app is preparing it.';
  } else if (b.direction === 'to-artist') {
    const collected = money(roundCents(b.publisherHeld + b.otherDebt));
    detail = b.expensesOwed > 0
      ? `Your publisher owes you ${money(b.amount)}: ${b.royaltiesOwed > 0 ? 'your earnings and ' : ''}the ${money(b.expensesOwed)} in expenses they owe you back, less the ${collected} you collected for them. Nothing to send — they'll pay you the difference.`
      : `Your publisher owes you ${money(b.amount)} once the ${collected} you collected for them comes off. Nothing to send — they'll pay you the difference.`;
  } else {
    detail = `What you collected for your publisher and the ${b.expensesOwed > 0 ? 'earnings and expenses' : 'earnings'} they owe you cancel out. Nothing to send.`;
  }
  const waiting = transfers.filter(t => t.status === 'pending');
  if (waiting.length) detail += ` ${waiting.length} more ${waiting.length === 1 ? 'sale' : 'sales'} waiting for your publisher to check — nothing to do yet.`;
  $('apb-detail').textContent = detail;

  const actions = bannerActions(banner);
  const showPay = settle.payable && link && !paid;
  if (actions) actions.style.display = showPay ? '' : 'none';
  if (showPay) setBannerPay(link.url, `Pay ${money(b.amount)}`, 'One payment for both sides · amount filled in');

  const list = $('apb-transfers');
  list.style.display = transfers.length ? '' : 'none';
  draw(list, transferRowsHtml(transfers, (t, amt) => {
    const suffix = amt ? ` · ${money(amt)} collected` : '';
    if (t.status === 'pending') return { suffix, action: '<span class="apb-status">Waiting for your publisher</span>' };
    if (amt == null) return { suffix, action: '<span class="apb-status is-warn">Tell your publisher the price</span>' };
    return { suffix, action: `<span class="apb-status">${settle.payable ? 'Included in the payment above' : 'Settled when your publisher pays you'}</span>` };
  }));
}

// The banner when the author only holds sales money: each sale is paid in full, one by one or all at once.
function renderAuthorTransfersBanner(banner, s, transfers, cur) {
  $('apb-transfers').style.display = '';
  let dueNow = 0, dueCount = 0, waitingTotal = 0, waitingCount = 0, missing = 0;
  for (const t of transfers) {
    const amt = transferAmount(t);
    if (t.status === 'pending') { waitingCount++; waitingTotal += amt || 0; }
    else if (amt == null) missing++;
    else if (amt > 0 && !recentlyPaidTransfer(t.id)) { dueNow += amt; dueCount++; }
  }
  openBanner(banner, dueCount ? fmt(dueNow, cur) : 'Nothing to pay yet', !dueCount);
  const bits = [];
  if (dueCount) bits.push(dueCount === 1 ? 'Tap Pay on the sale below. Stripe opens with the amount filled in.' : `Tap Pay on each of the ${dueCount} sales below. Stripe opens with the amount filled in.`);
  if (waitingCount) bits.push(`${waitingCount} more ${waitingCount === 1 ? 'sale' : 'sales'} (${fmt(waitingTotal, cur)}) waiting for your publisher to check — nothing to do yet.`);
  if (missing) bits.push(`${missing} ${missing === 1 ? 'sale needs' : 'sales need'} a price from you — tell your publisher what the buyer paid.`);
  $('apb-detail').textContent = bits.join(' ');
  // The banner-level button is only "Pay all" — shown when one Stripe link
  // covers every sale due now. Otherwise each sale row carries its own action.
  const actions = bannerActions(banner);
  const bundle = transferBundleFor(s);
  // Any sale in the bundle already paid on its own (or the bundle itself)
  // means "Pay all" would charge part of it twice — so it goes away.
  const payAll = bundle && !payableTransfers(s).some(t => recentlyPaidTransfer(t.id));
  if (actions) actions.style.display = payAll ? '' : 'none';
  if (payAll) {
    setBannerPay(bundle.url, `Pay all ${fmt(bundle.amount, cur)}`, `One payment for all ${bundle.count} sales · amount filled in`);
    $('apb-detail').textContent = `Tap Pay all to send everything in one go, or pay each sale on its own below.` +
      (waitingCount ? ` ${waitingCount} more ${waitingCount === 1 ? 'sale' : 'sales'} waiting for your publisher to check — nothing to do yet.` : '');
  }

  draw($('apb-transfers'), transferRowsHtml(transfers, (t, amt) => {
    if (t.status === 'pending') {
      return { action: `<span class="apb-status">Waiting for your publisher${amt ? ` · ${escapeHtml(fmt(amt, cur))}` : ''}</span>` };
    }
    if (amt == null) return { action: `<span class="apb-status is-warn">Tell your publisher the price</span>` };
    if (recentlyPaidTransfer(t.id)) {
      // Stripe confirmed this payment by sending them back to the app.
      return { action: `<span class="apb-status is-done">✓ Paid — thank you! It clears from this list once your publisher's app records it</span>` };
    }
    // Stripe only: the exact-amount link the publisher's app made. Never
    // the book's general link (which may be PayPal and asks them to type).
    const url = transferPayUrl(t);
    return {
      action: url
        ? `<a class="btn gold apb-pay" href="${escapeHtml(url)}" target="_blank" rel="noopener">Pay ${escapeHtml(fmt(amt, cur))}</a>`
        : `<span class="apb-status">Payment link on its way — your publisher's app is preparing it. Check back soon.</span>`,
    };
  }));
}

// The sale rows under the author's banner: priced sales first, then ones still
// missing a price, then those waiting on the publisher's check. `describe(t, amt)`
// gives each row its status chip (`action`) and any words after the date (`suffix`).
function transferRowsHtml(transfers, describe) {
  const order = t => (t.status === 'pending' ? 2 : transferAmount(t) == null ? 1 : 0);
  return [...transfers].sort((x, y) => order(x) - order(y)).map(t => {
    const amt = transferAmount(t);
    const qty = Number(t.qty);
    const { action, suffix = '' } = describe(t, amt);
    const copies = qty > 0 ? `${qty} ${qty === 1 ? 'copy' : 'copies'} sold` : 'A sale';
    const what = `${copies}${t.date ? ` on ${fmtD(t.date)}` : ''}${suffix}`;
    return `<div class="mbi-row apb-row${t.status === 'pending' ? ' is-pending' : ''}">
      <div class="apb-stamp" aria-hidden="true">${qty > 0 ? `<b>${qty}</b><small>${qty === 1 ? 'copy' : 'copies'}</small>` : '<b>?</b>'}</div>
      <div class="apb-what">${escapeHtml(what)}</div>
      ${action}
    </div>`;
  }).join('');
}

function renderAuthorBanner(banner, s, book, transfers) {
  const cur = book.currency;
  const receipt = latestTransferReceipt(s);
  if (receipt) announceTransferReceipt(receipt, cur);
  // Money running both ways: the author sends one net figure, not each sale.
  const settle = authorSettlementDue(activeBook);
  if (transfers.length === 0 && receipt) {
    // Nothing left to pay and the publisher recently received a payment:
    // close the loop with a thank-you instead of just vanishing.
    openBanner(banner, 'All paid — thank you!', true);
    $('apb-detail').textContent = `Your publisher received ${fmt(receipt.amount, cur)} on ${fmtD(localDay(receipt.at))}. Nothing more to send.`;
    const actions = bannerActions(banner);
    if (actions) actions.style.display = 'none';
    $('apb-transfers').innerHTML = '';
    $('apb-transfers').style.display = 'none';
  } else if (settle && book.profitTiers?.length && !transfers.some(t => t.status === 'pending' || transferAmount(t) == null)) {
    // The money card at the top of the dashboard says it all, Pay button
    // included; this banner only returns for a sale still waiting on the
    // publisher's check or on a price.
    banner.style.display = 'none';
  } else if (settle) {
    renderAuthorSettlementBanner(banner, s, settle, transfers, cur);
  } else if (transfers.length > 0) {
    renderAuthorTransfersBanner(banner, s, transfers, cur);
  } else {
    banner.style.display = 'none';
  }
}

// ── The publisher's list

let _lastTransferSweepKick = 0;

function renderPublisherTransfers(book, allTransfers) {
  const cur = book.currency;
  const sect = $('artist-transfers-sect'), list = $('artist-transfers-list');
  if (!sect) return;
  let transfers = allTransfers;
  // Both sides owe money: the author pays one net figure from Settle up, so a
  // full-price Stripe link per sale would ask for the wrong amount.
  const due = authorSettlementDue(activeBook);
  // On a profit-sharing book the Settle up ledger lists these sales with their
  // own Settle by hand button, so they aren't listed a second time here. Sales
  // still waiting for approval aren't in the ledger and stay.
  if (due && book.profitTiers?.length) {
    const inLedger = new Set((due.plan.transfers || []).map(t => String(t.id)));
    transfers = transfers.filter(t => t.status === 'pending' || !inLedger.has(String(t.id)));
  }
  if (!transfers.length) { sect.style.display = 'none'; return; }
  sect.style.display = '';
  draw(list, transfers.map(t => `
    <div class="pending-card${t.status === 'pending' ? ' is-pending' : ''}">
      <div>
        <div class="pending-card-head">
          <span class="pill amber">⏳ Awaiting transfer</span>
          <span class="pending-card-num">${escapeHtml(t.num)}</span>
          ${t.status === 'pending' ? `<span class="pill gray" style="font-size:12.5px;">Pending Approval</span>` : ''}
        </div>
        <div class="pending-card-meta">${[fmtD(t.date), escapeHtml(t.chan || ''), transferQtyLabel(t)].filter(Boolean).join(' · ')} · <strong class="pending-card-highlight">${transferAmount(t) == null ? 'Amount missing — check this sale' : `${fmt(transferAmount(t), cur)} held`}</strong></div>
        <div class="pending-card-note">${escapeHtml(t.notes) || '—'}</div>
      </div>
      <div class="pending-card-actions">
        ${t.status === 'pending'
      ? (t._subKey
        ? `<button class="btn gold" ${on.click('approvePendingTransferSale', t._subKey)} title="Add this sale to your records. Once approved, the author can pay you for it.">✓ Approve sale</button>`
        : `<button class="btn sm outline" disabled>Approve sale first</button>`)
      : `${due
          ? '<span class="pill gray" title="The author pays one net amount for everything — see Settle up">In Settle up</span>'
          : transferPayUrl(t)
          ? `<span class="pill green" title="The author's Send button opens Stripe with this amount filled in">Stripe link ready</span>`
          : (getReconStripeKey() && transferAmount(t) > 0 ? `<button class="btn sm outline" ${on.click('mintArtistTransferPayLink', t.id)} title="Make a Stripe link for exactly this amount, so the author doesn't have to type it">Make Stripe link</button>` : '')}
             ${settleByHandMenu(t, cur)}`}
      </div>
    </div>`).join(''));
}

export function renderArtistTransfers() {
  const s = getState(), book = getBook();
  const transfers = [...(s.artistTransfers || [])].map(t => ({ ...t, status: 'approved' }));

  // Merge in pending author submissions for BOTH author and publisher views
  const pbSales = window.authorSubmissions[activeBook]?.sales || {};
  Object.keys(pbSales).forEach(k => {
    const raw = (typeof pbSales[k].data === 'string') ? JSON.parse(pbSales[k].data) : pbSales[k].data;
    if (isDirectToArtistSale(raw)) {
      transfers.push({
        ...raw,
        total: (raw.qty || 0) * (raw.price || 0),
        status: 'pending', // Flagged as pending approval
        _subKey: k,
      });
    }
  });

  // Authors pay from the banner; the panel below is the publisher's desk, so
  // there is never a second, competing pay button.
  const banner = $('author-payment-banner');
  if (isAuthor()) {
    if (banner) renderAuthorBanner(banner, s, book, transfers);
    const sect = $('artist-transfers-sect');
    if (sect) sect.style.display = 'none';
    return;
  }
  if (banner) banner.style.display = 'none';

  // Publisher with Stripe connected: make any missing/outdated author links in
  // the background, so authors always get a Stripe button with the amount set.
  if (isPublisherSession() && getReconStripeKey()) {
    ensureTransferLinks(activeBook);
    // Payments may be waiting in Stripe: check now rather than at the next
    // 5-minute tick (throttled so re-renders don't hammer Stripe).
    if ((s.artistTransfers || []).some(t => t.payUrl) && Date.now() - _lastTransferSweepKick > 60000) {
      _lastTransferSweepKick = Date.now();
      screens.sweepStripeInvoicePayments({ force: true }).catch(() => { /* surfaced by the sweep's own health handling */ });
    }
  }
  renderPublisherTransfers(book, transfers);
}
