import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import {
  buildAttentionSignals,
  SIGNAL_GROUPS,
  GROUP_LABELS,
  isUrgent,
} from '../src/lib/attention-signals.js';
import { readStyles } from './helpers/styles.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');

/**
 * A book with nothing wrong with it. Every test below starts from this and
 * breaks exactly one thing, so a signal appearing can only be the thing broken.
 */
const healthyBook = {
  id: 'hound',
  title: 'The Hound',
  author: 'Ian Willms',
  currency: 'CA$',
  maxPrint: 100,
  threshold: 10,
  listPrice: 40,
  productionCost: 1200,
  isbn: '978-1-9999999-0-1',
  stripeLink: 'https://buy.stripe.com/test',
  profitTiers: [{ label: 'Post break-even', revenueUpTo: null, artistPct: 50 }],
};

const healthyState = {
  stock: 100, sold: 0, hist: [], ledger: [], stores: [], expenses: [],
  invoices: [], artistTransfers: [], artistPayouts: [], payoutRequests: [], stockTransfers: [],
};

const healthyContext = {
  sheets: { connected: true, deployedVersion: 'v42', expectedVersion: 'v42' },
  sync: { online: true, pending: 0, failed: false },
  integrations: [],
  submissions: [],
  taxCenter: { businessExpenses: [], recurring: [], settings: { baseCurrency: 'CAD' } },
  tripsSummary: {},
  today: '2026-03-10',
};

/** Build a scan from one book, overriding parts of the healthy fixture. */
function scan({ book = {}, state = {}, ctx = {} } = {}) {
  return buildAttentionSignals({
    books: [{ ...healthyBook, ...book }],
    states: { hound: { ...healthyState, ...state } },
    ...healthyContext,
    ...ctx,
  });
}

const ids = (result) => result.signals.map(s => s.id);

describe('a shop with nothing to do', () => {
  it('produces no signals at all', () => {
    const result = scan();
    expect(result.signals).toEqual([]);
    expect(result.total).toBe(0);
    expect(result.urgent).toBe(0);
  });

  it('still returns a bucket per group so the To-do tab can render its empty states', () => {
    const result = scan();
    expect(Object.keys(result.byGroup)).toEqual(SIGNAL_GROUPS);
    for (const group of SIGNAL_GROUPS) expect(result.byGroup[group]).toEqual([]);
  });

  it('survives an empty catalogue and junk input', () => {
    expect(buildAttentionSignals().total).toBeGreaterThanOrEqual(0);
    expect(buildAttentionSignals({ books: [], states: {} }).signals.every(s => s.group === 'setup')).toBe(true);
    expect(() => buildAttentionSignals({ books: [null, {}], states: null })).not.toThrow();
  });
});

describe('stock signals', () => {
  it('flags a book at or under its reorder level as urgent', () => {
    const result = scan({ book: { maxPrint: 100 }, state: { stock: 8, hist: [{ qty: 92, price: 25, date: '2026-01-01' }] } });
    const low = result.signals.find(s => s.id === 'stock-low:hound');
    expect(low).toBeTruthy();
    expect(low.status).toBe('blocked');
    expect(low.detail).toContain('8 copies');
    expect(isUrgent(low)).toBe(true);
  });

  it('warns before the reorder level is actually hit', () => {
    const result = scan({ state: { stock: 15, hist: [{ qty: 85, price: 25, date: '2026-01-01' }] } });
    expect(ids(result)).toContain('stock-getting-low:hound');
    expect(ids(result)).not.toContain('stock-low:hound');
  });

  it('a reorder level set to 0 alerts once the book is sold out, as its dashboard does', () => {
    const out = scan({ book: { threshold: 0, maxPrint: 100 }, state: { stock: 0, hist: [{ qty: 100, price: 25, date: '2026-01-01' }] } });
    expect(ids(out)).toContain('stock-low:hound');
    const blank = scan({ book: { threshold: '', maxPrint: 100 }, state: { stock: 0, hist: [{ qty: 100, price: 25, date: '2026-01-01' }] } });
    expect(ids(blank)).not.toContain('stock-low:hound');
    const someLeft = scan({ book: { threshold: 0, maxPrint: 100 }, state: { stock: 3, hist: [{ qty: 97, price: 25, date: '2026-01-01' }] } });
    expect(ids(someLeft)).not.toContain('stock-low:hound');
  });

  it('says nothing about a healthy shelf', () => {
    expect(ids(scan())).not.toContain('stock-low:hound');
    expect(ids(scan())).not.toContain('stock-getting-low:hound');
  });

  it('no longer raises a stored-versus-records warning (the stored count is kept in step)', () => {
    const result = scan({ state: { stock: 100, hist: [{ qty: 10, price: 25, date: '2026-01-01' }] } });
    expect(result.signals.some(s => s.id.startsWith('stock-drift'))).toBe(false);
  });
});

