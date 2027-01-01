// The owner tells the assistant what happened and one card records it: a fair, its sale and cost, a new shop and the
// copies sent to it. Asked, corrected, recorded with one press and undone. The AI's answers are made up here.
import { startRig } from './rig.mjs';
const rig = await startRig('Told entries', { port: 5323 });
const { page, check } = rig;
if (process.env.SIZE === 'desktop') await page.setViewportSize({ width: 1280, height: 860 });
if (process.env.THEME === 'dark') await page.emulateMedia({ colorScheme: 'dark' });
await rig.run(async () => {
  page.setDefaultTimeout(8000);
  await page.evaluate(async () => {
    const { PRACTICE_TOTAL, practiceKey } = await import('/src/agent/practice-result.js');
    const model = 'made-up/model';
    Object.assign(window.__shotsMain.TAX_CENTER.settings, { aiProvider: 'vertex', vertexModel: model, vertexLocation: 'global' });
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
    const day = new Date().toLocaleDateString('en-CA');
    const told = (cost) => [
      { type: 'new_fair', name: 'Pier Market', place: 'Toronto', date: day, amount: 200 },
      { type: 'sale', bookId: 'harbour', copies: 4, priceEach: 25, channel: 'Book Fair', paidBy: 'Cash', fair: 'Pier Market' },
      { type: 'cost', what: 'Market table', amount: cost, category: 'Events & Exhibitions', fair: 'Pier Market' },
      { type: 'new_shop', bookId: 'meadow', shop: 'Quay Books', place: 'Halifax', commission: 35 },
      { type: 'sent_to_shop', bookId: 'meadow', copies: 6, shop: 'Quay Books' },
      { type: 'gift', bookId: 'harbour', copies: 1, to: 'Rosa' },
    ];
    const call = (args) => ({ ok: true, parts: [{ functionCall: { name: 'recordEntries', args } }] });
    const say = (text) => ({ ok: true, text, parts: [{ text }] });
    const answers = [
      call({ entries: told(30) }), say('It is all ready for your yes: 4 copies sold for $100, the $30 table, and 6 copies to Quay Books.'),
      call({ replaces: true, entries: told(35) }), say('The table is $35 now. It is ready for your yes.'),
    ];
    window.__sent = [];
    window.__shotsDoor.callServer = async (_fn, { op, payload }) => {
      if (op !== 'vertexchat') return { ok: false, error: 'Not here' };
      window.__sent.push(payload);
      return answers.shift() || say('Done looking.');
    };
    window.switchTab('intel');
  });
  await page.locator('[data-agent="enable"]').click();
  await page.waitForSelector('.ag-desk:not([hidden])');
  await page.waitForFunction(() => window.shopAgent?.ready());
  const books = () => page.evaluate(() => {
    const M = window.__shotsMain;
    return { harbour: M.states.harbour.stock, meadow: M.states.meadow.stock, shops: M.states.meadow.stores.length, costs: M.TAX_CENTER.businessExpenses.length, fairs: (M.TAX_CENTER.trips || []).length };
  });
  const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
  const before = await books();
  const ask = async (words) => {
    const box = page.locator('.ag-desk :is(textarea, input[type="text"])').filter({ visible: true }).last();
    await box.fill(words);
    await box.press('Enter');
  };
  const card = page.locator('.ag-desk .ag-entries').last();
  const shot = async (name) => {
    if (!process.env.SHOT) return;
    await card.scrollIntoViewIfNeeded();
    await page.waitForTimeout(400);
    await page.screenshot({ path: `${process.env.SHOT}/told-${process.env.SIZE || 'phone'}-${name}.png` });
  };

  await ask('Can you put down the Pier Market for me: four Harbour Lights at $25, table $30, and Quay Books took 6 Meadow Hymns');
  await card.waitFor();
  await shot('open');
  check(same(await books(), before), 'nothing is recorded before the yes');
  check(await page.evaluate(() => !JSON.stringify(window.__sent[1].contents).includes('"was"')), 'the AI is told the lines, not the card');

  await ask('make the table $35 please');
  await page.waitForFunction(() => document.querySelectorAll('.ag-desk .ag-entries').length === 2);
  check((await page.locator('.ag-desk [data-action="intel.apply"]').count()) === 1, 'the corrected card takes the place of the first');
  await card.locator('.intel-tick').last().click();
  check((await card.locator('[data-action="intel.apply"]').textContent()) === 'Record all 5', 'a row can be left out');
  await card.locator('.intel-tick').last().click();

  await card.locator('[data-action="intel.apply"]').click();
  await card.locator('.ag-tag', { hasText: 'Recorded' }).waitFor();
  check(same(await books(), { harbour: before.harbour - 5, meadow: before.meadow - 6, shops: before.shops + 1, costs: before.costs + 1, fairs: before.fairs + 1 }), 'one press records all six');
  await shot('done');

  await card.locator('[data-agent="undo-entries"]').click();
  await page.locator('#m-confirm-ok').waitFor();
  await shot('undo');
  await page.locator('#m-confirm-ok').click();
  await card.locator('.ag-tag', { hasText: 'Taken back' }).waitFor();
  check(same(await books(), before), 'Undo puts every count back');

  // A list handed over as a file: people's details stay here, and what is already recorded starts unticked.
  const old = await page.evaluate(() => {
    const h = window.__shotsMain.states.harbour.hist.find((r) => !r.consignmentLink && r.qty > 0 && r.price > 0);
    const day = new Date().toLocaleDateString('en-CA');
    const call = { ok: true, parts: [{ functionCall: { name: 'recordEntries', args: { entries: [
      { type: 'sale', bookId: 'harbour', copies: h.qty, priceEach: h.price, date: h.date }, { type: 'sale', bookId: 'harbour', copies: 2, priceEach: 25, date: day }, { type: 'sale', bookId: 'meadow', copies: 1, priceEach: 20, date: day },
    ] } } }] };
    window.__sent = [];
    window.__shotsDoor.callServer = async (_fn, { op, payload }) => {
      if (op !== 'vertexchat') return { ok: false, error: 'Not here' };
      window.__sent.push(payload);
      return window.__sent.length === 1 ? call : { ok: true, text: 'Two sales are ready for your yes. One was already in your records, so I left it unticked.', parts: [{ text: 'Two sales are ready for your yes. One was already in your records, so I left it unticked.' }] };
    };
    return { qty: h.qty, price: h.price, date: h.date, day };
  });
  const look = async (name) => { if (process.env.SHOT) { await page.waitForTimeout(400); await page.screenshot({ path: `${process.env.SHOT}/given-${process.env.SIZE || 'phone'}-${name}.png` }); } };
  await page.locator('.ag-jobs').click();
  await look('menu');
  const [picker] = await Promise.all([page.waitForEvent('filechooser'), page.locator('[data-agent="given-pick"]').click()]);
  await picker.setFiles({ name: 'Market sales.csv', mimeType: 'text/csv', buffer: Buffer.from(`Date,Book,Copies,Price each,Email\n${old.date},Harbour Light,${old.qty},${old.price},ada@example.com\n${old.day},Harbour Light,2,25,ben@example.com\n${old.day},Meadow Hymns,1,20,\n`) });
  await page.locator('.ag-given', { hasText: 'Market sales.csv' }).waitFor();
  check((await page.locator('.ag-given small').textContent()).includes('Left out: Email'), 'says what it left out of the file');
  await page.locator('[data-agent="given-see"]').click();
  await look('see');
  await ask('Record these sales');
  await page.waitForFunction(() => document.querySelectorAll('.ag-desk .ag-entries').length === 3);
  const sent = await page.evaluate(() => JSON.stringify(window.__sent[0].contents));
  check(sent.includes('Meadow Hymns') && !/\w@\w/.test(sent), 'the AI gets the rows, never the emails');
  check((await page.locator('.ag-given').count()) === 0, 'the file leaves the box once it is sent');
  check((await card.locator('[data-action="intel.apply"]').textContent()) === 'Record all 2' && (await card.textContent()).includes('already recorded'), 'a sale already recorded starts unticked and says so');
  await card.scrollIntoViewIfNeeded();
  await look('card');
  const was = await books();
  await card.locator('[data-action="intel.apply"]').click();
  await card.locator('.ag-tag', { hasText: 'Recorded' }).waitFor();
  check(same(await books(), { ...was, harbour: was.harbour - 2, meadow: was.meadow - 1 }), 'only the new sales are recorded');
  await page.locator('#ag-ask').evaluate((box) => {
    const data = new DataTransfer();
    data.setData('text/plain', `Hi Julia,\n\n${'Forty more copies of Meadow Hymns were delivered this morning. '.repeat(12)}\n\nBest,\nSam`);
    box.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  });
  await page.locator('.ag-given').waitFor();
  check((await page.locator('#ag-ask').inputValue()) === '', 'a long message stands above the box, not in it');
  await look('paste');
  await page.locator('[data-agent="given-drop"]').click();
  check((await page.locator('.ag-given').count()) === 0, 'and can be taken away');
});
