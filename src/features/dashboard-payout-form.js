// The form that records a payment to an author.
import { fetchLiveRate } from '../core/exchange-rates.js';
import { isAuthor } from '../core/session.js';
import { BOOKS, states } from '../core/store.js';
import { on } from '../lib/actions.js';
import { today } from '../lib/calendar-day.js';
import { bookCurrencyCode } from '../lib/currency-migration.js';
import { describePayout, planNetPayout } from '../lib/earnings.js';
import { escapeHtml } from '../lib/html.js';
import { confirmDialog } from '../lib/modal.js';
import { CODE_TO_SYMBOL, fmt, getSym, normalizeCurrencyCode, roundCents } from '../lib/money.js';
import { showToast } from '../lib/toast.js';
import { calculateArtistEarnings } from './profit-settings.js';

// Recording and editing payouts is a publisher-only action, and not just by
// convention: `artistPayouts` is absent from the author-writable part list in
// firestore.rules, and saveBook commits every dirty part as one batch that
// Firestore rejects wholesale if any document is denied. An author who used
// this form would get a permission-denied that saveState treats as retryable
// and re-queues forever — so the form is never rendered for them at all.
// Authors still see the full payout history and the request CTA above it.
export function getPayoutFormHtml(bookId, cur, owed) {
  if (isAuthor()) return '';

  const safeBookId = escapeHtml(String(bookId));
  const nativeCode = normalizeCurrencyCode(cur, 'CAD');
  const curOptions = Object.keys(CODE_TO_SYMBOL).map(code =>
    `<option value="${code}"${code === nativeCode ? ' selected' : ''}>${escapeHtml(getSym(code))} ${code}</option>`
  ).join('');

  // Offer to net what the artist owes the shop against this payment. Only worth
  // showing when there is both a royalty to pay and an open debt to take off it.
  const st = states[bookId];
  const plan = planNetPayout(owed, st && st.artistReceivables, st && st.artistPayouts);
  const netHtml = plan.offset > 0.005 ? `
        <label class="ps-payout-net" for="ap-net-${safeBookId}">
          <input type="checkbox" id="ap-net-${safeBookId}" checked ${on.change('onArtistPayoutNetChange', String(bookId))}>
          <span>Net against what the artist owes you — clears ${escapeHtml(fmt(plan.offset, cur))}, so you send ${escapeHtml(fmt(plan.cashToPay, cur))}</span>
        </label>` : '';

  return `
      <div id="artist-payout-form-${safeBookId}" class="ps-payout-form sys-container" hidden>
        <div class="ps-payout-fields">
          <div class="form-group">
            <label for="ap-amount-${safeBookId}">Amount</label>
            <input type="number" id="ap-amount-${safeBookId}" class="ps-payout-num" step="0.01" min="0" inputmode="decimal"
              placeholder="${owed > 0.01 ? owed.toFixed(2) : '0.00'}" ${on.input('previewArtistPayout', String(bookId))}>
          </div>
          <div class="form-group">
            <label for="ap-cur-${safeBookId}">Currency</label>
            <select id="ap-cur-${safeBookId}" class="ps-payout-num" ${on.change('onArtistPayoutCurrencyChange', String(bookId))}>${curOptions}</select>
          </div>
          <div class="form-group">
            <label for="ap-date-${safeBookId}">Date</label>
            <input type="date" id="ap-date-${safeBookId}" class="ps-payout-num" value="${today()}">
          </div>
          <div class="form-group">
            <label for="ap-method-${safeBookId}">Method (optional)</label>
            <input type="text" id="ap-method-${safeBookId}" placeholder="e-Transfer, PayPal…">
          </div>
          <div class="form-group">
            <label for="ap-notes-${safeBookId}">Notes (optional)</label>
            <input type="text" id="ap-notes-${safeBookId}" placeholder="Anything worth remembering">
          </div>
        </div>
        <!-- Shown only while the chosen currency differs from the book's. The rate
             is fetched live; when the lookup fails the publisher types one here
             rather than being blocked from recording a payment that did happen. -->
        <div class="ps-payout-fx" id="ap-fx-row-${safeBookId}" hidden>
          <label for="ap-rate-${safeBookId}">Rate to ${escapeHtml(nativeCode)}</label>
          <input type="number" id="ap-rate-${safeBookId}" class="ps-payout-num" step="0.0001" min="0" inputmode="decimal"
            ${on.input('previewArtistPayout', String(bookId))}>
          <span class="ps-payout-fx-note" id="ap-fx-note-${safeBookId}"></span>
        </div>
        ${netHtml}
        <!-- Live verdict on what the typed amount does to the balance. Announced
             politely so a screen reader hears the overpayment warning too. -->
        <div class="ps-payout-preview" id="ap-preview-${safeBookId}" role="status" aria-live="polite"></div>
        <div class="ps-payout-actions">
          <button class="btn gold" id="ap-save-${safeBookId}" ${on.click('saveArtistPayout', String(bookId))}>Save payout</button>
          ${owed > 0.01 ? `<button class="btn" ${on.click('fillArtistPayoutFull', String(bookId))}>Pay full balance (${escapeHtml(fmt(plan.offset > 0.005 ? plan.cashToPay : owed, cur))})</button>` : ''}
          <button class="btn tx" ${on.click('toggleArtistPayoutForm', String(bookId))}>Cancel</button>
        </div>
      </div>`;
}

