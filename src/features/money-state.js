// What the Money page remembers while it is open. Nothing here is saved: the answers go to the page that owns the record.
import { isAuthor } from '../core/session.js';
import { receipts } from './receipts-door.js';

export const M = {
  /** The bank check's answers (bank-check-hand.js), once it has read what is kept. @type {any} */
  hand: null,
  asking: false, failed: false,
  /** Put off for now, oldest first. @type {string[]} */
  skip: [],
  /** The thing brought to the front from the list. */
  front: '',
  /** The list shows everything, not the next five. */
  all: false,
  /** So does what the app is sure of. */
  allSure: false,
  /** Its change is open, and what is picked in it. */
  open: '',
  /** @type {{ cat?: string, book?: string, qty?: number, split?: string[], notLike?: string, typed?: Record<string, string> }} */
  pick: {},
  /** Everything in To sort. */
  waiting: 0,
  /** An answer is being saved. */
  busy: false,
  /** What was just done, and how to take it back. @type {{ text: string, undo: null | (() => any) } | null} */
  said: null,
  /** The month the sums are about, once one is picked. Until then each tile shows the newest month with something in it. */
  month: '',
  /** One book in the list of costs. */
  book: '',
  /** Only the costs with no receipt. */
  noReceipt: false,
  /** How many costs are listed. */
  most: 12,
  redraw: () => {},
  /** The phone's own Money tab, told when something changed. @type {null | (() => void)} */
  watch: null,
};

/** The bank check's working, asked for once. The page draws without it and again when it arrives. */
export function bankReady() {
  if (M.hand || M.asking || M.failed || isAuthor()) return M.hand;
  M.asking = true;
  void receipts.get().then(() => receipts.call('openBankHand')).then((h) => { M.hand = h; M.failed = !h; }, () => { M.failed = true; })
    .then(() => { M.asking = false; M.redraw(); });
  return null;
}

/** @type {any} */
let timer = null;
/** Say what was done, with an Undo beside it for a while. @param {string} text @param {null | (() => any)} [undo] */
export function say(text, undo = null) {
  clearTimeout(timer);
  M.said = text ? { text, undo } : null;
  if (text) timer = setTimeout(() => { M.said = null; M.redraw(); }, undo ? 12000 : 5000);
}
export function clearPicks() { M.open = ''; M.pick = {}; }
