// The checklist for a new book: its ISBN, BookNet, the website, press copies and the national library's copies.
// Pure: what is known about the book goes in, what is done and what is waiting comes out.

/** @typedef {'isbn' | 'booknet' | 'website' | 'press' | 'library'} StepId */
/**
 * `state`: done, todo (waiting for the owner), check (not known yet) or skip ("Not for this book").
 * `press`: what its button says, when there is something to press.
 * @typedef {{ id: StepId, name: string, state: 'done' | 'todo' | 'check' | 'skip', words: string, press?: string, [key: string]: any }} Step
 */
/** @type {StepId[]} */
export const STEP_IDS = ['isbn', 'booknet', 'website', 'press', 'library'];
/** @type {Record<StepId, string>} */
export const STEP_NAMES = { isbn: 'ISBN', booknet: 'BookNet', website: 'Website', press: 'Press copies', library: 'National library copies' };

/** Who a library copy is written down as given to. This is how the step knows it is done, so a voided gift brings it back. */
export const LIBRARY = 'Library and Archives Canada';
export const LIBRARY_ADDRESS = ['Legal Deposit, Library and Archives Canada', '550 de la Cité Boulevard, Gatineau, Quebec J8T 0A7'];
export const LIBRARY_FORM = 'https://www.canada.ca/en/library-archives/services/publishers/legal-deposit/physical-publications.html';

const whole = (/** @type {unknown} */ n) => Math.max(0, Math.floor(Number(n) || 0));
const copies = (/** @type {number} */ n) => `${n} ${n === 1 ? 'copy' : 'copies'}`;

/** How many copies the law asks for: 2 when 100 or more are made, 1 for 4 to 99, none under 4. Not known is taken as the most. @param {unknown} printed */
export function libraryCopies(printed) {
  const n = whole(printed);
  return !n || n >= 100 ? 2 : n >= 4 ? 1 : 0;
}
/** @param {unknown} printed */
export function libraryRule(printed) {
  const n = whole(printed), need = libraryCopies(n);
  if (!n) return `${LIBRARY} asks for 2 copies when 100 or more are printed, and 1 when it’s fewer.`;
  return `You printed ${n.toLocaleString('en-CA')}, so ${LIBRARY} asks for ${need ? copies(need) : 'none'}. ${need === 2 ? 'Under 100, it’s 1.' : 'From 100, it’s 2.'}`;
}

/** @param {any} row */
const isLibraryGift = (row) => /library and archives canada|legal deposit/i.test(String(row.notes || ''));
/** Copies given away so far, the library's apart from everyone else's. @param {any[] | undefined} hist */
export function givenAway(hist) {
  let library = 0, press = 0;
  for (const h of hist || []) {
    if (!h?.gratuity || h.voided) continue;
    if (isLibraryGift(h)) library += whole(h.qty); else press += whole(h.qty);
  }
  return { library, press };
}

/** Is the list on for this book? Books from before it have none until it is asked for. @param {any} book */
export const checklistOn = (book) => !!book?.checklist?.on && !book.checklist.finished;

/** @param {string} isbn @returns {Step} */
function isbnStep(isbn) {
  const has = isbn && isbn !== '—';
  return { id: 'isbn', name: STEP_NAMES.isbn, ...(has ? { state: 'done', words: isbn } : { state: 'todo', words: 'None yet', press: 'Add it' }) };
}
/**
 * @param {{ state: 'loading' | 'offline' | 'failed' } | { state: 'known', entry?: any }} booknet `entry` is BookNet's own reading of the book (features/booknet.js)
 * @returns {Step}
 */
