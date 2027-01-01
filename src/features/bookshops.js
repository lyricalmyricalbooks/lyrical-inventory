// The Consignment tab's bookshops: their cards, adding, editing and removing
// one, and sending books to one shop or to several at once.
//
// What a shop sells, returns and pays is in bookshop-sales.js; the ledger under
// the cards is in bookshop-ledger.js. The stock and ledger writes themselves
// are in consignment-moves.js.
import { moreIconHtml } from '../lib/more-icons.js';
import { activeBook, BOOK_LIST, getBook, getState, states } from '../core/store.js';
import { cornerIconHtml, moveHtml, personHtml, storeBarHtml } from './bento.js';
import { shipToStore, shipToStores } from '../actions/consignment-moves.js';
import { storeStepsHtml } from './store-next-step.js';
import { collectUniqueConsignmentStores, storeBalanceComparison, storeBalanceSlug } from '../lib/consignment.js';
import { storeSaleCurrency } from '../lib/consignment-fx.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { clearFieldErrors, closeM, confirmDialog, openM, validateFields } from '../lib/modal.js';
import { fmt, getBookCurrencyCode, PICKER_CURRENCIES } from '../lib/money.js';
import { moneyTotalText, storesOwedTotals } from '../lib/money-totals.js';
import { foldFooterActions } from '../lib/phone-layout.js';
import { now, on } from '../lib/actions.js';
import { today } from '../lib/calendar-day.js';
import { $ } from '../lib/dom.js';
import { changeBook } from '../actions/change-book.js';
import { showToast } from '../lib/toast.js';
import { shopBoxes } from '../core/lazy-screens.js';
import { storeById } from '../core/store-ledger.js';
import { screens } from '../core/screens.js';
import { fillConsignCurrencySelect } from '../lib/currency-menu.js';

// The shop whose Edit or Send books pop-up is open.
let activeId = null;

export function getConsignmentStoresAcrossBooks() {
  return collectUniqueConsignmentStores(states, BOOK_LIST);
}

const STORE_QUICK_CHIP_LIMIT = 6;

export function populateAddStoreDirectory() {
  const wrap = $('add-store-preset-wrap');
  if (!wrap) return;
  const allStores = getConsignmentStoresAcrossBooks();
  if (!allStores || !allStores.length) {
    wrap.style.display = 'none';
    return;
  }
  wrap.style.display = 'block';

  const pill = $('add-store-count-pill');
  if (pill) {
    pill.textContent = `${allStores.length} store${allStores.length === 1 ? '' : 's'} across catalogue`;
  }

  const currentStores = (getState().stores || []).map(s => (s.name || '').trim().toLowerCase());

  const select = $('ns-existing-store-select');
  if (select) {
    draw(select, `<option value="">— Choose a store to auto-fill —</option>` +
      allStores.map(st => {
        const inThisBook = currentStores.includes(st.name.toLowerCase());
        const loc = [st.city, st.country].filter(Boolean).join(', ');
        const meta = [loc, `${st.rate}% cut`, `in ${st.books.length} book${st.books.length > 1 ? 's' : ''}`].filter(Boolean).join(' · ');
        const badge = inThisBook ? ' · [already in this book]' : '';
        return `<option value="${escapeHtml(st.name)}">${escapeHtml(st.name)}${meta ? ` (${escapeHtml(meta)})` : ''}${badge}</option>`;
      }).join(''));
    select.value = '';
  }

  const chipsList = $('add-store-quick-chips');
  if (chipsList) {
    // Only the first few stores get a quick-select row; the dropdown above
    // lists every store, and the note below says how many are left out.
    const shown = allStores.slice(0, STORE_QUICK_CHIP_LIMIT);
    const hiddenCount = allStores.length - shown.length;
    draw(chipsList, shown.map(st => {
      const inThisBook = currentStores.includes(st.name.toLowerCase());
      const loc = st.city || st.country || '';
      return `<button type="button" class="store-quick-chip" data-store-name="${escapeHtml(st.name)}" ${on.click('handleSelectExistingStore', st.name)} title="${escapeHtml(st.name)}${loc ? ` · ${escapeHtml(loc)}` : ''}">
        <span class="chip-dot" aria-hidden="true"></span>
        <span class="chip-copy">
          <span class="chip-name">${escapeHtml(st.name)}</span>
          ${loc ? `<span class="chip-meta">${escapeHtml(loc)}</span>` : ''}
          ${inThisBook ? `<span class="chip-status gray sm">In book</span>` : ''}
        </span>
      </button>`;
    }).join('') + (hiddenCount > 0
      ? `<div class="add-store-more" role="note">+ ${hiddenCount} more. Pick them from the list above.</div>`
      : ''));
  }

  const banner = $('add-store-selected-banner');
  if (banner) banner.style.display = 'none';
  const warn = $('add-store-warning-banner');
  if (warn) warn.style.display = 'none';
}

