// A sale read back from the Google Sheet, with what the Sheet can't hold.
//
// The Sheet has a row's figures, but no column for "this was a gift", "the artist still holds this money", the tax the
// customer paid or their address. Restoring used to drop all of it, so gifts lost their pile, an artist's unpaid sale
// counted as money received and a website order's tax left the GST return. The Sheet still decides the figures; this
// device's own copy of the row adds the rest. With no copy here, the channel and the note on the Sheet say what they can.
import { isCompMethod } from './fair-mode.js';
import { correctedPayment } from './money.js';

const PENDING = /\s*\[PENDING ARTIST TRANSFER[^\]]*\]/g;
// Settled, perhaps on another device: the artist paid it over, kept it, or it went into a settle-up.
const SETTLED = /\[(?:ARTIST TRANSFER RECEIVED|ARTIST KEPT [^\]]*|AUTHOR NET SETTLEMENT RECORDED)\]|Transfer received|Artist kept (?:their share|full amount)/;
// What the app itself adds to a note on its way to the Sheet.
const ADDED = /^\s*(?:(?:·\s*)?(?:author|publisher) pile|(?:\[[^\]]*\]\s*)+)?\s*$/;
const PILE = /(?:^|\s*·\s*)(author|publisher) pile\s*$/;
// How a row was voided, and how many copies it took off the shelf: both are settled again after a restore.
const NOT_KEPT = ['voided', 'voidedAt', 'voidedReason', 'voidedTransfer', 'voidedExpense', 'stockTaken', 'authorTaken'];

/**
 * @param {any} sheet  the row as the Sheet has it, in the app's own shape
 * @param {any} [was]  this device's row with the same Sheet id
 */
export function restoredSale(sheet, was) {
  const note = String(sheet.notes || '');
  if (was) {
    const kept = { ...was };
    for (const key of NOT_KEPT) delete kept[key];
    const own = String(was.notes || '');
    const onlyAdded = note.startsWith(own) && ADDED.test(note.slice(own.length));
    const sameMoney = Number(was.qty) === Number(sheet.qty) && Math.abs(Number(was.price) - Number(sheet.price)) < 0.005;
    const settledSince = !!was.artistPending && SETTLED.test(note) && !SETTLED.test(own);
    if (settledSince) kept.artistPending = false;
    return {
      ...kept, ...sheet,
      notes: onlyAdded && !settledSince ? own : note.replace(PENDING, ''),
      enteredBy: was.enteredBy || sheet.enteredBy,
      price: sameMoney ? was.price : sheet.price,
      payment: !was.payment ? sheet.payment : sameMoney ? was.payment : correctedPayment(was, sheet.qty, sheet.price),
    };
  }
  if (sheet.chan === 'Gratuity') {
    return { ...sheet, notes: note.replace(PILE, ''), gratuity: true, gratSource: PILE.exec(note)?.[1] || 'publisher' };
  }
  if (sheet.chan === 'Book Fair' && isCompMethod(note)) return { ...sheet, gratuity: true, gratSource: 'publisher' };
  const notes = note.replace(PENDING, '');
  return notes === note ? sheet : { ...sheet, notes, artistPending: true, directToArtist: true };
}
