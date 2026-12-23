// BookNet walk-through: open the page with the shop's own titles, settle a
// disagreement, fill in a book's details, and download the file twice.
//
//   SHOT=/some/folder node scripts/e2e/booknet.mjs   also saves pictures of each step
import { readFile, writeFile } from 'node:fs/promises';
import { startRig } from './rig.mjs';

const rig = await startRig('BookNet file');
const { page } = rig;
const SHOT = process.env.SHOT;
const shot = async (name, opts = {}) => { if (SHOT) await page.screenshot({ path: `${SHOT}/booknet-${name}.png`, ...opts }); };
const size = (width, height) => page.setViewportSize({ width, height });
const wideShot = async (name) => { await size(1280, 900); await page.waitForTimeout(250); await shot(name); await size(390, 844); await page.waitForTimeout(250); };
const body = page.locator('#booknet-body');

/** Nothing cut off, nothing overlapping its neighbour, and every button big enough to press. */
async function fits(where, root = '#tab-booknet') {
  const found = await page.evaluate(({ root, phone }) => {
    const seen = [...document.querySelectorAll(`${root} *`)].filter((el) => el.getClientRects().length && !el.closest('.bn-cover, svg'));
    const name = (el) => `${el.className || el.tagName} "${(el.innerText || el.value || '').slice(0, 30)}"`;
    const cut = seen.filter((el) => el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).display !== 'inline' && !el.matches('select, input, textarea')).map(name);
    const small = seen.filter((el) => el.matches('button, summary, select, input:not([type="checkbox"])') && el.getBoundingClientRect().height < (phone ? 44 : 36)).map(name);
    const over = [];
    for (const row of document.querySelectorAll(`${root} :is(.bk-row, .bk-item, .bn-stat, .form-group, .bk-person)`)) {
      const kids = [...row.children].filter((k) => k.getClientRects().length).map((k) => [k, k.getBoundingClientRect()]);
      kids.forEach(([a, r], i) => kids.slice(i + 1).forEach(([b, q]) => {
        if (Math.min(r.right, q.right) - Math.max(r.left, q.left) > 1 && Math.min(r.bottom, q.bottom) - Math.max(r.top, q.top) > 1) over.push(`${name(a)} / ${name(b)}`);
      }));
    }
    const map = seen.filter((el) => el.matches('.bn-stat, .bn-stat > *, h3, .bk-list, .bk-row, .bk-row > *, .bk-item, .bk-item > *, .btn, .pill, .bk-steps, .bk-fold, .bk-fold > summary, .form-group, .form-group > *, .modal, .modal-title, .modal-footer, .bk-edit-lead, .section-subcopy, .sec-head'))
      .slice(0, 90).map((el) => { const r = el.getBoundingClientRect(); const c = getComputedStyle(el); return `${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)} ${c.fontSize}/${c.fontWeight} ${c.color} on ${c.backgroundColor} ${name(el).replace(/\n/g, ' ')}`; });
    return { cut, small, over, map };
  }, { root, phone: where.startsWith('phone') });
  console.log(`  [${where}]\n    ${found.map.join('\n    ')}`);
  rig.check(!found.cut.length, `${where}: no words cut off`, found.cut.join('; '));
  rig.check(!found.over.length, `${where}: nothing overlaps`, found.over.join('; '));
  rig.check(!found.small.length, `${where}: buttons are big enough to press`, found.small.join('; '));
}

// The demo shop sells invented books; BookNet's starting details are about the real ones.
const book = (id, title, author, isbn, listPrice, extra = {}) => ({ id, title, author, isbn, listPrice, currency: 'CA$', maxPrint: 100, threshold: 5, productionCost: 0, accent: '#2f6f9f', urlParam: id, ...extra });
const BOOKS = [
  book('altrove', 'Un Fantastico Altrove', 'Silvia Clo Di Gregorio', '978-1-0691011-3-6', 64),
  book('hound', 'The Hound', 'Ian Willms', '978-1-0691011-5-0', 70),
  book('archaeology', 'Archaeology of Presence', 'Ilaria De Benedetto', '978-1-0691011-4-3', 40),
  book('sistema', 'Sistema_non_autorizzato', 'Maria Luna Tucci', '—', 50),
  book('collective', 'Collective Photobook', 'Lyricalmyrical Books', '978-1-0691011-7-4', 65),
  book('injured', 'INJURED? Zine', 'Subverso Magazines x Lyricalmyrical Books', '—', 20),
];

