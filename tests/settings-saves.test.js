// What Settings keeps: profit stages, payment methods, production costs and the letterhead. Runs the real app.
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadApp, makeBook } from './helpers/load-app.js';
import { cloud } from '../src/data/cloud.js';

let app;
const $ = (id) => document.getElementById(id);
const book = () => app.main.BOOKS.bk;
const savedBook = () => app.cloud.catalog.bk;
const type = (el, value) => { el.value = value; el.dispatchEvent(new Event('input', { bubbles: true })); };

beforeAll(async () => {
  app = await loadApp({ books: [makeBook({ id: 'bk', title: 'Harbour Lights' }), makeBook({ id: 'other', title: 'Night Walks' })] });
}, 30000);

describe('profit stages', () => {
  const pick = (id) => document.querySelector(`#profit-tier-list [data-action="profit.pick"][data-book="${id}"]`);
  const cards = () => [...document.querySelectorAll('#profit-tier-list .tier-card')];

  it('starts with two stages, changes one, and saves them with the book', async () => {
    book().productionCost = 1000;
    app.window.switchTab('sheets');
    expect(pick('bk').textContent).toContain('Not set up');
    pick('bk').click();
    $('ps-quickstart-btn').click();
    expect(cards()).toHaveLength(2);

    // 1,000 at 15% and 1,000 at 35%.
    expect($('ps-sim-input').value).toBe('2000');
    expect($('ps-summary').textContent).toContain('CA$500.00');

    const share = cards()[1].querySelectorAll('input')[1];
    type(share, '45');
    expect($('ps-summary').textContent).toContain('CA$600.00');

    await app.window.saveProfitTiers();
    expect(savedBook().profitTiers.map((t) => [t.revenueUpTo, t.artistPct])).toEqual([[1000, 15], [null, 45]]);
    expect(app.toast()).toContain('Profit tiers saved');
  });

  it('works out the author share of real sales from the saved stages', async () => {
    book().productionCost = 1000;
    book().profitTiers = [{ label: 'Pre Break-even', revenueUpTo: 1000, artistPct: 15 }, { label: 'After', revenueUpTo: null, artistPct: 35 }];
    await app.resetBook('bk', { hist: [{ num: '#1', qty: 30, price: 40, date: '2026-12-01', chan: 'Direct' }] });
    expect(app.window.calculateArtistEarnings('bk').totalArtistEarned).toBeCloseTo(150 + 70, 2);
  });

  it('warns when a later stage pays less', () => {
    book().profitTiers = [{ label: 'One', revenueUpTo: 500, artistPct: 40 }, { label: 'Two', revenueUpTo: null, artistPct: 10 }];
    app.window.renderProfitSettings();
    expect($('ps-summary').textContent).toContain('Check these settings');
  });
});

describe('payment methods', () => {
  const box = (list, id) => document.querySelector(`#${list} input[value="${id}"]`);
  const set = (el, on) => { el.checked = on; el.dispatchEvent(new Event('change', { bubbles: true })); };

  beforeEach(() => { app.window.renderPaymentConfig(); });

  it('saves what is accepted everywhere, and what one book accepts instead', async () => {
    $('pm-book-select').value = 'bk';
    app.window.renderBookPaymentConfig();
    expect(box('pm-book-list', 'paypal').disabled).toBe(true);

    $('pm-book-use-global').checked = false;
    app.window.toggleBookUseGlobal();
    set(box('pm-book-list', 'stripe'), false);
    set(box('pm-book-list', 'cash_card'), false);
    app.window.updateGlobalPaymentMethod('interac', false);
    box('pm-global-list', 'interac').checked = false;
    // Changing the shared list draws the book's list again, so its ticks are set after.
    set(box('pm-book-list', 'stripe'), false);
    set(box('pm-book-list', 'cash_card'), false);
    await app.window.savePaymentConfig();

    expect(app.cloud.settings.websitePaymentMethods).toEqual(['stripe', 'paypal', 'cash_card']);
    expect(savedBook()).toMatchObject({ useGlobalMethods: false, acceptedMethods: ['paypal', 'interac'] });
    expect(app.window.getAcceptedPaymentMethodsForBook('bk')).toEqual(['paypal', 'interac']);
    expect(app.window.getAcceptedPaymentMethodsForBook('other')).toEqual(['stripe', 'paypal', 'cash_card']);
  });

  it('keeps the list it has when the saved one cannot be read', async () => {
    const before = app.window.getAcceptedPaymentMethodsForBook('other');
    const load = cloud.loadSettings;
    cloud.loadSettings = async () => { throw new Error('offline'); };
    try { await app.window.loadWebsitePaymentMethods(); } finally { cloud.loadSettings = load; }
    expect(app.window.getAcceptedPaymentMethodsForBook('other')).toEqual(before);
  });
});

