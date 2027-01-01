// Screens loaded on demand (src/lib/lazy-feature.js). Open Call is the first:
// it is a separate file in the build, reached through window stubs until it
// arrives, and must never be pulled back into the first download by a static
// import.
import { readScreen } from './helpers/features.js';
import { describe, it, expect, beforeAll, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { lazyFeature } from '../src/lib/lazy-feature.js';
import { OPEN_CALL_EXPORTS } from '../src/lib/opencall-handlers.js';
import { loadApp } from './helpers/load-app.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (rel) => fs.readFileSync(path.join(root, rel), 'utf8');

describe('lazyFeature', () => {
  const fakeModule = () => ({ greet: vi.fn(name => `hi ${name}`), other: vi.fn() });

  it('loads the module once, on the first call, and swaps the stubs for the real functions', async () => {
    const mod = fakeModule();
    const load = vi.fn(async () => mod);
    const target = {};
    const feature = lazyFeature(load, ['greet', 'other'], { target });
    Object.assign(target, feature.stubs);

    expect(load).not.toHaveBeenCalled();
    expect(feature.module()).toBeNull();

    await expect(target.greet('Ana')).resolves.toBe('hi Ana');
    expect(load).toHaveBeenCalledTimes(1);
    expect(target.greet).toBe(mod.greet);
    expect(target.other).toBe(mod.other);
    expect(feature.module()).toBe(mod);

    await feature.get();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('still lets a caller that awaits get() see the failure', async () => {
    const feature = lazyFeature(async () => { throw new Error('offline'); }, [], { target: {} });
    await expect(feature.get()).rejects.toThrow('offline');
  });

  it('runs a call in the same tick once the module is there', async () => {
    const mod = fakeModule();
    const feature = lazyFeature(async () => mod, ['greet'], { target: {} });
    expect(feature.call('greet', 'Bo')).toBeInstanceOf(Promise);
    await feature.get();
    expect(feature.call('greet', 'Bo')).toBe('hi Bo');
  });

  it('tries again after a failed load, such as being offline before the file was saved', async () => {
    const mod = fakeModule();
    const load = vi.fn()
      .mockRejectedValueOnce(new Error('Failed to fetch dynamically imported module'))
      .mockResolvedValueOnce(mod);
    const onError = vi.fn();
    const feature = lazyFeature(load, ['greet'], { target: {}, onError });

    // The tap resolves quietly; the person is told through onError.
    await expect(feature.call('greet', 'Cy')).resolves.toBeUndefined();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0][0].message).toMatch('Failed to fetch');
    expect(feature.module()).toBeNull();
    await expect(feature.call('greet', 'Cy')).resolves.toBe('hi Cy');
    expect(load).toHaveBeenCalledTimes(2);
  });
});

describe('Open Call loads on demand', () => {
  const ocSrc = readScreen('opencall');
  const entry = read('src/features/opencall.js');
  const exported = [
    ...[...entry.matchAll(/^export \{([^}]*)\}/gm)].flatMap((m) => m[1].split(',').map(s => s.trim()).filter(Boolean)),
    ...[...entry.matchAll(/^export (?:async )?function (\w+)/gm)].map((m) => m[1]),
  ];

  it('has a window stub for every function the module exports, and nothing else', () => {
    expect([...OPEN_CALL_EXPORTS].sort()).toEqual([...exported].sort());
  });

  it('is not imported statically from anywhere in src', () => {
    // A single `import … from './features/opencall.js'` would fold it back
    // into the first download. lib/opencall.js (the pure rules) is a different
    // module and fine to import.
    const target = path.join(root, 'src/features/opencall.js');
    const offenders = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) { walk(file); continue; }
        if (!file.endsWith('.js') || file === target) continue;
        for (const m of fs.readFileSync(file, 'utf8').matchAll(/\bfrom\s*'(\.[^']*)'/g)) {
          if (path.resolve(path.dirname(file), m[1]) === target) offenders.push(path.relative(root, file));
        }
      }
    };
    walk(path.join(root, 'src'));
    expect(offenders).toEqual([]);
  });

  describe('in the running app', () => {
    let app;
    beforeAll(async () => {
      app = await loadApp({});
    }, 30000);

    it('paints its tab from the first click, and swaps in the real handlers', async () => {
      // Whatever window.renderOpenCall is right now — the stub, or the real
      // function if start-up already fetched the screen — one call paints it.
      await app.window.renderOpenCall();
      expect(app.window.document.getElementById('opencall-body').innerHTML.trim()).not.toBe('');

      const mod = app.main.openCallScreen.module();
      expect(mod).not.toBeNull();
      expect(app.window.ocAdd).toBe(mod.ocAdd);
      expect(app.window.renderOpenCall).toBe(mod.renderOpenCall);
    });
  });
});

