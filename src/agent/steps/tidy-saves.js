// The tidying steps (tidy.js), through the same functions as the buttons in the Tax Centre, on Receipts and on To-do.
import { hiddenTodoCount } from '../../features/attention.js';
import { restoreDismissedTodoSignals } from '../../features/todo-actions.js';
import { checkSteps } from '../../features/ledger-checks.js';
import { sweepStripeFees } from '../../features/stripe-fees.js';
import { getReconStripeKey } from '../../features/stripe-payments.js';
import {
  _tcPendingList, applySubscriptionIdea, dismissDeductionGap, dismissReceiptNotice, dismissSubscriptionIdea,
  forgetSubscriptionLinks, getDismissedReceiptNotices, isReceiptNoticeDismissed, openCostGaps,
  resetDismissedReceiptNotices, snoozeDeductionGap, snoozePendingExpense, subscriptionIdeas, tcKeepRecurringDay,
  undoSubscriptionChange
} from '../../features/taxcentre.js';
import { feesSaid } from './tidy.js';
import { keyOf, plural } from './frame.js';
import { TAX_CENTER } from '../../core/tax-book.js';

const each = (kind, list) => list.map((rec) => ({ id: `${kind}::${rec.id ?? rec.key}`, bookId: '', rec }));
const facts = () => {
  const kept = {};
  const once = (name, make) => ({ enumerable: true, get: () => (Object.hasOwn(kept, name) ? kept[name] : (kept[name] = make())) });
  return Object.defineProperties({
    checkWords: checkSteps.words, stripe: /^(rk|sk)_/.test(String(getReconStripeKey() || '').trim()), noticeHidden: isReceiptNoticeDismissed,
    hiddenIn: (where) => (where === 'receipts' ? Object.keys(getDismissedReceiptNotices()).length : hiddenTodoCount()),
  }, {
    checks: once('checks', () => each('check', checkSteps.open())),
    gaps: once('gaps', () => each('cost_gap', openCostGaps())),
    quiet: once('quiet', () => each('quiet_shop', checkSteps.quiet())),
    waiting: once('waiting', () => each('waiting_cost', _tcPendingList())),
    ideas: once('ideas', () => { const cur = new Map((TAX_CENTER.recurring || []).map((s) => [s.id, s.currency || 'CAD'])); return each('subscription_idea', subscriptionIdeas().map((s) => ({ ...s, currency: cur.get(s.subId) || 'CAD' }))); }),
    changes: once('changes', () => each('subscription_change', (TAX_CENTER.subscriptionLog || []).filter((e) => e?.id))),
    putAway: once('putAway', () => Object.keys(TAX_CENTER.deductionNotes || {}).length),
    lastDone: once('lastDone', () => checkSteps.lastUndo()),
  });
};

const done = (said = '') => ({ ok: true, said });
const NO = (problem = 'It could not be saved. Nothing was changed.') => ({ ok: false, unsure: false, problem });
const kept = (ok) => (ok ? done() : NO());
const CHANGED = 'That has changed since. Ask me to look again.';
const isCheck = (id) => id.startsWith('check:');
/** One after another, as each saves the same record. */
async function eachOf(ids, forCheck, forGap) { for (const id of ids) await (isCheck(id) ? forCheck : forGap)(keyOf(id)); return done(); }
/** The suggestions are worked out from what is there now, then acted on by id. */
const idea = async (id, act) => { subscriptionIdeas(); return kept(await act(keyOf(id))); };

const does = {
  put_check_off: (p) => eachOf(p.ids, checkSteps.later, snoozeDeductionGap),
  leave_check: (p) => eachOf(p.ids, checkSteps.leave, dismissDeductionGap),
  async never_check_shop(p) { return (await checkSteps.quietShop(keyOf(p.id))) ? done() : NO(CHANGED); },
  async check_shop_again(p) { return (await checkSteps.unquietShop(keyOf(p.id))) ? done() : NO(CHANGED); },
  async show_all_checks() { await checkSteps.showAll(); return done(); },
  async move_shop_costs(p) { return (await checkSteps.applyMixedCategory(keyOf(p.id))) ? done() : NO(CHANGED); },
  async remove_double(p) {
    const id = keyOf(p.id); const f = checkSteps.open().find((x) => x.id === id);
    if (!f) return NO(CHANGED);
    return (await (f.canFold ? checkSteps.foldDouble : checkSteps.removeCopy)(id, { asked: true })) ? done() : NO('It was left in. If an author settlement paid that cost back, undo the settlement first.');
  },
  async find_rates() { const n = await checkSteps.lookUpRates(); return n ? done(`${plural(n, 'rate')} filled in.`) : NO('No rate could be found yet. The app tries again by itself later.'); },
  async undo_last_check() { await checkSteps.undoLast(); return done(); },
  async remind_cost_later(p) { return kept(await snoozePendingExpense(keyOf(p.id), p.days)); },
  async keep_charge_day(p, _w, { plan }) { return kept(await tcKeepRecurringDay(keyOf(p.id), plan.day)); },
  take_subscription_idea: (p) => idea(p.id, applySubscriptionIdea),
  leave_subscription_idea: (p) => idea(p.id, dismissSubscriptionIdea),
  async undo_subscription_change(p) { return kept(await undoSubscriptionChange(keyOf(p.id))); },
  async forget_subscription_links(p) { return kept(await forgetSubscriptionLinks(keyOf(p.id))); },
  async file_stripe_fees() {
    const out = await sweepStripeFees({ force: true });
    return out ? done(feesSaid(out) || 'There was nothing new to file.') : NO('Stripe could not be read just now. Nothing was filed.');
  },
  async hide_receipt_notice(p) { dismissReceiptNotice(p.about); return kept(isReceiptNoticeDismissed(p.about)); },
  async show_put_away(p) { (p.where === 'receipts' ? resetDismissedReceiptNotices : restoreDismissedTodoSignals)(); return done(); },
};

/** Nothing is told while the Tax Centre still shows the copy this device kept: a change made to that is not saved. */
export const tidySaves = { facts: () => (TAX_CENTER._preview ? null : facts()), does };
