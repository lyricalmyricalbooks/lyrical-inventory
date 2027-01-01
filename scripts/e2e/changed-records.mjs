// The owner asks the assistant to put several records right: a sale cancelled, a shop's payment noted, an invoice written,
// copies written off, a subscription's new price and a fair moved. One card, one press, one Undo. The AI's answers are made up here.
import { startRig } from './rig.mjs';
const rig = await startRig('Changed records', { port: 5324 });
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
    M.TAX_CENTER.recurring = [{ id: 'r1', desc: 'Newsletter service', cat: 'Software & Subscriptions', amount: 26, currency: 'CAD', frequency: 'monthly', startDate: '2099-01-01', endDate: '', lastInjected: '', paused: false, rateChanges: [] }];
    M.TAX_CENTER.trips = [{ id: 't1', name: 'Halifax Zine Fair', destination: 'Halifax', startDate: '2099-08-08', endDate: '2099-08-09' }];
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
    const s = M.states.harbour;
    const sale = s.hist.find((h) => !h.consignmentLink && !h.voided && !h.webOrderId && !h.artistPending && h.qty > 0);
    const owed = s.ledger.find((r) => r.type === 'Sale' && !r.voided && r.status !== 'paid' && !r.invoiceId);
    window.__sale = String(sale.sheetsId || sale.num);
    const changes = [
      { do: 'cancel', id: `sale:harbour:${window.__sale}` },
      ...(owed ? [{ do: 'shop_paid', id: `shop_entry:harbour:${owed.id}`, method: 'Cheque' }] : []),
      { do: 'new_invoice', bookId: 'harbour', billTo: 'Harbour Arts Centre', lines: [{ what: 'A talk about the book', copies: 1, priceEach: 200 }], taxPercent: 5 },
      { do: 'write_off', bookId: 'harbour', copies: 2, reason: 'Damaged or defective inventory' },
      { do: 'change_subscription', id: 'subscription::r1', amount: 30, date: '2099-07-01' },
      { do: 'change_fair', id: 'fair::t1', date: '2099-08-15' },
    ];
    window.__count = changes.length;
    const answers = [
      { ok: true, parts: [{ functionCall: { name: 'changeRecords', args: { changes } } }] },
      { ok: true, text: 'All of it is on one card for your yes.', parts: [{ text: 'All of it is on one card for your yes.' }] },
    ];
    window.__shotsDoor.callServer = async (_fn, { op, payload }) => ((window.__sent ||= []).push(payload), op === 'vertexchat' ? answers.shift() : { ok: false, error: 'Not here' });
    window.switchTab('intel');
  });
  await page.locator('[data-agent="enable"]').click();
  await page.waitForSelector('.ag-desk:not([hidden])');
  await page.waitForFunction(() => window.shopAgent?.ready());
  const books = () => page.evaluate(() => {
    const M = window.__shotsMain;
    const s = M.states.harbour;
    return JSON.stringify({ stock: s.stock, cancelled: Boolean(s.hist.find((h) => String(h.sheetsId || h.num) === window.__sale).voided), invoices: s.invoices?.length || 0, owed: s.stores.map((x) => x.amountOwed), costs: M.TAX_CENTER.businessExpenses.length, price: M.TAX_CENTER.recurring[0].rateChanges, fair: M.TAX_CENTER.trips[0].startDate });
  });
  const before = await books();
  const count = await page.evaluate(() => window.__count);
  const box = page.locator('.ag-desk :is(textarea, input[type="text"])').filter({ visible: true }).last();
  await box.fill('That last sale never happened. Note the shop paid, and get the talk invoiced');
  await box.press('Enter');
  const card = page.locator('.ag-desk .ag-entries').last();
  const shot = async (name) => {
    if (!process.env.SHOT) return;
    await card.scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${process.env.SHOT}/changed-${process.env.SIZE || 'phone'}${process.env.THEME ? '-dark' : ''}-${name}.png` });
  };
  await card.waitFor();
  await shot('open');
  check((await books()) === before, 'nothing is changed before the yes');
  check((await card.locator('[data-action="intel.apply"]').textContent()) === `Yes to all ${count}`, 'one press answers all of it');
  await card.locator('[data-action="intel.apply"]').click();
  await card.locator('.ag-tag', { hasText: 'Done' }).waitFor();
  const after = JSON.parse(await books());
  check(after.cancelled && after.invoices === JSON.parse(before).invoices + 1 && after.price[0]?.amount === 30 && after.fair === '2099-08-15', 'every part is done');
  await shot('done');
  await card.locator('[data-agent="undo-entries"]').click();
  await page.locator('#m-confirm-ok').waitFor();
  await shot('undo');
  await page.locator('#m-confirm-ok').click();
  await card.locator('.ag-tag', { hasText: 'Taken back' }).waitFor();
  check((await books()) === before, 'Undo puts all of it back');
});
