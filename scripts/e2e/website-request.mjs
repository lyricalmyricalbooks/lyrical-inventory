// Requests the owner sent from the website land in Approvals, change nothing until approved here, and tell the
// website what became of them (docs/website-link.md › Requests between the Assistants).
import { startRig } from './rig.mjs';
const rig = await startRig('Website requests', { port: 5321 });
const { page, check } = rig;
await rig.run(async () => {
  page.setDefaultTimeout(8000);
  await page.evaluate(() => {
    const rows = (window.__rows = new Map());
    const card = (id, step, extra = {}) => rows.set(id, { id, revision: 1, payload: JSON.stringify({ id, kind: 'work', name: 'From the website', status: 'open', from: 'website', updated: Date.now(), step: { draft: '', ...step }, summary: step.reason, ...extra }) });
    card('website-price', { area: 'catalog', bookId: 'harbour', reason: 'Change the price of Harbour Lights.' }, { edits: [{ target: 'book', id: 'harbour', bookId: 'harbour', field: 'listPrice', value: '26', was: '24' }] });
    card('website-stock', { area: 'stock', bookId: 'harbour', reason: '20 more copies arrived from the printer.' });
    card('website-todo', { area: 'other', bookId: '', reason: 'Count the shelf before the fair.' });
    window.__shotsDoor.desk = {
      async pull() { return [...rows.values()]; },
      async push(uid, record, proposal) {
        if (proposal && rows.get(proposal.id)?.payload !== proposal.payload) throw Error('Stale proposal');
        const current = rows.get(record.id);
        if ((current?.revision || 0) !== record.revision) return current;
        const next = { id: record.id, revision: record.revision + 1, payload: record.payload };
        rows.set(record.id, next);
        return next;
      },
    };
    window.switchBook('harbour');
    window.switchTab('intel');
  });
  await page.locator('[data-agent="enable"]').click();
  await page.waitForSelector('.ag-desk:not([hidden])');
  await page.locator('.ag-desk').locator('[data-key="approvals"], .ag-yes-bar').filter({ visible: true }).first().click();
  const at = (id) => page.locator(`[data-ag-item="work-${id}"]`);
  await at('website-price').waitFor();
  if (process.env.SHOT) {
    const see = async (name) => { await at('website-price').scrollIntoViewIfNeeded(); await page.screenshot({ path: `${process.env.SHOT}/${name}.png` }); };
    await see('requests-phone');
    await page.setViewportSize({ width: 1280, height: 900 });
    await see('requests-desktop');
    await page.setViewportSize({ width: 390, height: 844 });
  }
  const price = () => page.evaluate(() => window.__shotsMain.BOOKS.harbour.listPrice);
  const cloud = (id) => page.evaluate((key) => JSON.parse(window.__rows.get(key)?.payload || 'null'), id);
  const stock = (await rig.book('harbour')).stock;
  check(/CA\$24\.00 → CA\$26\.00/.test(await at('website-price').innerText()), 'the card shows the old price beside the new one');

  await at('website-price').locator('[data-agent="work"]').click();
  await page.locator('.ag-root [data-action="intel.apply"]').first().waitFor();
  check((await price()) === 24, 'checking it changes nothing yet');
  await page.locator('.ag-root [data-action="intel.apply"]').first().click();
  await page.locator('#m-confirm-ok').click();
  await page.waitForFunction(() => window.__shotsMain.BOOKS.harbour.listPrice === 26);
  await page.waitForFunction(() => [...window.__rows.keys()].some((k) => k.startsWith('execution-') && JSON.parse(window.__rows.get(k).payload).status === 'Saved locally'));
  const answered = await cloud('website-price');
  const receipt = await cloud(`execution-${answered.batchId}`);
  check(answered.status === 'reviewed' && receipt?.status === 'Saved locally', 'the website can read that it was saved');

  await at('website-stock').locator('[data-agent="work"]').click();
  await page.waitForTimeout(600);
  if (process.env.SHOT) await page.screenshot({ path: `${process.env.SHOT}/edit.png` });
  await page.locator('#nb-max').waitFor();
  check((await page.locator('#nb-title').inputValue()) === 'Harbour Lights', 'a stock request opens that book at its print run');
  await page.evaluate(() => window.closeAddBookModal());
  await at('website-todo').locator('[data-agent="done"]').click();
  await at('website-todo').waitFor({ state: 'detached' });
  await at('website-stock').locator('[data-agent="reject"]').click();
  await at('website-stock').waitFor({ state: 'detached' });
  await page.waitForFunction(() => JSON.parse(window.__rows.get('website-stock').payload).status === 'rejected' && JSON.parse(window.__rows.get('website-todo').payload).status === 'reviewed');
  check((await rig.book('harbour')).stock === stock, 'a stock request never moves a copy by itself');
});
