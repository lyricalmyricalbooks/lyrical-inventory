// The tax pack: every number a year's returns need, gathered into one folder,
// and the list of what is still missing. Pure, with no DOM and no saving. The
// screen is src/features/tax-pack.js.
import { fmtPaperD } from './dates.js';
import { escapeHtml } from './html.js';
import { expenseCad, formLines } from './income-tax.js';
import { costKey, slipBoxes } from './author-slips.js';
import { roundCents } from './money.js';

/** The CRA wants records kept six years from the end of the tax year they belong to. */
export const keepUntil = (year) => year + 6;

const cad = (n) => (n == null ? 'Missing' : `${n < 0 ? '-' : ''}$${Math.abs(n).toLocaleString('en-CA', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
const many = (n, one, more = `${one}s`) => `${n.toLocaleString('en-CA')} ${n === 1 ? one : more}`;

/**
 * What is still missing for the year, most important first: { text, small, page }.
 * `page` is the Year end page that fixes it, 'receipts' for the expense list,
 * or '' when there is nothing to open.
 */
export function packMissing({ year, stock, gst, income, incomeType, slips, noReceipt }) {
  const out = [];
  const add = (when, text, small, page) => { if (when) out.push({ text, small, page }); };
  const guess = (s) => (s.worth == null ? 'It counts as nothing for now.' : `The app’s own number is used for now, ${cad(s.worth)}.`);
  add(!stock.open.saved, `Check your stock on 1 January ${year}`, guess(stock.open), stock.open.canCount ? 'stock' : '');
  add(!stock.close.saved, `Count your stock on 31 December ${year}`, guess(stock.close), stock.close.canCount ? 'stock' : '');
  add(!gst.registered, 'Say if you’re registered for GST/HST', 'It changes your income tax numbers too.', 'gst');
  add(!incomeType, 'Say who files for the business', 'It decides which income tax form your numbers go on.', 'income');
  const gaps = gst.returns.reduce((n, r) => n + r.missing.length, 0);
  add(gaps, `Fill in the tax on ${many(gaps, 'receipt')}`, 'It’s money you get back.', 'gst');
  add(slips.ask.length, `Say where ${many(slips.ask.length, 'author lives', 'authors live')}`, 'It decides which slip they get.', 'authors');
  add(slips.unplaced.length, `Say who got ${many(slips.unplaced.length, 'royalty payment')}`, 'Logged as an expense, with no author.', 'authors');
  add(noReceipt, `Add a receipt to ${many(noReceipt, 'expense')}`, 'The CRA can ask to see them.', 'receipts');
  add(income.waiting, `${many(income.waiting, 'amount is', 'amounts are')} waiting for an exchange rate`, 'Open the Tax Centre while you’re online, and it fills in.', '');
  return out;
}

/** Every sale, cost and author payment of the year in one sheet, oldest first. `paths` says where each receipt is. */
export function transactionRows({ income, sales, rates = {}, paths = new Map() }) {
  const n = (v) => v.toFixed(2);
  const sold = new Map(sales.map((s) => [s.key, s]));
  const rows = [];
  const sale = (kind, line) => (s) => {
    const total = sold.get(s.id)?.value ?? s.cad;
    rows.push([s.date, kind, s.desc, s.num || '', '', line, n(total), n(roundCents(total - s.cad)), '']);
  };
  income.sold.forEach(sale('Sale', '8000'));
  income.other.forEach(sale('Other income', '8230'));
  const cost = (line) => (c) => c.rows.forEach((x) => {
    const total = x.e ? expenseCad(x.e, rates).cad : x.cad;
    rows.push([x.date, x.e ? 'Cost' : 'Paid to an author', x.desc, x.e?.ref && !/^(https?|local):/i.test(x.e.ref) ? x.e.ref : '', c.cat, line, n(total), n(roundCents(total - x.spent)), x.e ? (paths.get(costKey(x.e)) || []).join(' ; ') : '']);
  });
  income.lines.forEach((l) => l.cats.forEach(cost(l.no)));
  income.leftOut.forEach(cost('Left out'));
  rows.sort((a, b) => a[0].localeCompare(b[0]));
  return [['Date', 'Kind', 'What', 'Number', 'Category', 'Return line', 'Total (CAD)', 'GST/HST taken out (CAD)', 'Receipt'], ...rows];
}

const table = (head, rows) => `<table><thead><tr>${head.map((h, i) => `<th${i === head.length - 1 ? ' class="n"' : ''}>${h}</th>`).join('')}</tr></thead><tbody>${rows.map((r) => `<tr>${r.map((c, i) => `<td${i === r.length - 1 ? ' class="n"' : ''}>${escapeHtml(String(c))}</td>`).join('')}</tr>`).join('')}</tbody></table>`;

/** The first page of the pack: opens in any browser and prints cleanly. */
export function summaryHtml({ year, madeOn, income, gst, slips, missing, receipts }) {
  const corp = income.type === 'corp';
  const slip = (p) => (p.slip === 'none' ? 'None needed' : p.slip === 'ask' ? 'Not known yet' : `${p.slip.toUpperCase()} (${slipBoxes(p, cad).filter(([no]) => no !== '12').map(([no, , v]) => `box ${no}: ${v}`).join(', ')})`);
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Tax pack ${year}</title><style>
body{margin:0 auto;max-width:760px;padding:40px 24px;font:15px/1.5 system-ui,sans-serif;color:#1f1e1a}h1{margin:0;font-size:32px;letter-spacing:-.02em}h2{margin:36px 0 8px;font-size:19px}p{margin:6px 0;color:#5a574f}
table{width:100%;border-collapse:collapse}th,td{padding:8px 12px 8px 0;border-bottom:1px solid #e4e1d8;text-align:left;vertical-align:top}th{font-weight:500;color:#5a574f}.n{padding-right:0;text-align:right;white-space:nowrap;font-variant-numeric:tabular-nums}ul{margin:0;padding-left:20px}tr{break-inside:avoid}h2{break-after:avoid}@media print{body{padding:0}}
</style></head><body><h1>Tax pack ${year}</h1><p>1 January to 31 December ${year}, in Canadian dollars. Made ${escapeHtml(fmtPaperD(madeOn))}. Keep it until the end of ${keepUntil(year)}.</p>
${missing.length ? `<h2>Still missing</h2><ul>${missing.map((m) => `<li>${escapeHtml(m.text)}. ${escapeHtml(m.small)}</li>`).join('')}</ul>` : ''}
<h2>Income tax, ${corp ? 'T2 Schedule 125' : 'Form T2125'}</h2>${table(['Line', 'What it is', 'Amount'], formLines(income).map(([no, name, v]) => [no, name, cad(v)]))}
${income.mealsBack ? `<p>Add ${cad(income.mealsBack)} back for meals on Schedule 1.</p>` : ''}${income.homeLater ? `<p>${cad(income.homeLater)} of home office waits for next year.</p>` : ''}
<h2>GST/HST</h2>${gst.returns.length ? gst.returns.map((r) => `${gst.returns.length > 1 ? `<p>${escapeHtml(r.period.label)}</p>` : ''}${table(['Line', 'What it is', 'Amount'], [['101', 'Sales', cad(r.l101)], ['103', 'Tax you collected', cad(r.l103)], ['106', 'Tax you paid', cad(r.l106)], ['109', r.l109 < 0 ? 'You get back' : 'To pay', cad(Math.abs(r.l109))]])}`).join('') : `<p>${gst.registered === 'no' ? 'Not registered.' : 'Not answered yet.'}</p>`}
<h2>Paid to authors</h2>${slips.people.length ? table(['Author', 'Slip', 'Paid'], slips.people.map((p) => [p.name, slip(p), cad(p.cad)])) : '<p>Nobody was paid.</p>'}
<h2>Receipts</h2><p>${receipts.files ? `${many(receipts.files, 'file')} in the Receipts folder.` : 'No receipt files.'}${receipts.missing ? ` ${many(receipts.missing, 'more')} could not be put in. They’re marked in the list of transactions.` : ''}</p>
</body></html>`;
}