// The payout the form is currently editing, as { bookId, id }, or null when the
// form is in "record a new one" mode. Only one book's breakdown is ever on
// screen, so a single slot is enough — but it is keyed by bookId anyway so a
// book switch mid-edit can't apply one book's edit to another's ledger.
export let _editingPayout = null;

// Point the form at a fresh payout: empty fields, today's date, book currency,
// and the create-mode button label.
export function resetArtistPayoutForm(bookId) {
  _editingPayout = null;
  const book = BOOKS[bookId];
  const set = (id, value) => { const el = document.getElementById(`${id}-${bookId}`); if (el) el.value = value; };
  set('ap-amount', '');
  set('ap-date', today());
  set('ap-method', '');
  set('ap-notes', '');
  set('ap-rate', '');
  set('ap-cur', bookCurrencyCode(book));
  const net = document.getElementById(`ap-net-${bookId}`);
  if (net) { net.checked = true; net.disabled = false; }
  const save = document.getElementById(`ap-save-${bookId}`);
  if (save) save.textContent = 'Save payout';
  syncArtistPayoutFxRow(bookId);
}

export function toggleArtistPayoutForm(bookId) {
  const form = document.getElementById(`artist-payout-form-${bookId}`);
  if (!form) return;
  // On the money card the form sits in the folded payments list: unfold it.
  const fold = form.closest('details');
  if (form.hidden && fold) fold.open = true;
  form.hidden = !form.hidden;
  // Closing it abandons any in-progress edit, so the next open starts clean
  // rather than silently still pointing at the row that was being edited.
  if (form.hidden) { resetArtistPayoutForm(bookId); return; }
  // Opening it: state the balance straight away, so the reference figure is on
  // screen before the first keystroke rather than only after one.
  previewArtistPayout(bookId);
  const amount = document.getElementById(`ap-amount-${bookId}`);
  if (amount) amount.focus();
}

// Load an existing payout back into the form. Works on every payout, including
// ones generated by a consignment settlement — those are derived from a sale, so
// editing one is confirmed first and the source sale is named, the same courtesy
// the Tax Centre's ledger row edit extends.
export async function editArtistPayout(bookId, payoutId) {
  const s = states[bookId];
  const book = BOOKS[bookId];
  if (!s || !book) return;
  const p = (s.artistPayouts || []).find(x => String(x.id) === String(payoutId));
  if (!p) { showToast('⚠ Payout record not found', 'err'); return; }
  if (p.settlement) { showToast('This is a combined settlement. Undo it before recording a correction.', 'warn'); return; }

  if (p.sourceNum) {
    const ok = await confirmDialog(
      `This payout was created when sale #${p.sourceNum} was settled with the artist, so its amount was worked out from that sale.\n\n` +
      `Editing it here changes the payout only — the sale itself is left as it is.`,
      { okLabel: 'Edit anyway', title: 'Edit settled payout' }
    );
    if (!ok) return;
  }

  const form = document.getElementById(`artist-payout-form-${bookId}`);
  if (!form) return;
  form.hidden = false;
  _editingPayout = { bookId, id: String(p.id) };

  const set = (id, value) => { const el = document.getElementById(`${id}-${bookId}`); if (el) el.value = value; };
  // Show the money as it was actually entered: the foreign cash and its rate
  // when the payout was made in another currency, otherwise the book figure.
  const fx = p.payment && normalizeCurrencyCode(p.payment.currency, '') !== bookCurrencyCode(book) ? p.payment : null;
  set('ap-amount', fx ? Number(fx.amount || 0).toFixed(2) : Number(p.amount || 0).toFixed(2));
  set('ap-cur', fx ? normalizeCurrencyCode(fx.currency, 'CAD') : normalizeCurrencyCode(p.cur, bookCurrencyCode(book)));
  set('ap-rate', fx && fx.rate ? String(fx.rate) : '');
  set('ap-date', p.date || today());
  set('ap-method', p.method || '');
  set('ap-notes', p.notes || '');

  // An edit keeps whatever the payout already netted; re-netting is a new payout.
  const net = document.getElementById(`ap-net-${bookId}`);
  if (net) { net.checked = false; net.disabled = true; }
  const save = document.getElementById(`ap-save-${bookId}`);
  if (save) save.textContent = 'Update payout';
  syncArtistPayoutFxRow(bookId);
  previewArtistPayout(bookId);
  const amount = document.getElementById(`ap-amount-${bookId}`);
  if (amount) amount.focus();
}

