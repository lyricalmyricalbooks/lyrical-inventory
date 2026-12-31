// An open trip's own buttons, pressed in the real app: each works on that trip.
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadApp, makeBook } from './helpers/load-app.js';

const $ = (id) => document.getElementById(id);
const press = async (label) => {
  const button = [...document.querySelectorAll('#m-tc-trip-detail button')].find((b) => b.textContent.includes(label));
  button.click();
  await app.settle();
};
let app;

beforeAll(async () => {
  app = await loadApp({ books: [makeBook({ id: 'bk', title: 'Harbour Lights' })] });
  await app.main.taxCentre.get();
}, 30000);

beforeEach(async () => {
  app.main.TAX_CENTER.businessExpenses = [
    { id: 'e1', date: '2026-10-02', desc: 'Train to the fair', cat: 'Travel', amount: 80, currency: 'CAD', baseAmount: 80, trip: 'Halifax fair' },
  ];
  app.main.TAX_CENTER.tripBudgets = {};
  app.window.switchTab('taxcenter');
  await app.settle();
  app.window.showTripDetail('Halifax fair');
  await app.settle();
});

describe('the buttons on an open trip', () => {
  it('note a pending expense for that trip', async () => {
    await press('Note a pending expense');
    expect($('m-tc-pending').style.display).toBe('flex');
    expect($('tc-pending-trip').value).toBe('Halifax fair');
  });

  it('set that trip\u2019s budget', async () => {
    await press('Set budget');
    expect($('m-prompt').textContent).toContain('Halifax fair');
    $('m-prompt').querySelector('input').value = '900';
    $('m-prompt').querySelector('.btn.gold, .btn.ink').click();
    await vi.waitFor(() => expect(app.main.TAX_CENTER.tripBudgets).toEqual({ 'Halifax fair': 900 }));
  });

  it('export that trip', async () => {
    await press('Export CSV');
    expect(app.toast()).not.toContain('not found');
    expect(app.toast()).toMatch(/export/i);
  });
});
