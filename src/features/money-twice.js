// To sort, one purchase in the books twice. The finding and both answers are the Tax Centre's own (ledger-checks.js, under Checks);
// only the ones it is very sure of are asked here, and never two costs that were each paid by a bank charge of their own.
import { BOOKS } from '../core/store.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { bookCostId } from '../lib/bank-ledger.js';
import { checkSteps } from './ledger-checks.js';
import { costsNow, esc, money, paperHtml, shortDate, titleOf } from './money-parts.js';
import { M, say } from './money-state.js';

/** A cost's id as the bank check knows it. @param {{ scope: string, bookId: string | null, id: any }} ref */
const bankId = (ref) => (ref.scope === 'book' ? bookCostId(ref.bookId, ref.id) : String(ref.id));
const isCost = (/** @type {any} */ ref) => ref.scope === 'business' || (ref.scope === 'book' && !!BOOKS[ref.bookId]);

/** Reading every record takes a moment, so it is read again only after an answer or when a cost came or went. */
let held = { of: '', list: /** @type {any[]} */ ([]) };
export const forgetTwice = () => { held.of = ''; };

/** What is very likely in the books twice and can be put right with one press. @returns {any[]} */
export function readTwice() {
  const h = M.hand;
  if (!h?.paidFor) return [];
  const of = `${costsNow().length}|${Object.keys(TAX_CENTER.deductionNotes || {}).length}`;
  if (held.of !== of) {
    let list = [];
    try {
      list = checkSteps.open().filter((f) => f.kind === 'double' && f.level === 'high' && (f.canFold || f.canRemove) && isCost(f.keep) && isCost(f.drop));
    } catch (error) { console.warn('[money] the doubles could not be read', error); }
    held = { of, list };
  }
  if (!held.list.length) return [];
  const paid = h.paidFor(), on = (/** @type {any} */ ref) => paid.get(bankId(ref));
  return held.list.filter((f) => {
    const keep = on(f.keep), drop = on(f.drop), any = (/** @type {any} */ t) => !!t && t.lines.size + t.maybe.size > 0;
    return !(any(keep) && any(drop)) && !drop?.shared && !keep?.shared;
  });
}

/** Both copies side by side: the one that stays, and the one that comes out. @param {any} f */
export function twicePictures(f) {
  const one = (/** @type {any} */ r, /** @type {string} */ what) => `<div>${paperHtml(r.desc || 'A cost', money(r.amount, r.currency))}<span class="mp-cap"><b>${what}</b> ${esc([r.scope === 'book' ? titleOf(r.bookId) : 'the press', shortDate(r.date)].join(', '))}</span></div>`;
  return `<div class="mp-pics is-2">${one(f.keep, 'Stays')}${one(f.drop, 'Comes out')}</div>`;
}
/** Why it thinks so, in a sentence. @param {any} f */
export const twiceWhy = (f) => { const s = f.reasons.join(', '); return s ? `${s[0].toUpperCase()}${s.slice(1)}.` : ''; };

/** @param {any} asked */
export async function keepOneCopy(asked) {
  // The books may have changed since it was asked, and which copy stays with them: then it is asked again, as it is now.
  forgetTwice();
  const h = M.hand, f = readTwice().find((x) => x.id === asked.id);
  if (!f || bankId(f.keep) !== bankId(asked.keep) || bankId(f.drop) !== bankId(asked.drop)) return say('Those two changed since. Have another look.');
  const drop = bankId(f.drop), locked = h.lockedOn([drop]);
  if (locked) return say(locked);
  const lines = [...h.paidFor().get(drop)?.lines || []];
  const done = await (f.canFold ? checkSteps.foldDouble : checkSteps.removeCopy)(f.id, { asked: true });
  forgetTwice();
  if (!done) return say('Both were left in. Open Checks in the Tax Centre to see them.');
  const mark = checkSteps.undoMark();
  const pointBack = await h.relink(lines, bankId(f.keep));
  say(`One copy of ${f.keep.desc || 'that cost'} stays${f.canFold ? ', with everything the other one had' : ''}.`, async () => {
    if (checkSteps.undoMark() !== mark) return 'Something else was changed in Checks since. Open it in the Tax Centre.';
    await checkSteps.undoLast();
    await pointBack();
    forgetTwice();
    return '';
  });
}

/** They are two purchases: never asked about again. @param {any} f */
export async function keepBothCopies(f) {
  await checkSteps.leave(f.id);
  forgetTwice();
  const mark = checkSteps.undoMark();
  say('Both stay. It won’t ask about these two again.', async () => {
    if (checkSteps.undoMark() !== mark) return 'Something else was changed in Checks since. Open it in the Tax Centre.';
    await checkSteps.undoLast();
    forgetTwice();
    return '';
  });
}
