// The Google Sheet sync log, in the real app: Previous and Next turn its pages.
import { beforeAll, expect, it } from 'vitest';
import { loadApp, makeBook } from './helpers/load-app.js';

const $ = (id) => document.getElementById(id);
const pager = () => $('sheets-log-body').querySelector('.sheets-pager');
const press = (label) => [...pager().querySelectorAll('button')].find((b) => b.textContent.includes(label)).click();

let app;
beforeAll(async () => {
  app = await loadApp({ books: [makeBook({ id: 'harbour' })] });
}, 30000);

it('turns the pages, and stops at both ends', () => {
  for (let i = 31; i >= 0; i--) app.window.addSheetsLog('Harbour', 'sale', `Row ${i}`, 'ok');
  expect(pager().textContent).toContain('Page 1 of 3');
  press('Next');
  expect(pager().textContent).toContain('Page 2 of 3');
  expect($('sheets-log-body').textContent).toContain('Row 15');
  press('Next');
  press('Next');
  expect(pager().textContent).toContain('Page 3 of 3');
  press('Prev');
  expect(pager().textContent).toContain('Page 2 of 3');
});
