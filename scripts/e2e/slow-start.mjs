// Opening Shipping, the Tax Centre, Receipts and Settings before their files have arrived, as on a weak signal: each has to
// draw itself the moment its file is here, and a tap made while waiting has to count.
import { startRig } from './rig.mjs';

let release;
const held = new Promise(resolve => { release = resolve; });
const rig = await startRig('Slow start', {
  port: 5296,
  beforeLoad: async (context, page) => {
    await page.route(/\/src\/features\/(shipping|taxcentre)\.js/, async (route) => { await held; await route.continue(); });
  },
});
const { page } = rig;
const arrived = () => page.evaluate(() => [!!window.__shotsMain.shippingScreen.module(), !!window.__shotsMain.taxCentre.module()]);

await rig.run(async () => {
  rig.step('Open every screen while its file is still on the way');
  rig.check((await arrived()).every(x => !x), 'neither file is here yet');
  await page.evaluate(() => {
    window.__shotsMain.TAX_CENTER.settings.shippoKey = 'shippo_test_made_up';
    window.switchTab('sheets'); window.switchSettingsSubTab('shipping');
    window.switchTab('receipts');
    window.switchTab('shipping');
    window.switchTab('taxcenter');
    window.openPendingExpense();
    document.querySelector('[data-action="ship.openArchive"]').click();
  });
  rig.check(await page.evaluate(() => document.getElementById('tab-taxcenter').classList.contains('active')), 'the Tax Centre tab opens straight away');
  rig.check(await page.evaluate(() => document.querySelector('[data-action="ship.openArchive"]').getAttribute('aria-busy') === 'true'), 'a named button shows it is waiting');

  rig.step('The files arrive');
  release();
  await page.waitForFunction(() => window.__shotsMain.shippingScreen.module() && window.__shotsMain.taxCentre.module(), null, { timeout: 15000 });
  await page.waitForTimeout(500);
  rig.check(await page.evaluate(() => document.querySelectorAll('#tc-year option').length > 2), 'the Tax Centre fills in its years');
  rig.check(await page.evaluate(() => document.getElementById('m-tc-pending').style.display === 'flex'), 'the button pressed while waiting opened its pop-up');
  rig.check(await page.evaluate(() => !document.querySelector('[data-action="ship.openArchive"]').hasAttribute('aria-busy')), 'the named button pressed while waiting finished too');
  rig.check(await page.evaluate(() => document.getElementById('tc-shippo-key').value === 'shippo_test_made_up'), 'Settings shows the saved key');
  rig.check(await page.evaluate(() => document.getElementById('tab-shipping').textContent.includes('Harbour Lights')), 'Shipping lists the books');
});
