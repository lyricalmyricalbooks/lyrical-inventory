import { startRig } from './rig.mjs';

const rig = await startRig('Publisher controls');
const { page } = rig;

await rig.run(async () => {
  rig.step('Check live button wiring across publisher screens');
  for (const width of [1280, 390]) {
    await page.setViewportSize({ width, height: 844 });
    const result = await page.evaluate(async () => {
      const { registeredActions, isExposed, callsOf, pageOpenedBy } = await import('/src/lib/actions.js');
      const missing = new Set();
      const checked = new Set();
      const tabs = [...new Set([...document.querySelectorAll('.snav')].map(el => pageOpenedBy(el)).filter(Boolean))];
      window.switchBook('harbour');
      for (const tab of tabs) {
        const button = [...document.querySelectorAll('.snav')].find(el => pageOpenedBy(el) === tab);
        button.click();
        await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
        if (!document.getElementById('tab-' + tab)?.classList.contains('active')) missing.add(tab + ' did not open');
        // A screen fetched after start-up can show its markup a moment before its buttons are wired, so give it up to 3 seconds.
        let left;
        for (const until = performance.now() + 3000; ;) {
          left = new Set();
          const names = new Set(registeredActions());
          for (const el of document.querySelectorAll('button, input, select, textarea, [data-action]')) {
            if (!el.getClientRects().length || el.disabled) continue;
            for (const key of ['action', 'onChange', 'onInput']) {
              const name = el.dataset[key];
              if (!name?.includes('.') || name.startsWith('[')) continue;
              checked.add(name);
              if (!names.has(name)) left.add(tab + ' / ' + name);
            }
            for (const attr of ['data-action', 'data-on-change', 'data-on-input', 'data-on-enter']) {
              for (const [name] of callsOf(el, attr)) {
                if (name.startsWith('$')) continue;
                checked.add(name);
                if (!isExposed(name) || typeof window[name] !== 'function') left.add(tab + ' / ' + name);
              }
            }
          }
          if (!left.size || performance.now() > until) break;
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        for (const name of left) missing.add(name);
      }
      return { tabs: tabs.length, checked: checked.size, missing: [...missing] };
    });
    rig.check(result.tabs >= 15 && result.checked >= 30, 'visited ' + result.tabs + ' screens and checked ' + result.checked + ' distinct controls');
    rig.check(!result.missing.length, 'visible controls have handlers', result.missing.join(', '));
  }

  rig.step('Verify each subscription check decision and undo');
  await page.evaluate(async () => {
    const tax = window.__shotsMain.TAX_CENTER;
    tax.recurring = [{ id: 'test', desc: 'Internet', amount: 51, currency: 'CAD', frequency: 'monthly', startDate: '2026-09-01',
      rateChanges: ['2026-10-01', '2026-12-01', '2026-12-03', '2026-12-09', '2027-01-01'].map(date => ({
        effectiveFrom: date, amount: date.startsWith('2026-12') ? 49.72 : 56.5, movesCharge: date.endsWith('09'),
      })) }];
    tax.businessExpenses = ['10', '12'].map(m => ({ id: m, desc: 'Internet', date: '2026-' + m + '-01',
      bankDate: '2026-' + m + '-09', bankAmount: 56.5, amount: 56.5, recurringId: 'test', bankLine: m, currency: 'CAD' }));
    await (await import('/src/features/ledger-checks.js')).openLedgerChecks();
  });
  const control = action => page.locator('[data-action="lc.' + action + '"][data-id^="ledger-price:test"]');
  const rates = () => page.evaluate(() => window.__shotsMain.TAX_CENTER.recurring[0].rateChanges.map(r => r.amount));
  for (const action of ['snooze', 'dismiss', 'price']) {
    await control(action).tap();
    await control('price').waitFor({ state: 'detached', timeout: 5000 });
    rig.check((await rates()).slice(1, 4).every(n => n === (action === 'price' ? 56.5 : 49.72)), action + ' has the intended effect');
    await page.locator('[data-action="lc.undo"]').tap();
    await control('price').waitFor({ state: 'visible', timeout: 5000 });
    rig.check((await rates()).join() === '56.5,49.72,49.72,49.72,56.5', 'undo restores original schedule');
  }
});