await rig.run(async () => {
  rig.step('Open BookNet from the menu');
  await page.evaluate(async (books) => {
    const store = await import('/src/core/store.js');
    store.setBooks(Object.fromEntries(books.map((b) => [b.id, b])));
    for (const b of books) store.states[b.id] = store.defaultState(b);
    window.__shotsCloud.catalog = { ...window.__shotsCloud.catalog, ...Object.fromEntries(books.map((b) => [b.id, b])) };
    window.switchTab('booknet');
  }, BOOKS);
  await body.getByRole('button', { name: 'Download BookNet file' }).waitFor();
  rig.check((await body.locator('.bk-lead').innerText()).includes('8 books'), 'eight books are ready');
  rig.check((await body.innerText()).includes('no ISBN yet'), 'the zine is left out, and it says why');
  await fits('phone');
  await shot('phone');
  await shot('phone-full', { fullPage: true });
  await wideShot('desktop');
  await size(1280, 900); await fits('desktop'); await shot('desktop-full', { fullPage: true });
  await page.evaluate(() => { document.documentElement.classList.add('theme-dark'); document.body.classList.add('theme-dark'); });
  await page.waitForTimeout(250); await shot('desktop-night', { fullPage: true });
  await page.evaluate(() => { document.documentElement.classList.remove('theme-dark'); document.body.classList.remove('theme-dark'); });
  await size(390, 844);

  rig.step('Nothing runs off the side of the phone');
  const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  rig.check(over <= 0, 'the page fits the screen', `${over}px too wide`);

  rig.step('Fill in one book’s details');
  await body.locator('.bk-row', { hasText: 'The Hound' }).tap();
  const form = page.locator('#m-booknet-edit');
  await form.getByText('How it’s sold').waitFor();
  await page.waitForTimeout(300);
  await fits('phone form', '#m-booknet-edit .modal');
  await shot('phone-details');
  await form.locator('summary', { hasText: 'Size and printing' }).tap();
  await form.getByLabel('Thickness in mm').fill('18');
  await form.locator('summary', { hasText: 'Title and people' }).tap();
  await size(1280, 900); await page.waitForTimeout(250); await fits('desktop form', '#m-booknet-edit .modal'); await size(390, 844);
  await wideShot('desktop-details');
  await form.getByRole('button', { name: 'Save details' }).tap();
  await form.waitFor({ state: 'hidden' });
  const hound = await page.evaluate(() => window.__shotsCloud.settings.booknetFeed.records.find((r) => r.id === 'the-hound'));
  rig.check(hound.thickness_mm === '18', 'the thickness is saved');

  rig.step('Settle the price they disagree on');
  const price = body.locator('.bk-item', { hasText: 'The app has CA$ 40.00' });
  await price.getByRole('button', { name: 'Use the app’s price' }).tap();
  await price.waitFor({ state: 'detached' });
  rig.check((await body.locator('.bk-row', { hasText: 'Archaeology of Presence' }).innerText()).includes('CA$ 40.00'), 'the file now has the app’s price');

  rig.step('Download the file, twice');
  const files = [];
  for (const n of [3, 4]) {
    const [file] = await Promise.all([page.waitForEvent('download'), body.getByRole('button', { name: 'Download BookNet file' }).tap()]);
    const xml = await readFile(await file.path(), 'utf8');
    rig.check(xml.includes(`<MessageNumber>${n}</MessageNumber>`), `file no. ${n}`);
    files.push({ name: file.suggestedFilename(), xml });
    await body.getByText(`No. ${n}, 8 books`).waitFor();
  }
  rig.check(/^lyricalmyricalbooks_delta_\d{8}_\d{6}\.xml$/.test(files[0].name) && files[0].name !== files[1].name, 'each with its own name', files.map((f) => f.name).join(', '));
  if (SHOT) await writeFile(`${SHOT}/booknet-file.xml`, files[1].xml);
  await page.waitForTimeout(300);
  await shot('phone-after');

  rig.step('From the book’s own form');
  await page.evaluate(() => window.openEditBookModal('sistema'));
  await page.getByRole('button', { name: 'Edit BookNet details' }).tap();
  await page.locator('#bk-edit-title', { hasText: 'Sistema_non_autorizzato' }).waitFor();
  rig.check(await form.isVisible(), 'opens that book’s BookNet details');
});