// What the form currently describes, resolved into the book's own currency.
// `nativeAmount` is the figure the balance is measured in and the one stored on
// the payout; `amount`/`code` are the cash that actually changed hands.
export function readArtistPayoutForm(bookId) {
  const book = BOOKS[bookId];
  const native = bookCurrencyCode(book);
  const amountEl = document.getElementById(`ap-amount-${bookId}`);
  const curEl = document.getElementById(`ap-cur-${bookId}`);
  const rateEl = document.getElementById(`ap-rate-${bookId}`);
  const amount = parseFloat(amountEl ? amountEl.value : '');
  const code = normalizeCurrencyCode(curEl ? curEl.value : native, native);
  const isFx = code !== native;
  const typedRate = parseFloat(rateEl ? rateEl.value : '');
  const rate = isFx ? (Number.isFinite(typedRate) && typedRate > 0 ? typedRate : 0) : 1;
  const nativeAmount = Number.isFinite(amount) && rate > 0 ? roundCents(amount * rate) : NaN;
  return { native, amount, code, isFx, rate, nativeAmount };
}

// Show the rate row only for a foreign payout, and keep its hint line current.
function syncArtistPayoutFxRow(bookId) {
  const row = document.getElementById(`ap-fx-row-${bookId}`);
  if (!row) return;
  const { isFx, code, native, amount, rate, nativeAmount } = readArtistPayoutForm(bookId);
  row.hidden = !isFx;
  const note = document.getElementById(`ap-fx-note-${bookId}`);
  if (!note) return;
  if (!isFx) { note.textContent = ''; return; }
  if (!(rate > 0)) {
    note.textContent = `Enter how many ${native} one ${code} is worth.`;
    return;
  }
  const bookCur = (BOOKS[bookId] && BOOKS[bookId].currency) || native;
  note.textContent = Number.isFinite(amount) && amount > 0
    ? `${fmt(amount, code)} @ ${rate.toFixed(4)} → ${fmt(nativeAmount, bookCur)}`
    : `1 ${code} = ${rate.toFixed(4)} ${native}`;
}

// Currency changed: fetch a live rate for the new pair so the publisher doesn't
// have to look one up, falling back to the manual rate box when the lookup
// fails. Kept off the amount field's `oninput` so typing never triggers a fetch.
export async function onArtistPayoutCurrencyChange(bookId) {
  const rateEl = document.getElementById(`ap-rate-${bookId}`);
  const { isFx, code, native } = readArtistPayoutForm(bookId);
  if (rateEl) rateEl.value = '';
  syncArtistPayoutFxRow(bookId);
  if (!isFx) { previewArtistPayout(bookId); return; }

  const note = document.getElementById(`ap-fx-note-${bookId}`);
  if (note) note.textContent = 'Fetching rate…';
  let rate = 0;
  try {
    const res = await fetchLiveRate(code, native);
    rate = Number(res && res.rate) || 0;
  } catch { rate = 0; }
  // The panel can re-render or the currency change again while the rate is in
  // flight; only apply it if the box is still empty and still on this pair.
  const now = readArtistPayoutForm(bookId);
  const liveRateEl = document.getElementById(`ap-rate-${bookId}`);
  if (rate > 0 && liveRateEl && !liveRateEl.value && now.code === code) {
    liveRateEl.value = String(roundCents(rate * 10000) / 10000);
  }
  syncArtistPayoutFxRow(bookId);
  previewArtistPayout(bookId);
}

// Quick-fill the amount with the whole outstanding balance. Goes through here
// rather than an inline assignment so the preview refreshes with it — `value`
// set from script fires no `input` event.
// The netting plan the form should apply: null when the box is absent, unticked
// or the payout is an edit (an edit never re-nets).
export function netPlanForForm(bookId, stats) {
  const net = document.getElementById(`ap-net-${bookId}`);
  if (!net || !net.checked || net.disabled) return null;
  const s = states[bookId];
  const plan = planNetPayout(stats.owedToArtist, s && s.artistReceivables, s && s.artistPayouts);
  return plan.offset > 0.005 ? plan : null;
}