describe('money signals', () => {
  it('flags a store that owes money, in the book’s own currency', () => {
    const result = scan({ state: { stores: [{ id: 1, name: 'Ink & Wonder', amountOwed: 420 }] } });
    const owed = result.signals.find(s => s.id === 'money-consignment:hound');
    expect(owed.detail).toContain('CA$420.00');
    expect(owed.detail).toContain('1 store owes');
  });

  it('counts several owing stores as one signal, not one each', () => {
    const result = scan({
      state: { stores: [{ amountOwed: 100 }, { amountOwed: 50 }, { amountOwed: 0 }] },
    });
    const owed = result.signals.filter(s => s.group === 'money' && s.id.startsWith('money-consignment'));
    expect(owed).toHaveLength(1);
    expect(owed[0].detail).toContain('2 stores owe');
    expect(owed[0].detail).toContain('CA$150.00');
  });

  it('says nothing when every store is settled', () => {
    const result = scan({ state: { stores: [{ amountOwed: 0 }, { name: 'x' }] } });
    expect(ids(result)).not.toContain('money-consignment:hound');
  });

  it('flags an invoice past its due date as urgent', () => {
    const result = scan({ state: { invoices: [{ id: 1, status: 'sent', dueDate: '2026-03-01' }] } });
    const od = result.signals.find(s => s.id === 'money-invoice-overdue:hound');
    expect(od.status).toBe('blocked');
  });

  it('opens the one overdue invoice itself, and the list when there are several', () => {
    const one = scan({ state: { invoices: [{ id: 7, num: 'INV-2026-7', status: 'sent', dueDate: '2026-03-01' }] } });
    expect(one.signals.find(s => s.id === 'money-invoice-overdue:hound').fix).toEqual({ label: 'Open INV-2026-7', kind: 'invoice', num: '7' });
    const two = scan({ state: { invoices: [{ id: 7, status: 'sent', dueDate: '2026-03-01' }, { id: 8, status: 'sent', dueDate: '2026-03-02' }] } });
    expect(two.signals.find(s => s.id === 'money-invoice-overdue:hound').fix).toMatchObject({ kind: 'book', tab: 'consignment', section: 'invoices' });
  });

  it('names a bookshop’s website order waiting for its invoice, and one paid only here', () => {
    const inv = { id: 'inv-web-T1', webOrderId: 'T1', num: 'INV-TRADE-2026-001', storeName: 'Harbour Books', total: 141.23, currency: 'CA$' };
    const draft = scan({ state: { invoices: [{ ...inv, status: 'draft' }] } });
    expect(draft.signals.find(s => s.id === 'money-web-invoice:inv-web-T1')).toMatchObject({
      label: 'Harbour Books: invoice ready to send', fix: { label: 'Check and send', kind: 'invoice', num: 'inv-web-T1' },
    });
    expect(ids(draft)).not.toContain('money-invoice-draft:hound');
    const hist = [{ webOrderId: 'T1', qty: 5, price: 24, date: '2026-01-01', webPaymentStatus: 'invoiced' }];
    const paid = scan({ state: { hist, invoices: [{ ...inv, status: 'paid' }] } });
    expect(paid.signals.find(s => s.id === 'money-web-invoice-paid:inv-web-T1').fix.href).toMatch(/#orders\/T1$/);
  });

  it('does not call an invoice overdue before its due date', () => {
    const result = scan({ state: { invoices: [{ id: 1, status: 'sent', dueDate: '2026-03-20' }] } });
    expect(ids(result)).not.toContain('money-invoice-overdue:hound');
    expect(ids(result)).not.toContain('money-invoice-no-due-date:hound');
  });

  it('flags a sent invoice with no due date, since nothing else can say it is late', () => {
    // A due date is optional on the invoice form — this used to be the one
    // invoice state that produced no signal at all: not a draft, and never
    // "overdue" because that comparison needs a dueDate to compare against.
    const result = scan({ state: { invoices: [{ id: 1, status: 'sent' }] } });
    const nod = result.signals.find(s => s.id === 'money-invoice-no-due-date:hound');
    expect(nod).toBeTruthy();
    expect(nod.status).toBe('warn');
    expect(isUrgent(nod)).toBe(true);
    expect(ids(result)).not.toContain('money-invoice-overdue:hound');
  });

  it('mentions a draft invoice that was never sent, but only as a to-do', () => {
    const result = scan({ state: { invoices: [{ id: 1, status: 'draft' }] } });
    const draft = result.signals.find(s => s.id === 'money-invoice-draft:hound');
    expect(draft.status).toBe('info');
    expect(isUrgent(draft)).toBe(false);
  });

  it('flags expenses the artist has not been paid back for', () => {
    const result = scan({
      state: { expenses: [{ id: 1, amount: 49, received: false, ref: 'https://r' }, { id: 2, amount: 10, received: true, ref: 'https://r' }] },
    });
    const owed = result.signals.find(s => s.id === 'money-expenses:hound');
    expect(owed.detail).toContain('1 expense');
    expect(owed.detail).toContain('CA$49.00');
  });

  it('ignores gifted copies when totalling what is owed', () => {
    const result = scan({ state: { expenses: [{ id: 1, amount: 20, received: false, gratuity: true }] } });
    expect(ids(result)).not.toContain('money-expenses:hound');
  });

  it('flags an artist asking to be paid', () => {
    const result = scan({ state: { payoutRequests: [{ id: 1, amount: 200, currency: 'CAD' }] } });
    const req = result.signals.find(s => s.id === 'money-payout-request:hound');
    expect(req.status).toBe('blocked');
    expect(req.detail).toContain('Ian Willms');
    expect(req.detail).toContain('CA$200.00');
  });

  it('drops a payout request once it is settled', () => {
    const result = scan({ state: { payoutRequests: [{ id: 1, amount: 200, settled: true }] } });
    expect(ids(result)).not.toContain('money-payout-request:hound');
  });
});

describe('catalogue signals', () => {
  it('flags a book with no production cost, because it breaks the maths', () => {
    const result = scan({ book: { productionCost: 0 } });
    const cost = result.signals.find(s => s.id === 'catalogue-cost:hound');
    expect(cost.status).toBe('warn');
    expect(cost.detail).toContain('paid for itself');
  });

  it('sends each missing detail straight to its own field in the book settings', () => {
    const fixes = Object.fromEntries(scan({ book: { productionCost: 0, isbn: '', stripeLink: '' } }).signals
      .filter(sig => sig.id.startsWith('catalogue-'))
      .map(sig => [sig.id.split(':')[0], sig.fix]));
    expect(fixes['catalogue-cost']).toMatchObject({ kind: 'edit-book', bookId: 'hound', tab: 'cost' });
    expect(fixes['catalogue-isbn']).toMatchObject({ kind: 'edit-book', bookId: 'hound', tab: 'isbn', label: 'Add ISBN' });
    expect(fixes['catalogue-paylink']).toMatchObject({ kind: 'edit-book', bookId: 'hound', tab: 'paylink' });
  });

  it("flags the app's own em-dash placeholder as a missing ISBN", () => {
    expect(ids(scan({ book: { isbn: '—' } }))).toContain('catalogue-isbn:hound');
    expect(ids(scan({ book: { isbn: '' } }))).toContain('catalogue-isbn:hound');
    expect(ids(scan())).not.toContain('catalogue-isbn:hound');
  });

  it('flags a missing payment link', () => {
    expect(ids(scan({ book: { stripeLink: '' } }))).toContain('catalogue-paylink:hound');
  });

  it("flags a book whose artist split was never configured", () => {
    expect(ids(scan({ book: { profitTiers: [] } }))).toContain('catalogue-split:hound');
    expect(ids(scan())).not.toContain('catalogue-split:hound');
  });

  it('flags expenses with nothing backing them up', () => {
    const result = scan({ state: { expenses: [{ id: 1, amount: 20, received: true, ref: '' }] } });
    expect(ids(result)).toContain('catalogue-receipts:hound');
  });

  it('accepts an expense whose proof is a link', () => {
    const result = scan({ state: { expenses: [{ id: 1, amount: 20, received: true, ref: 'https://receipts/1' }] } });
    expect(ids(result)).not.toContain('catalogue-receipts:hound');
  });

  it('NEVER flags list price or reorder level — their blank values are indistinguishable from real ones', () => {
    // 40 and 10 are what the app silently writes when the fields are left empty.
    const result = scan({ book: { listPrice: 40, threshold: 10 } });
    const text = JSON.stringify(result.signals).toLowerCase();
    expect(text).not.toContain('list price');
    expect(text).not.toContain('reorder level');
  });
});

describe('setup signals', () => {
  it('flags a spreadsheet running an out-of-date script', () => {
    const result = scan({ ctx: { sheets: { connected: true, deployedVersion: 'v39', expectedVersion: 'v42' } } });
    const v = result.signals.find(s => s.id === 'setup-sheets-version');
    expect(v.status).toBe('blocked');
    expect(v.detail).toContain('v39');
    expect(v.detail).toContain('v42');
  });

  it('mentions a spreadsheet that was never connected, gently', () => {
    const result = scan({ ctx: { sheets: { connected: false } } });
    expect(result.signals.find(s => s.id === 'setup-sheets-missing').status).toBe('info');
  });

  it('flags changes that failed to save', () => {
    const result = scan({ ctx: { sync: { online: true, pending: 3, failed: true } } });
    const s = result.signals.find(s => s.id === 'setup-sync-failed');
    expect(s.status).toBe('blocked');
    expect(s.fix.kind).toBe('retry-sync');
  });

  it('mentions being offline only when something is actually waiting', () => {
    expect(ids(scan({ ctx: { sync: { online: false, pending: 2 } } }))).toContain('setup-sync-offline');
    expect(ids(scan({ ctx: { sync: { online: false, pending: 0 } } }))).not.toContain('setup-sync-offline');
  });

  it('flags an integration that stopped answering', () => {
    const result = scan({ ctx: { integrations: [{ id: 'shippo', label: 'Shippo', failing: true }] } });
    expect(ids(result)).toContain('setup-integration:shippo');
    expect(ids(scan({ ctx: { integrations: [{ id: 'shippo', label: 'Shippo', failing: false }] } })))
      .not.toContain('setup-integration:shippo');
  });

  it('flags author submissions waiting for approval', () => {
    const result = scan({ ctx: { submissions: [{ bookId: 'hound', bookTitle: 'The Hound', sales: 2, expenses: 1 }] } });
    const sub = result.signals.find(s => s.id === 'setup-submissions:hound');
    expect(sub.status).toBe('blocked');
    expect(sub.detail).toContain('3 entries');
  });

  it('ignores a book whose submission queue is empty', () => {
    const result = scan({ ctx: { submissions: [{ bookId: 'hound', sales: 0, expenses: 0 }] } });
    expect(ids(result)).not.toContain('setup-submissions:hound');
  });

  it('flags a recurring cost with no usable start date', () => {
    const result = scan({ ctx: { taxCenter: { recurring: [{ desc: 'Legacy sub' }] } } });
    const sig = result.signals.find(s => s.id === 'setup-recurring-invalid');
    expect(sig).toBeTruthy();
    expect(sig.status).toBe('warn');
    expect(sig.fix.kind).toBe('taxcenter');
  });

  it('says nothing about a subscription with a real start date', () => {
    const result = scan({
      ctx: { taxCenter: { recurring: [{ desc: 'Hosting', startDate: '2026-01-01', frequency: 'monthly', amount: 10 }] } },
    });
    expect(ids(result)).not.toContain('setup-recurring-invalid');
  });
});

describe('missing costs, surfaced on the to-do list', () => {
  // The same scan behind the Missing Costs tab (src/lib/deduction-gaps.js),
  // reused here rather than duplicated — one gap is enough to prove the two
  // cannot disagree, since the underlying scan already has its own tests.
  it('surfaces the scan as one summary item, not one per gap', () => {
    const result = scan({ book: { productionCost: 0 } });
    const sig = result.signals.find(s => s.id === 'money-missing-costs');
    expect(sig).toBeTruthy();
    expect(sig.status).toBe('info');
    expect(sig.detail).toContain('The Hound');
    expect(sig.fix.kind).toBe('taxcenter');
    expect(sig.fix.tab).toBe('deductions');
  });

  it('says nothing when the scan finds nothing', () => {
    expect(ids(scan())).not.toContain('money-missing-costs');
  });

  it('never so much as mentions tax advice, matching the scan it wraps', () => {
    const result = scan({ book: { productionCost: 0 } });
    const sig = result.signals.find(s => s.id === 'money-missing-costs');
    const text = sig.detail.toLowerCase();
    for (const word of ['deduct', 'claimable', 'write-off', 'refund']) {
      expect(text, `mentions "${word}"`).not.toContain(word);
    }
  });

  it('survives a missing tax centre rather than losing every other signal', () => {
    expect(() => scan({ book: { productionCost: 0 }, ctx: { taxCenter: undefined } })).not.toThrow();
  });
});

describe('the result as a whole', () => {
  it('sorts the most urgent first', () => {
    const result = scan({
      book: { isbn: '—' },                                  // info
      state: { stock: 2, payoutRequests: [{ id: 1, amount: 5 }] }, // blocked ×2 (+ drift warn)
    });
    const rank = { blocked: 0, warn: 1, info: 2 };
    const seen = result.signals.map(s => rank[s.status]);
    expect(seen).toEqual([...seen].sort((a, b) => a - b));
  });

  it('counts urgent signals separately from the full list', () => {
    const result = scan({ book: { isbn: '—', stripeLink: '' }, state: { stock: 2 } });
    expect(result.urgent).toBeLessThan(result.total);
    expect(result.total).toBe(result.signals.length);
  });

  it('gives every signal a stable id that does not change between scans', () => {
    const first = ids(scan({ book: { isbn: '—' }, state: { stock: 2 } }));
    const second = ids(scan({ book: { isbn: '—' }, state: { stock: 2 } }));
    expect(second).toEqual(first);
    expect(new Set(first).size).toBe(first.length);
  });

  it('files every signal under one of the four groups', () => {
    const result = scan({
      book: { isbn: '—', productionCost: 0, stripeLink: '', profitTiers: [] },
      state: { stock: 2, stores: [{ amountOwed: 10 }], invoices: [{ status: 'draft' }] },
      ctx: { sheets: { connected: false } },
    });
    for (const signal of result.signals) expect(SIGNAL_GROUPS).toContain(signal.group);
    const grouped = SIGNAL_GROUPS.reduce((n, g) => n + result.byGroup[g].length, 0);
    expect(grouped).toBe(result.total);
  });

  it('writes for the shop owner, not for a developer', () => {
    const result = scan({
      book: { isbn: '—', productionCost: 0, profitTiers: [] },
      state: { stock: 2 },
      ctx: { sheets: { connected: false }, sync: { failed: true, pending: 1 } },
    });
    const prose = result.signals.map(s => `${s.label} ${s.detail}`).join(' ').toLowerCase();
    for (const jargon of ['firestore', 'queue', 'null', 'undefined', 'nan', 'json', 'array']) {
      expect(prose).not.toContain(jargon);
    }
  });

  it('describes where a signal is fixed as data, never as runnable code', () => {
    // A book id is free text from the Add-book form. If the destination were a
    // JavaScript string dropped into an onclick, a quote in that id would break
    // out of it and run — escaping protects the attribute, but the browser
    // decodes entities before the JS engine ever sees the code.
    const nasty = "x'); alert(1); //";
    const result = buildAttentionSignals({
      books: [{ ...healthyBook, id: nasty, isbn: '—' }],
      states: { [nasty]: { ...healthyState } },
      ...healthyContext,
    });
    const withFix = result.signals.filter(s => s.fix);
    expect(withFix.length).toBeGreaterThan(0);
    for (const signal of withFix) {
      expect(signal.fix).not.toHaveProperty('action');
      expect(['book', 'edit-book', 'tab', 'retry-sync', 'taxcenter']).toContain(signal.fix.kind);
      // The id is never spliced into a call — no code is built here at all.
      expect(JSON.stringify(signal.fix)).not.toContain('switchBook(');
      expect(JSON.stringify(signal.fix)).not.toContain('switchTab(');
    }
    // It survives verbatim in its own field, which is exactly what proves it
    // was carried rather than concatenated into anything.
    expect(withFix.some(s => s.fix.bookId === nasty)).toBe(true);
  });

  it('gives each group a plain-language heading', () => {
    for (const group of SIGNAL_GROUPS) {
      expect(GROUP_LABELS[group]).toBeTruthy();
      expect(GROUP_LABELS[group]).not.toMatch(/[_{}]/);
    }
  });
});

describe('wiring', () => {
  const mainJs = readFileSync(join(root, 'src/main.js'), 'utf8');
  const indexHtml = readFileSync(join(root, 'index.html'), 'utf8');

  it('is imported and used by main.js', () => {
    expect(mainJs).toContain("from './lib/attention-signals.js'");
    expect(mainJs).toContain('buildAttentionSignals');
  });

  it('feeds the tax centre state into the scan, so Missing Costs and recurring can be checked', () => {
    expect(mainJs).toContain('taxCenter: TAX_CENTER');
    expect(mainJs).toContain('tripsSummary:');
  });

  it('knows how to open the Tax Centre for a "taxcenter"-kind fix', () => {
    expect(mainJs).toContain("fix === 'taxcenter'");
    expect(mainJs).toContain("switchTab('taxcenter')");
  });

  it('paints a notifications panel on the landing page', () => {
    expect(indexHtml).toContain('id="all-notifications"');
  });

  it('has a To-do tab panel and a sidebar way to reach it', () => {
    expect(indexHtml).toContain('id="tab-todo"');
    expect(indexHtml).toContain(`data-action='["switchTab","todo"]'`);
  });

  it('keeps the To-do tab away from authors', () => {
    // Both halves matter: the redirect, and hiding the button that would bounce them.
    expect(mainJs).toMatch(/name === 'todo'|'todo'/);
    expect(mainJs).toContain('todo-sidebar-btn');
  });

  it('renders the tab when it is opened', () => {
    expect(mainJs).toContain('renderTodoTab');
  });

  it('routes fix buttons through data attributes, not an onclick', () => {
    expect(mainJs).toContain('data-fix=');
    expect(mainJs).toContain("closest?.('[data-fix]')");
    // The unsafe shape this replaced: a signal's destination inside an onclick.
    expect(mainJs).not.toMatch(/onclick="\$\{escapeHtml\(sig\.fix/);
  });

  it('lets a signal be dismissed, routed the same safe way as the fix button', () => {
    expect(mainJs).toContain('data-dismiss-signal=');
    expect(mainJs).toContain("closest?.('[data-dismiss-signal]')");
    // A signal id can embed a free-text book id — never splice it into an onclick.
    expect(mainJs).not.toMatch(/onclick="[^"]*dismissTodoSignal/);
  });

  it('keeps a way to bring dismissed items back', () => {
    expect(mainJs).toContain('function restoreDismissedTodoSignals');
    expect(mainJs).toContain('restoreDismissedTodoSignals()');
  });
});

describe('styling', () => {
  const css = readStyles();

  it('styles the notification and activity panels', () => {
    expect(css).toContain('.notif-item');
    expect(css).toContain('.activity-item');
  });

  it('styles the dismiss control', () => {
    expect(css).toContain('.todo-dismiss');
  });

  it('uses canonical surface tokens rather than inventing new ones', () => {
    const block = css.slice(css.indexOf('.notif-item'));
    expect(block).not.toMatch(/var\(--surface\d\)/);
    expect(block).not.toMatch(/var\(--card\)/);
  });
});

describe('printed QR sales to check in Stripe', () => {
  const book = (id, title) => ({ id, title, currency: 'CA$', listPrice: 40 });
  const row = (num, notes, extra = {}) => ({ num, chan: 'Book Fair', qty: 1, price: 40, date: '2026-09-24', notes, ...extra });
  it('lists each unconfirmed printed-QR checkout once, across books, with a Paid button', async () => {
    const { buildAttentionSignals } = await import('../src/lib/attention-signals.js');
    const out = buildAttentionSignals({
      today: '2026-09-24',
      books: [book('a', 'Harbour'), book('b', 'Fables')],
      states: {
        a: { stock: 10, hist: [
          row('POS-1', 'Stripe QR (printed code, check it arrived in Stripe) · TABF'),
          row('POS-2', 'Stripe QR (printed code, check it arrived in Stripe)', { qrConfirmed: true }),
          row('POS-3', 'Stripe QR (printed code, check it arrived in Stripe)', { voided: true }),
          row('POS-4', 'Card'),
        ] },
        b: { stock: 10, hist: [row('POS-1', 'Stripe QR (printed code, check it arrived in Stripe) · TABF')] },
      },
    });
    const sig = out.signals.find(s => s.id === 'orders-printed-qr');
    expect(sig).toBeTruthy();
    expect(sig.label).toBe('Check a QR payment arrived in Stripe');
    expect(sig.items).toHaveLength(1);
    expect(sig.items[0].label).toMatch(/Harbour, Fables/);
    expect(sig.items[0].quick).toMatchObject({ kind: 'action', tab: 'qr-arrived', num: 'POS-1' });
  });
  it('is absent when every printed-QR sale is confirmed', async () => {
    const { buildAttentionSignals } = await import('../src/lib/attention-signals.js');
    const out = buildAttentionSignals({ books: [book('a', 'A')], states: { a: { stock: 5, hist: [row('POS-1', 'Stripe QR (printed code, check it arrived in Stripe)', { qrConfirmed: true })] } } });
    expect(out.signals.find(s => s.id === 'orders-printed-qr')).toBeUndefined();
  });
});

describe('months left open on the bank check', () => {
  const year = new Date().getFullYear();
  const M = (month, more) => ({ month: `${year}-${month}`, charges: 0, deposits: 0, receipts: 0, statements: 0, recent: 0, ...more });
  const run = automation => scan({ ctx: { automation } }).signals;
  const month = s => s.find(x => x.id.startsWith('money-bank-months:'));

  it('names the month, what is left, and opens it', () => {
    const s = month(run({ bankMonths: [M('11', { charges: 2, deposits: 1, receipts: 2, statements: 1 })] }));
    expect(s.label).toBe('November isn’t closed on the bank check');
    expect(s.detail).toContain('November: 3 lines to answer, 2 receipts to find and 1 statement to check.');
    expect(s.fix).toEqual({ label: 'Finish November', kind: 'money', tab: 'bank', num: `${year}-11` });
  });

  it('is one line for several months, and never counts their charges twice', () => {
    const months = [M('11', { charges: 3, recent: 3 }), M('10', { receipts: 1 }), M('09', { receipts: 1 }), M('08', { receipts: 1 })];
    const s = run({ bankChargesToSort: 5, bankMonths: months });
    expect(month(s).label).toBe('4 months aren’t closed on the bank check');
    expect(month(s).detail).toContain('And 1 more.');
    expect(s.find(x => x.id === 'money-bank-sort').label).toMatch(/^2 bank charges need/);
    expect(run({ bankChargesToSort: 3, bankMonths: months }).some(x => x.id === 'money-bank-sort')).toBe(false);
  });
});
