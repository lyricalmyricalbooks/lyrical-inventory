// The owner asks the assistant to answer the bank lines, file an emailed receipt and change some settings. The bank lines open
// by themselves, two cards come back, and each is taken back again. The AI's answers are made up here.
import { startRig } from './rig.mjs';
const rig = await startRig('Bank and settings', { port: 5325 });
const { page, check } = rig;
if (process.env.SIZE === 'desktop') await page.setViewportSize({ width: 1280, height: 860 });
if (process.env.THEME === 'dark') await page.emulateMedia({ colorScheme: 'dark' });
await rig.run(async () => {
  page.setDefaultTimeout(8000);
  await page.evaluate(async () => {
    const { PRACTICE_TOTAL, practiceKey } = await import('/src/agent/practice-result.js');
    const M = window.__shotsMain;
    const model = 'made-up/model';
    window.__shotsDoor.saveSettings = async () => true;
    Object.assign(M.TAX_CENTER.settings, { aiProvider: 'vertex', vertexModel: model, vertexLocation: 'global' });
    const uid = 'bank-owner';
    window.__shotsDoor.auth = { ...window.__shotsDoor.auth, currentUser: { ...(window.__shotsDoor.auth?.currentUser || {}), uid: window.__shotsDoor.auth?.currentUser?.uid || uid } };
    const line = (id, description, amount, date) => ({ id, date, description, amount, currency: 'CAD', source: 'bank:TD', account: 'TD Visa ••1234' });
    localStorage.setItem(`lyrical-bank-check-v1:${window.__shotsDoor.auth.currentUser.uid}`, JSON.stringify({ links: {}, answers: {}, who: {}, rules: [], cursors: {}, lines: [
      line('print', 'Harbour Print Co', 410, '2026-12-12'), line('lunch', 'Noodle House', 42, '2026-12-12'), line('friend', 'E-TRANSFER TO DANA KIRK', 75, '2026-12-14'), line('payout', 'STRIPE PAYOUT', -212.4, '2026-12-15'), line('rail', 'Via Rail', 121.5, '2026-12-05'),
    ] }));
    M.TAX_CENTER.businessExpenses.push({ id: 'train', date: '2026-12-05', desc: 'Train to the fair', cat: 'Travel', amount: 120, currency: 'CAD', baseAmount: 120 });
    const receipts = await import('/src/features/receipts.js');
    receipts.returnReviewedReceipt({ ref: 'mail-1', msgId: 'm1', vendor: 'Ink & Co', description: 'Risograph ink', amount: 64, currency: 'CAD', date: '2026-12-11', category: 'Office Supplies' }, ['https://example.com/r.pdf']);
    localStorage.setItem('lm_intel_disclosure_v1', 'yes');
    const passed = { id: 'practice', kind: 'practice', key: practiceKey(model), at: new Date().toISOString(), print: '', verdicts: Object.fromEntries(Array.from({ length: PRACTICE_TOTAL }, (_, i) => [i, 'right'])) };
    const rows = new Map([['practice', { id: 'practice', revision: 1, payload: JSON.stringify(passed) }]]);
    window.__shotsDoor.desk = {
      async pull() { return [...rows.values()]; },
      async push(_uid, record) {
        const next = { id: record.id, revision: (rows.get(record.id)?.revision || 0) + 1, payload: record.payload };
        rows.set(record.id, next);
        return next;
      },
    };
    const bank = [
      { do: 'file_bank', id: 'bank_line::print', as: 'business', category: 'Printing & Production', bookId: 'harbour' },
      { do: 'file_bank', id: 'bank_line::lunch', as: 'personal' },
      { do: 'file_bank', id: 'bank_line::friend', as: 'split', amount: 25, category: 'Travel' },
      { do: 'file_bank', id: 'bank_line::payout', as: 'payout' },
      { do: 'match_bank', id: 'bank_line::rail', match: ['cost::train'] },
      { do: 'file_receipt', id: 'receipt::mail-1', category: 'Packaging Materials' },
    ];
    const settings = [
      { do: 'change_setting', id: 'setting::invoice.terms', value: 'Payment is due 15 days after the invoice date.' },
      { do: 'change_setting', id: 'setting::tax.ccEnabled', value: 'off' },
      { do: 'change_setting', id: 'setting::invoice.phone', value: '416 555 0142' },
      { do: 'add_rule', list: 'costs', match: 'Staples', category: 'Office Supplies' },
    ];
    const say = (text) => ({ ok: true, text, parts: [{ text }] });
    const call = (name, args) => ({ ok: true, parts: [{ functionCall: { name, args } }] });
    const answers = [
      call('lookUpRecords', { kind: 'bank_line', waiting: true }), call('sortBank', { changes: bank }), say('All six are on one card for your yes.'),
      call('lookUpRecords', { kind: 'setting' }), call('changeSettings', { changes: settings }), say('Those four are ready for your yes.'),
    ];
    window.__shotsDoor.callServer = async (_fn, { op, payload }) => ((window.__sent ||= []).push(payload), op === 'vertexchat' ? answers.shift() : { ok: false, error: 'Not here' });
    window.switchTab('intel');
  });
  await page.locator('[data-agent="enable"]').click();
  await page.waitForSelector('.ag-desk:not([hidden])');
  await page.waitForFunction(() => window.shopAgent?.ready());
  const books = () => page.evaluate(async () => {
    const M = window.__shotsMain;
    const kept = JSON.parse(localStorage.getItem(`lyrical-bank-check-v1:${window.__shotsDoor.auth.currentUser.uid}`));
    const { settingsNow } = await import('/src/agent/change-settings-saves.js');
    const set = settingsNow();
    const costs = M.TAX_CENTER.businessExpenses;
    return {
      costs: costs.length, onBook: (M.states.harbour.expenses || []).filter((e) => e.bankLine === 'print').length, part: costs.find((e) => e.bankLine === 'friend')?.amount || 0, receipt: costs.some((e) => e.amount === 64),
      personal: kept.answers.lunch?.as || '', payout: kept.depositAnswers?.payout?.value || '', rail: ['none', 'nomatch'].includes(kept.links.rail) ? '' : kept.links.rail || '',
      terms: set.invoice.terms || '', chitChats: set.tax.ccEnabled !== false, phone: set.invoice.phone || '', rules: (M.TAX_CENTER.expenseRules || []).length,
    };
  });
  const box = page.locator('.ag-desk :is(textarea, input[type="text"])').filter({ visible: true }).last();
  const card = page.locator('.ag-desk .ag-entries').last();
  const shot = async (name) => {
    if (!process.env.SHOT) return;
    await card.scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${process.env.SHOT}/bank-${process.env.SIZE || 'phone'}${process.env.THEME ? '-dark' : ''}-${name}.png` });
  };
  const ask = async (words, count) => {
    await box.fill(words);
    await box.press('Enter');
    await page.waitForFunction((n) => [...document.querySelectorAll('.ag-desk .ag-entries [data-action="intel.apply"]')].some((b) => b.textContent === `Yes to all ${n}`), count);
  };
  const yes = async () => { await card.locator('[data-action="intel.apply"]').click(); await card.locator('.ag-tag', { hasText: 'Done' }).waitFor(); };
  const undo = async () => {
    await card.locator('[data-agent="undo-entries"]').click();
    await page.locator('#m-confirm-ok').click();
    await card.locator('.ag-tag', { hasText: 'Taken back' }).waitFor();
  };
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

  const before = await books();
  await ask('Go through my bank lines: the print shop was for Harbour, lunch was personal', 6);
  await shot('bank-open');
  check(same(await books(), before), 'nothing is filed before the yes');
  const sent = JSON.stringify(await page.evaluate(() => window.__sent));
  check(/E-TRANSFER TO DANA KIRK/.test(await card.textContent()) && !/DANA/.test(sent), 'the name on an e-transfer is on the card and never sent to the AI');
  await yes();
  const filed = await books();
  check(filed.onBook === 1 && filed.part === 25 && filed.receipt && filed.personal === 'personal' && filed.payout === 'payout' && filed.rail === 'train', 'every line is answered and the receipt is filed');
  await shot('bank-done');
  await undo();
  const back = await books();
  check(same({ ...back, personal: '', payout: '' }, { ...before, personal: '', payout: '' }) && back.personal !== 'personal' && back.payout !== 'payout', 'Undo puts all of it back');

  await ask('Invoices are due in 15 days now, turn Chit Chats off, put my new number on them, and file Staples by itself', 4);
  await shot('settings-open');
  await yes();
  const set = await books();
  check(set.terms.includes('15 days') && !set.chitChats && set.phone === '416 555 0142' && set.rules === before.rules + 1, 'every setting is changed');
  await undo();
  check(same(await books(), back), 'Undo puts the settings back');
});
