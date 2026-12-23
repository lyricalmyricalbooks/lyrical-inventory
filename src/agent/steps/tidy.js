// Taxes and tidying, for the helper: the Tax Centre's checks, costs that look missing, what the app noticed about
// subscriptions, Stripe's fees and the notices that were put away. Putting one thing off or right, never a whole list
// without saying how long it is. Pure; tidy-saves.js does what was pressed.
import { roundCents } from '../../lib/money.js';
import { receiptDayHint } from '../../lib/subscription-receipts.js';
import { cash, shortDay, words } from '../change-words.js';
import { BACK, IDS, N, S, STOP, plural, sign, some } from './frame.js';

const CHECK = 'Which of the checks is it?';
const IDEA = 'Which suggestion is it?';
const SUB = 'Which subscription is it?';
const costLine = (r) => [words(r.desc, 80) || 'A cost', cash(r.amount, r.currency), shortDay(r.date)].join(', ');
const about = (found) => ({ label: found.length === 1 ? 'What' : `All ${found.length}`, text: some(found.map((h) => words(h.rec.title, 110)), 8) });
/** What pressing a suggestion does. One that only opens the form for the owner to fill in is left out. */
const IDEAS = {
  'new-subscription': () => ({ button: 'Add this subscription', back: 'You can stop or remove it afterwards.' }),
  'price-change': (s) => ({ button: `Change it to ${cash(s.payload?.newAmount, s.currency)}`, back: BACK }),
  'price-drift': (s) => ({ button: `Change it to ${cash(s.payload?.newAmount, s.currency)}`, back: BACK }),
  stop: () => ({ button: 'Pause it', back: 'You can resume it afterwards.' }),
  resume: () => ({ button: 'Resume it', back: 'You can pause it again afterwards.' }),
  'day-shift': (s) => (s.payload?.canAutoApply ? { button: 'Move its charge day', back: BACK } : null),
};
const NOTICES = { missing: 'costs without a receipt', shippo: 'postage receipts still to fetch' };

const kinds = {
  check: {
    fields: ['kind', 'title'], about: 'check (something the Tax Centre thinks is a mistake: a cost twice, one shop in two categories, no exchange rate, no receipt)', records: (f) => f.checks,
    seen: (id, r) => ({ id, what: words(r.title, 140), why: words(r.detail, 260), sure: r.level === 'high', ...(r.rows?.length ? { records: r.rows.slice(0, 6).map((x) => ({ what: words(x.desc || x.num || x.chan, 80), date: x.date, amount: x.amount, currency: x.currency })) } : {}), ...(r.suggestedCategory ? { suggestedCategory: r.suggestedCategory } : {}), ...(r.canFold || r.canRemove ? { canRemoveTheCopy: true } : {}), ...(r.shop ? { shop: words(r.shop.name, 60) } : {}) }),
  },
  cost_gap: {
    fields: ['title'], about: 'cost_gap (a cost that looks missing, or filed in the wrong place)', records: (f) => f.gaps,
    seen: (id, r) => ({ id, what: words(r.title, 140), why: words(r.detail, 260), category: r.category || r.currentCategory, ...(r.suggestedCategory ? { suggestedCategory: r.suggestedCategory } : {}), ...(r.estimate ? { roughly: r.estimate } : {}) }),
  },
  quiet_shop: { fields: ['name', 'kind'], about: 'quiet_shop (a shop the checks were told to leave alone)', records: (f) => f.quiet, seen: (id, r) => ({ id, shop: words(r.name, 60), notChecked: r.what, since: String(r.at || '').slice(0, 10) }) },
  waiting_cost: {
    fields: ['desc', 'estAmount', 'currency', 'expectedDate', 'remindOn'], about: 'waiting_cost (a cost noted for later, not in the books yet)', records: (f) => f.waiting,
    seen: (id, r) => ({ id, what: words(r.desc, 90), about: r.estAmount || 'not known', currency: r.currency || 'CAD', expected: r.expectedDate, remindOn: r.remindOn, category: r.cat }),
  },
  subscription_idea: { fields: ['title', 'fingerprint'], about: 'subscription_idea (what the bank or receipts suggest about a subscription)', records: (f) => f.ideas, seen: (id, r) => ({ id, subscription: words(r.title, 80), suggests: r.pillLabel, why: words(r.detail, 220) }) },
  subscription_change: { fields: ['title', 'undone'], about: 'subscription_change (what the app changed on a subscription by itself)', records: (f) => f.changes, seen: (id, r) => ({ id, what: words(r.title, 120), detail: words(r.detail, 220), when: r.at ? new Date(Number(r.at) || r.at).toISOString().slice(0, 10) : '', ...(r.undone ? { putBack: true } : {}) }) },
};

