// Which category a cost goes in: the guess, the rules the owner wrote, and the card they are on.
import { saveTaxCenter, TAX_CENTER } from '../core/tax-book.js';
import { registerActions } from '../lib/actions.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { addExpenseRule, cleanExpenseRules, findExpenseRule, removeExpenseRule } from '../lib/expense-rules.js';
import { escapeHtml } from '../lib/html.js';
import { confirmDialog } from '../lib/modal.js';
import { showToast } from '../lib/toast.js';
import { noneHtml } from '../lib/parts.js';

// ── TAX CENTER LOGIC
export const TC_CATEGORIES = [
  'Software & Subscriptions', 'Marketing & Advertising', 'Printing & Production',
  'Editorial & Proofreading', 'Illustration & Photography', 'Rights & Permissions',
  'ISBN, Barcodes & Cataloging', 'Shipping & Postage', 'Warehousing & Fulfillment',
  'Packaging Materials', 'Office Supplies', 'Home Office', 'Travel', 'Meals & Entertainment', 'Professional Services',
  'Books, Research & Reference', 'Events & Exhibitions', 'Artist Royalties',
  'Inventory Valuation Adjustment', 'Other'
];

// addRecurring() used to live here, reading a five-field inline form. Both the
// add and the edit path now go through the shared editor sheet in
// src/features/taxcentre.js (openRecurringEditor / saveRecurringEditor), which
// is where the cadence, end-date and pause fields it never had are validated.

// Smart categorization listener
export const TAX_CATEGORIES = {
  'squarespace': 'Software & Subscriptions',
  'shopify': 'Software & Subscriptions',
  'google': 'Software & Subscriptions',
  'hosting': 'Software & Subscriptions',
  'domain': 'Software & Subscriptions',
  'adobe': 'Software & Subscriptions',
  'meta': 'Marketing & Advertising',
  'facebook': 'Marketing & Advertising',
  'instagram': 'Marketing & Advertising',
  'ads': 'Marketing & Advertising',
  'mailchimp': 'Marketing & Advertising',
  'usps': 'Shipping & Postage',
  'fedex': 'Shipping & Postage',
  'ups': 'Shipping & Postage',
  'royal mail': 'Shipping & Postage',
  'post office': 'Shipping & Postage',
  'stamps': 'Shipping & Postage',
  'postage': 'Shipping & Postage',
  'paper': 'Office Supplies',
  'ink': 'Office Supplies',
  'boxes': 'Office Supplies',
  'mailers': 'Office Supplies',
  'flight': 'Travel',
  'uber': 'Travel',
  'hotel': 'Travel',
  'dinner': 'Meals & Entertainment',
  'lunch': 'Meals & Entertainment',
  'restaurant': 'Meals & Entertainment',
  'catering': 'Meals & Entertainment',
  'accountant': 'Professional Services',
  'legal': 'Professional Services',
  'lawyer': 'Professional Services',
  'printer': 'Printing & Production',
  'printing': 'Printing & Production',
  'proof': 'Editorial & Proofreading',
  'editor': 'Editorial & Proofreading',
  'copyedit': 'Editorial & Proofreading',
  'illustration': 'Illustration & Photography',
  'illustrator': 'Illustration & Photography',
  'photo': 'Illustration & Photography',
  'photographer': 'Illustration & Photography',
  'licensing': 'Rights & Permissions',
  'rights': 'Rights & Permissions',
  'permission': 'Rights & Permissions',
  'isbn': 'ISBN, Barcodes & Cataloging',
  'barcode': 'ISBN, Barcodes & Cataloging',
  'cataloging': 'ISBN, Barcodes & Cataloging',
  'warehouse': 'Warehousing & Fulfillment',
  'fulfillment': 'Warehousing & Fulfillment',
  'packaging': 'Packaging Materials',
  'bubble wrap': 'Packaging Materials',
  'research': 'Books, Research & Reference',
  'reference': 'Books, Research & Reference',
  'museum': 'Events & Exhibitions',
  'exhibition': 'Events & Exhibitions',
  'fair': 'Events & Exhibitions',
};