function bookNetStep(booknet) {
  const step = { id: /** @type {const} */ ('booknet'), name: STEP_NAMES.booknet };
  if (booknet.state !== 'known') {
    return { ...step, state: 'check', words: { loading: 'Checking', offline: 'Checked once you’re online', failed: 'Couldn’t be checked' }[booknet.state], ...(booknet.state === 'failed' ? { press: 'Try again' } : {}) };
  }
  const e = booknet.entry;
  if (e?.included) return { ...step, state: 'done', words: 'Ready in your file' };
  if (e?.record?.leaveOut) return { ...step, state: 'skip', words: 'You left it out of the file' };
  const missing = e?.blocks?.length || 0;
  return { ...step, state: 'todo', words: missing ? `${missing} ${missing === 1 ? 'thing' : 'things'} missing` : 'Not in your file yet', press: 'Fill in' };
}
/**
 * @param {any[] | null} linked the website's own list of books matched to this app's, or null when it hasn't arrived
 * @param {string} bookId @param {(cad: number) => string} money @returns {Step}
 */
function websiteStep(linked, bookId, money) {
  const step = { id: /** @type {const} */ ('website'), name: STEP_NAMES.website };
  if (!linked) return { ...step, state: 'check', words: 'No answer from it yet' };
  const mine = linked.filter((l) => l?.inventoryBookId === bookId);
  // An edition with no price can't be bought. One with no status comes from a website that doesn't say it yet.
  const out = mine.filter((l) => l.price > 0 && (l.status || 'published') === 'published');
  if (out.length) {
    const from = Math.min(...out.map((l) => Number(l.price)));
    return { ...step, state: 'done', words: `On sale ${out.some((l) => Number(l.price) !== from) ? 'from' : 'at'} ${money(from)}` };
  }
  if (!mine.length) return { ...step, state: 'todo', words: 'No page matched to it yet', press: 'Match it' };
  const at = { ...step, state: /** @type {const} */ ('todo'), press: 'Open it', websiteBookId: mine[0].bookId };
  if (mine.some((l) => l.status === 'scheduled')) return { ...at, words: 'Set to go live later' };
  if (mine.every((l) => l.status === 'archived')) return { ...at, words: 'Archived on the website' };
  return { ...at, words: mine.some((l) => l.status && l.status !== 'published') ? 'Still a draft' : 'No price on it yet' };
}

/**
 * Every step of one book's list, in order.
 * @param {{ book: any, hist?: any[], booknet: Parameters<typeof bookNetStep>[0], linked: any[] | null, money: (cad: number) => string }} known
 * @returns {Step[]}
 */
export function bookSteps({ book, hist, booknet, linked, money }) {
  const given = givenAway(hist), need = libraryCopies(book.maxPrint), left = Math.max(0, need - given.library);
  /** @type {Step[]} */
  const steps = [
    isbnStep(String(book.isbn || '').trim()),
    bookNetStep(booknet),
    websiteStep(linked, book.id, money),
    { id: 'press', name: STEP_NAMES.press, ...(given.press ? { state: 'done', words: `${given.press} given away` } : { state: 'todo', words: 'None given away yet', press: 'Record' }) },
    need === 0
      ? { id: 'library', name: STEP_NAMES.library, state: 'skip', words: 'Not asked for under 4 copies' }
      : left
        ? { id: 'library', name: STEP_NAMES.library, state: 'todo', words: given.library ? `${given.library} sent, ${left} to go` : `${left} to send`, press: 'Record copies', short: 'Record', left }
        : { id: 'library', name: STEP_NAMES.library, state: 'done', words: `${given.library} sent` },
  ];
  const skipped = book.checklist?.skip || [];
  return steps.map((s) => (s.state !== 'done' && skipped.includes(s.id) ? { id: s.id, name: s.name, state: 'skip', words: 'Not for this book', chosen: true } : s));
}

/** The list as it is shown: what counts, how much is done, which one is next, and whether all of it is done. @param {Step[]} steps */
export function checklistView(steps) {
  const shown = steps.filter((s) => s.state !== 'skip'), done = shown.filter((s) => s.state === 'done').length;
  const todo = shown.filter((s) => s.state === 'todo');
  // A check that failed waits for a press too ("Try again"); one still being looked up has nothing to press.
  const next = todo[0] || shown.find((s) => s.state === 'check' && s.press) || null;
  return { steps, shown, done, total: shown.length, todo, next, finished: done === shown.length, says: `${done} of ${shown.length} done` };
}