/** Putting one or more findings off, or waving them away. */
const answer = ({ button, title, said, back }) => ({
  about: ['check', 'cost_gap'], many: true, ask: CHECK,
  plan: (_r, _ctx, _f, found) => ({ button: `${button}${found.length > 1 ? ` (${found.length})` : ''}`, title, summary: `${plural(found.length, 'check')} ${said}`, says: [about(found)], warn: '', state: '', back }),
});

const steps = {
  put_check_off: answer({ button: 'Ask me again in 30 days', title: 'Put it off', said: 'put off for 30 days', back: 'You can ask to see everything again before then.' }),
  leave_check: answer({ button: 'Not a mistake', title: 'Leave it as it is', said: 'left alone from now on', back: 'You can ask to see everything again.' }),
  never_check_shop: {
    about: 'check', ask: CHECK,
    plan(_r, _ctx, f, [h]) {
      if (!h.rec.shop) return STOP('That check is not about one shop. It can be left alone by itself.');
      const shop = words(h.rec.shop.name, 60);
      return { button: `Never for ${shop}`, title: 'Stop checking one shop', summary: `${shop} no longer checked for ${f.checkWords(h.rec.kind)}`, says: [{ label: 'Shop', text: shop }, { label: 'No longer checked', text: f.checkWords(h.rec.kind) }], warn: 'A real mistake of this kind at this shop will not be pointed out either.', state: '', back: 'You can have it checked again afterwards.' };
    },
  },
  check_shop_again: { about: 'quiet_shop', ask: 'Which shop is it?', plan: (_r, _ctx, _f, [h]) => ({ button: `Check ${words(h.rec.name, 60)} again`, title: 'Check a shop again', summary: `${words(h.rec.name, 60)} checked again for ${h.rec.what}`, says: [{ label: 'Checked again', text: h.rec.what }], warn: '', state: '', back: BACK }) },
  show_all_checks: { plan: (_r, _ctx, f) => (f.putAway ? { button: 'Show them all again', title: 'Checks you put off or waved away', summary: `${plural(f.putAway, 'answer')} on the checks cleared`, says: [{ label: 'How many', text: String(f.putAway) }], warn: 'You would answer each one again.', state: sign(f.putAway) } : STOP('Nothing was put off or waved away.')) },
  move_shop_costs: {
    about: 'check', ask: CHECK,
    plan(_r, _ctx, _f, [h]) {
      const rows = (h.rec.rows || []).filter((r) => r.scope === 'business');
      if (h.rec.kind !== 'mixedcat' || !rows.length) return STOP('That one is not about a shop filed in two places.');
      return { button: `Move ${rows.length === 1 ? 'it' : `all ${rows.length}`} to ${h.rec.suggestedCategory}`, title: words(h.rec.title, 120), summary: `${plural(rows.length, 'cost')} moved to ${h.rec.suggestedCategory}`, says: rows.slice(0, 3).map((r) => ({ label: 'Cost', text: costLine(r) })), warn: '', state: sign([rows.map((r) => r.id), h.rec.suggestedCategory]), back: BACK };
    },
  },
  remove_double: {
    about: 'check', ask: CHECK,
    plan(_r, ctx, _f, [h]) {
      const d = h.rec;
      if (d.kind !== 'double') return STOP('That one is not about a cost that is in twice.');
      if (!d.canFold && !d.canRemove) return STOP('The app can not tell which one to take out. Say which of the two is the copy.');
      return { button: `Take out the copy, ${cash(d.drop.amount, d.drop.currency)}`, title: 'One cost, in your books twice', summary: `The copy of “${words(d.drop.desc, 80)}”, ${cash(d.drop.amount, d.drop.currency)}, taken out`, says: [{ label: 'Stays', text: costLine(d.keep) }, { label: 'Goes', text: [costLine(d.drop), ctx.books?.[d.drop.bookId]?.title].filter(Boolean).join(', ') }], warn: d.canFold ? 'A receipt or bank link on the copy moves to the one that stays.' : '', state: sign([d.keep.id, d.drop.id, d.drop.amount]), back: 'You can ask me to put back the last thing done on the checks, until the app is closed.' };
    },
  },
  find_rates: {
    plan(_r, _ctx, f) {
      const r = f.checks.find((h) => h.rec.kind === 'rate')?.rec;
      return r ? { button: 'Find the exchange rates', title: words(r.title, 120), summary: 'Missing exchange rates looked up', says: r.rows.slice(0, 5).map((x) => ({ label: 'Cost', text: costLine(x) })), warn: '', state: '', back: 'Each cost gets the rate of its own day. The amounts you paid stay as they are.' } : STOP('Every cost has its exchange rate.');
    },
  },
  undo_last_check: { plan: (_r, _ctx, f) => (f.lastDone ? { button: 'Put it back', title: 'The last thing done on the checks', summary: 'The last thing done on the checks was put back', says: [{ label: 'It was', text: words(f.lastDone, 200) }], warn: '', state: sign(f.lastDone) } : STOP('Nothing was done on the checks since the app was opened.')) },
  remind_cost_later: {
    about: 'waiting_cost', ask: 'Which cost is it?',
    read(press, args) { press.days = Math.floor(Number(args.days ?? 7)); return press.days >= 1 && press.days <= 365 ? '' : 'In how many days?'; },
    plan: (r, _ctx, _f, [h]) => ({ button: `Remind me in ${plural(r.days, 'day')}`, title: 'A cost waiting to come in', summary: `Reminder for “${words(h.rec.desc, 80)}” moved by ${plural(r.days, 'day')}`, says: [{ label: 'Cost', text: words(h.rec.desc, 90) }, ...(h.rec.remindOn ? [{ label: 'It said', text: shortDay(h.rec.remindOn) }] : [])], warn: '', state: '', back: BACK }),
  },
  keep_charge_day: {
    about: 'subscription', ask: SUB,
    plan(_r, ctx, _f, [h]) {
      const hint = receiptDayHint(h.rec, ctx.taxCenter?.businessExpenses || []);
      if (!hint) return STOP('Nothing suggests another day for that one.');
      return { button: 'Leave its day as it is', title: words(h.rec.desc, 90), summary: `Charge day of ${words(h.rec.desc, 80)} left as it is`, says: [{ label: 'Its receipts say', text: `day ${hint.day} of the month` }], warn: '', state: sign(hint.day), back: 'You can still change the day on the subscription.', day: hint.day };
    },
  },
  take_subscription_idea: {
    about: 'subscription_idea', ask: IDEA,
    plan(_r, _ctx, _f, [h]) {
      const does = IDEAS[h.rec.kind]?.(h.rec);
      if (!does) return STOP('That one needs you to look at the subscription first. Tell me the price, day or how often it should be, and I can change it.');
      return { ...does, title: words(h.rec.title, 90), summary: `${words(h.rec.title, 80)}: ${does.button.charAt(0).toLowerCase()}${does.button.slice(1)}`, says: [{ label: 'Why', text: words(h.rec.detail, 240) }], warn: '', state: sign(h.rec.fingerprint) };
    },
  },
  leave_subscription_idea: { about: 'subscription_idea', ask: IDEA, plan: (_r, _ctx, _f, [h]) => ({ button: 'Leave it as it is', title: words(h.rec.title, 90), summary: `Suggestion about ${words(h.rec.title, 80)} put away`, says: [{ label: 'It said', text: words(h.rec.detail, 240) }], warn: '', state: sign(h.rec.fingerprint), back: 'It comes back only if something new turns up.' }) },
  undo_subscription_change: { about: 'subscription_change', ask: 'Which change is it?', plan: (_r, _ctx, _f, [h]) => (h.rec.undone ? STOP('That was put back already.') : { button: 'Put it back', title: words(h.rec.title, 110), summary: `Put back: ${words(h.rec.title, 100)}`, says: [{ label: 'The app had', text: words(h.rec.detail, 240) }], warn: 'Its charges in your costs follow.', state: '', back: 'You can change the subscription again afterwards.' }) },
  forget_subscription_links: {
    about: 'subscription', ask: SUB,
    plan(_r, _ctx, _f, [h]) {
      const from = (h.rec.receiptSenders || []).filter(Boolean).length;
      if (!h.rec.bankMatch && !from) return STOP('That one has learned nothing yet.');
      return { button: 'Forget what it learned', title: words(h.rec.desc, 90), summary: `What ${words(h.rec.desc, 80)} learned from the bank and email forgotten`, says: [...(h.rec.bankMatch ? [{ label: 'On the bank it looks for', text: words(h.rec.bankMatch, 80) }] : []), ...(from ? [{ label: 'It knows receipts from', text: plural(from, 'sender') }] : [])], warn: '', state: sign([h.rec.bankMatch, from]), back: 'It learns again from the next charge you match.' };
    },
  },
  file_stripe_fees: { plan: (_r, _ctx, f) => (f.stripe ? { button: 'File Stripe’s fees', title: 'What Stripe kept, as costs', summary: 'Stripe’s fees filed as costs', says: [{ label: 'Which', text: 'Everything since they were last filed. A fee that is in already is brought up to date, never added twice' }], warn: 'The app also does this by itself every two weeks.', state: '', back: 'Each one can be taken out again under Expenses.' } : STOP('Stripe is not connected in this app yet. Its key is added under Payments.')) },
  hide_receipt_notice: {
    read(press, args) { press.about = Object.hasOwn(NOTICES, args.notice) ? args.notice : ''; return press.about ? '' : 'Which notice: missing or shippo?'; },
    plan: (r, _ctx, f) => (f.noticeHidden(r.about) ? STOP('That notice is put away already.') : { button: 'Put the notice away', title: `The notice about ${NOTICES[r.about]}`, summary: `Notice about ${NOTICES[r.about]} put away`, says: [], warn: 'Nothing about the receipts themselves changes.', state: '', back: 'You can have it back afterwards.' }),
  },
  show_put_away: {
    read(press, args) { press.where = args.where === 'receipts' ? 'receipts' : 'to_do'; return ''; },
    plan(r, _ctx, f) {
      const n = f.hiddenIn(r.where);
      if (!n) return STOP('Nothing was put away there.');
      return { button: 'Show them again', title: r.where === 'receipts' ? 'Notices about receipts' : 'Things you put away on To-do', summary: `${plural(n, 'thing')} back on ${r.where === 'receipts' ? 'Receipts' : 'To-do'}`, says: [{ label: 'How many', text: String(n) }], warn: '', state: '', back: 'You can put each one away again.' };
    },
  },
};