/**
 * The category an expense description suggests, or '' for none. A keyword
 * counts only as a whole word (a plural 's'/'es' allowed), so "ink" doesn't
 * fire inside "Drinks"; and the longest matching keyword wins, so "Uber Eats
 * lunch" is a meal, not travel — the rule categoryFromName uses.
 */
export function _tcGuessCategory(text) {
  const hay = String(text || '').toLowerCase();
  let best = '';
  let bestLen = 0;
  for (const keyword in TAX_CATEGORIES) {
    if (keyword.length <= bestLen) continue;
    const word = keyword.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    if (new RegExp(`(?:^|[^a-z0-9])${word}(?:e?s)?(?![a-z0-9])`).test(hay)) {
      best = TAX_CATEGORIES[keyword];
      bestLen = keyword.length;
    }
  }
  return best;
}

/** The categories a <select> offers, as their visible names. */
function _offeredCategories(sel) {
  return Array.from(sel?.options || []).map(o => (o.value || o.textContent || '').trim());
}

/**
 * Pre-fill an expense form's category as its description is typed: the
 * owner's own sorting rules first, then (on the Tax Centre form only) the
 * built-in keyword list.
 *
 * The owner always has the last word. Once the picker is changed by anything
 * other than this listener (a tap, or a receipt scan's choice), typing stops
 * moving it until the expense is logged and the form is reset.
 */
function _wireCategoryAutofill(descId, catId, hintId, { keywords = false } = {}) {
  const descInput = document.getElementById(descId);
  const catSelect = document.getElementById(catId);
  if (!descInput || !catSelect || descInput.dataset.categoryAutofill) return;
  descInput.dataset.categoryAutofill = '1';
  const hint = document.getElementById(hintId);
  const say = text => { if (hint) { hint.textContent = text; hint.hidden = !text; } };

  catSelect.addEventListener('change', () => {
    if (catSelect.value === catSelect.dataset.autoValue) return;
    catSelect.dataset.handPicked = '1';
    say('');
  });
  descInput.addEventListener('input', (e) => {
    if (catSelect.dataset.handPicked || catSelect.dataset.scanPicked) return;
    const text = e.target.value;
    const set = cat => { catSelect.value = cat; catSelect.dataset.autoValue = catSelect.value; };
    const hit = findExpenseRule(TAX_CENTER.expenseRules, { description: text }, { allowed: _offeredCategories(catSelect) });
    if (hit) {
      set(hit.category);
      say(`Sorted by your rule for "${hit.rule.match}". You can still pick another.`);
      return;
    }
    say('');
    if (keywords) {
      const cat = _tcGuessCategory(text);
      if (cat) set(cat);
    }
  });
}

/** After an expense is logged: typing may pre-fill the category again. */
export function resetCategoryAutofill(catId, hintId) {
  const catSelect = document.getElementById(catId);
  if (catSelect) { delete catSelect.dataset.handPicked; delete catSelect.dataset.autoValue; delete catSelect.dataset.scanPicked; }
  const hint = document.getElementById(hintId);
  if (hint) { hint.textContent = ''; hint.hidden = true; }
}

export function _tcWireSmartCategory() {
  _wireCategoryAutofill('tc-exp-desc', 'tc-exp-cat', 'tc-exp-cat-hint', { keywords: true });
  _wireCategoryAutofill('exp-desc', 'exp-cat', 'exp-cat-hint');
}

// ── Sorting rules card ─────────────────────────────────────────────────
// Where the owner says which category a shop's expenses go under. The
// matching itself is pure and lives in src/lib/expense-rules.js; this only
// draws the list and saves changes. Handlers are registered on the first
// render, so nothing here runs at import time.
let _rulesWired = false;

/** Every category an expense form offers, "Other" last. */
function ruleCategories() {
  const all = [...new Set([..._offeredCategories($('tc-exp-cat')), ...TC_CATEGORIES])].filter(c => c && c !== 'Other');
  return [...all, 'Other'];
}

function categoryOptions(selected) {
  const cats = ruleCategories();
  // A rule saved under a category that has since been renamed keeps showing it.
  if (selected && !cats.includes(selected)) cats.unshift(selected);
  return cats.map(c => `<option${c === selected ? ' selected' : ''}>${escapeHtml(c)}</option>`).join('');
}

