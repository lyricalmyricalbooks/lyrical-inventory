// The phone app on the made-up shop of its practice copy (scripts/phone-try/data.js): every screen has something on it, and the
// things done on the money, parcels, bank, readers and open-call screens land in the same records as on the desktop pages.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadApp } from './helpers/load-app.js';
import { tryBooks, tryKept, trySettings, tryStates, tryWebsite } from '../scripts/phone-try/data.js';

/** @type {Awaited<ReturnType<typeof loadApp>>} */
let app;
let phone;
const settings = structuredClone(trySettings);
const wait = (ms = 60) => new Promise((r) => setTimeout(r, ms));
const root = () => document.getElementById('ph-app');
const layer = () => root().querySelector('.scr:not([inert])');
const sheet = () => root().querySelector('.sheet');
const words = (el = layer()) => (el?.textContent || '').replace(/\s+/g, ' ').trim();
const open = async (screen, arg = '') => { window.openPhoneScreen(screen, arg); await wait(); };
const until = (fn) => vi.waitFor(() => { if (!fn()) throw new Error(`not yet: ${words().slice(0, 200)}`); }, { timeout: 6000 });
async function press(text, where = layer()) {
  const all = [...where.querySelectorAll('button, a')].filter((b) => !b.disabled), name = (b) => (b.getAttribute('aria-label') || b.textContent).replace(/\s+/g, ' ').trim();
  const hit = all.find((b) => name(b) === text) || all.find((b) => name(b).includes(text));
  if (!hit) throw new Error(`Nothing to press says "${text}". There is: ${all.map(name).join(' | ').slice(0, 900)}`);
  hit.click();
  await wait(90);
}
const undo = async () => { const b = [...root().querySelectorAll('.told button')].at(-1); expect(b?.textContent).toMatch(/Undo/); b.click(); await wait(150); };

beforeAll(async () => {
  vi.stubGlobal('matchMedia', (query) => ({ matches: query === '(max-width: 768px)', media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} }));
  window.scrollTo = () => {};
  app = await loadApp({
    books: structuredClone(tryBooks), states: structuredClone(tryStates), storage: tryKept,
    overrides: {
      auth: { currentUser: { uid: 'publisher' } },
      loadSettings: async (key) => structuredClone(settings[key] ?? null), saveSettings: async (key, value) => { settings[key] = structuredClone(value); },
      watchWebsiteLinkStatus: (cb) => { cb(tryWebsite((id) => `${location.origin}/covers/${id}.jpg`)); return () => {}; },
    },
  });
  await vi.waitFor(() => { if (!root()?.querySelector('.scr')) throw new Error('the phone app has not started'); }, { timeout: 8000 });
  phone = await import('../src/app/phone/index.js');
  await wait(1200);
}, 60000);
beforeEach(async () => { if (root().querySelector('.stage').classList.contains('open')) { window.closePhoneSheet(); await wait(); } window.openPhoneTab('today'); await wait(); });
afterAll(() => { phone?.stop(); });

