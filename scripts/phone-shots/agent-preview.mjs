#!/usr/bin/env node
/**
 * agent-preview.mjs — dev-only Playwright screenshot harness for the ENABLED
 * publisher Shop Agent workspace (light/dark × 375px/1280px).
 *
 * Uses a self-contained in-memory mock `app` and `window._fbAuth` strictly inside
 * this dev script — never weakens production auth or Test Profile isolation.
 *
 * Usage:
 *   node scripts/phone-shots/agent-preview.mjs [--out dir]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { chromium } from 'playwright-core';
import { chromeLaunchOptions } from '../chrome-path.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const [k, ...v] = a.replace(/^--/, '').split('=');
    return [k, v.join('=') || 'true'];
  }),
);
const outDir = path.resolve(ROOT, args.out || 'shots-agent');
fs.mkdirSync(outDir, { recursive: true });

const FIXTURE_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>Agent HQ Visual Preview</title>
  <style>
    body { margin: 0; font-family: var(--font-ui, system-ui, sans-serif); background: var(--surface-page); color: var(--content-primary); }
    .pub-shell .app-header {
      display: flex; align-items: center; justify-content: flex-end; gap: 8px;
      padding: 8px 16px; background: var(--ink); color: var(--on-inverse); min-height: 56px;
    }
    .pub-shell .app-header .preview-title { margin-right: auto; font-weight: 700; }
    .pub-shell .app-content { padding: 16px; max-width: 1120px; margin: 0 auto; }
    @media (max-width: 768px) {
      .pub-shell .app-header { display: grid; grid-template-columns: 44px minmax(0, 1fr) auto repeat(4, 44px); padding: 6px 8px; gap: 2px; }
      .pub-shell .app-header .preview-title { grid-column: 2; font-size: 15px; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
      .pub-shell .app-header #app-search-header-btn { grid-column: 6; width: 44px; height: 44px; padding: 0; justify-content: center; }
      .pub-shell .app-content { padding: 12px 12px calc(var(--mnav-h, 74px) + 16px); }
    }
    .badge-strip { display: flex; flex-wrap: wrap; gap: 16px; padding: 20px; background: var(--ink); color: var(--on-inverse); border-radius: var(--r3); }
    .badge-demo { display: flex; flex-direction: column; align-items: center; gap: 6px; font-size: 12px; }
  </style>
</head>
<body>
  <div class="pub-shell">
    <header class="app-header">
      <span class="preview-title">Lyricalmyrical</span>
      <button id="app-search-header-btn" class="btn ghost sys-target" type="button" aria-label="Search">⌕</button>
    </header>
    <main class="app-content">
      <section class="today-next-head" hidden></section>
      <section class="overview-rail" hidden></section>
      <section id="tab-intel" class="tab-panel active">
        <div id="intel-bulk" class="card" style="padding:12px;margin-top:12px;">Existing Intelligence &amp; bulk tools placeholder</div>
        <textarea id="intel-input" hidden></textarea>
      </section>
    </main>
  </div>
  <script type="module" src="/@agent-preview-entry.js"></script>
</body>
</html>`;

const FIXTURE_ENTRY = `
import '/src/styles/system.css';
import '/src/style.css';
import '/src/styles/theme-dark.css';
import '/src/styles/folio.css';
import { mount } from '/src/agent/desk.js';

const uid = 'preview-pub';
localStorage.setItem('lm-agent-owner', uid);
localStorage.setItem('lm-agent-enabled', '1');
localStorage.setItem('lm-agent-count:' + uid + ':2026-12-21', '14');

window._fbAuth = {
  currentUser: {
    uid,
    getIdToken: async () => 'mock-token',
  },
};

const sampleRecords = [
  {
    id: 'goal-1',
    kind: 'goal',
    name: 'Protect stock for Montreal Indie Fair',
    area: 'inventory',
    bookId: 'harbour',
    cadence: 'weekly',
    priority: 'urgent',
    status: 'active',
    deadline: '2027-01-18',
    followUpDate: '2027-01-04',
    success: '25 packable copies ready',
    summary: '14 copies available to pack today.',
    updated: Date.now() - 3600_000,
  },
  {
    id: 'op-unknown-1',
    opType: 'bookExpense',
    kind: 'receipt',
    name: 'Paper stock · Harbour Lights',
    status: 'unknown',
    expenseStatus: 'unknown',
    receiptStatus: 'saved',
    sheetExportStatus: 'pending',
    summary: 'Save timed out while writing expense — verify before retrying.',
    updated: Date.now() - 1800_000,
    dirty: true,
  },
  {
    id: 'mail-1',
    kind: 'finding',
    source: 'mail',
    name: 'Scheduled email check',
    status: 'open',
    receipts: 3,
    deliveries: 2,
    openCall: 1,
    through: Date.now() - 900_000,
    summary: '3 receipt threads, 2 delivery threads, 1 Open Call update.',
    updated: Date.now() - 900_000,
  },
  {
    id: 'case-harbour-2026-12-01',
    kind: 'stock-case',
    bookId: 'harbour',
    caseId: 'case-harbour-2026-12-01',
    name: 'Stock case · Harbour Lights',
    status: 'pickup_promised',
    openedAt: '2026-12-01T10:00:00Z',
    history: [
      { type: 'pickup_promised', note: 'Bay Books promised 3 copies back', at: '2026-12-05T14:00:00Z' },
      { type: 'delivery_slipped', note: 'Printer slipped to 2027-01-10', at: '2026-12-12T09:30:00Z' },
    ],
    summary: 'Status: pickup_promised',
    updated: Date.now() - 7200_000,
  },
  {
    id: 'pg-1',
    kind: 'proposal-graph',
    name: 'Linked consignment invoice · Bay Books',
    summary: 'Linked consignment invoice · Bay Books',
    status: 'open',
    stockDeltasByBook: { harbour: -3 },
    moneyDeltasByCurrency: { CAD: 75 },
    items: [
      {
        id: 'sale-1',
        kind: 'consignmentMove',
        status: 'selected',
        effectiveStatus: 'selected',
        sources: ['st-bay'],
        before: { shelf: 8, sold: 2 },
        after: { shelf: 5, sold: 5 },
      },
      {
        id: 'inv-1',
        kind: 'invoice',
        ownerBookId: 'harbour',
        currency: 'CAD',
        sensitiveKind: 'message',
        status: 'selected',
        effectiveStatus: 'selected',
        sources: ['sale-1'],
        before: null,
        after: { num: 'INV-HARBOU-2026-009', total: 75 },
      },
    ],
    blockedReasons: {},
    updated: Date.now() - 1200_000,
  },
];

const store = new Map(sampleRecords.map((r) => [r.id, r]));
const listeners = new Set();

window.agentCloud = {
  watch: () => () => {},
  save: async (rec) => {
    store.set(rec.id, { ...rec, updated: Date.now() });
    for (const fn of listeners) fn([...store.values()]);
  },
  loadAll: async () => [...store.values()],
  verifyBookExpense: async () => ({ found: false, state: 'unknown' }),
};

const books = {
  harbour: { id: 'harbour', title: 'Harbour Lights', currency: 'CAD', maxPrint: 60, authorStock: 6, listPrice: 25, threshold: 8, productionCost: 200 },
  desert: { id: 'desert', title: 'Desert Notes', currency: 'USD', maxPrint: 40, authorStock: 4, listPrice: 22, threshold: 6, productionCost: 150 },
};
const states = {
  harbour: {
    hist: [
      { id: 's1', date: '2026-11-12', chan: 'Website', qty: 2, price: 25, tax: 2.5, num: 'WEB-901' },
      { id: 's2', date: '2026-11-08', chan: 'Book Fair', event: 'Montreal Fair', qty: 5, price: 25, tax: 6.25, num: 'FAIR-01' },
    ],
    expenses: [{ id: 'e1', date: '2026-11-04', cat: 'Printing', desc: 'Short run', amount: 80, tax: 4, currency: 'CAD', receipt: '' }],
    stores: [{ id: 'st-bay', name: 'Bay Books', sent: 10, sold: 2, returned: 0, shelf: 8 }],
    ledger: [],
    invoices: [],
    fairHistory: [{ id: 'mt-fair', name: 'Summer Fair', decisionDate: '2026-08-01', eventDate: '2026-08-15', actualShortage: true }],
  },
  desert: {
    hist: [{ id: 'd1', date: '2026-11-15', chan: 'Website', qty: 3, price: 22, tax: 0, num: 'WEB-910' }],
    expenses: [{ id: 'de1', date: '2026-11-10', cat: 'Postage', desc: 'US mailer', amount: 18, currency: 'USD', receipt: 'local://d.pdf' }],
    stores: [],
    ledger: [],
    invoices: [],
  },
};

const mockApp = {
  allowed: () => true,
  ready: () => true,
  context: () => ({
    books,
    states,
    today: '2026-12-21',
    activeBook: 'harbour',
    input: {
      books: Object.values(books),
      states,
      today: '2026-12-21',
      sheets: { connected: true, deployedVersion: 'v68', expectedVersion: 'v68' },
      sync: { online: true, pending: 0, failed: false },
      automation: { syncConflicts: 1 },
      taxCenter: { businessExpenses: [] },
      openCall: [{ bookId: 'harbour', bookTitle: 'Harbour Lights', waiting: 2 }],
    },
  }),
  monthEndFeeds: () => ({
    systemBackups: [{ id: 'sb-1', dayKey: '2026-12-18', createdAt: Date.now() - 3 * 86400_000 }],
    fxHistory: { 'USD_CAD@2026-11-15': 1.39 },
    bigCartelOrdersCache: JSON.stringify({ orders: [{ id: 'bc-1', num: 'BC-101', date: '2026-11-16', currency: 'CAD', total: 25 }] }),
    stripeFeesReport: JSON.stringify({ version: 1, years: [2025] }),
    authorSubmissions: { harbour: { sales: { a1: {} }, expenses: {} } },
    syncConflictCount: 1,
  }),
  intel: () => ({
    intelContext: () => ({ books, states }),
    intelBatchHtml: () => '<p>Draft edit batch</p>',
    sendIntelMessage: async () => {},
    stopIntelTurn: () => {},
    onApprovals: () => () => {},
    stageAgentBatch: () => {},
    dismissIntelProposal: () => {},
  }),
  switchTab: () => {},
  switchBook: () => {},
  openTodoItem: () => {},
  openFairKitModal: () => {},
  sheets: () => '',
  hasSheets: () => true,
  isFirestoreBook: () => true,
  bankData: () => null,
  saveReceipt: async () => ({ ok: true }),
  exportExpenseRow: async () => ({ ok: true }),
  onExpenseSaved: () => {},
  quick: async () => ({ _quickLogState: { phase: 'idle' } }),
  showToast: () => {},
};

// Seed local IndexedDB/memory records cleanly so desk.js renders immediately
window.__previewMount = async () => {
  const indexedMockDb = {
    list: () => [...store.values()],
    save: async (rec) => {
      store.set(rec.id, { ...rec, updated: Date.now() });
    },
    acceptRemote: async () => {},
  };
  void indexedMockDb;
  await mount(mockApp);
  for (const r of sampleRecords) {
    try { await window.agentCloud.save(r); } catch {}
  }
  window.__previewReady = true;
};
window.__previewMount();
`;

const server = await createServer({
  root: ROOT,
  configFile: false,
  optimizeDeps: { entries: [] },
  plugins: [
    {
      name: 'agent-preview-virtual',
      configureServer(srv) {
        srv.middlewares.use('/agent-preview.html', (_req, res) => {
          res.setHeader('Content-Type', 'text/html');
          res.end(FIXTURE_HTML);
        });
      },
      resolveId(id) {
        if (id === '/@agent-preview-entry.js') return '\0agent-preview-entry.js';
      },
      load(id) {
        if (id === '\0agent-preview-entry.js') return FIXTURE_ENTRY;
      },
    },
  ],
  server: { port: 5211, strictPort: false },
});
await server.listen();
const base = new URL('/agent-preview.html', server.resolvedUrls?.local?.[0] || 'http://localhost:5211/').href;
const browser = await chromium.launch(chromeLaunchOptions());

try {
  for (const theme of ['light', 'dark']) {
    for (const width of [375, 1280]) {
      const tag = `${theme}-${width}`;
      const dir = path.join(outDir, tag);
      fs.mkdirSync(dir, { recursive: true });
      const ctx = await browser.newContext({ viewport: { width, height: 844 } });
      const page = await ctx.newPage();
      await page.goto(base, { waitUntil: 'networkidle' });
      await page.evaluate((t) => document.documentElement.setAttribute('data-theme', t), theme);
      await page.waitForFunction(() => window.__previewReady === true, { timeout: 10000 });
      await page.waitForTimeout(300);

      // 1. Assistant + open drawer
      await page.evaluate(() => window.shopAgent?.open());
      await page.waitForTimeout(200);
      await page.screenshot({ path: path.join(dir, '01-drawer.png'), fullPage: false });
      await page.evaluate(() => document.querySelector('.ag-drawer [data-agent="close"]')?.click());
      await page.waitForTimeout(150);

      const goToPage = async (key) => {
        if (width <= 768) {
          await page.selectOption('#ag-view', key);
        } else {
          await page.click(`[data-agent="page"][data-key="${key}"]`);
        }
      };

      // 2. Approvals + stock panel (open drawer -> More checks -> Inventory so stock-panel renders)
      await page.evaluate(() => window.shopAgent?.open());
      await page.waitForTimeout(100);
      await page.evaluate(() => {
        const more = document.querySelector('.ag-drawer details[data-fold="drawer-more"]');
        if (more) more.open = true;
        document.querySelector('.ag-drawer [data-agent="inspect"][data-key="inventory"]')?.click();
      });
      await page.waitForTimeout(250);
      await page.screenshot({ path: path.join(dir, '02-approvals-stock.png'), fullPage: true });

      // 2b. Trigger Month-end review panel
      const meBtn = page.locator('[data-agent="month-end"]');
      if (await meBtn.count()) {
        await meBtn.click();
        await page.waitForTimeout(400);
        await page.screenshot({ path: path.join(dir, '03-month-end.png'), fullPage: false });
      }

      // 3. Activity
      await goToPage('activity');
      await page.waitForTimeout(200);
      await page.screenshot({ path: path.join(dir, '04-activity.png'), fullPage: true });

      // 4. Settings
      await goToPage('settings');
      await page.waitForTimeout(200);
      await page.screenshot({ path: path.join(dir, '05-settings.png'), fullPage: false });

      // 5. Header trigger badge states (1, 99+, 99+ + !)
      await page.evaluate(() => {
        const header = document.querySelector('.app-header');
        const old = document.getElementById('ag-badge-demo');
        if (old) old.remove();
        const strip = document.createElement('div');
        strip.id = 'ag-badge-demo';
        strip.className = 'badge-strip';
        const states = [
          ['1 pending', '<span class="ag-trigger-count" aria-hidden="true">1</span>'],
          ['99+ pending', '<span class="ag-trigger-count" aria-hidden="true">99+</span>'],
          ['99+ & unknown', '<span class="ag-trigger-count" aria-hidden="true">99+</span><span class="ag-trigger-dot" aria-hidden="true">!</span>'],
        ];
        for (const [label, inner] of states) {
          const wrap = document.createElement('div');
          wrap.className = 'badge-demo';
          wrap.innerHTML = `<button type="button" class="btn ghost sys-target ag-trigger">${inner}</button><span>${label}</span>`;
          strip.append(wrap);
        }
        header.after(strip);
      });
      await page.waitForTimeout(150);
      await page.locator('#ag-badge-demo').screenshot({ path: path.join(dir, '06-badges.png') });

      await ctx.close();
      console.log(`Captured ${tag}`);
    }
  }
} finally {
  await browser.close();
  await server.close();
}