// Saved the way every other Tax Centre change is: the rule shows at once, and
// the save reports its own trouble (offline it waits on the device and
// uploads later), so a failed upload never takes a rule off the screen.
function commitRules(rules, message) {
  TAX_CENTER.expenseRules = rules;
  renderExpenseRules();
  saveTaxCenter();
  if (message) showToast(message);
}

function addRuleFromForm() {
  const input = document.getElementById('tc-rule-match');
  const select = document.getElementById('tc-rule-cat');
  if (!input || !select) return;
  const result = addExpenseRule(TAX_CENTER.expenseRules, { match: input.value, cat: select.value });
  if (result.error) {
    showToast(`⚠ ${result.error}`, 'warn');
    input.focus();
    return;
  }
  const { rule, replaced } = result;
  commitRules(result.rules, replaced
    ? `✓ "${rule.match}" now goes under ${rule.cat} (was ${replaced})`
    : `✓ New expenses mentioning "${rule.match}" will go under ${rule.cat}`);
  input.value = '';
  input.focus();
}

async function removeRule(id) {
  const rule = cleanExpenseRules(TAX_CENTER.expenseRules).find(r => String(r.id) === String(id));
  if (!rule) return;
  const ok = await confirmDialog(
    `Stop sorting "${rule.match}" under ${rule.cat}?\n\nExpenses already logged keep their category.`,
    { title: 'Remove this rule?', okLabel: 'Remove rule', cancelLabel: 'Keep it' },
  );
  if (!ok) return;
  commitRules(removeExpenseRule(TAX_CENTER.expenseRules, id), `✓ Rule for "${rule.match}" removed`);
}

function recategorizeRule(id, cat) {
  const rules = cleanExpenseRules(TAX_CENTER.expenseRules);
  const rule = rules.find(r => String(r.id) === String(id));
  if (!rule || !cat || rule.cat === cat) return;
  const next = rules.map(r => (r === rule ? { ...r, cat, updatedAt: new Date().toISOString() } : r));
  commitRules(next, `✓ "${rule.match}" now goes under ${cat}`);
}

function _wireRulesCard() {
  if (_rulesWired) return;
  _rulesWired = true;
  registerActions({
    'rules.add': () => addRuleFromForm(),
    'rules.remove': el => removeRule(el.dataset.id),
    'rules.recat': el => recategorizeRule(el.dataset.id, el.value),
  });
  // Enter in the text box adds the rule, the same as the button.
  document.getElementById('tc-rule-match')?.addEventListener('keydown', e => {
    if (e.key === 'Enter') { e.preventDefault(); addRuleFromForm(); }
  });
}

/** Draw the card's add form options and its list of rules. */
export function renderExpenseRules() {
  const list = document.getElementById('tc-rules-list');
  if (!list) return;
  _wireRulesCard();

  const select = document.getElementById('tc-rule-cat');
  if (select && !select.options.length) draw(select, categoryOptions('Software & Subscriptions'));

  const rules = cleanExpenseRules(TAX_CENTER.expenseRules);
  if (!rules.length) {
    draw(list, noneHtml({ title: 'No rules yet', line: 'Try one for a shop you buy from often, like “Canva” under Software & Subscriptions.' }));
    return;
  }
  const rows = [...rules]
    .sort((a, b) => a.match.localeCompare(b.match, undefined, { sensitivity: 'base' }))
    .map(r => {
      const id = escapeHtml(String(r.id));
      const name = escapeHtml(r.match);
      return `<li class="tc-rule-row">
        <span class="tc-rule-name">${name}</span>
        <select class="tc-rule-row-cat" aria-label="Category for ${name}" data-on-change="rules.recat" data-id="${id}">${categoryOptions(r.cat)}</select>
        <button type="button" class="btn danger-btn sm" data-action="rules.remove" data-id="${id}" aria-label="Remove the rule for ${name}">Remove</button>
      </li>`;
    }).join('');
  draw(list, `<ul class="tc-rules" aria-label="Your sorting rules">${rows}</ul>`);
}