export function handleSelectExistingStore(storeName) {
  if (!storeName || !storeName.trim()) {
    clearAddStoreForm();
    return;
  }
  const cleanName = storeName.trim();
  const allStores = getConsignmentStoresAcrossBooks();
  const st = allStores.find(s => s.name.toLowerCase() === cleanName.toLowerCase());
  if (!st) return;

  if ($('ns-name')) $('ns-name').value = st.name;
  if ($('ns-contact')) $('ns-contact').value = st.contact || '';
  if ($('ns-email')) $('ns-email').value = st.email || '';
  if ($('ns-phone')) $('ns-phone').value = st.phone || '';
  if ($('ns-address')) $('ns-address').value = st.address || '';
  if ($('ns-city')) $('ns-city').value = st.city || '';
  if ($('ns-region')) $('ns-region').value = st.region || '';
  if ($('ns-postal')) $('ns-postal').value = st.postal || '';
  if ($('ns-country')) $('ns-country').value = st.country || '';
  if ($('ns-website')) $('ns-website').value = st.website || '';
  if ($('ns-rate')) $('ns-rate').value = st.rate != null ? st.rate : '40';
  if ($('ns-terms')) $('ns-terms').value = st.terms || '';
  if ($('ns-notes')) $('ns-notes').value = st.notes || '';

  const modal = $('m-add-store');
  if (modal) clearFieldErrors(modal);

  const select = $('ns-existing-store-select');
  if (select && select.value !== st.name) {
    select.value = st.name;
  }

  const chips = document.querySelectorAll('#add-store-quick-chips .store-quick-chip');
  chips.forEach(chip => {
    chip.classList.toggle('is-selected', chip.getAttribute('data-store-name') === st.name);
  });

  ['ns-name', 'ns-contact', 'ns-email', 'ns-phone', 'ns-address', 'ns-city', 'ns-region', 'ns-postal', 'ns-country', 'ns-website', 'ns-rate', 'ns-terms', 'ns-notes'].forEach(id => {
    const el = $(id);
    if (el) {
      el.classList.remove('input-autofilled');
      void el.offsetWidth;
      el.classList.add('input-autofilled');
    }
  });

  const banner = $('add-store-selected-banner');
  const bannerText = $('add-store-banner-text');
  if (banner && bannerText) {
    const bookListStr = st.books && st.books.length ? st.books.map(b => escapeHtml(b)).join(', ') : 'other catalogue titles';
    draw(bannerText, `Auto-filled details from <strong>${escapeHtml(st.name)}</strong> · Stocked in <em>${bookListStr}</em>`);
    banner.style.display = 'flex';
  }

  const warn = $('add-store-warning-banner');
  if (warn) {
    const currentStore = (getState().stores || []).find(s => (s.name || '').trim().toLowerCase() === st.name.toLowerCase());
    if (currentStore) {
      draw(warn, `ℹ️ <strong>${escapeHtml(st.name)}</strong> is already in this book's accounts (${currentStore.outstanding} copies outstanding). Saving will add an additional store record.`);
      warn.style.display = 'block';
    } else {
      warn.style.display = 'none';
    }
  }
}

