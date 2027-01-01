// The settings of this app, for the assistant's change card (change-rules.js): what prints on invoices and letters, the
// reminder words, the shipping companies, the look, and the rules that sort costs and bank lines by themselves. Keys,
// passwords, bank account details, who can sign in, which AI answers and practice modes are not here: those stay the
// owner's own. Contact details are only ever said to be set or not. Pure.
import { addExpenseRule, cleanExpenseRules } from '../lib/expense-rules.js';
import { addBankRule } from '../lib/bank-sort.js';
import { MAX_REMINDER_DAYS, MIN_REMINDER_DAYS, reminderSettings } from '../lib/payment-reminders.js';
import { STOP, given, key, text, words } from './change-words.js';

const SHIP_FROM = { name: 'Name', company: 'Company', street1: 'Street', street2: 'Second street line', city: 'City', state: 'Province or state', zip: 'Postal code', phone: 'Phone' };
const LETTER = { name: 'Business name', website: 'Website', subject: 'Subject', body: 'Letter', signoff: 'Closing words', signature: 'Signature' };
const LETTER_OWN = { address: 'Address', email: 'Email', phone: 'Phone', recipient: 'Who it is to' };
const s = (id, label, of, more = {}) => ({ id, label, of, kind: 'text', max: 300, ...more });
const on = (id, label, of, more = {}) => s(id, label, of, { kind: 'switch', ...more });
/** Every setting the assistant can change. `of` reads it from ctx.settings; `own` is contact details. */
/** @type {Record<string, any>[]} */
export const SETTINGS = [
  s('invoice.name', 'Business name on invoices', (c) => c.invoice.name || 'Lyricalmyrical Books'),
  s('invoice.email', 'Email on invoices', (c) => c.invoice.email, { own: true }),
  s('invoice.phone', 'Phone on invoices', (c) => c.invoice.phone, { own: true }),
  s('invoice.addr', 'Address on invoices', (c) => c.invoice.addr, { own: true, kind: 'long' }),
  s('invoice.vat', 'Tax number on invoices', (c) => c.invoice.vat, { own: true }),
  s('invoice.web', 'Website on invoices', (c) => c.invoice.web),
  s('invoice.terms', 'Payment terms on new invoices', (c) => c.invoice.terms || 'Net 30. Payment via Stripe, PayPal, or bank transfer.', { kind: 'long', max: 600 }),
  s('invoice.footer', 'Closing line on invoices', (c) => c.invoice.footer || 'Thank you for stocking our books.', { kind: 'long' }),
  on('invoice.stripeAuto', 'A card payment link on each new invoice', (c) => c.invoice.stripeAuto !== false, { note: 'Customers can pay a new invoice by card only while this is on.' }),
  on('invoice.remindAuto', 'Reminders for late invoices send themselves', (c) => reminderSettings(c.invoice).auto, { offOnly: 'Turning reminders on sends emails to customers, so that has a button of its own: prepareButton, reminders_on.' }),
  s('invoice.remindDays', 'Days late before a reminder', (c) => reminderSettings(c.invoice).days, { kind: 'number', min: MIN_REMINDER_DAYS, max: MAX_REMINDER_DAYS }),
  s('invoice.remindMsg', 'Words in the reminder', (c) => reminderSettings(c.invoice).message, { kind: 'long', max: 1000 }),
  ...Object.entries(LETTER).map(([f, label]) => s(`letter.${f}`, `${label} on the letterhead`, (c) => c.letter[f], { kind: f === 'body' || f === 'signoff' ? 'long' : 'text', max: f === 'body' ? 8000 : 300 })),
  ...Object.entries(LETTER_OWN).map(([f, label]) => s(`letter.${f}`, `${label} on the letterhead`, (c) => c.letter[f], { own: true, kind: f === 'address' ? 'long' : 'text' })),
  ...Object.entries(SHIP_FROM).map(([f, label]) => s(`shipfrom.${f}`, `${label} you ship from`, (c) => c.shipFrom[f], { own: true, note: 'Shipping prices are worked out from this address.' })),
  on('tax.cpEnabled', 'Canada Post in Shipping', (c) => c.tax.cpEnabled !== false),
  on('tax.ccEnabled', 'Chit Chats in Shipping', (c) => c.tax.ccEnabled !== false),
  on('tax.zonosEnabled', 'US duty worked out with Zonos', (c) => c.tax.zonosEnabled !== false),
  on('tax.requireZonosUsPrepay', 'US duty paid before a label is bought', (c) => c.tax.requireZonosUsPrepay !== false, { note: 'When this is off, a parcel to the US can leave with its duty unpaid.' }),
  on('stripe.auto', 'Card payments for a book record themselves as sales', (c) => c.stripeAuto !== false),
  s('look.theme', 'Day or night look', (c) => ({ light: 'day', dark: 'night' }[c.look] || 'follow the device'), { kind: 'choice', options: ['day', 'night', 'follow the device'] }),
];
const byId = new Map(SETTINGS.map((x) => [x.id, x]));

