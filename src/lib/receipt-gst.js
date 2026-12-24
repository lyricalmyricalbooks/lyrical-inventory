// The GST or HST on a receipt: the part of its tax a registered business gets
// back. Kept on the expense as `gst`, in the currency the receipt was paid in.

const money = (v) => { const n = typeof v === 'string' ? Number(v.replace(/[^0-9.-]/g, '')) : Number(v); return Number.isFinite(n) ? Math.round(n * 100) / 100 : 0; };

/**
 * The GST/HST the receipt reader found, or null when it found none. An answer
 * from before the reader was asked for it on its own only has the whole tax,
 * which is GST/HST on most Canadian receipts. Tax charged abroad never counts.
 */
export function scannedGst(parsed, currency) {
  const amount = money(parsed?.amount);
  const own = parsed?.gst != null && parsed.gst !== '';
  const gst = own ? money(parsed.gst) : String(currency || '').toUpperCase() === 'CAD' ? money(parsed?.tax) : 0;
  return gst > 0 && gst < amount ? gst : null;
}

/** The GST/HST among the taxes an emailed receipt lists by name, or null when it doesn't name them. */
export function gstFromTaxLines(lines, amount) {
  const named = (lines || []).filter((l) => l && l.name && l.amount != null);
  if (!named.length) return null;
  const gst = money(named.filter((l) => /\b(gst|hst|tps|tvh)\b/i.test(l.name)).reduce((sum, l) => sum + money(l.amount), 0));
  return gst < money(amount) ? gst : null;
}

/** What a form's GST box holds: a number, or null when it is empty or can't be right. */
export function typedGst(text, amount) {
  const raw = String(text ?? '').trim();
  const n = Number(raw);
  return raw && Number.isFinite(n) && n >= 0 && n < Math.abs(Number(amount) || 0) ? money(n) : null;
}