export function clearAddStoreForm() {
  ['ns-name', 'ns-contact', 'ns-email', 'ns-phone', 'ns-address', 'ns-city', 'ns-region', 'ns-postal', 'ns-country', 'ns-website', 'ns-terms', 'ns-notes'].forEach(id => {
    if ($(id)) $(id).value = '';
  });
  if ($('ns-rate')) $('ns-rate').value = '40';
  const select = $('ns-existing-store-select');
  if (select) select.value = '';
  const chips = document.querySelectorAll('#add-store-quick-chips .store-quick-chip');
  chips.forEach(chip => chip.classList.remove('is-selected'));
  const banner = $('add-store-selected-banner');
  if (banner) banner.style.display = 'none';
  const warn = $('add-store-warning-banner');
  if (warn) warn.style.display = 'none';
  const modal = $('m-add-store');
  if (modal) clearFieldErrors(modal);
}

export function addStore() {
  if (!validateFields([
    { id: 'ns-name', test: v => v.trim().length > 0, msg: 'Store name is required' },
    { id: 'ns-rate', test: v => { if (v.trim() === '') return true; const n = parseFloat(v); return !isNaN(n) && n >= 0 && n <= 100; }, msg: 'Commission must be between 0 and 100' },
  ])) return;
  const name = $('ns-name').value.trim();
  const store = { id: Date.now(), name, contact: $('ns-contact').value.trim(), email: $('ns-email').value.trim(), phone: $('ns-phone').value.trim(), address: $('ns-address').value.trim(), city: $('ns-city').value.trim(), region: $('ns-region').value.trim(), postal: $('ns-postal').value.trim(), country: $('ns-country').value.trim(), website: $('ns-website').value.trim(), terms: $('ns-terms').value.trim(), rate: (() => { const r = parseFloat($('ns-rate').value); return Number.isFinite(r) ? r : 40; })(), notes: $('ns-notes').value.trim(), sent: 0, sold: 0, returned: 0, outstanding: 0, amountOwed: 0 };
  changeBook(activeBook, 'Shop added', (s) => { s.stores.push(store); });
  closeM('add-store');
  clearAddStoreForm();
  renderStores(); screens.updateDash(); showToast('✓ Store added');
}
export function renderStores() {
  const s = getState(), el = $('stores-list'), book = getBook(), cur = book.currency;
  screens.setConTabCount('stores', s.stores.length);
  if (!s.stores.length) {
    draw(el, `<div class="empty-state sys-empty">
      <div class="e-icon" aria-hidden="true">🏪</div>
      <h3>No consignment stores yet</h3>
      <p>Add a shop that carries this book. You’ll see what is on its shelf, what it sold and what it owes you.</p>
      <div class="empty-actions">
        <button class="btn gold" ${on.click('openM', 'add-store')}>+ Add consignment store</button>
      </div>
    </div>`);
    return;
  }
  // ⚡ Bolt Optimization: tally the ledger ONCE per render, grouped by store,
  // instead of re-walking every ledger row for each store card (was
  // stores × ledger rows; now ledger rows + stores).
  const ledgerTally = new Map();
  for (const e of s.ledger || []) {
    let t = ledgerTally.get(e.storeId);
    if (!t) { t = { sent: 0, sold: 0, returned: 0, rows: 0 }; ledgerTally.set(e.storeId, t); }
    // Counted including voided rows: the "Ledger" button below exists to show
    // this store's paper trail, and a void is part of that trail even though
    // it moved nothing.
    t.rows += 1;
    if (e.voided) continue;
    if (e.type === 'Shipment') t.sent += e.qty || 0;
    else if (e.type === 'Sale') t.sold += e.qty || 0;
    else if (e.type === 'Return') t.returned += e.qty || 0;
  }
  draw(el, s.stores.map(st => {
    const sp = st.outstanding === 0 && st.sent > 0 ? '<span class="pill gray">Settled</span>' : Number(st.amountOwed) > 0 ? '<span class="pill amber">Payment due</span>' : '<span class="pill green">Active</span>';

    // ── #3: Double-entry ledger balance check ───────────────────────────────
    const tally = ledgerTally.get(st.id);
    const ledgerSent = tally?.sent ?? 0, ledgerSold = tally?.sold ?? 0, ledgerReturned = tally?.returned ?? 0;
    const ledgerRows = tally?.rows ?? 0;
    const calculatedOutstanding = ledgerSent - ledgerSold - ledgerReturned;
    const isUnbalanced = (ledgerSent > 0 || st.sent > 0) && (
      st.sent !== ledgerSent ||
      st.sold !== ledgerSold ||
      st.outstanding !== calculatedOutstanding
    );
    // The mismatch used to be a red chip whose only explanation lived in a
    // `title` tooltip — unreachable on the tablet this screen is actually used
    // on. It is now a real button opening a native popover (top layer, Esc and
    // click-away for free) that names WHICH figure disagrees and by how much.
    const balancePopId = `store-balance-pop-${storeBalanceSlug(st.id)}`;
    const balanceRows = storeBalanceComparison(st, {
      sent: ledgerSent, sold: ledgerSold, returned: ledgerReturned, outstanding: calculatedOutstanding,
    });
    const rowOff = key => (isUnbalanced && balanceRows.find(r => r.key === key)?.off ? ' is-off' : '');
    const unbalancedBadge = isUnbalanced
      ? `<button type="button" class="pill red store-balance-flag" popovertarget="${balancePopId}" title="These figures disagree with the ledger — open for the details" aria-label="These figures disagree with the ledger — open for the details">⚠ Doesn't match</button>`
      : '';
    const unbalancedPopover = isUnbalanced
      ? `<div id="${balancePopId}" class="store-balance-pop" popover aria-labelledby="${balancePopId}-title">
        <div class="store-balance-pop-head">
          <span class="bn-cost is-apricot" aria-hidden="true">${moreIconHtml('alert')}</span>
          <div><div class="store-balance-pop-title" id="${balancePopId}-title">These figures don't match the ledger</div>
          <span class="store-balance-pop-eyebrow">${escapeHtml(st.name)}</span></div>
          <button type="button" class="store-balance-pop-close" popovertarget="${balancePopId}" popovertargetaction="hide" aria-label="Close">✕</button>
        </div>
        <p class="store-balance-pop-copy">The card shows the running totals saved against this store. The ledger column re-counts every shipment, sale and return you have actually recorded for them. Where the two differ, the ledger is the one to trust.</p>
        <table class="tbl store-balance-tbl"><thead><tr><th>Figure</th><th class="r">On the card</th><th class="r">In the ledger</th></tr></thead><tbody>${
  balanceRows.map(r => `<tr class="store-balance-row${r.off ? ' is-off' : ''}"><td>${r.label}</td><td class="r">${r.card ?? '—'}</td><td class="r">${r.ledger ?? '—'}</td></tr>`).join('')
}</tbody></table>
        <p class="store-balance-pop-foot">A gap almost always means a shipment, sale or return happened but never got written down. Add the missing entry in the consignment ledger below and the two columns line up again.</p>
      </div>`
      : '';
    // Marking the individual figure that disagrees means the card answers
    // "which number is wrong?" at a glance, before the popover is opened.
    const outstandingCell = `<div class="sk-v ${st.outstanding > 0 ? 'warn' : ''}${rowOff('outstanding')}">${st.outstanding ?? 0}</div>`;
    const sentCell = `<div class="sk-v${rowOff('sent')}">${st.sent ?? 0}</div>`;
    const soldCell = `<div class="sk-v${rowOff('sold')}">${st.sold ?? 0}</div>`;

    return `<div class="store-card" data-owes="${Number(st.amountOwed) > 0 ? 1 : 0}" data-holds="${st.outstanding > 0 ? 1 : 0}">${storePhoneRowHtml(st, cur, isUnbalanced)}<div class="store-head">${personHtml(st.name)}<div class="store-head-who"><div class="store-name">${escapeHtml(st.name)}</div><div class="store-meta">${[[st.city, 'city'], [st.contact, 'contact'], [st.email, 'email']].filter(([v]) => v).map(([v, k]) => `<span class="store-meta-${k}">${escapeHtml(v)}</span>`).join('')}<span class="store-meta-rate">${st.rate}% commission</span></div></div><div class="store-head-flags">${sp}${unbalancedBadge}</div></div><div class="store-kpis"><div class="sk"><div class="sk-l">Sent</div>${sentCell}</div><div class="sk"><div class="sk-l">Sold</div>${soldCell}</div><div class="sk"><div class="sk-l">On shelf</div>${outstandingCell}</div><div class="sk"><div class="sk-l">Owed</div><div class="sk-v ${Number(st.amountOwed) > 0 ? 'warn' : ''}">${Number(st.amountOwed) > 0 ? fmt(st.amountOwed, cur) : '—'}</div></div></div>${storeBarHtml(st)}<div class="store-actions">${storeStepsHtml(st, cur)}<button class="btn sm" ${on.click('openRet', st.id)} ${!st.outstanding ? 'disabled' : ''}>Return</button><button class="btn sm" ${on.click('showStoreLedger', st.id)} ${ledgerRows ? '' : 'disabled'} title="${ledgerRows ? `Show this store's ${ledgerRows} ledger entr${ledgerRows === 1 ? 'y' : 'ies'} below` : 'Nothing in the ledger for this store yet'}">Ledger</button><button class="btn sm" ${on.click('openEditStore', st.id)}>Edit</button><button class="btn sm danger-btn" ${on.click('removeStore', st.id)}>Remove</button></div>${unbalancedPopover}</div>`;
  }).join(''));
  // Return, Ledger, Edit and Remove fold behind "More". A fresh innerHTML means
  // fresh buttons, so every card is folded again here.
  el.querySelectorAll('.store-actions').forEach(group => foldFooterActions(group, { keep: group.querySelector('[data-action="store.ask"]') ? 3 : 2, label: 'More' }));
  renderStoresPhoneHead(s.stores, cur);
  shopBoxes.module()?.markBoxes();
}

