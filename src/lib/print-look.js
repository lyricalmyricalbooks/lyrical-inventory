// The one look for the pages this app prints for the owner: stock value, bank check report, register receipt. They open
// in their own window with none of the app's styles, so the colours here are plain values on purpose. Invoices, the
// fair kit and the Tax Centre's pages have their own.
import { escapeHtml } from './html.js';

const FONT = 'https://fonts.googleapis.com/css2?family=Archivo:wght@400;500;600;700&display=swap';
const CSS = `
  * { box-sizing: border-box; margin: 0; }
  @page { margin: 14mm; }
  body { max-width: 1080px; margin: 0 auto; padding: 40px; color: #1f1e1b; background: #fff; font: 400 13px/1.45 Archivo, "Helvetica Neue", Helvetica, Arial, sans-serif; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  header { display: flex; justify-content: space-between; align-items: flex-end; gap: 24px; margin-bottom: 24px; }
  h1 { font-size: 38px; font-weight: 600; line-height: 1.05; letter-spacing: -0.04em; }
  h2 { margin: 30px 0 6px; font-size: 18px; font-weight: 600; letter-spacing: -0.02em; } h2 small { margin-left: 6px; font-size: 14px; font-weight: 400; color: #6b675f; letter-spacing: 0; }
  .by { display: flex; align-items: center; gap: 9px; margin-bottom: 12px; font-weight: 600; } .by b { display: grid; place-items: center; width: 26px; height: 26px; border-radius: 8px; background: #1f1e1b; color: #fff; font-size: 13px; }
  .when { text-align: right; color: #55524b; } .when strong { display: block; color: #1f1e1b; font-size: 15px; font-weight: 600; }
  .tiles { display: grid; grid-template-columns: repeat(auto-fit, minmax(145px, 1fr)); gap: 10px; margin-bottom: 10px; }
  .tile { padding: 16px 18px 18px; border-radius: 18px; background: #f1efea; break-inside: avoid; } .tile span { display: block; } .tile strong { display: block; margin-top: 5px; font-size: 25px; font-weight: 600; line-height: 1.1; letter-spacing: -0.035em; font-variant-numeric: tabular-nums; } .tile small { display: block; margin-top: 4px; font-size: 12px; color: #55524b; }
  .tiles.three { grid-template-columns: repeat(3, 1fr); }
  .mint { background: #a9e9c6; } .sky { background: #b0dcff; } .apricot { background: #ffcba0; } .lilac { background: #eac5f8; } :is(.mint, .sky, .apricot, .lilac) small { color: #1f1e1b; }
  table { width: 100%; margin-top: 14px; border-collapse: collapse; } thead { display: table-header-group; } tr { break-inside: avoid; }
  th { padding: 0 10px 8px; text-align: left; font-size: 12px; font-weight: 500; color: #6b675f; vertical-align: bottom; } td { padding: 11px 10px; border-top: 1px solid #e4e1da; vertical-align: middle; }
  :is(th, td):first-child { padding-left: 0; } :is(th, td):last-child { padding-right: 0; } td strong { font-weight: 600; font-size: 14px; } td small { display: block; font-size: 12px; color: #6b675f; }
  .n { text-align: right; font-variant-numeric: tabular-nums; white-space: nowrap; } .strong { font-weight: 600; } .none { color: #6b675f; }
  tfoot td { border-top: 2px solid #1f1e1b; font-weight: 600; font-size: 14px; }
  .wide td:first-child { min-width: 170px; }
  .bar { display: block; width: 100%; min-width: 70px; height: 8px; border-radius: 9px; background: #f1efea; overflow: hidden; } .bar i { display: block; height: 100%; border-radius: 9px; background: #4fb380; }
  .in { display: inline-block; padding: 2px 9px; border-radius: 99px; background: #a9e9c6; font-size: 12px; font-weight: 500; }
  .note { margin-top: 16px; padding: 12px 16px; border-radius: 14px; background: #ffe6d0; }
  @media (max-width: 760px) { .tile { padding: 14px 15px 16px; } .tile strong { font-size: 21px; } td, th { padding-left: 7px; padding-right: 7px; } }
  @media (max-width: 640px) { body { padding: 20px; } .tiles.three { grid-template-columns: 1fr 1fr; }  header { display: block; } .when { margin-top: 12px; text-align: left; } h1 { font-size: 30px; } .scroll { overflow-x: auto; } }
  @media print { body { max-width: none; padding: 0; } }`;