/** Totals only the saves file needs rounding for. */
export const feesSaid = (o) => [o.inserted ? `${plural(o.inserted, 'cost')} added` : '', o.updated ? `${o.updated} brought up to date` : '', o.inserted || o.updated ? `${cash(roundCents(o.totalCad), 'CAD')} in all` : ''].filter(Boolean).join(', ');

export const tidy = {
  name: 'tidy', opening: 'The Tax Centre is still opening. Try again in a moment.', kinds, steps,
  tool: {
    name: 'tidyStep',
    description: 'One tidying step around taxes and costs, on a card with one button only the owner presses. do: for a check or cost_gap (ids, one or more): put_check_off (ask again in 30 days), leave_check (not a mistake); never_check_shop (this shop is never flagged for that again: a check id), check_shop_again (quiet_shop id), show_all_checks (bring back everything put off), move_shop_costs (a shop filed in two categories: check id), remove_double (a cost that is in twice: check id), find_rates (missing exchange rates), undo_last_check. remind_cost_later (a waiting_cost id and days). Subscriptions: keep_charge_day (subscription id), take_subscription_idea and leave_subscription_idea (subscription_idea id), undo_subscription_change (subscription_change id), forget_subscription_links (what it learned from bank and email: subscription id). file_stripe_fees, hide_receipt_notice (notice missing or shippo), show_put_away (where: to_do or receipts).',
    parameters: { type: 'OBJECT', required: ['do'], properties: { do: { type: 'STRING', enum: Object.keys(steps) }, id: S, ids: IDS, days: N, notice: { type: 'STRING', enum: Object.keys(NOTICES) }, where: { type: 'STRING', enum: ['to_do', 'receipts'] } } },
  },
};
