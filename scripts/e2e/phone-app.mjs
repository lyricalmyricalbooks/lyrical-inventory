#!/usr/bin/env node
// The phone app (src/app/phone/) in a real browser: every screen and sheet fits two phone widths with nothing running off the
// side, a sale is rung up and taken back with taps, the phone's own Back button steps back, an older page opens in the frame,
// and the old layout is one tap away.
import { startRig } from './rig.mjs';

const rig = await startRig('Phone app', { port: 5283, openFirst: false });
const { page, book } = await rig.openDevice({ query: '?ls=lm:phone-view=new' });
const { step, check } = rig;
const SHOP = 'driftwood books';
const SCREENS = ['today', 'books', 'shops', 'money', 'sell', 'book harbour', `shop ${SHOP}`, `visit ${SHOP}`, `send ${SHOP}`, 'count harbour', 'history', 'add', 'pick expenses', 'more', 'reorder', 'fairs', 'invoices', 'artists', 'snap', 'orders', 'closeday',
  'invoice inv-meadow-002', 'artist harbour', 'payout harbour', 'receipts', 'todo', 'tax', 'checks', 'ledger', 'coming', 'repeating', 'trips', 'categories', 'yearend', 'shipping', 'labels', 'postage', 'bank', 'banklines', 'booknet', 'people', 'call', 'callmail'];
const SHEETS = [['register'], ['count'], ['book', 'harbour'], ['send-to', 'harbour'], ['shop', SHOP], ['visit'], ['new-shop'], ['got-paid', SHOP], ['ask', SHOP], ['email-book'], ['checklist', 'harbour'],
  ['invoice', 'inv-meadow-002'], ['inv-hold', 'inv-meadow-002'], ['inv-paid', 'inv-meadow-002'], ['artist', 'harbour'], ['statement', 'harbour'], ['artist-link', 'harbour'], ['ask-more'], ['tax'], ['checks'], ['repeating-all'], ['bank-all'], ['bank-cat', 'none'], ['people'], ['call']];
const pause = (ms = 450) => page.waitForTimeout(ms);
const top = () => page.locator('#ph-app .scr:not([inert])');

/** What runs off the side of the open screen or sheet, or reads as nothing. */
const look = (where) => page.evaluate((sel) => {
  const box = [...document.querySelectorAll(sel)].at(-1);
  if (!box) return { words: '', off: ['nothing is open'] };
  const W = document.documentElement.clientWidth;
  const scrolls = (el) => { for (let p = el.parentElement; p && p !== box.parentElement; p = p.parentElement) if (/auto|scroll|hidden|clip/.test(getComputedStyle(p).overflowX) && p.scrollWidth > p.clientWidth && p !== box) return true; return false; };
  const off = [...box.querySelectorAll('*')].filter((el) => {
    const r = el.getBoundingClientRect();
    return r.width && r.height && !el.closest('.vh, .deck, svg') && (r.right > W + 1 || r.left < -1) && !scrolls(el);
  }).map((el) => `${el.tagName.toLowerCase()}.${String(el.className).slice(0, 30)} "${el.textContent.trim().slice(0, 30)}"`);
  const cut = [...box.querySelectorAll('button, h1, h2, .big')].filter((el) => el.getClientRects().length && el.scrollWidth > el.clientWidth + 2 && getComputedStyle(el).textOverflow !== 'ellipsis' && !el.closest('.vh, .deck')).map((el) => `cut: ${el.tagName.toLowerCase()}.${String(el.className).slice(0, 30)} "${el.textContent.trim().slice(0, 30)}"`);
  const wide = document.documentElement.scrollWidth > W + 1 ? [`the page is ${document.documentElement.scrollWidth} wide`] : [];
  return { words: box.textContent.replace(/\s+/g, ' ').trim(), off: [...wide, ...off, ...cut].slice(0, 5) };
}, where);

