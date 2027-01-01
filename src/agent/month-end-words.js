// Small facts the month-end review needs: which month, which currency, which kind of sale.
import { getBookCurrencyCode, normalizeCurrencyCode } from '../lib/money.js';

const ISO_DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const ISO_MONTH_RE = /^\d{4}-\d{2}$/;

export const isIsoDay = (v) => ISO_DAY_RE.test(String(v || '').slice(0, 10)) && Number.isFinite(Date.parse(String(v).slice(0, 10)));
export const isoDay = (v) => (isIsoDay(v) ? String(v).slice(0, 10) : '');
export const inMonth = (dateVal, month) => String(dateVal || '').slice(0, 7) === month;
export const isFairSale = (h) => /fair|market|festival/i.test(String(h?.chan || '')) || !!h?.event;
export const isPosSale = (h) => /\bpos\b|in[- ]person|square|tap/i.test(String(h?.chan || ''));
export const isWebsiteSale = (h) => /website|web store|online/i.test(String(h?.chan || ''));
export const isBigCartelSale = (h) => /big\s*cartel/i.test(String(h?.chan || ''));
export const isReturnEntry = (h) => h?.type === 'Return' || Number(h?.qty) < 0 || Number(h?.returnedAmount) > 0;
export const normOrderKey = (v) => String(v || '').trim().toUpperCase();
export const uniqueStrings = (list) => [...new Set((list || []).filter((x) => x != null && String(x).trim() !== '').map(String))];
export const isKnownNumber = (v) => v !== null && v !== undefined && v !== '' && Number.isFinite(Number(v));

export function resolveCurrency(raw, book = null) {
  if (raw != null && String(raw).trim() !== '') {
    const code = normalizeCurrencyCode(raw, '');
    if (code) return code;
  }
  if (book) return getBookCurrencyCode(book);
  return 'UNKNOWN';
}

export function classifyExpense(exp) {
  const cat = String(exp?.cat || '').toLowerCase();
  const ref = String(exp?.ref || '');
  if (/print|production|binding|paper/i.test(cat)) return 'printCosts';
  if (/postage|shipping|freight|courier/i.test(cat) || /^(shippo:|canadapost:|postage[:-]|chitchats:)/i.test(ref)) {
    return 'postage';
  }
  if (/fee|stripe|platform|booth|table|commission|merchant/i.test(cat)) return 'fees';
  return 'otherExpenses';
}

export const counted = (n, one, many) => `${n} ${Number(n) === 1 ? one : many}`;

export function monthBounds(month) {
  const [y, m] = String(month).split('-').map(Number);
  const start = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-01`;
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const end = `${String(y).padStart(4, '0')}-${String(m).padStart(2, '0')}-${String(lastDay).padStart(2, '0')}`;
  return { start, end };
}

export function evidenceItem(id, area, reason, { severity = 'warning', sourceId = '', currency = '' } = {}) {
  return {
    id: String(id),
    area: String(area),
    severity,
    reason: String(reason),
    sourceId: String(sourceId || ''),
    ...(currency ? { currency: String(currency) } : {}),
  };
}
