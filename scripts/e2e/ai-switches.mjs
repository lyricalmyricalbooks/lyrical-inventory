// The two AI switches in the assistant's Settings: each shows what its server says, a press reaches the right server,
// and while the inventory one is off the chat sends nothing. Both servers are made up; no AI is asked.
import { startRig } from './rig.mjs';
const rig = await startRig('AI switches', { port: 5327 });
const { page, check } = rig;
await rig.run(async () => {
  page.setDefaultTimeout(8000);
  await page.evaluate(() => {
    window.__shotsDoor.desk = { async pull() { return []; }, async push(_uid, record) { return { ...record, revision: record.revision + 1 }; } };
    const site = (window.__site = { on: true, off: false, inventoryOff: false });
    const before = window.fetch;
    window.fetch = async (url, init) => {
      if (!String(url).endsWith('/stockroomClaude')) return before(url, init);
      const { switch: press, note } = JSON.parse(init.body);
      if (press?.site !== undefined) Object.assign(site, { on: press.site, off: !press.site });
      if (press?.inventory !== undefined) site.inventoryOff = !press.inventory;
      if (note && site.off) return Response.json({ off: true, error: 'Off' }, { status: 409 });
      return Response.json(note ? { note: { at: new Date().toISOString(), items: [] }, rules: [], goals: [] } : site);
    };
    window.__shotsDoor.getIdToken = async () => 'made-up';
    window.__ai = { off: false, asked: 0 };
    window.__shotsDoor.callServer = async (_fn, { op, payload }) => {
      if (op === 'vertexchat' || op === 'vertexread') window.__ai.asked += 1;
      if (op !== 'aimeter') return { ok: false, error: 'Not here' };
      if (payload.off !== undefined) window.__ai.off = payload.off;
      return { ok: true, meter: { off: window.__ai.off, capDollars: 5, spentMicros: 1230000, requests: 9, resting: false } };
    };
    window.switchTab('intel');
  });
  await page.locator('[data-agent="enable"]').click();
  await page.waitForSelector('.ag-desk:not([hidden])');
  const settings = async () => {
    await page.evaluate(() => { const b = document.createElement('button'); Object.assign(b.dataset, { agent: 'page', key: 'settings' }); document.querySelector('.ag-root').append(b); b.click(); b.remove(); });
    await page.locator('.ag-switch').first().waitFor();
  };
  const site = () => page.evaluate(() => window.__site);
  const press = (key) => page.locator(`.ag-switch[data-key="${key}"]`);
  const isOn = async (key) => (await press(key).getAttribute('aria-checked')) === 'true';
  const flips = (key, on) => page.waitForFunction(([k, v]) => document.querySelector(`.ag-switch[data-key="${k}"]`)?.getAttribute('aria-checked') === v, [key, String(on)]);
  const shot = async (name) => {
    if (!process.env.SHOT) return;
    for (const [size, width, height] of [['phone', 390, 844], ['desktop', 1440, 900], ['1024', 1024, 800], ['2200', 2200, 1000]]) {
      await page.setViewportSize({ width, height });
      await page.waitForTimeout(300);
      await page.screenshot({ path: `${process.env.SHOT}/${name}-${size}.png` });
    }
    await page.setViewportSize({ width: 390, height: 844 });
  };
  await settings();
  check(await isOn('inventory') && await isOn('website'), 'both start on, as they were');
  await shot('on');

  await press('website').click();
  await flips('website', false);
  const alone = await site();
  check(alone.off && !alone.inventoryOff && await isOn('inventory'), 'the website switch turns off the website alone');

  await press('inventory').click();
  await flips('inventory', false);
  check((await site()).inventoryOff && await page.evaluate(() => window.__ai.off), 'the inventory switch reaches both servers');
  check(!(await page.locator('[data-agent="practise"]').count()), 'no practice can be started while off');
  await shot('off');
  await page.evaluate(() => window.toggleTheme());
  await shot('off-dark');
  await page.evaluate(() => window.toggleTheme());

  await page.evaluate(() => window.switchTab('intel'));
  await page.evaluate(() => { const b = document.createElement('button'); Object.assign(b.dataset, { agent: 'page', key: 'assistant' }); document.querySelector('.ag-root').append(b); b.click(); b.remove(); });
  await page.waitForTimeout(400);
  await shot('chat-off');
  const box = page.locator('#ag-ask');
  if (await box.isEnabled()) { await box.fill('What sold best?'); await box.press('Enter'); await page.waitForTimeout(400); }
  check(await page.evaluate(() => window.__ai.asked) === 0, 'a question sends nothing while off');

  await settings();
  await press('inventory').click();
  await flips('inventory', true);
  check(!(await site()).inventoryOff && !(await page.evaluate(() => window.__ai.off)), 'and it comes back on in both places');
});
