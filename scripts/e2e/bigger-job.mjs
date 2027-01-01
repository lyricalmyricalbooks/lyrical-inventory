// A bigger job from the jobs button: the card, new numbers, a change in this app, a part answered on its card, and a
// packing list that opens filled in. The website's answers are made up here (docs/website-link.md › op job).
import { startRig } from './rig.mjs';
const rig = await startRig('Bigger jobs', { port: 5322 });
const { page, check } = rig;
await rig.run(async () => {
  page.setDefaultTimeout(8000);
  await page.evaluate(() => {
    const real = window.fetch.bind(window);
    window.__shotsDoor.getIdToken = async () => 'made-up';
    window.__asked = [];
    const plan = (job, over) => ({ job: job.job, key: job.job, title: 'A plan', basis: 'From your records.', input: job, edit: '', rows: [], texts: [], links: [], notes: [], ...over });
    const answers = {
      restock: (job) => ({
        plan: plan(job, { edit: 'Copies to print', rows: [{ id: 'harbour', title: 'Harbour Lights', sub: '3 left', copies: job.copies?.[0]?.copies ?? 40 }], texts: [{ title: 'Note to the printer', text: 'Could you quote me?' }] }),
        changes: [{ id: 'c1', summary: 'Tell shoppers more are on the way' }], there: [{ summary: 'Get the reprint going', area: 'stock', bookId: '', reason: 'Harbour Lights.', draft: 'Could you quote me?' }],
      }),
      match: (job) => ({
        plan: plan(job, { choice: { value: job.side || 'inventory', options: [['inventory', 'This app is right'], ['website', 'The website is right']] } }),
        changes: job.side ? [] : [{ id: 'm1', summary: 'New author for Harbour Lights', status: 'proposed', changes: [{ product: 'Harbour Lights', label: 'Author', field: 'author', from: 'M. Okafor', to: 'Mina Okafor' }] }, { id: 'm2', summary: 'New name for Harbour Lights', status: 'proposed', changes: [{ product: 'Harbour Lights', label: 'Name', field: 'title', from: 'Harbour Lights (Collected Photographs)', to: 'Harbour Lights' }] }],
        there: job.side ? [{ summary: 'Harbour Lights', area: 'catalog', bookId: 'harbour', reason: 'They differ.', edits: [{ target: 'book', id: 'harbour', field: 'listPrice', value: '26' }] }] : [],
      }),
      shops: (job) => ({ plan: plan(job), changes: [], there: [{ summary: 'Packing list', area: 'fair', bookId: '', reason: 'Pack these.', pack: [{ id: 'harbour', copies: 15 }] }] }),
    };
    window.fetch = async (url, options) => {
      let body = {};
      try { body = JSON.parse(options?.body || '{}'); } catch { /* not ours */ }
      if (body.op !== 'website') return real(url, options);
      if (body.job) window.__asked.push(body.job);
      return new Response(JSON.stringify(body.job ? answers[body.job.job](body.job) : { on: true }), { status: 200, headers: { 'Content-Type': 'application/json' } });
    };
    const rows = new Map();
    window.__shotsDoor.desk = {
      async pull() { return [...rows.values()]; },
      async push(_uid, record) {
        const next = { id: record.id, revision: (rows.get(record.id)?.revision || 0) + 1, payload: record.payload };
        rows.set(record.id, next);
        return next;
      },
    };
    window.switchBook('harbour');
    window.switchTab('intel');
  });
  await page.locator('[data-agent="enable"]').click();
  await page.waitForSelector('.ag-desk:not([hidden])');
  const pick = async (title) => {
    await page.locator('.ag-jobs').click();
    await page.locator('[data-agent="job-pick"]', { hasText: title }).click();
  };
  const card = (key) => page.locator(`[data-plan="${key}"]`).last();

  await pick('Restock list');
  await card('restock').waitFor();
  check(!(await card('restock').locator('[data-agent="plan-numbers"]').isVisible()), 'nothing to press until a number changes');
  await card('restock').locator('[data-plan-row="harbour"]').fill('80');
  await card('restock').locator('[data-agent="plan-numbers"]').click();
  await page.waitForFunction(() => window.__asked.length === 2);
  check((await page.evaluate(() => window.__asked[1].copies[0].copies)) === 80, 'the plan is made again with the number typed');
  await page.waitForFunction(() => document.querySelector('[data-plan-row="harbour"]')?.value === '80');
  check((await card('restock').locator('.ag-plan-part').count()) === 2, 'the first plan left nothing behind');
  await card('restock').locator('[data-agent="reject"]').click();
  await card('restock').locator('.ag-tag', { hasText: /no/i }).waitFor();
  check((await card('restock').locator('[data-plan-row]').count()) === 0, 'the numbers are fixed once a part is answered');

  await pick('Match both apps');
  await card('match').locator('.ag-plan-choice button').nth(1).click();
  const price = () => page.evaluate(() => window.__shotsMain.BOOKS.harbour.listPrice);
  await page.locator('.intel-proposal [data-action="intel.apply"]').last().waitFor();
  check((await price()) === 24, 'nothing changes before the yes');
  if (process.env.SHOT) {
    await page.locator('.intel-proposal').last().scrollIntoViewIfNeeded();
    await page.screenshot({ path: `${process.env.SHOT}/bigger-job-change.png` });
  }
  await page.locator('.intel-proposal [data-action="intel.apply"]').last().click();
  await page.locator('#m-confirm-ok').click();
  await page.waitForFunction(() => window.__shotsMain.BOOKS.harbour.listPrice === 26);
  check(true, 'the yes changes the price here');

  await pick('Shops to write to');
  await card('shops').locator('[data-agent="work"]').click();
  const packed = page.locator('.fs-qty[data-id="harbour"]').filter({ visible: true }).first();
  await packed.waitFor();
  check((await packed.inputValue()) === '15', 'the packing list opens filled in');
});
