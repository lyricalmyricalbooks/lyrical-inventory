// Saves a setting or a sorting rule from a change card (change-settings.js), and takes it back.
import { letterheadChanged, readLetterhead } from '../features/letterhead.js';
import { renderExpenseRules } from '../features/tax-entries.js';
import { addBankRule, changeBankRule } from '../lib/bank-sort.js';
import { addExpenseRule, removeExpenseRule } from '../lib/expense-rules.js';
import { storageRead, storageSet } from '../lib/safe-storage.js';
import { THEME_STORAGE_KEY } from '../lib/theme.js';
import { bankNow } from './change-bank-saves.js';
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { setThemePreference } from '../features/theme-controls.js';
import { getInvoiceSettings, saveInvoiceSettingsObj } from '../core/invoice-records.js';

const LETTER = 'lm-letterhead';
const AUTO = 'lm-stripe-sale-auto';
const FROM = 'lm-shippo-origin-';
const FULL = 'This device could not keep that setting (private browsing or full storage).';
const LOOKS = { day: 'light', night: 'dark', 'follow the device': 'system' };
const parsed = (k) => { try { return JSON.parse(storageRead(k) || '{}') || {}; } catch { return {}; } };

/** The settings as they are, in the shape change-settings.js reads. */
export const settingsNow = () => ({
  invoice: getInvoiceSettings(), letter: readLetterhead(), tax: TAX_CENTER.settings || {}, look: storageRead(THEME_STORAGE_KEY) || 'system', stripeAuto: storageRead(AUTO) !== '0',
  shipFrom: Object.fromEntries(['name', 'company', 'street1', 'street2', 'city', 'state', 'zip', 'phone'].map((f) => [f, storageRead(FROM + f) || ''])),
});

const keep = (k, v) => { if (!storageSet(k, v)) throw Error(FULL); };
/** Fields into a stored object; one that was never there is taken off again. */
const put = (o, fields) => { for (const [f, v] of Object.entries(fields)) if (v === null || v === undefined) delete o[f]; else o[f] = v; return o; };
const before = (o, fields) => Object.fromEntries(fields.map((f) => [f, o[f] ?? null]));

/** Write one group's fields, and show them where they are on screen. */
async function write(group, fields) {
  if (group === 'invoice') { if (!saveInvoiceSettingsObj(put(getInvoiceSettings(), fields))) throw Error(FULL); }
  else if (group === 'letter') { keep(LETTER, JSON.stringify(put(parsed(LETTER), fields))); letterheadChanged(); }
  else if (group === 'shipfrom') {
    for (const [f, v] of Object.entries(fields)) {
      keep(FROM + f, v || '');
      const box = /** @type {HTMLInputElement | null} */ (document.getElementById(`sf-${f}`));
      if (box) box.value = v || '';
    }
  } else if (group === 'tax') {
    // The boxes on the Shipping settings only follow a setting that is there, so never having been set goes back as on.
    TAX_CENTER.settings = { ...(TAX_CENTER.settings || {}), ...Object.fromEntries(Object.entries(fields).map(([f, v]) => [f, v ?? true])) };
    if ((await saveTaxCenter()) === false) throw Error('The setting was not saved. Check your connection and try again.');
  } else if (group === 'stripe') {
    keep(AUTO, fields.auto === false ? '0' : '1');
    const box = /** @type {HTMLInputElement | null} */ (document.getElementById('stripe-sale-auto-cb'));
    if (box) box.checked = fields.auto !== false;
  } else setThemePreference(fields.theme, { announce: false });
}

const rulesOf = (list) => (list === 'bank' ? bankNow().rules() || [] : TAX_CENTER.expenseRules || []);
async function saveRules(list, rules) {
  if (list === 'bank') { bankNow().setRules(rules); return; } // settleBank saves them, with what they file
  TAX_CENTER.expenseRules = rules;
  renderExpenseRules();
  await saveTaxCenter();
}
const plain = (v) => JSON.parse(JSON.stringify(v ?? null));

export const SETTING_SAVES = {
  async change_setting(e, { rec }) {
    const [group, field] = rec.id.split('.');
    const now = settingsNow();
    let old;
    let next = { [field]: e.value };
    if (group === 'invoice') old = before(now.invoice, [field]);
    else if (group === 'letter') {
      // The formatted letter wins over the plain one, so new words replace both.
      const fields = field === 'body' ? ['body', 'bodyHtml'] : [field];
      old = before(parsed(LETTER), fields);
      if (field === 'body') next = { body: e.value, bodyHtml: null };
    } else if (group === 'shipfrom') old = { [field]: now.shipFrom[field] };
    else if (group === 'tax') old = before(now.tax, [field]);
    else if (group === 'stripe') old = { auto: now.stripeAuto };
    else { old = { theme: now.look }; next = { theme: LOOKS[e.value] }; }
    await write(group, next);
    return { group, old, tax: group === 'tax' };
  },
  async add_rule(e) {
    const list = rulesOf(e.list);
    const made = e.list === 'bank' ? addBankRule(list, { match: e.match, as: e.as, cat: e.category }) : addExpenseRule(list, { match: e.match, cat: e.category });
    if (made.error) throw Error(made.error);
    const old = plain(list.find((r) => String(r.id) === String(made.rule.id)));
    await saveRules(e.list, made.rules);
    return { rule: { list: e.list, id: made.rule.id, old, now: plain(made.rule) }, tax: true };
  },
  async remove_rule(_e, { rec }) {
    const list = rulesOf(rec.list);
    const old = plain(list.find((r) => String(r.id) === String(rec.id)));
    await saveRules(rec.list, rec.list === 'bank' ? changeBankRule(list, rec.id, { removed: true }) : removeExpenseRule(list, rec.id));
    return { rule: { list: rec.list, id: rec.id, old, now: null }, tax: true };
  },
};

const says = (r) => (r && !r.removed ? JSON.stringify([r.match || '', r.cat || '', r.as || '', r.enabled !== false]) : '');
/** Why a rule can't be put back now, or "". A setting is checked against its own mark. */
export function whyRuleStays({ rule }) {
  if (rule.list === 'bank' && !bankNow()) return 'Your bank lines are still opening, so nothing was undone. Try again in a moment.';
  return says(rulesOf(rule.list).find((r) => String(r.id) === String(rule.id))) === says(rule.now) ? '' : 'That rule has been changed since, so nothing was undone.';
}
export async function takeSettingBack(l) {
  if (l.group) return write(l.group, l.old);
  const { list, id, old } = l.rule;
  const rules = rulesOf(list);
  const wasLive = old && !old.removed;
  if (list === 'bank') return saveRules(list, wasLive ? rules.map((r) => (String(r.id) === String(id) ? { ...old, removed: false, at: Date.now() } : r)) : changeBankRule(rules, id, { removed: true }));
  const rest = removeExpenseRule(rules, id);
  return saveRules(list, wasLive ? [...rest, old] : rest);
}