await rig.run(async () => {
  step('The phone app opens by itself');
  await top().getByText('Sold today').first().waitFor({ timeout: 15000 });
  check(await page.evaluate(() => document.getElementById('main-app').hasAttribute('inert')), 'the old page is out of reach behind it');

  for (const width of [390, 360]) {
    step(`Every screen and sheet at ${width}`);
    await page.setViewportSize({ width, height: 800 });
    const bad = [];
    for (const name of SCREENS) {
      const [screen, ...rest] = name.split(' ');
      await page.evaluate(([s, arg]) => window.openPhoneScreen(s, arg), [screen, rest.join(' ')]);
      await pause();
      const seen = await look('#ph-app .scr:not([inert])');
      if (seen.off.length || seen.words.length < 15 || /stopped working/.test(seen.words)) bad.push(`${name}: ${seen.off.join('; ') || seen.words.slice(0, 80) || 'empty'}`);
    }
    for (const [name, ...args] of SHEETS) {
      await page.evaluate((a) => window.openPhoneSheet(...a), [name, ...args]);
      await pause();
      const seen = await look('#ph-app .sheet');
      if (seen.off.length || /Something went wrong/.test(seen.words)) bad.push(`sheet ${name}: ${seen.off.join('; ') || seen.words.slice(0, 80)}`);
      await page.evaluate(() => window.closePhoneSheet());
      await pause(350);
    }
    check(!bad.length, `${SCREENS.length} screens and ${SHEETS.length} sheets fit`, `\n      ${bad.join('\n      ')}`);
  }
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => window.openPhoneTab('today'));
  await pause();

  step('Ring up two copies, then take the sale back');
  const before = await book('harbour');
  await page.locator('#ph-app .dock .go').tap(); await pause();
  const add = top().getByRole('button', { name: /^Add Harbour Lights/ });
  await add.tap(); await add.tap();
  await top().getByRole('button', { name: /^Charge/ }).tap(); await pause();
  await top().getByRole('button', { name: /Card reader/ }).tap();
  await top().getByText('Paid by card reader').first().waitFor({ timeout: 8000 });
  const sold = await book('harbour');
  check(sold.stock === before.stock - 2, `stock went down by two (${before.stock} → ${sold.stock})`);
  await top().getByRole('button', { name: /Take it back/ }).tap();
  await page.waitForFunction((n) => window.__shotsMain.states.harbour.stock === n, before.stock, { timeout: 8000 }).catch(() => {});
  const back = await book('harbour');
  check(back.stock === before.stock, `taking it back put them on the shelf again (${back.stock})`);

  step('The phone’s Back button');
  await page.evaluate(() => window.openPhoneTab('shops')); await pause();
  await page.evaluate((s) => window.openPhoneScreen('shop', s), SHOP); await pause();
  await page.evaluate((s) => window.openPhoneSheet('shop', s), SHOP); await pause();
  await page.goBack(); await pause();
  check(!await page.locator('#ph-app .stage.open').count(), 'closes the sheet first');
  check(/Driftwood/.test(await top().innerText()), 'and stays on the shop');
  await page.goBack(); await pause();
  const words = await top().innerText();
  check(/Add a shop/.test(words) && await page.evaluate(() => location.hash) === '#m/shops', 'then goes back to Shops', words.slice(0, 120));

  step('An older page in the frame, and the old layout');
  await page.evaluate(() => window.openPhoneScreen('page', 'taxcenter')); await pause(800);
  check(await page.locator('#tab-taxcenter').isVisible(), 'the Tax Centre shows');
  check(!await page.locator('.bottom-nav, #bottom-nav').first().isVisible().catch(() => false), 'without the old bar along the bottom');
  await page.goBack(); await pause(700);
  await page.evaluate(() => window.openPhoneTool('old-layout')); await pause(700);
  check(!await page.locator('#ph-app').count() && await page.locator('#main-app').isVisible(), 'the old layout comes back whole');
});