/**
 * A whole printable page.
 * @param {{ title: string, heading?: string, when?: string, about?: string, wide?: boolean, body: string }} page `body` is HTML;
 *   the rest is text. `wide` turns the paper sideways for a table with many columns.
 */
export function printPage({ title, heading = title, when = '', about = '', wide = false, body }) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${escapeHtml(title)}</title><link href="${FONT}" rel="stylesheet"><style>${CSS}${wide ? '\n  @page { size: landscape; }' : ''}</style></head>
<body${wide ? ' class="wide"' : ''}>
  <header><div><p class="by"><b>L</b> Lyricalmyrical Books</p><h1>${escapeHtml(heading)}</h1></div>
    ${when || about ? `<p class="when"><strong>${escapeHtml(when)}</strong>${escapeHtml(about)}</p>` : ''}</header>
  ${body}
</body></html>`;
}

/** The coloured figures under the heading. `tint` is mint, sky, apricot, lilac or nothing. */
export function printTiles(tiles) {
  return `<div class="tiles${tiles.length % 3 ? '' : ' three'}">${tiles.map(({ label, value, note = '', tint = '' }) =>
    `<div class="tile ${tint}"><span>${escapeHtml(label)}</span><strong>${escapeHtml(value)}</strong>${note ? `<small>${escapeHtml(note)}</small>` : ''}</div>`).join('')}</div>`;
}

/** The register's receipt: a slip one hand wide. `lines` are already text; amounts arrive formatted. */
export function printReceipt({ when, payment, total, lines }) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><title>POS Receipt</title><link href="${FONT}" rel="stylesheet"><style>
  * { box-sizing: border-box; margin: 0; } @page { margin: 6mm; }
  body { max-width: 340px; margin: 0 auto; padding: 24px 20px; color: #000; background: #fff; font: 400 14px/1.4 Archivo, "Helvetica Neue", Helvetica, Arial, sans-serif; }
  h1 { font-size: 22px; font-weight: 700; line-height: 1.1; letter-spacing: -0.03em; } .when { margin-top: 4px; }
  ul { margin: 18px 0 0; padding: 0; list-style: none; border-top: 2px solid #000; } li { display: flex; justify-content: space-between; gap: 16px; padding: 10px 0; border-bottom: 1px dashed #999; break-inside: avoid; }
  li b { display: block; font-weight: 600; overflow-wrap: anywhere; } li small { font-size: 13px; } li > span:last-child { white-space: nowrap; font-variant-numeric: tabular-nums; }
  h2 { margin-top: 14px; text-align: right; font-size: 24px; font-weight: 700; letter-spacing: -0.03em; font-variant-numeric: tabular-nums; } .pay { text-align: right; }
</style></head><body>
  <h1>Lyricalmyrical Books</h1>
  <p class="when">${escapeHtml(when)}</p>
  <ul>${lines.map((l) => `<li><span><b>${escapeHtml(l.title)}</b><small>${escapeHtml(l.qty)} ${Number(l.qty) === 1 ? 'copy' : 'copies'}</small></span><span>${escapeHtml(l.amount)}</span></li>`).join('')}</ul>
  <h2>Total: ${escapeHtml(total)}</h2>
  <p class="pay">Payment: ${escapeHtml(payment)}</p>
</body></html>`;
}