// ── Phone Stores: a work queue ─────────────────────────────────────────
// Each store card leads with one summary row (initials, city, copies on the
// shelf, what it owes and one status word). On a phone the rest of the card
// stays folded until that row is tapped; wider screens never show the row.
function storeInitials(name) {
  const words = String(name || '').replace(/^the\s+/i, '').split(/\s+/).filter(Boolean);
  return ((words[0]?.[0] || '') + (words[1]?.[0] || words[0]?.[1] || '')).toUpperCase() || '··';
}
function storePhoneStatus(st, unbalanced) {
  if (unbalanced) return { text: "⚠ Doesn't match", tone: 'red' };
  if (Number(st.amountOwed) > 0) return { text: '! Payment due', tone: 'amber' };
  if (st.outstanding === 0 && st.sent > 0) return { text: '✓ Settled', tone: 'plain' };
  if (st.outstanding > 0) return { text: '● On shelf', tone: 'green' };
  return { text: '○ No books yet', tone: 'plain' };
}
function storePhoneRowHtml(st, cur, unbalanced) {
  const status = storePhoneStatus(st, unbalanced);
  const meta = [st.city, `${st.outstanding ?? 0} on shelf`].filter(Boolean).map(escapeHtml).join(' · ');
  return `<button type="button" class="store-row" aria-expanded="false" ${on.click('toggleStoreRow', now('this'))}>
    <span class="store-row-tag is-${status.tone}" aria-hidden="true">${escapeHtml(storeInitials(st.name))}</span>
    <span class="store-row-txt"><span class="store-row-name">${escapeHtml(st.name)}</span><span class="store-row-meta">${meta}</span></span>
    <span class="store-row-end"><span class="store-row-owed tnum">${Number(st.amountOwed) > 0 ? escapeHtml(fmt(st.amountOwed, cur)) : '—'}</span><span class="phone-pill is-${status.tone}">${escapeHtml(status.text)}</span></span>
  </button>`;
}
export function toggleStoreRow(button) {
  const card = button.closest('.store-card');
  const open = card.classList.toggle('is-open');
  button.setAttribute('aria-expanded', String(open));
}