export function onArtistPayoutNetChange(bookId) {
  previewArtistPayout(bookId);
}

export function fillArtistPayoutFull(bookId) {
  const stats = calculateArtistEarnings(bookId);
  const amount = document.getElementById(`ap-amount-${bookId}`);
  if (!stats || !amount) return;
  const owed = stats.owedToArtist;
  if (!(owed > 0.01)) return;
  const plan = netPlanForForm(bookId, stats);
  const cash = plan ? plan.cashToPay : owed;
  // Fully netted: no cash changes hands, so leave the box empty (saving an
  // empty box with netting on records a zero-cash payout).
  amount.value = cash > 0.005 ? cash.toFixed(2) : '';
  previewArtistPayout(bookId);
  amount.focus();
}

// Say what the typed amount will do to the balance before it is saved. The
// figures come from the live earnings pipeline every time, so a payout recorded
// in another tab (or synced in from another device) can't leave a stale verdict
// on screen.
export function previewArtistPayout(bookId) {
  const host = document.getElementById(`ap-preview-${bookId}`);
  const input = document.getElementById(`ap-amount-${bookId}`);
  if (!host || !input) return;

  const book = BOOKS[bookId];
  const stats = calculateArtistEarnings(bookId);
  if (!book || !stats) { host.textContent = ''; host.className = 'ps-payout-preview'; return; }

  const cur = book.currency;
  let owed = stats.owedToArtist ?? 0;
  syncArtistPayoutFxRow(bookId);

  // While editing, the row being edited is already counted in `owed`. Add it
  // back so the verdict answers "what will the balance be once this payout is
  // what I'm now typing", not "…on top of its own previous value".
  const editing = _editingPayout && _editingPayout.bookId === bookId
    ? findArtistPayout(bookId, _editingPayout.id)
    : null;
  if (editing) owed = roundCents(owed + (parseFloat(editing.amount) || 0));

  // A foreign payout is judged on its book-currency value, since that is what
  // the balance is denominated in. With no usable rate yet there is nothing to
  // compare, so say that rather than showing a wrong verdict.
  const { isFx, rate, nativeAmount } = readArtistPayoutForm(bookId);
  if (isFx && !(rate > 0)) {
    host.className = 'ps-payout-preview is-warn';
    host.textContent = `Enter a conversion rate to see what this is worth in ${cur}.`;
    return;
  }
  // With netting on, the debt clears part of the royalty first; the typed cash
  // is judged against what is left, and an empty box means "nothing to send".
  const plan = editing ? null : netPlanForForm(bookId, stats);
  if (plan) owed = roundCents(owed - plan.offset);
  const typed = isFx ? (Number.isFinite(nativeAmount) ? nativeAmount : '') : input.value;
  if (plan && (typed === '' || typed === null)) {
    host.className = 'ps-payout-preview is-neutral';
    host.textContent = plan.cashToPay > 0.005
      ? `Clears ${fmt(plan.offset, cur)} the artist owes you — send ${fmt(plan.cashToPay, cur)}.`
      : `Clears ${fmt(plan.offset, cur)} the artist owes you — nothing to send.${plan.debtLeft > 0.005 ? ` ${fmt(plan.debtLeft, cur)} stays open against future royalties.` : ''}`;
    return;
  }
  const v = describePayout(typed, owed);

  let tone = 'neutral', msg;
  if (v.tone === 'empty' || v.tone === 'invalid') {
    tone = 'neutral';
    msg = owed > 0.01
      ? `${fmt(owed, cur)} is currently owed to the artist.`
      : 'Nothing is currently owed — anything you record here counts as an advance.';
  } else if (v.tone === 'partial') {
    tone = 'neutral';
    msg = `Records ${fmt(v.amount, cur)} — leaves ${fmt(v.remaining, cur)} still owed.`;
  } else if (v.tone === 'clears') {
    tone = 'good';
    msg = `Records ${fmt(v.amount, cur)} — settles the balance in full.`;
  } else {
    tone = 'warn';
    msg = `${fmt(v.over, cur)} more than the ${fmt(Math.max(0, owed), cur)} owed — this will show as overpaid, held against future earnings.`;
  }

  host.className = `ps-payout-preview is-${tone}`;
  host.textContent = msg;
}

/** One payout row by id, tolerant of the numeric ids minted before makeEventId. */
export function findArtistPayout(bookId, payoutId) {
  const s = states[bookId];
  if (!s || !Array.isArray(s.artistPayouts)) return null;
  return s.artistPayouts.find(p => String(p.id) === String(payoutId)) || null;
}