export const SETTING_CHANGES = ['change_setting', 'add_rule', 'remove_rule'];
export const SETTING_ON = { change_setting: ['setting'], remove_rule: ['sorting_rule'] };
export const SETTING_FIELDS = { setting: ['value'], sorting_rule: ['match', 'cat', 'as'] };
const FILES_AS = { business: 'a business cost', personal: 'personal', transfer: 'a transfer between your own accounts' };

const S = { type: 'STRING' };
export const settingsTool = {
  name: 'changeSettings',
  description:
    'Changes a setting of this app, or the rules that sort things by themselves. change_setting (id from lookUpRecords kind setting, and value: on or off for a switch, words, or a number; empty words clear it). add_rule: anything whose shop name or words hold match is filed the same way from now on; list is costs (new costs and receipts go under category) or bank (bank and card lines are filed as business with a category, personal or transfer). remove_rule (id from lookUpRecords kind sorting_rule). It shows a card for the owner\'s yes. Keys, passwords, bank account details, who can sign in, connecting accounts and which AI answers can not be changed here: the owner does those. Prices, postage and taxes shoppers pay on the website are the website\'s settings, not these.',
  parameters: {
    type: 'OBJECT',
    required: ['changes'],
    properties: {
      changes: {
        type: 'ARRAY',
        items: {
          type: 'OBJECT',
          required: ['do'],
          properties: {
            do: { type: 'STRING', enum: SETTING_CHANGES },
            id: { ...S, description: 'From lookUpRecords' },
            value: S,
            list: { type: 'STRING', enum: ['costs', 'bank'] },
            match: { ...S, description: 'add_rule: the shop name or words' },
            category: { ...S, description: 'An expense category' },
            as: { type: 'STRING', enum: Object.keys(FILES_AS), description: 'add_rule for the bank' },
          },
        },
      },
      replaces: { type: 'BOOLEAN', description: 'true when the owner is correcting the card you just made and has not answered yet. Send every change again, with the correction' },
    },
  },
};

export function settingRecords(kind, ctx) {
  if (kind === 'setting') {
    if (!ctx.settings) return [];
    return SETTINGS.map((d) => ({ id: `setting::${d.id}`, bookId: '', rec: { id: d.id, label: d.label, value: d.of(ctx.settings) ?? '', own: !!d.own, kind: d.kind } }));
  }
  return [
    ...cleanExpenseRules(ctx.taxCenter?.expenseRules).map((r) => ({ id: `sorting_rule::cost:${r.id}`, bookId: '', rec: { list: 'costs', id: r.id, match: r.match, cat: r.cat, as: '' } })),
    ...(ctx.bankRules || []).map((r) => ({ id: `sorting_rule::bank:${r.id}`, bookId: '', rec: { list: 'bank', id: r.id, match: r.match || r.name || 'a rule with several parts', cat: r.cat || '', as: r.as } })),
  ];
}
const plainly = (d, v) => (d.kind === 'switch' ? (v ? 'on' : 'off') : String(v ?? ''));
export function settingSeen(kind, id, rec) {
  if (kind === 'sorting_rule') return { id, for: rec.list === 'bank' ? 'bank and card lines' : 'costs and receipts', when: words(rec.match, 80), ...(rec.as ? { filedAs: rec.as } : {}), ...(rec.cat ? { category: rec.cat } : {}) };
  return { id, setting: rec.label, is: rec.own ? (rec.value ? 'set (not shown to you)' : 'not set') : text(plainly(rec, rec.value), 500) };
}

/** Words that may run over several lines, kept as they are typed. */
const lines = (v, max) => String(v ?? '').split(/\r\n|\n|\r/).map((l) => text(l, max)).join('\n').trim().slice(0, max);
const YES = new Set(['on', 'yes', 'true']);
const NO = new Set(['off', 'no', 'false']);
/** What the AI said a setting should be, in that setting's own kind: `{ value }` or `{ reason }`. */
function valueOf(d, said) {
  if (said === undefined || said === null) return { reason: `What should “${d.label}” be?` };
  const v = key(said);
  if (d.kind === 'switch') return YES.has(v) ? { value: true } : NO.has(v) ? { value: false } : { reason: `“${d.label}” is on or off.` };
  if (d.kind === 'number') return given(said) && Number.isInteger(Number(said)) && Number(said) >= d.min && Number(said) <= d.max ? { value: Number(said) } : { reason: `“${d.label}” is a whole number from ${d.min} to ${d.max}.` };
  if (d.kind === 'choice') return d.options.includes(v) ? { value: v } : { reason: `“${d.label}” is one of: ${d.options.join(', ')}.` };
  return { value: d.kind === 'long' ? lines(said, d.max) : text(said, d.max) };
}