let storesPhoneFilter = 'all';
function renderStoresPhoneHead(stores, cur) {
  const head = $('stores-phone-head');
  const list = $('stores-list');
  if (!head || !list) return;
  let shelf = 0, holding = 0;
  for (const st of stores) {
    shelf += st.outstanding || 0;
    if (st.outstanding > 0) holding += 1;
  }
  // The same rule as the dashboard and the Today ledger.
  const owedNow = storesOwedTotals([{ stores, currency: cur }], cur);
  const owing = owedNow.count;
  const owedText = moneyTotalText(owedNow.byCurrency, '', { whole: true });
  const chip = (key, label, n) => `<button type="button" class="book-chip${storesPhoneFilter === key ? ' is-on' : ''}" aria-pressed="${storesPhoneFilter === key}" ${on.click('setStoresPhoneFilter', String(key))}>${label} <span class="tnum">${n}</span></button>`;
  draw(head, stores.length ? `<div class="phone-ledger is-three">
      <div class="ledger-fig${owedText ? ' is-owed' : ''}">${cornerIconHtml('payments', 'apricot')}<span class="ledger-label">Owed</span><span class="ledger-value tnum">${owedText ? escapeHtml(owedText) : '—'}</span></div>
      <div class="ledger-fig">${cornerIconHtml('books', 'mint')}<span class="ledger-label">On shelves</span><span class="ledger-value tnum">${shelf}</span></div>
      <div class="ledger-fig">${cornerIconHtml('consignment', 'sky')}<span class="ledger-label">Stores</span><span class="ledger-value tnum">${stores.length}</span></div>
    </div>
    <div class="phone-chips" role="group" aria-label="Show stores">${chip('owe', 'Owe you', owing)}${chip('holds', 'Holding books', holding)}${chip('all', 'All', stores.length)}</div>` : '');
  list.dataset.phoneFilter = storesPhoneFilter;
}
export function setStoresPhoneFilter(key) {
  storesPhoneFilter = ['owe', 'holds'].includes(key) ? key : 'all';
  const s = getState();
  renderStoresPhoneHead(s.stores, getBook().currency);
}
export async function removeStore(id) {
  if (!(await confirmDialog('Remove this store?', { okLabel: 'Remove', danger: true }))) return;
  changeBook(activeBook, 'Shop removed', (s) => { s.stores = s.stores.filter(x => x.id !== id); });
  renderStores(); screens.updateDash();
}
export function openEditStore(id) { activeId = id; const st = storeById(id); if (!st) return; $('es-name').value = st.name; $('es-contact').value = st.contact || ''; $('es-email').value = st.email || ''; $('es-phone').value = st.phone || ''; $('es-address').value = st.address || ''; $('es-city').value = st.city || ''; $('es-region').value = st.region || ''; $('es-postal').value = st.postal || ''; $('es-country').value = st.country || ''; $('es-website').value = st.website || ''; $('es-terms').value = st.terms || ''; $('es-rate').value = st.rate; $('es-notes').value = st.notes || ''; { const bookCode = getBookCurrencyCode(getBook()); fillConsignCurrencySelect($('es-currency'), bookCode, storeSaleCurrency(st, bookCode, [bookCode, ...PICKER_CURRENCIES])); } openM('edit-store'); }
export function confirmEditStore() {
  const st = storeById(activeId); if (!st) return;
  if (!validateFields([
    { id: 'es-name', test: v => v.trim().length > 0, msg: 'Store name is required' },
    { id: 'es-rate', test: v => { if (v.trim() === '') return true; const n = parseFloat(v); return !isNaN(n) && n >= 0 && n <= 100; }, msg: 'Commission must be between 0 and 100' },
  ])) return;
  const name = $('es-name').value.trim();
    changeBook(activeBook, 'Shop details changed', () => {
    st.name = name; st.contact = $('es-contact').value.trim(); st.email = $('es-email').value.trim(); st.phone = $('es-phone').value.trim(); st.address = $('es-address').value.trim(); st.city = $('es-city').value.trim(); st.region = $('es-region').value.trim(); st.postal = $('es-postal').value.trim(); st.country = $('es-country').value.trim(); st.website = $('es-website').value.trim(); st.terms = $('es-terms').value.trim(); { const r = parseFloat($('es-rate').value); if (Number.isFinite(r)) st.rate = r; } st.notes = $('es-notes').value.trim();
  { const bookCode = getBookCurrencyCode(getBook()), code = $('es-currency') ? $('es-currency').value : ''; if (code && code !== bookCode) st.currency = code; else delete st.currency; }
  });
  closeM('edit-store'); renderStores(); screens.updateDash(); showToast('✓ Store updated');
}
export function openSend(id) { activeId = id; const st = storeById(id); $('send-sname').textContent = st.name; $('send-rate').value = st.rate; openM('send-books'); updateSendPreview(); }
// One line above the buttons saying what the send will move, so a wrong count
// or the wrong store is caught before it reaches the stock figures.
export function updateSendPreview() {
  const el = $('send-preview'); if (!el) return;
  const s = getState(), st = storeById(activeId), qty = parseInt($('send-qty').value) || 0;
  if (!st || qty <= 0) { el.textContent = ''; return; }
  if (qty > s.stock) { el.textContent = `Only ${s.stock} in stock`; return; }
  draw(el, moveHtml([{ label: 'With you', from: s.stock, to: s.stock - qty, tone: 'mint' }, { label: 'On their shelf', from: st.outstanding, to: st.outstanding + qty, tone: 'sky' }]));
}
export function confirmSend() {
  const s = getState(), st = storeById(activeId);
  if (!validateFields([
    { id: 'send-qty', test: v => (parseInt(v) || 0) > 0, msg: 'Enter a quantity greater than 0' },
    { id: 'send-qty', test: v => (parseInt(v) || 0) <= s.stock, msg: `Only ${s.stock} in stock` },
    { id: 'send-rate', test: v => { const n = parseFloat(v); return !isNaN(n) && n >= 0 && n <= 100; }, msg: 'Commission must be between 0 and 100' },
  ])) return;
  const qty = parseInt($('send-qty').value) || 0, date = $('send-date').value, rate = Number.isFinite(parseFloat($('send-rate').value)) ? parseFloat($('send-rate').value) : st.rate, notes = $('send-notes').value.trim();
  shipToStore(activeBook, st.id, { qty, rate, date, notes });
  closeM('send-books'); renderStores(); screens.renderLedger(); screens.updateDash();
  showToast(`✓ ${qty} books sent to ${st.name}`);
}