describe('every screen has something on it', () => {
  const places = [['todo', '', /things/], ['tax', '', /Kept in|More went out/], ['checks', '', /may be mistakes/], ['ledger', '', /Find a line/], ['coming', '', /Spring fair table/], ['repeating', '', /Studio share/], ['trips', '', /trip/i], ['categories', '', /count for tax/], ['yearend', '', /Your dates/],
    ['shipping', '', /Omar Kerr/], ['labels', '', /None yet/], ['postage', '', /Canada Post/], ['bank', '', /have an answer/], ['banklines', '', /GREEN GROCER/], ['booknet', '', /In the file/], ['people', '', /Nell Grant/], ['person', 'nell.grant@example.com', /What they bought/],
    ['call', '', /Collections #2/], ['callmail', '', /L\. Fox/], ['caller', 'c2', /Kai Moreno/], ['invoice', 'inv-hound-3', /North Quay/], ['artist', 'altrove', /Silvia/], ['receipts', '', /Hill Street Print/]];
  it.each(places)('%s %s', async (screen, arg, says) => {
    await open(screen, arg);
    await until(() => says.test(words()));
    expect(words()).not.toContain('This screen stopped working');
    for (const b of layer().querySelectorAll('button')) expect((b.getAttribute('aria-label') || b.textContent).trim(), b.outerHTML.slice(0, 200)).not.toBe('');
  });
  it('shows the covers the website sent', async () => {
    window.openPhoneTab('books'); await wait();
    expect(layer().querySelector('img')?.getAttribute('src')).toMatch(/\/covers\/\w+\.jpg$/);
  });
  it('opens the assistant under its own bar, with its other pages in the three dots', async () => {
    await open('ask');
    expect(words()).toContain('Assistant');
    await until(() => document.getElementById('tab-intel').classList.contains('active'));
    await press('More'); expect(words(sheet())).toContain('Needs your yes');
  });
  it('finds somebody while you type, without taking the cursor', async () => {
    await open('people');
    const box = layer().querySelector('#ph-people-find');
    box.value = 'nell'; box.dispatchEvent(new Event('input', { bubbles: true })); await wait();
    expect(layer().querySelector('#ph-people-find')).toBe(box);
    expect(words(layer().querySelector('[data-found]'))).toMatch(/Nell Grant/);
    expect(words(layer().querySelector('[data-found]'))).not.toMatch(/Omar/);
    window.showPhoneTyped('people', '');
  });
});

describe('what is done there is kept', () => {
  it('puts a to-do aside, and back', async () => {
    await open('todo');
    const n = layer().querySelectorAll('.card.todo').length, title = layer().querySelector('.card.todo .b6').textContent;
    await press(`Not for me: ${title}`);
    expect(layer().querySelectorAll('.card.todo')).toHaveLength(n - 1);
    await undo();
    expect(layer().querySelectorAll('.card.todo')).toHaveLength(n);
  });
  it('leaves a check as it is, and asks again after Undo', async () => {
    await open('checks'); await until(() => /may be mistakes/.test(words()));
    const title = layer().querySelector('.deck h2').textContent;
    await press('No receipt needed'); await press('Only this one', sheet()); await until(() => layer().querySelector('.deck h2')?.textContent !== title);
    await undo(); await until(() => layer().querySelector('.deck h2')?.textContent === title);
  });
  it('puts a cost to come off for a week', async () => {
    const at = () => app.main.TAX_CENTER.pendingExpenses.find((p) => p.id === 'pe2').remindOn, was = at();
    await open('coming'); await press('Spring fair table'); await press('Remind me in a week', sheet()); await until(() => at() > was);
  });
  it('pauses a repeating cost', async () => {
    await open('repeating'); await press('Studio share'); await press('Pause it', sheet());
    await until(() => app.main.TAX_CENTER.recurring.find((r) => r.id === 'rec-studio').paused === true);
  });
  it('marks a parcel as sent, and not', async () => {
    const h = () => app.main.states.altrove.hist.find((x) => x.num === '#LM-1259');
    await open('shipping'); await press('Nell Grant'); await press('It’s already sent', sheet()); await until(() => h().shipped === true);
    expect(words()).not.toContain('Nell Grant');
    await undo(); await until(() => !h().shipped);
  });
  it('marks every book in one parcel as sent, and all of them back', async () => {
    const { altrove, hound } = app.main.states, one = altrove.hist.find((x) => x.num === '#LM-1259'), two = { ...structuredClone(one), sheetsId: undefined };
    hound.hist.push(two);
    const other = () => hound.hist.find((x) => x.num === '#LM-1259');
    await open('shipping'); await press('Nell Grant'); await press('It’s already sent', sheet()); await until(() => one.shipped && other().shipped);
    expect(words()).not.toContain('Nell Grant');
    await undo(); await until(() => !one.shipped && !other().shipped);
    hound.hist.splice(hound.hist.indexOf(other()), 1);
  });
  it.each([['banklines', 'bank', 'green grocer', /GREEN GROCER/], ['ledger', 'ledger', 'hill street', /Hill Street/]])('finds a line on %s while you type', async (screen, key, said, hit) => {
    await open(screen); await until(() => hit.test(words()));
    const box = layer().querySelector(`#ph-${key}`), rows = () => [...layer().querySelectorAll('[data-found] .row')].map((r) => words(r)), before = rows().length;
    box.focus(); box.value = said; box.dispatchEvent(new Event('input', { bubbles: true })); await wait();
    expect(layer().querySelector(`#ph-${key}`)).toBe(box);
    expect(rows().length).toBeGreaterThan(0); expect(rows().length).toBeLessThan(before);
    box.value = 'zzzz'; box.dispatchEvent(new Event('input', { bubbles: true })); await wait();
    expect(words()).toContain('No line has that in it.');
    box.value = ''; box.dispatchEvent(new Event('input', { bubbles: true })); box.blur();
  });
  it('puts the ledger it shows in the spreadsheet', async () => {
    /** @type {Blob[]} */
    const files = []; const was = URL.createObjectURL; URL.createObjectURL = (b) => { files.push(b); return 'blob:x'; };
    const csv = async (/** @type {number} */ n) => { await until(() => files.length === n); return files[n - 1].text(); };
    try {
      await open('ledger'); window.showPhoneTyped('ledger', 'hill street'); await wait();
      window.openPhoneSheet('tax'); await wait(); await press('The ledger as a spreadsheet', sheet());
      const some = await csv(1); expect(some).toMatch(/Hill Street/); expect(some).not.toMatch(/Studio share/i);
      window.showPhoneChoice('tax-year', '2026'); await open('tax'); window.openPhoneSheet('tax'); await wait(); await press('The ledger as a spreadsheet', sheet());
      const days = (await csv(2)).split('\r\n').slice(1).filter(Boolean); expect(days.length).toBeGreaterThan(1); for (const d of days) expect(d).toMatch(/^"?2026-/);
    } finally { URL.createObjectURL = was; window.showPhoneTyped('ledger', ''); window.showPhoneChoice('tax-year', ''); }
  });
  it('says which order a postage cost was for', async () => {
    await open('postage');
    window.showPhoneChoice('postage:7007', '#LM-1256'); await wait();
    await press('It goes with this order'); await until(() => !/CA\$24\.90/.test(words()));
    expect(JSON.stringify(app.main.TAX_CENTER.businessExpenses.find((e) => e.id === 7007))).toContain('LM-1256');
  });
  it('answers a bank line, and takes it back', async () => {
    await open('bank'); await until(() => /5 lines/.test(words()));
    await press('Personal'); await until(() => /4 lines/.test(words()));
    await undo(); await until(() => /5 lines/.test(words()));
  });
  it('takes back only the bank answer it just gave', async () => {
    await open('bank'); await until(() => /5 lines/.test(words()));
    await press('Personal'); await until(() => /4 lines/.test(words()));
    window.phoneBank('bill', 'try:b2', 'rec-web'); await until(() => /3 lines/.test(words()));
    await undo(); await until(() => /4 lines/.test(words()));
    await open('banklines'); await until(() => /PARCEL POST 4412/.test(words()));
    expect(words([...layer().querySelectorAll('.row')].find((r) => /PARCEL POST 4412/.test(r.textContent)))).toContain('no answer yet');
    expect(words(layer().querySelector('[data-found]'))).toContain('Personal');
    window.phoneBank('back', 'try:b1', ''); await wait(200);
  });
  it('offers a year that has only a book’s cost in it', async () => {
    const { altrove } = app.main.states; (altrove.expenses ||= []).push({ id: 'old', date: '2024-05-01', desc: 'Paper', amount: 10 });
    await open('ledger'); expect(words()).toContain('2024');
    altrove.expenses.pop();
  });
  it('ticks a tax date', async () => {
    await open('yearend'); await press('Mark as done: Pay your income tax');
    await until(() => layer().querySelector('[aria-label^="Done: Pay your income tax"]'));
  });
  it('takes a reader off the newsletter, and back on', async () => {
    const key = 'noor.aziz@example.com', on = () => !!settings.mailingList.subs[key];
    expect(on()).toBe(true);
    await open('person', key); await press('On the newsletter'); await until(() => !on());
    await undo(); await until(on);
  });
  it('remembers who should not be emailed', async () => {
    await open('person', 'noor.aziz@example.com'); await press('Don’t email them');
    await until(() => settings.customerSuppress.emails.includes('noor.aziz@example.com'));
    await undo(); await until(() => !settings.customerSuppress.emails.includes('noor.aziz@example.com'));
  });
  it('ticks a step of the open call by hand, and takes an answer from Gmail', async () => {
    const c = (id) => settings.openCalls.projects.two.contributors.find((x) => x.id === id);
    await open('caller', 'c4'); await press('Selected'); await until(() => c('c4').selectionSent === true);
    await undo(); await until(() => c('c4').selectionSent === false);
    await open('callmail'); await press('Right'); await until(() => c('c1').creditName === 'L. Fox');
    expect(c('c1').creditReceived).toBe(true);
  });
  it('settles a difference with BookNet', async () => {
    await open('booknet'); await until(() => /app differ/.test(words()));
    const n = layer().querySelectorAll('.card .acts').length;
    await press('Keep both'); await until(() => layer().querySelectorAll('.card .acts').length === n - 1);
  });
});
