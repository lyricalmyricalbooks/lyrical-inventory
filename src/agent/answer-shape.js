// How an answer is laid out. The helper writes ordinary words; this reads their shape (a figure, a list of books, a table,
// steps) so the card can show them well. It asks no AI, and what it doesn't recognise stays plain words: nothing the helper
// said is ever dropped. Pure. The website's Assistant has the same rules in its src/app/admin/assistant/answerShape.ts.
//
// Blocks: { kind: 'text', text } | { kind: 'list' | 'steps', items } | { kind: 'table', head, rows }. A shape's parts are
// blocks too, plus { kind: 'rows' | 'split', rows: [{ name, detail, value, pill: { text, urgent } | null, share? }] };
// its tables also carry number (which columns are figures) and best (the row the answer calls the best, or -1).

export const plainWords = (text) => text.replace(/\*\*(.+?)\*\*/g, '$1');
const tidy = (text) => { const t = text.trim().replace(/^[,;:]\s*/, ''); return t.replace(/^(\**)([a-z])/, (_, stars, c) => stars + c.toUpperCase()); };
const cells = (line) => line.replace(/^\||\|$/g, '').split('|').map((c) => c.trim());

/** Paragraphs, dash lists, numbered steps and tables, in the order they were said. */
export function answerBlocks(say) {
  const out = [], lines = String(say || '').split('\n').map((l) => l.trim());
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line) continue;
    if (line.includes('|') && /^\|?[\s:|-]*-[\s:|-]*$/.test(lines[i + 1] || '') && (lines[i + 1] || '').includes('|')) {
      const head = cells(line), rows = [];
      i += 2;
      while (i < lines.length && lines[i].includes('|')) { rows.push(cells(lines[i])); i += 1; }
      i -= 1;
      out.push({ kind: 'table', head, rows });
      continue;
    }
    const dash = /^[-*•]\s+(.+)$/.exec(line), step = /^\d{1,2}[.)]\s+(.+)$/.exec(line), kind = dash ? 'list' : 'steps', last = out.at(-1);
    const item = (dash || step)?.[1];
    if (!item) out.push({ kind: 'text', text: line.replace(/^#{1,4}\s+/, '') });
    else if (last?.kind === kind) last.items.push(item);
    else out.push({ kind, items: [item] });
  }
  return out;
}

const SHORT_WORD = /(?:^|[\s(])(?:Mr|Mrs|Ms|Dr|St|No|Nos|vs|approx|e\.g|i\.e|Vol|Inc|Ltd|Co|Ave|etc|[A-Z])\.$/;
/** The first sentence, and the rest. Never cuts inside bold, a number or a short form. */
export function firstSentence(text) {
  for (const m of text.matchAll(/[.!?](?:\*\*)?(?=\s)/g)) {
    const end = m.index + m[0].length, head = text.slice(0, end);
    if ((head.match(/\*\*/g) || []).length % 2 || SHORT_WORD.test(head) || !/^\s+["“'(*]*[A-Z0-9]/.test(text.slice(end))) continue;
    return [head, text.slice(end).trim()];
  }
  return [text, ''];
}

const MONEY = String.raw`[-−]?(?:CA|US)?[$€£]\s?\d[\d,]*(?:\.\d+)?|[-−]?\d[\d,]*(?:\.\d+)?\s?€`;
const ALL_MONEY = new RegExp(`^(?:${MONEY})$`), ANY_MONEY = new RegExp(MONEY, 'g');
const COUNT = /^[-−]?\d[\d,]*(?:\.\d+)?(?:%|\s[a-z]+)?$/i;
const isFigure = (t) => ALL_MONEY.test(t) || COUNT.test(t);
const amount = (t) => Number(t.replace(/[−]/g, '-').replace(/[^\d.-]/g, '')) || 0;
const currency = (t) => t.replace(/[-−\d.,\s]/g, '');

/** What has to stand before a figure for it to read on its own: "You took", "That is". */
const BEFORE = /(?:^|\s)(?:took|made|sold|earned|spent|is|are|was|were|came to|come to|owes?(?: you)?|owed|have|has|had|total(?:s|led)?|worth|cost|costs|brought in|kept|paid|got|left with)$/i;
const AFTER = /^\s*(?:more|less|fewer|off|each|per|a|an|or|to|and|cheaper|higher|lower|short|too)\b/i;
function figureIn(sentence) {
  const bold = [...sentence.matchAll(/\*\*(.+?)\*\*/g)].filter((m) => isFigure(m[1].trim()));
  const money = [...sentence.matchAll(ANY_MONEY)];
  const at = bold.length === 1 ? bold[0] : !bold.length && money.length === 1 ? money[0] : null;
  if (!at) return null;
  const before = sentence.slice(0, at.index).trim(), after = sentence.slice(at.index + at[0].length);
  if (before.length > 44 || before.includes('**') || (before && !BEFORE.test(before)) || AFTER.test(after)) return null;
  return { label: before, figure: (at[1] || at[0]).trim(), rest: tidy(after.replace(/^\s*[.!]\s*/, '')) };
}

const OUT = /^(?:about to run out|gone|runs? out|sold out|out of stock|out|none left|overdue|late)\b.{0,26}$/i;
const MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
function pillOf(clause, now, low) {
  const text = clause.trim().replace(/\.$/, '');
  if (!OUT.test(text)) return null;
  const span = /(\d+)\s+(day|week|month)s?/i.exec(text), day = /(\d{1,2})\s+([a-z]{3,9})\b/i.exec(text) || null;
  let days = 0;
  if (span) days = Number(span[1]) * ({ day: 1, week: 7, month: 30 })[span[2].toLowerCase()];
  else if (day) {
    const month = MONTHS.findIndex((m) => m.startsWith(day[2].toLowerCase()));
    if (month < 0) return null;
    const at = new Date(now.getFullYear(), month, Number(day[1]));
    if (at.getTime() < now.getTime() - 60 * 864e5) at.setFullYear(at.getFullYear() + 1);
    days = (at.getTime() - now.getTime()) / 864e5;
  } else if (/\b(?:next|in|by|around|before|after)\b/i.test(text)) days = 30;
  // "Three books will run out": the pill only has to say when.
  const when = low ? text.replace(/^(?:gone|runs? out|out)\s+(?=(?:around|about|by|in|before)\b)/i, '') : text;
  return { text: tidy(when).replace(/\b(Jan|Feb|Mar|Apr|Aug|Sep|Oct|Nov|Dec)[a-z]{2,}\b/, '$1'), urgent: days <= 14 };
}

/** "**Harbour Lights**: 3 left, sells about 11 a month, gone around 31 December" */
function rowOf(item, now, low) {
  const bold = /^\*\*(.+?)\*\*\s*(.*)$/.exec(item), plain = bold ? null : /^([^:*]{2,60}):\s+(.+)$/.exec(item);
  const name = (bold?.[1] || plain?.[1] || '').replace(/:$/, '').trim();
  let detail = (bold?.[2] ?? plain?.[2] ?? '').replace(/^[:,–—-]\s*/, '').trim();
  if (!name || isFigure(name) || (bold && !detail && !bold[1])) return null;
  let value = '', pill = null;
  const said = plainWords(detail).replace(/\.$/, '');
  const front = new RegExp(`^(${MONEY})(?:$|,\\s*|\\s+(?=\\())(.*)$`).exec(said), back = new RegExp(`^(.*?)(?:,|:)\\s+(${MONEY})$`).exec(said);
  if (isFigure(said)) { value = said; detail = ''; }
  else if (front) { value = front[1]; detail = front[2].replace(/^\(([^()]*)\)$/, '$1'); }
  else if (back) { value = back[2]; detail = back[1]; }
  const clauses = detail.split(/,\s+(?:and\s+)?/), at = value ? -1 : clauses.findIndex((c) => pillOf(plainWords(c), now, low));
  if (at >= 0) { pill = pillOf(plainWords(clauses[at]), now, low); detail = clauses.filter((_, i) => i !== at).join(', '); }
  return { name, detail: tidy(detail), value, pill };
}
const rowsOf = (items, now, low) => {
  const rows = items.map((i) => rowOf(i, now, low));
  return rows.every((r) => !!r) && rows.some((r) => r.detail || r.value || r.pill) ? rows : null;
};

/** "The book fair brought in CA$1,120 (24 copies), the website CA$1,050 (22 copies), and shops CA$670." */
function sentenceRows(text) {
  const [one, more] = firstSentence(text);
  if (more || text.includes('**')) return null;
  const parts = one.replace(/\.$/, '').split(/,\s+(?:and\s+)?|\s+and\s+(?=[^,]*[$€£]\d)/);
  const rows = parts.map((p) => {
    const m = new RegExp(`^(?:the\\s+)?(.{2,40}?)\\s+(?:(?:brought in|made|took|gave|came to)\\s+)?(${MONEY})(?:\\s+\\((.+)\\))?$`, 'i').exec(p);
    return m && { name: tidy(m[1]), value: m[2], detail: tidy(m[3] || ''), pill: null };
  });
  return rows.length > 1 && rows.every((r) => !!r) ? rows : null;
}
/** The bar is only drawn when the parts really make up the figure above it. */
function splitOf(rows, figure) {
  if (!rows || rows.length < 2 || rows.length > 6 || !ALL_MONEY.test(figure)) return null;
  const whole = amount(figure);
  if (!(whole > 0) || rows.some((r) => !ALL_MONEY.test(r.value) || currency(r.value) !== currency(figure) || amount(r.value) <= 0)) return null;
  const sum = rows.reduce((n, r) => n + amount(r.value), 0);
  return Math.abs(sum - whole) < 1 ? { kind: 'split', rows: rows.map((r) => ({ ...r, share: amount(r.value) / sum })) } : null;
}

const NUMBER_CELL = new RegExp(`^(?:${MONEY}|[-−+]?\\d[\\d,]*(?:\\.\\d+)?%?|[-–—]?)$`);
function tableOf({ head, rows }, words) {
  const width = Math.max(head.length, ...rows.map((r) => r.length)), fill = (r) => Array.from({ length: width }, (_, i) => r[i] || '');
  const all = rows.map(fill), number = Array.from({ length: width }, (_, i) => i > 0 && all.some((r) => r[i]) && all.every((r) => NUMBER_CELL.test(plainWords(r[i]))));
  // Only the row the answer itself calls the best is marked.
  const praise = words.split(/(?<=[.!?])\s+|\n/).find((s) => /\b(?:best|most|top|highest)\b/i.test(s) && !/\b(?:not|least|worst)\b/i.test(s))?.toLowerCase() || '';
  const named = all.flatMap((r, i) => {
    const name = plainWords(r[0]).toLowerCase(), first = name.split(/\s+/)[0];
    return name && (praise.includes(name) || (first.length > 3 && new RegExp(`(^|\\W)${first.replace(/\W/g, '\\$&')}(\\W|$)`).test(praise))) ? [i] : [];
  });
  return { kind: 'table', head: fill(head), rows: all, number, best: rows.length > 1 && named.length === 1 ? named[0] : -1 };
}

const LOW = /\b(?:run(?:s|ning)? (?:low|out)|out of stock|sold out|almost gone)\b/i, OWED = /\b(?:overdue|owes?|owed|owing|unpaid|needs? (?:you|your)|waiting (?:for|on) you|too long|late)\b/i;
const NO = /\b(?:no|none|nothing|nobody|not|never|isn't|aren't|won't|doesn't|don't|without)\b/i;
function toneOf(lead, figure, all) {
  const calm = NO.test(lead);
  if (!calm && (LOW.test(lead) || OWED.test(lead))) return 'apricot';
  if (ALL_MONEY.test(figure) && amount(figure) > 0 && /\b(?:took|made|sold|sales|earned|came|brought|kept|profit|revenue)\b/i.test(lead) && !/\b(?:lost|spent|cost|costs|refunded)\b/i.test(lead)) return 'mint';
  return /\b(?:orders?|parcels?|shipped|stock|copies left|in transit)\b|#[A-Z0-9]{3,}/i.test(lead) || /\border #?[A-Z0-9-]*\d/i.test(all) ? 'sky' : 'plain';
}

/**
 * tone: plain, mint, apricot or sky. label, figure, lead and note are the top of the card: the words before a figure, the
 * figure, or one sentence, then what else belongs with it. restock: it says books are running out, so a restock list is
 * the next step. choices: it asks which one is meant, and pressing one answers it.
 */
export function shapeAnswer(say, now = new Date()) {
  const blocks = answerBlocks(say), words = plainWords(say);
  const at = blocks[0]?.kind === 'table' && blocks[1]?.kind === 'text' ? 1 : 0;
  const first = blocks[at]?.kind === 'text' ? (blocks.splice(at, 1)[0]).text : '';
  let [lead, note] = firstSentence(first), label = '', figure = '', tone = 'plain';
  // A first word such as "Not yet." says too little alone.
  if (note && lead.length < 12) { const [next, rest] = firstSentence(note); if (lead.length + next.length <= 70) { lead = `${lead} ${next}`; note = rest; } }
  const found = figureIn(lead), long = plainWords(lead).length > 150;
  if (!long) tone = toneOf(plainWords(lead), found?.figure || '', first);
  const restock = tone === 'apricot' && LOW.test(plainWords(lead));
  if (found) { ({ label, figure } = found); note = [found.rest, note].filter(Boolean).join(found.rest && !/[.!?:]$/.test(found.rest) ? '. ' : ' '); lead = ''; }
  // A long opening isn't a headline: it stays ordinary words.
  else if (long) { note = first; lead = ''; }
  if (blocks.length) { lead = lead.replace(/:(\**)$/, '$1'); note = note.replace(/:(\**)$/, '$1'); }
  const parts = blocks.map((b) => {
    if (b.kind === 'table') return tableOf(b, words);
    if (b.kind === 'list') { const rows = rowsOf(b.items, now, restock); return splitOf(rows, figure) || (rows ? { kind: 'rows', rows } : b); }
    return (b.kind === 'text' && splitOf(sentenceRows(b.text), figure)) || b;
  });
  const lists = blocks.filter((b) => b.kind === 'list');
  const asks = /\?$/.test(lead) && /^(?:which|who|what|do you mean|did you mean)\b/i.test(plainWords(lead)) && lists.length === 1 && blocks.length === 1 && lists[0].items.length <= 8;
  return { tone: asks ? 'plain' : tone, label, figure, lead, note, parts, restock, choices: asks ? lists[0].items.map(plainWords) : [] };
}

/** "From the money ledger and sales history" */
export function sourceLine(sources = []) {
  if (!sources.length) return '';
  return `From ${sources.includes('both apps') ? 'both apps' : `the ${sources.length > 1 ? `${sources.slice(0, -1).join(', ')} and ${sources.at(-1)}` : sources[0]}`}`;
}
