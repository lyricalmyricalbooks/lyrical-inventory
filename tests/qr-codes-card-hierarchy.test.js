import { readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, test } from 'vitest';

const qrJs = readFileSync(path.join(__dirname, '../src/features/payment-qr.js'), 'utf8').replace(/\r\n/g, '\n');
const indexHtml = readFileSync(path.join(__dirname, '../index.html'), 'utf8').replace(/\r\n/g, '\n');

// The all-books QR page used to be one long inline-style string per card:
// title, author and price all read at the same weight, two equal-weight
// buttons at the foot, and rgba() values that couldn't theme. The redesign
// puts every wrapper on a .qr-* class so the token lint stays clean and one
// figure leads the card. These tests pin the pieces of that decision that
// would silently undo the fix if a later edit dropped them.

test('QR page shell uses the .sec-head heading tier, not the .sect micro-label', () => {
  // The old shell led with `<div class="sect">Payment QR Codes — all books</div>`
  // — a 9px kicker read as the whole-page heading. UX_PATTERNS.md § Section
  // heads spells this out: `.sec-head` is what a top-level page section gets.
  const qrPanel = indexHtml.match(/<div class="tab-panel qr-page" id="tab-qrcodes"[\s\S]*?<\/div>\s*<!--/);
  expect(qrPanel, 'qr page panel present with .qr-page class').not.toBeNull();
  expect(qrPanel[0]).toMatch(/class="sec-head/);
  expect(qrPanel[0]).toMatch(/class="section-hed sec-head-title"/);
  // The grid element carries the .qr-grid class rather than an inline
  // grid-template — that is where the responsive step lives now.
  expect(qrPanel[0]).toMatch(/id="qr-all-grid" class="qr-grid"/);
});

test('Download leads Copy in the actions row', () => {
  // The old cards rendered `<button class="btn ink">Copy link</button>
  // <button class="btn gold">Download</button>` at equal font-size/flex — no
  // primary. The redesign keeps both buttons but the primary (gold) is the
  // one on the right (Download), so at a fair table the seller reaches for
  // the action they mean 99% of the time.
  const render = qrJs.match(/function renderAllQRCodes\(\)[\s\S]*?\n\}\n/);
  expect(render, 'renderAllQRCodes present').not.toBeNull();
  const src = render[0];

  // The action buttons use the shared .btn sizes and semantic modifiers, not
  // an inline `style="flex:1;font-size:11px;"` bypass.
  // The handlers are attached in code with the link passed as a value — never
  // spliced into an inline onclick string, where a quote or backslash in the
  // link could break out (CodeQL: incomplete string escaping).
  expect(src).toMatch(/class="btn ink sm" data-qr-action="copy"/);
  expect(src).toMatch(/class="btn gold sm" data-qr-action="download"/);
  expect(src).toMatch(/addEventListener\('click', \(\) => window\.copyBookQR\(book\.id, url\)\)/);
  expect(src).toMatch(/addEventListener\('click', \(\) => window\.downloadBookQR\(book\.id\)\)/);
  expect(src).not.toMatch(/onclick="window\.copyBookQR/);
  // With no link there is no code and no dead buttons: the card offers one
  // "Set payment link" action that opens the book editor instead. The action
  // buttons only render once a link exists, so Copy never gets an empty string.
  const copyBtn = src.match(/class="btn ink sm" data-qr-action="copy"[^>]*/);
  const dlBtn = src.match(/class="btn gold sm" data-qr-action="download"[^>]*/);
  expect(copyBtn[0]).not.toMatch(/disabled/);
  expect(dlBtn[0]).not.toMatch(/disabled/);
  expect(src).toMatch(/class="btn gold qr-card-setlink">Set payment link<\/button>/);
  expect(src).toMatch(/addEventListener\('click', \(\) => window\.openEditBookModal\(book\.id\)\)/);
  expect(src).toMatch(/>Set payment link<\/button>/);
  expect(src).not.toMatch(/No Stripe link set/);
});

test('renderAllQRCodes writes no inline background/border/font/color styles', () => {
  // The point of the redesign: every wrapper goes through a class. A future
  // edit sneaking `style="background:..."` back onto the card is exactly the
  // regression that put us here in the first place.
  const render = qrJs.match(/function renderAllQRCodes\(\)[\s\S]*?\n\}\n/);
  const src = render[0];
  expect(src).not.toMatch(/style="[^"]*background\s*:/);
  expect(src).not.toMatch(/style="[^"]*border\s*:/);
  expect(src).not.toMatch(/style="[^"]*font-size\s*:/);
  expect(src).not.toMatch(/style="[^"]*color\s*:/);
  // The one style.* call is a custom-property write for the per-book accent
  // dot — that is a data pipe, not a styling override.
  expect(src).toMatch(/style\.setProperty\(['"]--qr-accent['"]/);
});