// ── BULK SEND (ship to several stores in one pass) ──────────────────────
export function openBulkSend() {
  const s = getState();
  if (!s.stores.length) { showToast('Add a store first', 'warn'); return; }
  draw($('bulk-send-list'), s.stores.map(st => `<label class="bulk-send-row">
    <input type="checkbox" class="bulk-send-check" data-sid="${st.id}" ${on.change('bulkCheckChanged', String(st.id))}>
    <span class="bulk-send-info"><span class="bulk-send-name">${escapeHtml(st.name)}</span>${st.city ? `<span class="bulk-send-city"> · ${escapeHtml(st.city)}</span>` : ''}<br><span class="bulk-send-meta">${st.rate}% commission · <span class="mono-num">${st.outstanding}</span> outstanding</span></span>
    <input type="number" class="bulk-send-qty" data-sid="${st.id}" min="0" value="0" inputmode="numeric" ${on.input('bulkQtyChanged', String(st.id))}>
  </label>`).join(''));
  $('bulk-qty').value = '10';
  $('bulk-date').value = today();
  $('bulk-rate').value = '';
  $('bulk-notes').value = '';
  $('bulk-send-stock').textContent = s.stock;
  updateBulkSendSummary();
  openM('bulk-send');
}
export function bulkRowEls(sid) {
  return {
    cb: document.querySelector(`#bulk-send-list .bulk-send-check[data-sid="${sid}"]`),
    qty: document.querySelector(`#bulk-send-list .bulk-send-qty[data-sid="${sid}"]`),
  };
}
export function bulkApplyQty() {
  const q = parseInt($('bulk-qty').value) || 0;
  getState().stores.forEach(st => {
    const { cb, qty } = bulkRowEls(st.id);
    if (cb) cb.checked = q > 0;
    if (qty) qty.value = q;
  });
  updateBulkSendSummary();
}
export function bulkQtyChanged(sid) {
  const { cb, qty } = bulkRowEls(sid);
  const q = qty ? parseInt(qty.value) || 0 : 0;
  if (cb) cb.checked = q > 0;
  updateBulkSendSummary();
}
export function bulkCheckChanged(sid) {
  const { cb, qty } = bulkRowEls(sid);
  if (cb && qty) {
    if (cb.checked && (parseInt(qty.value) || 0) <= 0) qty.value = parseInt($('bulk-qty').value) || 1;
    else if (!cb.checked) qty.value = 0;
  }
  updateBulkSendSummary();
}
export function updateBulkSendSummary() {
  let total = 0, count = 0;
  getState().stores.forEach(st => {
    const { cb, qty } = bulkRowEls(st.id);
    const q = qty ? parseInt(qty.value) || 0 : 0;
    if (cb && cb.checked && q > 0) { total += q; count++; }
  });
  const stock = getState().stock;
  $('bulk-send-total').textContent = total;
  $('bulk-send-count').textContent = count;
  const totEl = $('bulk-send-total');
  if (totEl) totEl.style.color = total > stock ? 'var(--os-text-bad)' : '';
}
export function confirmBulkSend() {
  const s = getState();
  const rateRaw = $('bulk-rate').value.trim();
  const overrideRate = rateRaw === '' ? null : parseFloat(rateRaw);
  if (overrideRate !== null && (isNaN(overrideRate) || overrideRate < 0 || overrideRate > 100)) { showToast('Commission override must be between 0 and 100', 'err'); return; }
  const date = $('bulk-date').value || today();
  const notes = $('bulk-notes').value.trim();
  const picks = [];
  s.stores.forEach(st => {
    const { cb, qty } = bulkRowEls(st.id);
    const q = qty ? parseInt(qty.value) || 0 : 0;
    if (cb && cb.checked && q > 0) picks.push({ st, qty: q });
  });
  if (!picks.length) { showToast('Select at least one store and a quantity', 'warn'); return; }
  const totalQty = picks.reduce((a, p) => a + p.qty, 0);
  if (totalQty > s.stock) { showToast(`Only ${s.stock} in stock — you selected ${totalQty}`, 'err'); return; }
  shipToStores(activeBook, picks.map(p => ({ storeId: p.st.id, qty: p.qty, rate: overrideRate !== null ? overrideRate : p.st.rate, date, notes })));
  closeM('bulk-send'); renderStores(); screens.renderLedger(); screens.updateDash();
  showToast(`✓ Sent ${totalQty} book${totalQty > 1 ? 's' : ''} to ${picks.length} store${picks.length > 1 ? 's' : ''}`);
}
