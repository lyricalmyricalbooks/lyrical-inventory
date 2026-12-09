// ── BANK CHARGE NAMES ────────────────────────────────────────────────────
//
// Banks print shops in capitals with store numbers, phone numbers and a
// province tacked on ("ADOBE *CREATIVE CLOUD 800-833-6687 ON"). This turns
// that into the name a person would say ("Adobe Creative Cloud") for the
// heading of a charge. The bank's own text always stays on the row as the
// small grey detail, and nothing here changes what is matched or filed.

const PROVINCES = new Set(['ON', 'BC', 'AB', 'QC', 'MB', 'SK', 'NS', 'NB', 'NL', 'PE', 'PEI', 'YT', 'NT', 'NU']);
const COUNTRIES = new Set(['CA', 'US', 'USA', 'GBR', 'GB', 'IRL', 'CAN']);
// Card-terminal prefixes that say how the shop is paid, not who it is.
const PREFIX = /^(?:SQ|TST|PP|PAYPAL|SP|GOOGLE|AMZN MKTP|AMZN)\s*\*\s*/i;
const SMALL = new Set(['and', 'of', 'the', 'at', 'on', 'in', 'for', 'to']);

function titleWord(word, first) {
  const lower = word.toLowerCase();
  if (!first && SMALL.has(lower)) return lower;
  // Short all-letter words with no vowels are usually initials (TD, LCBO, IGA).
  if (word.length <= 4 && !/[aeiouy]/i.test(word)) return word.toUpperCase();
  return lower.replace(/(^|[-'’/])([a-z])/g, (m, a, b) => a + b.toUpperCase());
}

/** The shop as a person would say it, or the text as given when nothing can be tidied. */
export function prettyShop(description) {
  const raw = String(description ?? '').trim();
  if (!raw) return '';
  let text = raw;
  // "AMZN Mktp CA*2K4L19P" is Amazon; keep the one name that matters.
  if (/^AMZN\s*MKTP/i.test(text)) return 'Amazon';
  text = text.replace(PREFIX, '').replace(/\s*\*\s*/g, ' ');
  const words = text.split(/\s+/).filter(Boolean);
  const kept = [];
  for (const w of words) {
    if (/\d/.test(w) || /^#/.test(w)) continue;                  // store, phone and reference numbers
    kept.push(w);
  }
  while (kept.length > 1 && (PROVINCES.has(kept[kept.length - 1].toUpperCase()) || COUNTRIES.has(kept[kept.length - 1].toUpperCase()))) kept.pop();
  const name = kept.map((w, i) => titleWord(w, i === 0)).join(' ').trim();
  return name.replace(/\.(com|ca)$/i, m => m.toLowerCase()) || raw;
}

/** True when the tidy name adds nothing over the bank's text, so the detail line can skip it. */
export function sameShopText(description, pretty) {
  const norm = s => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return norm(description) === norm(pretty);
}