describe('production cost, in the book window', () => {
  const save = (cost) => {
    app.window.openEditBookModal('bk');
    $('nb-prod').value = cost;
    return app.window.saveBookFromModal();
  };
  const asked = () => $('m-confirm').textContent;
  // Every save reads the cloud's catalogue first, so the starting point goes there.
  beforeEach(async () => {
    delete app.cloud.settings.productionCosts;
    Object.assign(app.cloud.catalog.bk, {
      productionCost: 1000,
      profitTiers: [{ label: 'Break-even', revenueUpTo: 1000, artistPct: 15 }, { label: 'After', revenueUpTo: null, artistPct: 35 }],
    });
    await app.main.syncCatalog();
  });

  it('asks before saving a blank cost, and Go back keeps the old one', async () => {
    const done = save('');
    await app.answerConfirm(false);
    await done;
    expect(asked()).toContain('Save a zero production cost?');
    expect(book().productionCost).toBe(1000);
    expect(savedBook().productionCost).toBe(1000);
  });

  it('moves the break-even target only with a yes', async () => {
    let done = save('1500');
    await app.answerConfirm(false);
    await done;
    expect(asked()).toContain('Update the break-even target?');
    expect(savedBook()).toMatchObject({ productionCost: 1500 });
    expect(savedBook().profitTiers[0].revenueUpTo).toBe(1000);

    app.cloud.catalog.bk.profitTiers[0].revenueUpTo = 1500;
    done = save('1800');
    await app.answerConfirm(true);
    await done;
    expect(savedBook().profitTiers[0].revenueUpTo).toBe(1800);
    expect(app.cloud.settings.productionCosts.bk).toBe(1800);
  });
});

describe('saving a book', () => {
  const settled = () => new Promise((r) => { setTimeout(r, 400); });

  it('closes the window without asking about unsaved changes', async () => {
    app.window.openEditBookModal('bk');
    $('nb-title').value = 'Harbour Lights, second edition';
    await app.window.saveBookFromModal();
    await settled();
    expect(app.toast()).toContain('Book updated');
    expect($('m-confirm').style.display).not.toBe('flex');
    expect($('m-add-book').style.display).toBe('none');
  });

  it('still asks when the window is closed instead of saved', async () => {
    app.window.openEditBookModal('bk');
    $('nb-title').value = 'Something else';
    app.window.closeAddBookModal();
    await app.answerConfirm(true);
    await settled();
    expect($('m-add-book').style.display).toBe('none');
    expect(book().title).toBe('Harbour Lights, second edition');
  });

  it('keeps a second question on screen when it follows straight after the first', async () => {
    app.window.openEditBookModal('bk');
    $('nb-prod').value = '';
    Object.assign(app.cloud.catalog.bk, { productionCost: 1000, profitTiers: [{ label: 'Break-even', revenueUpTo: 1000, artistPct: 15 }] });
    app.cloud.settings.productionCosts = { bk: 1000 };
    const done = app.window.saveBookFromModal();
    await app.answerConfirm(true);
    await settled();
    expect($('m-confirm').textContent).toContain('Update the break-even target?');
    await app.answerConfirm(false);
    await done;
    expect(savedBook().productionCost).toBe(0);
  });
});

describe('letterhead', () => {
  it('shows the letter as it is typed, and keeps it on this device', () => {
    app.window.switchTab('sheets');
    document.querySelector('#settings-home-list [data-part="letterhead"]').click();
    $('lh-name').value = 'Night Press';
    $('lh-subject').value = 'Spring list';
    app.window.previewLetterhead();
    expect($('letterhead-preview').textContent).toContain('Night Press');
    app.window.saveLetterhead();
    expect(JSON.parse(localStorage.getItem('lm-letterhead'))).toMatchObject({ name: 'Night Press', subject: 'Spring list' });
  });
});

describe('forgetting a removed book', () => {
  it('goes back to the list of books', async () => {
    const { forgetProfitBook, pickProfitBook } = await import('../src/features/profit-settings.js');
    pickProfitBook('bk');
    expect(document.querySelector('#profit-tier-list .tier-card')).not.toBeNull();
    forgetProfitBook('other');
    app.window.renderProfitSettings();
    expect(document.querySelector('#profit-tier-list .tier-card')).not.toBeNull();
    forgetProfitBook('bk');
    app.window.renderProfitSettings();
    expect(document.querySelectorAll('#profit-tier-list .ps-pick-book')).toHaveLength(2);
  });
});
