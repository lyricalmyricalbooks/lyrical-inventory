// The rule builder: writing, trying, ordering and removing a rule.
import { bankCopies } from '../lib/bank-ledger.js';
import { addAdvancedBankRule, moveBankRule, orderedBankRules, previewBankRule, setBankRuleEnabled } from '../lib/bank-rules.js';
import { changeBankRule } from '../lib/bank-sort.js';
import { commit } from './bank-check-answers.js';
import { audit, bank, freshRuleDraft } from './bank-check-state.js';
import { render } from './bank-check-view.js';

export const RULE_CHANGES = [
  // Enterprise rule builder selects & checkboxes
  [(t) => t.matches?.('[data-bank-erule-dir]'), (t) => { bank.ruleDraft.direction = t.value; }],
  [(t) => t.matches?.('[data-bank-erule-logic]'), (t) => { bank.ruleDraft.logic = t.value; }],
  [(t) => t.matches?.('[data-bank-erule-as]'), (t) => { bank.ruleDraft.as = t.value; }],
  [(t) => t.matches?.('[data-bank-erule-cat]'), (t) => { bank.ruleDraft.cat = t.value; }],
  [(t) => t.matches?.('[data-bank-erule-book]'), (t) => { bank.ruleDraft.bookId = t.value; }],
  [(t) => t.matches?.('[data-bank-erule-auto-input]'), (t) => { bank.ruleDraft.auto = t.checked; }],
  [(t) => t.matches?.('[data-bank-erule-cfield]'), (t) => {
    const idx = Number(t.dataset.bankEruleCfield);
    if (bank.ruleDraft.conditions[idx]) {
      bank.ruleDraft.conditions[idx].field = t.value;
      bank.ruleDraft.conditions[idx].op = t.value === 'amount' ? 'equals' : t.value === 'direction' ? 'is' : 'contains';
      bank.ruleDraft.conditions[idx].value = t.value === 'direction' ? 'out' : '';
      delete bank.ruleDraft.conditions[idx].value2;
      render();
    }
  }],
  [(t) => t.matches?.('[data-bank-erule-cop]'), (t) => {
    const idx = Number(t.dataset.bankEruleCop);
    if (bank.ruleDraft.conditions[idx]) { bank.ruleDraft.conditions[idx].op = t.value; render(); }
  }],
  [(t) => t.matches?.('[data-bank-erule-cval]'), (t) => {
    const idx = Number(t.dataset.bankEruleCval);
    if (bank.ruleDraft.conditions[idx]) bank.ruleDraft.conditions[idx].value = t.value;
  }],
  [(t) => t.matches?.('[data-bank-erule-scat]'), (t) => {
    const idx = Number(t.dataset.bankEruleScat);
    if (bank.ruleDraft.splitTemplate[idx]) bank.ruleDraft.splitTemplate[idx].cat = t.value;
  }],
  [(t) => t.matches?.('[data-bank-erule-sbook]'), (t) => {
    const idx = Number(t.dataset.bankEruleSbook);
    if (bank.ruleDraft.splitTemplate[idx]) bank.ruleDraft.splitTemplate[idx].bookId = t.value;
  }],
];

export const RULE_CLICKS = [
  // Enterprise Rules Tab actions
  [(ds) => 'bankEruleCadd' in ds, () => { bank.ruleDraft.conditions.push({ field: 'description', op: 'contains', value: '' }); render(); }],
  [(ds) => 'bankEruleCdel' in ds, (ds) => {
    const idx = Number(ds.bankEruleCdel);
    if (bank.ruleDraft.conditions.length > 1) bank.ruleDraft.conditions.splice(idx, 1);
    render();
  }],
  [(ds) => 'bankEruleSadd' in ds, () => {
    bank.ruleDraft.splitTemplate.push({ pct: bank.ruleDraft.splitTemplate.length ? 50 : 50, cat: 'Other', bookId: '' });
    render();
  }],
  [(ds) => 'bankEruleSdel' in ds, (ds) => { bank.ruleDraft.splitTemplate.splice(Number(ds.bankEruleSdel), 1); render(); }],
  [(ds) => 'bankEruleReset' in ds, () => { bank.ruleDraft = freshRuleDraft(); bank.rulePreview = null; render(); }],
  [(ds) => 'bankEruleTest' in ds, () => {
    const copiesSet = new Set(bankCopies(bank.data.lines, { answers: bank.data.answers, links: bank.data.links }).keys());
    bank.rulePreview = previewBankRule(bank.ruleDraft, bank.data.lines, { copyIds: copiesSet });
    render();
  }],
  [(ds) => 'bankEruleSave' in ds, async () => {
    const res = addAdvancedBankRule(bank.data.rules, bank.ruleDraft);
    if (res.error) { bank.message = res.error; render(); return; }
    bank.data.rules = res.rules;
    audit('rule_save', `Saved priority rule "${res.rule.name || res.rule.match}"`);
    bank.ruleDraft = freshRuleDraft();
    bank.rulePreview = null;
    bank.message = `Saved rule “${res.rule.name || res.rule.match}”.`;
    await commit();
  }],
  [(ds) => ds.bankEruleEdit, (ds) => {
    const found = orderedBankRules(bank.data.rules).find(r => r.id === ds.bankEruleEdit);
    if (found) {
      bank.ruleDraft = {
        ...freshRuleDraft(),
        ...found,
        conditions: found.conditions?.length
          ? found.conditions.map(c => ({ ...c }))
          : [{ field: 'shop', op: 'word', value: found.match || '' }],
        splitTemplate: Array.isArray(found.splitTemplate) ? found.splitTemplate.map(s => ({ ...s })) : [],
      };
      bank.rulePreview = null;
      render();
    }
  }],
  [(ds) => ds.bankEruleMove, async (ds) => {
    const dir = Number(ds.dir) || -1;
    bank.data.rules = moveBankRule(bank.data.rules, ds.bankEruleMove, dir);
    audit('rule_reorder', `Reordered rule ${ds.bankEruleMove}`);
    await commit();
  }],
  [(ds) => ds.bankEruleToggle, async (ds) => {
    bank.data.rules = setBankRuleEnabled(bank.data.rules, ds.bankEruleToggle);
    audit('rule_toggle', `Toggled rule ${ds.bankEruleToggle}`);
    await commit();
  }],
  [(ds) => ds.bankEruleAuto, async (ds) => {
    const rule = orderedBankRules(bank.data.rules).find(r => String(r.id) === ds.bankEruleAuto);
    if (rule) bank.data.rules = changeBankRule(bank.data.rules, rule.id, { auto: !rule.auto });
    bank.message = ''; bank.offer = null; await commit();
  }],
  [(ds) => ds.bankEruleRemove, async (ds) => {
    const rule = orderedBankRules(bank.data.rules).find(r => String(r.id) === ds.bankEruleRemove);
    if (rule) bank.data.rules = changeBankRule(bank.data.rules, rule.id, { removed: true });
    audit('rule_remove', `Removed rule "${rule?.name || rule?.match || ds.bankEruleRemove}"`);
    bank.offer = null; bank.message = rule ? `Rule “${rule.name || rule.match}” removed.` : '';
    await commit();
  }],
];
