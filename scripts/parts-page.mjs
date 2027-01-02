// One page showing every finished part (src/lib/parts.js) with full, made-up records, by day and by night, wide and on a
// phone. It is drawn from the real parts and the real styles, so it can't show something the apps don't have.
// `node scripts/parts-page.mjs out.html`; the lettering is copied beside it.
import fs from 'node:fs';
import path from 'node:path';
import * as p from '../src/lib/parts.js';
import { escapeHtml as esc } from '../src/lib/html.js';

const root = path.resolve(import.meta.dirname, '..');
const read = (f) => fs.readFileSync(path.join(root, f), 'utf8');
const sprite = [...read('index.html').matchAll(/<symbol id="ic-[\s\S]*?<\/symbol>/g)].map((m) => m[0]).join('');
const press = ['showPart'];

const b = { salt: ['Salt and Static', 'Mara Voss', 'sky'], night: ['Night Ferry', 'Iris Okafor', 'mint'], small: ['Small Hours', 'Ruth Calder', 'apricot'], lights: ['Harbour Lights', 'Ruth Calder', 'lilac'] };
const cover = (k) => p.coverHtml({ title: b[k][0], author: b[k][1], tint: b[k][2] });
const stack = (...k) => p.stackHtml(k.map(cover));
const SHOPS = [
  { name: 'Harbour Lane Books', line: 'Halifax', books: ['salt', 'night', 'small'], out: 42, sold: 17, owed: 'CA$408.00', wait: 'Invoice 18 days late', next: ['Ask for payment', 'Ask'] },
  { name: 'Foxglove Books and Records', line: 'Vancouver', books: ['lights', 'salt'], out: 12, sold: 2, owed: 'CA$36.00', wait: 'Invoice 6 days late', next: ['Ask for payment', 'Ask'] },
  { name: 'The Paper Lantern', line: 'Toronto', books: ['night', 'lights', 'salt'], out: 28, sold: 11, owed: 'CA$198.50', wait: 'Report due', next: ['Ask for report', 'Report'] },
  { name: 'Corner & Spine', line: 'Montréal', books: ['small', 'salt', 'lights'], out: 65, sold: 23, owed: '', wait: 'Last settled Dec 8, 2026', next: ['Open'] },
  { name: 'Little Dipper', line: 'Hamilton', books: ['small', 'night'], out: 31, sold: 9, owed: '', wait: 'Last settled Dec 12, 2026', next: ['Open'] },
];
const emptyShops = p.firstHtml({ tint: 'mint', covers: ['small', 'salt', 'lights'].map(cover), title: 'Send your books out', line: 'Add the first shop that carries them. You’ll see what it holds, sells and owes you.', main: { label: 'Add a bookshop', press }, others: [{ label: 'Bring in a list', press }] });
const shops = (id) => p.pageHtml({
  head: p.headHtml({ title: 'Bookshops', line: 'Shops holding your books: what they have, sold and owe you.', icon: 'consignment', tint: 'lilac', main: { label: 'Add a bookshop', press }, more: p.menuHtml({ id, items: [{ label: 'Bring in a list', press, icon: 'upload' }, { label: 'Print all statements', press, icon: 'printer' }, { label: 'Download as a sheet', press, icon: 'download' }] }) }),
  board: p.boardHtml({ tiles: [
    { title: 'They owe you', tint: 'apricot', big: 'CA$642.50', note: 'Two shops are late', late: [{ name: 'Harbour Lane Books', amount: 'CA$408.00', late: '18 days late' }, { name: 'Foxglove Books and Records', amount: 'CA$36.00', late: '6 days late' }], main: { label: 'Remind both', press } },
    { title: 'On their shelves', tint: 'sky', big: 116, unit: 'copies', note: 'at 5 shops', covers: ['salt', 'night', 'small'].map(cover) },
    { title: 'Sold in December', big: 62, unit: 'copies', bars: [31, 24, 38, 29, 44, 40, 35, 52, 47, 58, 48, 62], ends: ['Jan', 'Dec'] },
  ] }),
  body: p.listHtml({
    title: 'Bookshops', rows: SHOPS, empty: emptyShops,
    tools: p.toolsHtml({ name: 'Which shops', pills: [{ label: 'All', count: 5, on: true, press }, { label: 'Late', count: 2, press }, { label: 'Report due', count: 1, press }, { label: 'Paid', count: 2, press }], search: { id: `${id}-find`, label: 'Find a shop' } }),
    columns: [
      { head: 'Shop', html: (s) => p.namedHtml({ name: s.name, line: s.line, picture: stack(...s.books) }) },
      { head: 'Copies', key: ['On their shelf', 'Sold'], kind: 'wide', html: (s) => p.partsHtml(s.out - s.sold, s.sold, `${s.out - s.sold} on their shelf, ${s.sold} sold`) },
      { head: 'Owes you', html: (s) => p.figureHtml(s.owed, s.wait) },
      { head: 'Next step', kind: 'press', quiet: true, html: (s) => p.buttonHtml({ label: s.next[0], short: s.next[1], press }) },
    ] }),
});
const bookPage = (id) => p.pageHtml({
  head: p.headHtml({ cover: cover('night'), tint: 'mint', title: 'Night Ferry', line: 'Iris Okafor · CA$24.00', main: { label: 'Add a sale', press }, more: p.menuHtml({ id, items: [{ label: 'Change details', press }] }) }),
  board: p.boardHtml({ tiles: [
    { title: 'Made so far', aside: 'Best month: November', big: 'CA$4,820', bars: [12, 18, 22, 19, 30, 26, 34, 41, 38, 52, 64, 57], ends: ['Jan', 'Dec'] },
    { title: 'In stock', tint: 'sky', big: 86, unit: 'copies', note: 'of 300 printed', art: 'shelf' },
    { title: 'Owed to Iris', tint: 'apricot', big: 'CA$312', note: 'Due January 15', art: 'coins' },
  ] }), body: '' });
const sale = (id, wrong) => p.popupHtml({
  id, title: 'Add a sale', line: 'Salt and Static · Mara Voss · 14 left', cover: cover('salt'), tint: 'sky', main: { label: 'Save the sale', press, off: wrong }, sum: wrong ? ['CA$360', '15 copies'] : ['CA$48', '2 copies'],
  body: p.formHtml([
    { id: `${id}-where`, label: 'Where it sold', value: 'fair', choices: [['fair', 'At a fair'], ['shop', 'In a shop'], ['mail', 'By mail'], ['other', 'Other']] },
    { id: `${id}-copies`, label: 'Copies', type: 'count', max: 14, value: wrong ? 15 : 2, wide: true, wrong },
    ...(wrong ? [p.headsHtml({ title: 'Only 14 are left.', press: { label: 'Make it 14', press } })] : []),
    { id: `${id}-price`, label: 'Price each, CA$', value: '24.00', wide: true },
    { id: `${id}-fair`, label: 'Which fair', value: 'a', choices: [['a', 'Hamilton Small Press Fair'], ['b', 'Kensington Zine Market'], ['c', 'Canzine'], ['d', 'Edition Toronto'], ['e', 'Other']] },
  ]),
});
const popup = sale('sale-1', true);
const question = p.popupHtml({ id: 'part-ask', title: 'Remove Little Dipper?', question: true, body: 'Its 31 books go back into your stock. Past sales and payments stay in your records.', cancel: 'Keep it', main: { label: 'Remove the shop', press, danger: true } });
const menu = (id) => p.menuHtml({ id, items: [{ label: 'Print a statement', press, icon: 'printer' }, { label: 'Send more books', press, icon: 'shipping' }, { label: 'Change details', press, icon: 'pencil' }, { label: 'Remove this shop', press, icon: 'trash', danger: true }] });
const ico = (n) => `<svg class="ic" aria-hidden="true"><use href="#ic-${n}"/></svg>`;
const side = `<div class="side" aria-hidden="true"><b><i>L</i>Lyricalmyrical</b><div class="two"><span>Website</span><span class="now">Inventory</span></div>${[['', 'Today:today'], ['Sell', 'Sell:sell', 'Add a sale:pencil', 'QR codes:qr'], ['Books', 'Books:dashboard', 'History:history', 'Bookshops:consignment:2', 'To-do:todo'], ['Orders and shipping', 'Website orders:orders', 'Shipping:shipping'], ['Money', 'Stripe:payments', 'Expenses:expenses', 'Receipts:receipt', 'Tax Centre:tax'], ['People', 'Customers:customers', 'Open Call:opencall', 'Web analytics:analytics', 'Intelligence:intel'], ['Settings and help', 'Settings:settings', 'Help:help']].map(([head, ...rows]) => `${head ? `<small>${head}</small>` : ''}${rows.map((r) => r.split(':')).map(([w, i, n]) => `<span${n ? ' class="on"' : ''}>${ico(i)}${w}${n ? `<em>${n}</em>` : ''}</span>`).join('')}`).join('')}</div>`;
const bar = `<div class="bar" aria-hidden="true"><span>${ico('search')}Search orders, books, customers or jump to a page…<i>Ctrl K</i></span><b>All books${ico('chevron-down')}</b><b>More${ico('chevron-down')}</b></div>`;

const block = (id, name, why, inside, cls = '') => `<section class="show ${cls}" id="${id}"><div class="say"><h2>${esc(name)}</h2><p>${esc(why)}</p></div>${inside}</section>`;
const on = (inside) => `<div class="pt-page">${inside}</div>`;
const html = `<!DOCTYPE html>
<html lang="en" data-theme="light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<title>Your shared parts</title><meta name="claude:search" content="Every shared part of the inventory app and the website admin, for approval: page, list, form, pop-up, menu, empty page">
<link rel="stylesheet" href="parts.css"></head><body>
<svg width="0" height="0" style="position:absolute" aria-hidden="true">${sprite}</svg>
<header class="top"><div><h1>Your shared parts</h1><p>Every screen in the inventory app and the website admin would be built from these. The records are made up.</p></div>
<div class="pt-chips" role="group" aria-label="Day or night"><button type="button" aria-pressed="true" data-look="light">Day</button><button type="button" aria-pressed="false" data-look="dark">Night</button></div></header>
<main>
${block('page', 'A page', 'What waits for you comes first, drawn. Every list shows its books and one next step.', `<div class="app">${side}<div class="in">${bar}${shops('m-wide')}</div></div>`)}
${block('book', 'A book’s page', 'It stands on the book’s own colour, with its cover.', bookPage('m-book'))}
${block('popup', 'A pop-up with a form', 'It opens in the book’s colour. Choices are buttons to press, and a mistake comes with its fix.', `<div class="stage">${popup}</div>`)}
${block('question', 'A question', 'Both buttons say what they do.', `<div class="stage">${question}</div>`, 'half')}
${block('menu', 'A menu', 'Jobs you rarely need. What can’t be undone comes last, in red.', `<div class="stage open-menu">${menu('m-open').replace('class="cl-menu pt-menu" popover', 'class="pt-menu"').replace('class="pt-btn"', 'class="pt-btn is-open"')}</div>`, 'half')}
${block('empty', 'A page with nothing yet', 'Your own books, and one way to start.', emptyShops)}
${block('small', 'A card or tab with nothing yet', 'The same, smaller, with a little drawing.', on(['receipt:mint:No expenses in December:They show here as you add them, or as receipts arrive by email.:Add an expense', 'people:lilac:No customers yet:The first one appears with your first sale.:Add a sale'].map((x) => x.split(':')).map(([art, tint, title, line, label]) => p.firstHtml({ small: true, art, tint, title, line, main: { label, press } })).join('') + `<div class="pt-list">${p.noneHtml({ title: 'No shops match your search', line: 'You have 5 shops. None of them has “zebra” in its name.', press: { label: 'Show all shops', press } })}</div>`))}
${block('wait', 'While it loads', 'The shape of the list, so nothing jumps when it arrives.', p.waitHtml('your bookshops', 3))}
${block('failed', 'When it can’t load', 'What is safe, and the way on.', p.failedHtml({ title: 'The list didn’t arrive', line: 'Your records are safe. Check the internet, then try again.', main: { label: 'Try again', press } }))}
${block('notes', 'Notices, buttons and words', 'One line, with its own fix. One black button on a screen; the rest stay quiet.', on(`${p.headsHtml({ title: 'The statement didn’t go', line: 'Foxglove’s email address is wrong.', press: { label: 'Fix the address', press } })}<div class="row">${p.buttonHtml({ label: 'Save', press }, 'is-main')}${p.buttonHtml({ label: 'Saving', press, busy: true }, 'is-main')}${p.buttonHtml({ label: 'Print', press, icon: 'printer' })}${p.buttonHtml({ label: 'Remove', press, danger: true })}${p.buttonHtml({ label: 'Not yet', press, off: true })}${p.statusHtml('18 days late', 'bad')}${p.statusHtml('Report due', 'waiting')}${p.statusHtml('Paid', 'good')}${p.statusHtml('Draft')}</div><div class="row end">${p.toastHtml({ text: 'Sale saved. 2 copies of Salt and Static.', press: { label: 'Undo', press } })}</div>`))}
${block('phone', 'The same page on a phone', 'Nothing is made twice: the page sees how much room it has and rearranges itself. Your phone app keeps its own menu.', `<div class="phones"><div class="phone">${shops('m-phone')}</div><div class="phone">${sale('sale-2', false)}</div></div>`)}
</main><script>
const root = document.documentElement, look = () => { for (const o of document.querySelectorAll('[data-look]')) o.setAttribute('aria-pressed', String(o.dataset.look === (root.dataset.theme || 'light'))); };
new MutationObserver(look).observe(root, { attributes: true, attributeFilter: ['data-theme'] }); look();
document.addEventListener('click', (e) => {
  const b = e.target.closest('button'); if (!b) return;
  if (b.dataset.look) return void (root.dataset.theme = b.dataset.look);
  const set = b.closest('.pt-chips, .pt-pills');
  if (set) for (const o of set.querySelectorAll('button')) o.setAttribute('aria-pressed', String(o === b));
});
</script></body></html>`;
const css = `${read('src/styles/one-style.css')}
@font-face { font-family: 'Archivo'; font-weight: 100 900; font-display: swap; src: url('Archivo-Variable-latin.woff2') format('woff2') }
*, *::before, *::after { box-sizing: border-box }
body { margin: 0; background: var(--os-ground); color: var(--os-ink); font: var(--os-body); -webkit-font-smoothing: antialiased }
[data-theme="dark"] { color-scheme: dark }
.ic { width: 18px; height: 18px; flex: none; fill: none; stroke: currentColor; stroke-width: 1.75; stroke-linecap: round; stroke-linejoin: round }
.sr-only { position: absolute; width: 1px; height: 1px; margin: -1px; overflow: hidden; clip-path: inset(50%); white-space: nowrap }
:focus-visible { outline: 2px solid var(--os-focus); outline-offset: 2px }
${read('src/styles/one-parts.css')}
/* this page only */
.top { display: flex; flex-wrap: wrap; align-items: flex-end; justify-content: space-between; gap: 20px; max-width: 1288px; margin: 0 auto; padding: 56px 24px 0 }
.top h1 { margin: 0; font: var(--os-title); letter-spacing: -.035em } .top p { margin: 8px 0 0; max-width: 60ch; font-size: 15px; color: var(--os-muted) }
.top .pt-chips { gap: 0; padding: 4px; border-radius: 99px; background: var(--os-tile) } .top .pt-chips button { min-width: 84px }
main { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 72px 40px; max-width: 1288px; margin: 0 auto; padding: 56px 24px 120px }
.show { grid-column: 1 / -1; min-width: 0 } .show.half { grid-column: auto; display: grid; grid-template-rows: auto 1fr }
.say { margin-bottom: 20px; padding-top: 20px; border-top: 1px solid var(--os-line) } .say h2 { margin: 0; font: var(--os-card-title); letter-spacing: -.02em } .say p { margin: 4px 0 0; color: var(--os-muted) }
[data-theme="dark"] .stage { background: #0e0d0c }
.stage { display: grid; place-items: center; padding: 48px 24px; border-radius: var(--os-r-tile); background: color-mix(in srgb, var(--os-line) 55%, var(--os-ground)) }
.app { display: grid; grid-template-columns: 218px minmax(0, 1fr); overflow: hidden; border-radius: 26px; box-shadow: 0 0 0 1px var(--os-line), var(--os-menu-shadow) } .app .in { padding: 14px 32px 40px }
.bar { display: flex; gap: 10px; margin-bottom: 30px; font: 500 14px/1 var(--os-font) } .bar > * { display: flex; align-items: center; gap: 10px; min-height: 40px; padding: 0 16px; border-radius: 99px; background: var(--os-tile) } .bar span { flex: 0 1 460px; margin-right: auto; color: var(--os-muted); font-weight: 400 } .bar i { margin-left: auto; font-style: normal } .bar b { display: none }
.two { display: flex; margin: 0 0 12px; padding: 4px; border-radius: 99px; background: var(--os-rail-lit) } .side .two span { flex: 1; justify-content: center; min-height: 32px; border-radius: 99px } .side .two .now { background: #efede8; color: #1f1e1b }
.side { display: flex; flex-direction: column; gap: 2px; padding: 20px 12px; background: var(--os-rail); color: var(--os-rail-text); font: 500 14px/1 var(--os-font) } .side > b { display: flex; align-items: center; gap: 10px; margin: 0 8px 14px; color: var(--os-rail-ink); font-size: 15px; letter-spacing: -.02em } .side b i { display: grid; place-items: center; width: 30px; height: 30px; border-radius: 9px; background: #efede8; color: #1f1e1b; font-style: normal }
.side small { margin: 14px 12px 4px; font-size: 13px; color: var(--os-rail-faint) } .side span { display: flex; align-items: center; gap: 12px; min-height: 34px; padding: 0 12px; border-radius: 12px } .side .on { background: var(--os-rail-lit); color: var(--os-rail-ink) } .side em { margin-left: auto; padding: 4px 9px; border-radius: 99px; background: #ffcca2; color: #1f1e1b; font: 700 12.5px/1 var(--os-font) }
.stage.open-menu { place-items: start center; align-content: center; gap: 8px }
.row.end { justify-content: flex-end }
.row { display: flex; flex-wrap: wrap; align-items: center; gap: 8px; margin-top: 8px }
.phones { display: flex; flex-wrap: wrap; gap: 40px } .phone { width: 390px; max-width: 100%; padding: 28px 16px; border-radius: 36px; background: var(--os-ground); box-shadow: 0 0 0 1px var(--os-line) } .phone + .phone { align-self: start; padding: 20px 10px }
@media (max-width: 760px) { main { grid-template-columns: minmax(0, 1fr); gap: 56px; padding: 40px 16px 80px } .top { padding: 32px 16px 0 } .stage { padding: 20px 10px } .app { display: block; overflow: visible; border-radius: 0; box-shadow: none } .app .in { padding: 0 } .side, .bar { display: none } #phone { display: none } }
`;

const out = path.resolve(process.argv[2] || 'parts-page/index.html');
fs.mkdirSync(path.dirname(out), { recursive: true });
fs.writeFileSync(out, html);
fs.writeFileSync(path.join(path.dirname(out), 'parts.css'), css);
fs.copyFileSync(path.join(root, 'src/fonts/Archivo-Variable-latin.woff2'), path.join(path.dirname(out), 'Archivo-Variable-latin.woff2'));
console.log(out);
