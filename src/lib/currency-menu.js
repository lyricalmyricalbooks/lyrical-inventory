// The menu of currencies for a bookshop's sale or payment.
//
// A shop abroad sells at its own price and may pay in its own money. The ledger
// still keeps one book-currency figure per sale (every total adds those up);
// the foreign side rides along on the row. See lib/consignment-fx.js.
import { escapeHtml } from './html.js';
import { PICKER_CURRENCIES, getSym, setSelectCurrency } from './money.js';

export function fillConsignCurrencySelect(sel, bookCode, selected) {
  if (!sel) return;
  const codes = [bookCode, ...PICKER_CURRENCIES.filter(c => c !== bookCode)];
  sel.innerHTML = codes.map(c => `<option value="${c}">${c} ${escapeHtml(getSym(c))}${c === bookCode ? ' · book' : ''}</option>`).join('');
  setSelectCurrency(sel, selected || bookCode);
}
