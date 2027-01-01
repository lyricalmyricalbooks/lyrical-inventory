// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, expect, test } from 'vitest';
import { appSource, extractDecl } from './helpers/extract-decl.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const html = readFileSync(path.join(__dirname, '../index.html'), 'utf8');
// main.js plus the feature and lib modules (the register lives in features/pos.js).
const mainJs = appSource.replace(/\r\n/g, '\n');

// Pull one top-level block of the app source out by its first and last markers and
// run it against the real markup, without booting Firebase.
function slice(startMarker, endMarker) {
  const start = mainJs.indexOf(startMarker);
  const end = mainJs.indexOf(endMarker, start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return mainJs.slice(start, end);
}

beforeEach(() => {
  document.body.innerHTML = html.slice(html.indexOf('<body'), html.lastIndexOf('</body>')).replace(/^<body[^>]*>/, '');
});

const $ = (id) => document.getElementById(id);

function posApi() {
  const src = ['posSyncReviewBar', 'posSyncPaymentSeg', 'posPickPayment'].map((name) => `${slice(`function ${name}`, '\n}\n')}\n}`).join('\n');
  return new Function('$', `${src}; return { posSyncReviewBar, posSyncPaymentSeg, pick: posPickPayment };`)($);
}

test('review bar mirrors the cart count and the total checkout already computed', () => {
  const pos = posApi();
  pos.posSyncReviewBar(0, '€0.00');
  expect($('pos-review-bar').hidden).toBe(true);
  pos.posSyncReviewBar(3, '€45.00');
  expect($('pos-review-bar').hidden).toBe(false);
  expect($('pos-review-count').textContent).toBe('3');
  expect($('pos-review-total').textContent).toBe('€45.00');
  expect($('pos-review-bar').getAttribute('aria-label')).toBe('Review sale: 3 books, €45.00');
});

test('review bar is fed by renderPOS from the painted total, not a second calculation', () => {
  expect(mainJs).toMatch(/posSyncReviewBar\(cartRows\.reduce\(\(count, row\) => count \+ row\.qty, 0\), totalEl\?\.textContent \|\| ''\);/);
});

test('payment buttons drive the existing select, which checkout still reads', () => {
  const pos = posApi();
  const select = $('pos-payment-method');
  const values = [...select.options].map((o) => o.value);
  const buttons = [...document.querySelectorAll('.pos-pay-opt')];
  // Every button maps to a real option, so a tap can never set an unknown method.
  expect(buttons.map((b) => b.dataset.pay).sort()).toEqual([...values].sort());
  pos.pick('Card');
  expect(select.value).toBe('Card');
  expect(document.querySelector('.pos-pay-opt[data-pay="Card"]').getAttribute('aria-checked')).toBe('true');
  expect(document.querySelector('.pos-pay-opt[data-pay="Cash"]').getAttribute('aria-checked')).toBe('false');
  // Changing the select directly (desktop) keeps the buttons in step.
  select.value = 'Bank Transfer';
  pos.posSyncPaymentSeg();
  expect(document.querySelector('.pos-pay-opt[data-pay="Bank Transfer"]').getAttribute('aria-checked')).toBe('true');
  expect(mainJs).toMatch(/const method = \$\('pos-payment-method'\)\.value;/);
});

test('dashboard sections marked to fold get a Show/Hide button and start folded', () => {
  const src = slice('function initPhoneFolds', '\n}\n') + '\n}';
  new Function(`${src}; initPhoneFolds(); initPhoneFolds();`)();
  const sections = [...document.querySelectorAll('[data-phone-fold]')];
  expect(sections.length).toBeGreaterThanOrEqual(4);
  for (const s of sections) {
    const btns = s.querySelectorAll('.phone-fold-btn');
    expect(btns.length).toBe(1); // running twice never adds a second button
    expect(s.classList.contains('is-phone-folded')).toBe(true);
    expect(btns[0].getAttribute('aria-expanded')).toBe('false');
    expect(btns[0].getAttribute('aria-controls')).toBe(s.id);
  }
  const btn = sections[0].querySelector('.phone-fold-btn');
  btn.click();
  expect(sections[0].classList.contains('is-phone-folded')).toBe(false);
  expect(btn.getAttribute('aria-expanded')).toBe('true');
  expect(btn.textContent).toBe('Hide');
});

function segApi() {
  const src = slice('const SEGS =', '\nfunction setManualMode').replace(/^export /gm, '');
  return new Function('moreIconHtml', `${src}\nreturn { refreshPhoneSegs, syncPhoneSegs };`)(() => '');
}

test('Add sale: tap buttons mirror each dropdown and drive it', () => {
  const pay = $('m-payment-type');
  pay.replaceChildren();
  ['', 'Card', 'Cash'].forEach((v) => pay.add(new Option(v || '— Select —', v)));
  const api = segApi();
  api.refreshPhoneSegs();
  const seg = pay.nextElementSibling;
  expect(seg.classList.contains('phone-seg')).toBe(true);
  // The empty "choose one" option never becomes a button.
  expect([...seg.querySelectorAll('.phone-seg-opt')].map((b) => b.dataset.value)).toEqual(['Card', 'Cash']);
  let changed = 0;
  pay.addEventListener('change', () => changed++);
  seg.querySelector('[data-value="Card"]').click();
  expect(pay.value).toBe('Card');
  expect(changed).toBe(1);
  expect(seg.querySelector('[data-value="Card"]').getAttribute('aria-checked')).toBe('true');
  // Clearing the form after a save un-highlights the buttons too.
  pay.value = '';
  api.syncPhoneSegs();
  expect(seg.querySelector('[aria-checked="true"]')).toBeNull();
  // Rebuilding (each time Add sale opens) never duplicates the row.
  api.refreshPhoneSegs();
  expect(pay.parentElement.querySelectorAll('.phone-seg').length).toBe(1);
});

test('Add sale: the form reset after saving re-syncs the buttons', () => {
  expect(mainJs).toMatch(/\$\('m-payment-type'\)\.value = ''; \$\('m-hint'\)\.textContent = ''; syncPhoneSegs\(\);/);
  expect(mainJs).toMatch(/manual: \(\) => \{ refreshPhoneSegs\(\);/);
});

test('Add sale: a missing payment type shows under the tap buttons and clears when one is tapped', async () => {
  const { fieldError, clearFieldError } = await import('../src/lib/modal.js');
  const submit = extractDecl('submitManual');
  // The error is written under the field, not as a red border on a dropdown a
  // phone hides behind its tap buttons.
  expect(submit).toMatch(/fieldError\('m-payment-type', 'Pick who got the money'\)/);
  expect(submit).not.toMatch(/style\.borderColor = 'var\(--red\)'/);
  // Tap buttons fire `change` on the dropdown, never `input`, so the app-wide
  // clearer has to listen for `change` too.
  expect(mainJs).toMatch(/addEventListener\('change', \(e\) => \{\s*const t = e\.target;[\s\S]{0,200}?closest\('\.form-group\.invalid'\)\) clearFieldError\(t\)/);

  const api = segApi();
  api.refreshPhoneSegs();
  const pay = $('m-payment-type');
  document.addEventListener('change', (e) => { if (e.target.closest('.form-group.invalid')) clearFieldError(e.target); });
  fieldError('m-payment-type', 'Pick who got the money');
  const group = pay.closest('.form-group');
  expect(group.classList.contains('invalid')).toBe(true);
  expect(group.querySelector('.field-error').textContent).toBe('Pick who got the money');
  pay.nextElementSibling.querySelector('.phone-seg-opt').click();
  expect(group.classList.contains('invalid')).toBe(false);
  expect(group.querySelector('.field-error')).toBeNull();
});
