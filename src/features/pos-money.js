// The register: its currencies, its exchange rates, and how an amount is written.
import { readJson, storageRead, storageSet } from '../data/device.js';
import { getSym, normalizeCurrencyCode } from '../lib/money.js';
import { fairHere, posBooksMap, till } from './pos-state.js';

const POS_FX_STORAGE_KEY = 'lm_pos_exchange_rates_v1';
export const POS_FX_FETCHED_AT_KEY = 'lm_pos_fx_fetched_at';
// How many CAD one unit of each currency is worth. These are only the offline
// seed values used until the seller taps "Rates" — a stall with no signal
// still totals a cart instead of showing "—" next to every price.
const POS_DEFAULT_CAD_RATES = { CAD: 1, EUR: 1.47, USD: 1.36, GBP: 1.73, MXN: 0.075 };

// Default to the native currency of the first available book, falling back to EUR
export const POS_CURRENCY_KEY = 'lm-pos-currency';

export function _getPosDefaultCurrency() {
  // The currency last charged in on this device, e.g. EUR at a fair abroad.
  const saved = storageRead(POS_CURRENCY_KEY); if (saved) return saved;
  const firstBook = Object.values(posBooksMap())[0];
  return firstBook ? currencyToCode(firstBook.currency) : 'EUR';
}
export const FAIR_CURRENCY_KEY = 'lm-fair-currency';

/** The fair's currency, unless the seller switched to another at this fair. */
export function fairCurrencyChoice(plan) {
  const v = readJson(FAIR_CURRENCY_KEY, null);
  if (v?.fair === plan.id && v.plan === plan.currency && v.code) return v.code;
  return plan.currency;
}

export function posCurrencyChosenOnDevice() {
  return !!storageRead(POS_CURRENCY_KEY);
}

export function loadPosExchangeRates() {
  return { ...POS_DEFAULT_CAD_RATES, ...readJson(POS_FX_STORAGE_KEY, {}), CAD: 1 };
}

/**
 * How many CAD one unit of `code` is worth from the register's rates (the
 * saved ones, else the offline seed values), or 0 when it has none. For
 * screens that must convert before a live rate has been fetched.
 */
export function posCadRate(code) {
  const rates = Object.keys(till.rates).length ? till.rates : loadPosExchangeRates();
  const r = Number(rates[String(code || '').toUpperCase()]);
  return Number.isFinite(r) && r > 0 ? r : 0;
}

export function savePosExchangeRates() {
  storageSet(POS_FX_STORAGE_KEY, JSON.stringify(till.rates));
}

// Delegate to the canonical helpers defined earlier so the POS uses the
// same symbol↔code mapping as the rest of the app (avoids CA$/CAD and
// $/USD ambiguities).
export function currencyToCode(cur) {
  return normalizeCurrencyCode(cur, 'EUR');
}

export function codeToSymbol(code) {
  return getSym(code);
}

// Building an Intl.NumberFormat costs ~60× more than calling .format() on one,
// and the POS grid asks for two or three per book tile on every re-render, so
// keep one formatter per currency code. An invalid code still throws at
// construction (never cached), exactly as before.
// Not fmt(): the till shows prices the browser's way (US dollars as "$", not "US$").
const _posFormatters = new Map();

export function posFormat(amount, currencyCode) {
  let fmt = _posFormatters.get(currencyCode);
  if (!fmt) {
    fmt = new Intl.NumberFormat('en-US', { style: 'currency', currency: currencyCode });
    _posFormatters.set(currencyCode, fmt);
  }
  return fmt.format(amount || 0);
}

export function convertCurrency(amount, fromCode, toCode) {
  if (fromCode === toCode) return amount;
  const fromRate = till.rates[fromCode];
  const toRate = till.rates[toCode];
  if (!fromRate || !toRate) return null;
  const cadValue = amount * fromRate;
  return cadValue / toRate;
}

// Currencies offered as the POS transaction currency, and the set
// posConfigureRates() fetches live rates for. Book currencies come first so a
// title's own currency is always selectable; the fixed tail covers the
// currencies taken at the table regardless of what the books are priced in
// (MXN for Mexican fairs).
export function getPOSCurrencies() {
  const fromBooks = Object.values(posBooksMap()).map((b) => currencyToCode(b.currency));
  const here = fairHere()?.plan?.currency;
  const unique = Array.from(new Set([...fromBooks, 'EUR', 'CAD', 'USD', 'MXN', ...(here ? [here] : [])]));
  return unique.filter(Boolean);
}