// Shipping, the Tax Centre and receipts are the app's largest parts. Each has a door (features/…-door.js), the only way in from
// anything that loads at start-up.
describe('Shipping, the Tax Centre and receipts load on demand', () => {
  it('are out of reach of every static import from the start-up file', () => {
    // A screen's own files (shipping-costs-edit.js beside shipping-costs.js) come with it.
    const lazy = ['src/features/shipping.js', 'src/features/shipping-costs.js', 'src/features/shipping-prices.js', 'src/features/shipping-ledger.js', 'src/features/postage-match.js', 'src/features/shippo-rates.js', 'src/features/customs.js', 'src/features/tracking-check.js', 'src/features/chitchats.js', 'src/features/canadapost-rates.js', 'src/features/canadapost-labels.js', 'src/features/shippo-labels.js', 'src/features/batch-shipping.js', 'src/features/label-refunds.js', 'src/features/shipping-form.js', 'src/features/order-prefill.js', 'src/features/address-check.js', 'src/features/parcel-size.js', 'src/features/ship-queue.js', 'src/features/shipping-followups.js', 'src/features/parcel-watch.js', 'src/features/postage-links.js', 'src/features/postage-import.js', 'src/features/postage-sweeps.js', 'src/features/taxcentre.js', 'src/features/tax-ledger.js', 'src/features/cost-drop.js', 'src/features/subscriptions.js', 'src/features/subscription-ideas.js', 'src/features/subscription-editor.js', 'src/features/trips.js', 'src/features/trip-report.js', 'src/features/pending-expenses.js', 'src/features/tax-connections.js', 'src/features/receipt-vault.js', 'src/features/cost-gaps.js', 'src/features/tax-preflight.js', 'src/features/cash-flow.js', 'src/features/receipts.js', 'src/features/email-receipt-read.js', 'src/features/email-receipt-state.js', 'src/features/email-receipts.js', 'src/features/expense-form.js', 'src/features/gmail-receipts.js', 'src/features/receipt-ai.js', 'src/features/receipt-batch.js', 'src/features/receipt-camera.js', 'src/features/receipt-export.js', 'src/features/receipt-files.js', 'src/features/receipt-folder.js', 'src/features/receipt-organizer.js', 'src/features/receipt-reclaim.js', 'src/features/receipt-review.js', 'src/features/receipt-scan.js', 'src/features/receipt-sweep.js'];
    const own = ['shipping-costs', 'canadapost-labels', 'email-receipts', 'receipt-batch', 'receipt-finder'];
    const isLazy = (f) => lazy.includes(f) || own.some((n) => f.startsWith(`src/features/${n}`));
    const seen = new Set();
    const visit = (file, via) => {
      if (seen.has(file) || !file.endsWith('.js') || !fs.existsSync(file)) return;
      seen.add(file);
      if (isLazy(path.relative(root, file))) throw new Error(`${path.relative(root, file)} is back in the first download, through ${via}`);
      const src = fs.readFileSync(file, 'utf8');
      for (const m of src.matchAll(/^(?:import|export)\b[^;'"(]*?(?:from\s*)?'(\.[^']*)'/gm)) visit(path.resolve(path.dirname(file), m[1]), path.relative(root, file));
    };
    visit(path.join(root, 'src/main.js'), 'the page');
    expect(seen.has(path.join(root, 'src/features/shipping-door.js'))).toBe(true);
    expect(seen.size).toBeGreaterThan(100);
  });

  describe('in the running app', () => {
    let app, names;
    beforeAll(async () => {
      app = await loadApp({});
      names = await import('../src/lib/lazy-screen-names.js');
    }, 30000);

    it.each([['shippingScreen', 'SHIPPING_WINDOW_NAMES', 12], ['taxCentre', 'TAX_CENTRE_WINDOW_NAMES', 9], ['receipts', 'RECEIPT_WINDOW_NAMES', 14]])('%s has every function its buttons and the other screens ask it for', (door, list, atLeast) => {
      const mod = app.main[door].module();
      expect(names[list].filter(n => typeof mod[n] !== 'function' || app.window[n] !== mod[n])).toEqual([]);

      // .call('name') and m.name(…) through the door: a misspelt one would only fail when pressed.
      const asked = new Set();
      const uses = new RegExp(`${door}\\.call\\('(\\w+)'|${door}\\.module\\(\\)\\?\\.(\\w+)|${door}\\.get\\(\\)\\.then\\(m => m\\.(\\w+)`, 'g');
      const walk = (dir) => {
        for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
          const file = path.join(dir, entry.name);
          if (entry.isDirectory()) walk(file);
          else if (file.endsWith('.js')) for (const m of fs.readFileSync(file, 'utf8').matchAll(uses)) asked.add(m[1] || m[2] || m[3]);
        }
      };
      walk(path.join(root, 'src'));
      expect(asked.size).toBeGreaterThanOrEqual(atLeast);
      expect([...asked].filter(n => mod[n] === undefined)).toEqual([]);
    });

    it('answers the named buttons of the AI keys', () => {
      expect([...names.TAX_CENTRE_ACTION_NAMES].sort()).toEqual(Object.keys(app.main.taxCentre.module().claudeSettingsActions).sort());
    });
  });
});

// The assistant and stock valuation load on demand too.
describe('the assistant and stock valuation load on demand', () => {
  const staticImporters = (rel) => {
    const target = path.join(root, rel);
    const offenders = [];
    const walk = (dir) => {
      for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
        const file = path.join(dir, entry.name);
        if (entry.isDirectory()) { walk(file); continue; }
        if (!file.endsWith('.js') || file === target) continue;
        for (const m of fs.readFileSync(file, 'utf8').matchAll(/\bfrom\s*'(\.[^']*)'/g)) {
          if (path.resolve(path.dirname(file), m[1]) === target) offenders.push(path.relative(root, file));
        }
      }
    };
    walk(path.join(root, 'src'));
    return offenders;
  };

  it('are not imported statically from anywhere in src', () => {
    expect(staticImporters('src/features/intel.js')).toEqual([]);
    expect(staticImporters('src/features/inventory-valuation.js')).toEqual([]);
    expect(staticImporters('src/features/sheets-simulator.js')).toEqual([]);
  });

  it('have a stub for every handler and named action they offer', async () => {
    const names = await import('../src/lib/lazy-screen-names.js');
    const intel = await import('../src/features/intel.js');
    const valuation = await import('../src/features/inventory-valuation.js');
    for (const n of names.INTEL_WINDOW_NAMES) expect(typeof intel[n], n).toBe('function');
    expect([...names.INTEL_ACTION_NAMES].sort()).toEqual(Object.keys(intel.intelActions).sort());
    for (const n of names.INVENTORY_VALUATION_WINDOW_NAMES) expect(typeof valuation[n], n).toBe('function');
  });

  describe('in the running app', () => {
    let app;
    beforeAll(async () => { app = await loadApp({}); }, 30000);

    it('paints the assistant from the first click and then uses the real handlers', async () => {
      await app.window.renderIntel();
      const mod = app.main.intelScreen.module();
      expect(mod).not.toBeNull();
      expect(app.window.sendIntelMessage).toBe(mod.sendIntelMessage);
    });

    it('opens stock valuation from the first click', async () => {
      await app.window.openInventoryValuationModal();
      const mod = app.main.inventoryValuationTools.module();
      expect(mod).not.toBeNull();
      expect(app.window.openInventoryValuationModal).toBe(mod.openInventoryValuationModal);
    });
  });
});
