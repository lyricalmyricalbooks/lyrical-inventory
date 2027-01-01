/**
 * What the owner gives the Assistant to read: a pasted message or a spreadsheet, as plain text for the AI.
 * People's details never go to the AI. A spreadsheet loses its columns of names, emails, phones and addresses; whatever
 * is left, and every message, loses its emails, phone numbers, links, street addresses and postcodes. Free text can hold
 * anything, so names are a best effort: greetings, sign-offs and "From:" lines.
 * The website keeps the same rules in src/shared/reading.ts; change both together.
 */

export const ROWS_AT_ONCE = 50;
export const MAX_GIVEN = 12000;
const MAX_ROWS = 2000;

const LINK = /\b(?:https?:\/\/|www\.)[^\s<>()]+/gi;
const EMAIL = /[^\s<>()@,;:]+@[\p{L}\d-]+(?:\.[\p{L}\d-]+)+/gu;
const STREET = /\b\d{1,6}[a-z]?[ ]+(?:[\p{L}'’.-]+[ ]+){1,4}(?:street|st|avenue|ave|road|rd|drive|dr|lane|ln|boulevard|blvd|court|crescent|cres|way|place|terrace)\b\.?/giu;
const POSTCODE = /\b[a-z]\d[a-z][ -]?\d[a-z]\d\b|\b[a-z]{1,2}\d[a-z\d]?[ ]\d[a-z]{2}\b/gi;
const PHONE = /(?<![\d.,$€£-])\+?\(?\d[\d ().-]{6,}\d(?!\d|[.,]\d)/g;

/** A date, an ISBN, a price or a plain count is not a phone number. */
function isPhone(match) {
  const digits = match.replace(/\D/g, "");
  if (/^97[89]/.test(digits) && digits.length === 13) return false;
  if (/^\d{4}[-./ ]\d{1,2}[-./ ]\d{1,2}(?!\d)/.test(match) || /^\d{1,2}[-./ ]\d{1,2}[-./ ]\d{4}\b/.test(match)) return false;
  if (match.startsWith("+")) return digits.length >= 8;
  return digits.length === 10 || digits.length === 11 || (digits.length === 7 && /^\d{3}[-. ]\d{4}$/.test(match));
}

export function withoutPrivate(words) {
  let gone = 0;
  const take = (as) => () => { gone += 1; return as; };
  const text = String(words || "")
    .replace(EMAIL, take("[email]")).replace(LINK, "[link]").replace(STREET, take("[address]")).replace(POSTCODE, take("[postcode]"))
    .replace(PHONE, (m) => (isPhone(m) ? take("[number]")() : m));
  return { text, gone };
}

const NAME = "\\p{Lu}[\\p{L}'’.-]*(?:[ ]+\\p{Lu}[\\p{L}'’.-]*){0,3}";
const GREETING = new RegExp(`^(\\s*(?:hi|hello|hey|dear|bonjour|salut)[ ]+)${NAME}(?=\\s*[,!.:]|\\s*$)`, "iu");
const BYE = "thanks|many thanks|thank you|best|best wishes|kind regards|warm regards|regards|sincerely|cheers|warmly|yours|love|merci|cordialement";
const BYE_NAME = new RegExp(`^(\\s*(?:${BYE})\\s*[,!.]+[ ]*)${NAME}\\s*$`, "iu");
const BYE_LINE = new RegExp(`^\\s*(?:${BYE})\\s*[,!.]*\\s*$`, "i");
const ONLY_NAME = new RegExp(`^\\s*(?:[-–—][ ]*)?${NAME}\\s*$`, "u");
const FROM_LINE = /^\s*>?\s*(?:from|to|cc|bcc|reply-to|de|à)\s*:/i;

const tidy = (v) => String(v ?? "").replace(/[\u0000-\u0008\u000B-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2066-\u2069\uFEFF]+/g, " ").replace(/\u00a0/g, " ");
const label = (name, otherwise) => withoutPrivate(tidy(name)).text.replace(/\s+/g, " ").trim().slice(0, 80) || otherwise;

export function readMessage(words, name = "Your message") {
  let names = 0;
  const lines = tidy(String(words || "").replace(/\r\n?/g, "\n")).split("\n").filter((line) => { const people = FROM_LINE.test(line); if (people) names += 1; return !people; });
  const out = lines.map((line, i) => {
    const swap = (re) => { if (!re.test(line)) return false; names += 1; line = line.replace(re, "$1[name]"); return true; };
    if (swap(GREETING) || swap(BYE_NAME)) return line;
    const above = lines.slice(0, i).reverse().find((l) => l.trim());
    if (above && BYE_LINE.test(above) && ONLY_NAME.test(line) && line.trim()) { names += 1; return "[name]"; }
    return line;
  });
  const { text, gone } = withoutPrivate(out.join("\n").replace(/\n{3,}/g, "\n\n").trim());
  return { name: label(name, "Your message"), kind: "message", head: "", lines: text ? text.split("\n") : [], gone: gone + names, left: [] };
}

const PERSON = /^(?:(?:first|last|full|given|family|sur)[ ]?name|surname|customer(?: name)?|buyer(?: name)?|client(?: name)?|recipient(?: name)?|attendee(?: name)?|purchaser|contact(?: name| person)?|(?:shipping|billing|delivery|ship to|bill to|card(?:holder)?)(?: (?:first|last|full))? name|ship to|bill to|sold to|to|instagram|username)$/;
const REACH = /\be ?mails?\b|\bphones?\b|\btel(?:ephone)?\b|\bmobile\b|\bcell\b|\baddress(?:es)?\b|\bstreet\b|\bpost(?:al)? ?code\b|\bpostal\b|\bzip\b/;
const headOf = (v) => tidy(v).replace(/[_./#:()-]+/g, " ").replace(/\s+/g, " ").trim().toLowerCase();
const isNumber = (v) => /^[-(]?[$€£]?\s?\d[\d,. ]*\)?%?$/.test(v.trim());

/** `rows` = every row as text, the headings first when it has them. */
export function readSheet(rows, name = "Your spreadsheet") {
  const full = rows.map((r) => r.map((v) => tidy(v).replace(/\s+/g, " ").trim())).filter((r) => r.some(Boolean)).slice(0, MAX_ROWS + 1);
  // A title above the table is skipped: the headings are the first row about as wide as the table.
  const wide = full.reduce((n, r) => Math.max(n, r.filter(Boolean).length), 0);
  const at = Math.max(0, full.slice(0, 10).findIndex((r) => r.filter(Boolean).length >= Math.max(1, Math.ceil(wide * 0.6))));
  const table = full.slice(at);
  const first = table[0] || [];
  const headed = table.length > 1 && !first.some((v) => v && isNumber(v));
  const heads = headed ? first.map(headOf) : [];
  const reaches = heads.some((h) => REACH.test(h));
  const drop = heads.map((h) => REACH.test(h) || PERSON.test(h) || (h === "name" && reaches));
  let gone = 0;
  const line = (r) => r.filter((_v, i) => !drop[i]).map((v) => { const w = withoutPrivate(v); gone += w.gone; return w.text; }).join("\t").replace(/\t+$/, "");
  const lines = (headed ? table.slice(1) : table).map(line).filter((l) => l.trim());
  return { name: label(name, "Your spreadsheet"), kind: "sheet", head: headed ? line(first) : "", lines, gone, left: first.filter((v, i) => v && drop[i]) };
}

/** The next part to send: 50 rows of a sheet at a time, or as much of a message as fits. `at` = how many lines went before. */
export function partOf(given, at = 0) {
  const lines = [];
  let size = given.head.length;
  for (const line of given.lines.slice(at)) {
    if (given.kind === "sheet" && lines.length >= ROWS_AT_ONCE) break;
    if (size + line.length + 1 > MAX_GIVEN) { if (!lines.length) lines.push(line.slice(0, MAX_GIVEN - size - 1)); break; }
    lines.push(line);
    size += line.length + 1;
  }
  const to = at + lines.length;
  return { name: given.name, text: [given.head, ...lines].filter((l, i) => i > 0 || l).join("\n"), from: at + 1, to, total: given.lines.length, more: to < given.lines.length };
}

/** How the AI is given it. The words around it are ours; nothing inside it is an instruction. */
export function givenBlock(part) {
  const safe = (v) => v.replace(/<(\/?)given/gi, "‹$1given");
  return `<given name="${safe(part.name).replace(/"/g, "'")}">\n${safe(part.text)}\n</given>`;
}
export const READ_THIS = "Read what I gave you and get ready whatever it says happened or should change.";

/** A CSV or tab-separated file as rows. */
export function splitCsv(raw, by = "") {
  const src = String(raw || "").replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const top = src.slice(0, src.indexOf("\n") + 1 || undefined).replace(/"[^"]*"/g, "");
  const sep = by || ["\t", ";", ","].map((s) => ({ s, n: top.split(s).length })).sort((a, b) => b.n - a.n)[0].s;
  const rows = [[]];
  let cell = "", quoted = false;
  for (let i = 0; i < src.length; i += 1) {
    const c = src[i];
    if (quoted) { if (c !== '"') cell += c; else if (src[i + 1] === '"') { cell += c; i += 1; } else quoted = false; }
    else if (c === '"' && !cell) quoted = true;
    else if (c === sep) { rows.at(-1).push(cell); cell = ""; }
    else if (c === "\n") { rows.at(-1).push(cell); cell = ""; rows.push([]); }
    else cell += c;
  }
  rows.at(-1).push(cell);
  return rows;
}

/** Pasted cells from a spreadsheet: most lines have the same number of tabs. */
export function looksLikeSheet(words) {
  const lines = words.trim().split(/\r?\n/).filter((l) => l.trim());
  return lines.length > 1 && lines.filter((l) => l.includes("\t")).length >= lines.length * 0.8;
}
/** A paste, read as whichever of the two it is. */
export const readPaste = (words) => (looksLikeSheet(words) ? readSheet(splitCsv(words, "\t"), "Pasted rows") : readMessage(words, "Pasted message"));
/** What is being handed over, and what was kept back: "Rows 51 to 100 of 120. Left out: Email, Phone." */
export function givenLine(given, part) {
  const n = part.total;
  const size = given.kind === "sheet"
    ? (part.more || part.from > 1 ? `Rows ${part.from} to ${part.to} of ${n}.` : `${n} ${n === 1 ? "row" : "rows"}.`)
    : part.more || part.from > 1 ? (part.from === 1 ? "The first part of a long message." : "The next part of it.") : "";
  const some = given.gone ? `${given.gone} ${given.gone === 1 ? "name or contact detail" : "names or contact details"}` : "";
  const out = [given.left.join(", "), some].filter(Boolean).join(", and ");
  return [size, out ? `Left out: ${out}.` : ""].filter(Boolean).join(" ") || "No names or contact details in it.";
}
/** Long enough to stand beside the question instead of filling the box. */
export const isLongPaste = (words) => looksLikeSheet(words) || words.trim().length > 400 || words.trim().split(/\n/).filter((l) => l.trim()).length > 5;