export function readSetting(e, raw, ctx, rec) {
  if (e.do === 'change_setting') {
    const got = valueOf(byId.get(rec.id), raw.value);
    return got.reason ? { reason: got.reason } : { entry: { ...e, value: got.value } };
  }
  if (e.do === 'remove_rule') return { entry: e };
  const match = words(raw.match, 80);
  if (match.replace(/[^\p{L}\p{N}]/gu, '').length < 2) return { reason: 'Which shop name or words should the rule look for?' };
  const list = raw.list === 'bank' ? 'bank' : 'costs';
  if (list === 'bank' && !ctx.bankRules) return { reason: 'Your bank lines are not open here, so no rule can be added for them. Try again in a moment.' };
  const as = list === 'bank' ? raw.as || (raw.category ? 'business' : '') : '';
  if (list === 'bank' && !Object.hasOwn(FILES_AS, as)) return { reason: 'What are those: business, personal or a transfer?' };
  const needs = list === 'costs' || as === 'business';
  const cat = (ctx.categories || []).find((c) => key(c) === key(raw.category));
  if (needs && !cat) return { reason: raw.category ? `There is no category called ${words(raw.category, 40)}.` : 'Which category should they go under?' };
  return { entry: { ...e, what: `${list}:${match}`, list, match, ...(needs ? { category: cat } : {}), ...(as ? { as } : {}) } };
}

const goes = (r) => [r.as ? FILES_AS[r.as] : '', r.cat || r.category || ''].filter(Boolean).join(', ');
const short = (v, n = 60) => { const one = String(v).replace(/\s+/g, ' '); return one.length > n ? `${one.slice(0, n - 1).trimEnd()}…` : one; };
export const settingLook = {
  change_setting(e, { rec }) {
    const d = byId.get(rec.id);
    if (rec.value === e.value) return STOP(`“${d.label}” is ${rec.own ? 'that' : short(plainly(d, e.value)) || 'empty'} already.`);
    if (d.offOnly && e.value === true) return STOP(d.offOnly);
    const was = plainly(d, rec.value);
    const now = plainly(d, e.value);
    // The card is what the owner says yes to, so it shows every word. Contact details are on the card and never in its line.
    const brief = !d.own && Math.max(was.length, now.length) <= 30;
    const cut = short(now) !== now;
    const sub = d.own ? (now ? 'Changed' : 'Cleared') : d.kind === 'switch' ? `Turned ${now}` : brief ? `${was || 'Empty'} to ${now || 'empty'}` : now ? `Now: ${short(now)}` : 'Cleared';
    return {
      line: { title: d.label, sub },
      notes: [...(d.own || !brief ? [`Was: ${was || 'empty'}`] : []), ...(d.own || cut ? [`Becomes: ${now || 'empty'}`] : []), ...(d.note ? [d.note] : [])],
    };
  },
  add_rule(e, { ctx, taxCenter }) {
    const made = e.list === 'bank' ? addBankRule(ctx.bankRules, { match: e.match, as: e.as, cat: e.category }) : addExpenseRule(taxCenter.expenseRules, { match: e.match, cat: e.category });
    if (made.error) return STOP(made.error);
    const old = settingRecords('sorting_rule', ctx).map((r) => r.rec).find((r) => r.list === e.list && String(r.id) === String(made.rule.id));
    if (old && old.cat === (e.category || '') && old.as === (e.as || '')) return STOP(`There is a rule like that for “${e.match}” already.`);
    return {
      line: { title: `File “${e.match}” by itself`, sub: `${e.list === 'bank' ? 'Bank and card lines' : 'New costs and receipts'}: ${goes(e)}` },
      notes: [...(old ? [`The rule for “${old.match}” files them as ${goes(old)} now.`] : []), e.list === 'bank' ? 'Lines waiting in Bank check that fit are filed this way too.' : 'Costs already in your books stay as they are.'],
    };
  },
  remove_rule: (_e, { rec }) => ({ line: { title: `Remove the rule for “${words(rec.match, 80)}”`, sub: `${rec.list === 'bank' ? 'Bank and card lines' : 'Costs and receipts'}: ${goes(rec)}` }, notes: rec.list === 'bank' ? ['Lines it filed go back to be looked at.'] : ['Costs already in your books stay as they are.'] }),
};
