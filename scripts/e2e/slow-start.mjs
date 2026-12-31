// Opening Shipping, the Tax Centre, Receipts and Settings before their files have arrived, as on a weak signal: each has to
// draw itself the moment its file is here, and a tap made while waiting has to count.
import { startRig } from './rig.mjs';

let release;
const held = new Promise(resolve => { release = resolve; });
const rig = await startRig('Slow start', {
  port: 5296,
  beforeLoad: async (context, page) => {
    await page.route(/\/src\/features\/(shipping|taxcentre|receipts)\.js/, async (route) => { await held; await route.continue(); });
    // One receipt was waiting to be looked at when the app was last closed, with the message about it.
    // (Put in after the demo clears the storage to start fresh.)
    await context.addInitScript(() => {
      const clear = Storage.prototype.clear;
      Storage.prototype.clear = function () {
        clear.call(this);
        localStorage.setItem('lm-email-receipt-drafts', JSON.stringify([{ vendor: 'Paper Mill', description: 'Paper', date: '2026-12-01', amount: 42, currency: 'CAD', category: 'Printing', include: true, _fromSweep: true, msgId: 'made-up-1' }]));
        localStorage.setItem('lm-notification-log', JSON.stringify([{ uid: 'made-up', kind: 'receipt-sweep', title: '1 new receipt', at: Date.now() - 60000, read: false }]));
      };
    });
  },
});
const { page } = rig;
const arrived = () => page.evaluate(() => [!!window.__shotsMain.shippingScreen.module(), !!window.__shotsMain.taxCentre.module(), !!window.__shotsMain.receipts.module()]);

await rig.run(async () => {
  rig.step('Open every screen while its file is still on the way');
  rig.check((await arrived()).every(x => !x), 'none of the files is here yet');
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

  const messages = () => page.evaluate(() => JSON.parse(localStorage.getItem('lm-notification-log') || '[]').filter(m => m.uid === 'made-up').length);
  rig.check(await messages() === 1, 'the message about a waiting receipt is not cleared before receipts can be counted');
  await page.evaluate(() => {
    window.closeM('tc-pending');
    window.switchBook('harbour'); window.switchTab('expenses');
    const drop = new DataTransfer();
    drop.items.add(new File(['made up'], 'paper.pdf', { type: 'application/pdf' }));
    const event = new DragEvent('drop', { dataTransfer: drop, bubbles: true, cancelable: true });
    document.getElementById('exp-dropzone').dispatchEvent(event);
    window.__dropKept = event.defaultPrevented;
  });
  rig.check(await page.evaluate(() => window.__dropKept), 'a receipt dropped on the form while waiting does not open in the browser');
  rig.check(await page.evaluate(() => document.getElementById('exp-body').children.length > 0), "a book's expenses are listed without waiting");

  rig.step('The files arrive');
  release();
  await page.waitForFunction(() => window.__shotsMain.shippingScreen.module() && window.__shotsMain.taxCentre.module() && window.__shotsMain.receipts.module(), null, { timeout: 15000 });
  await page.waitForTimeout(500);
  rig.check(await page.evaluate(() => document.querySelectorAll('#tc-year option').length > 2), 'the Tax Centre fills in its years');
  rig.check(await page.evaluate(() => document.getElementById('m-tc-pending').style.display === 'flex'), 'the button pressed while waiting opened its pop-up');
  rig.check(await page.evaluate(() => !document.querySelector('[data-action="ship.openArchive"]').hasAttribute('aria-busy')), 'the named button pressed while waiting finished too');
  rig.check(await page.evaluate(() => document.getElementById('tc-shippo-key').value === 'shippo_test_made_up'), 'Settings shows the saved key');
  rig.check(await page.evaluate(() => document.getElementById('exp-file').files[0]?.name === 'paper.pdf'), 'the dropped receipt is on the form');
  rig.check(await page.evaluate(() => document.getElementById('review-inbox-header-badge').textContent.trim() !== '0' && !document.getElementById('review-inbox-header-badge').hidden), 'the waiting receipt is counted');
  rig.check(await messages() === 1, 'and its message is still there');
  rig.check(await page.evaluate(() => document.getElementById('tab-shipping').textContent.includes('Harbour Lights')), 'Shipping lists the books');
});
