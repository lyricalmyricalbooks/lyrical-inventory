// Labels bought on Shippo's own website turning up here on their own. These
// cover the wiring around lib/carriers/shippo-watch.js: the poll gates, the headless
// import path, the automatic linking, and the card that reports it.
import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { appSource, buildHarness } from './helpers/extract-decl.js';
import {
  pushAppAlert,
  dismissAppAlert,
  appAlertEntries,
  clearAppAlerts,
} from '../src/lib/app-alert.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const indexContent = fs.readFileSync(path.resolve(__dirname, '../index.html'), 'utf8');

describe('asking Shippo again without being told to', () => {
  function watchHarness({ key = 'shippo_live_x', online = true, hidden = false, result = { imported: 0 }, backoff = 0 } = {}) {
    const seen = { imports: [], alerts: [], health: [], intervals: [] };
    const harness = buildHarness({
      names: ['SHIPPO_WATCH_INTERVAL_MS', 'refreshShippoLabelsIfDue'],
      deps: {
        TAX_CENTER: { settings: key ? { shippoKey: key } : {} },
        navigator: { onLine: online },
        document: { visibilityState: hidden ? 'hidden' : 'visible' },
        dueForShippoCheck: (opts) => {
          seen.intervals.push(opts.intervalMs);
          return opts.configured && opts.online && opts.visible && !opts.busy;
        },
        importShippoShippingFromApi: async (opts) => {
          seen.imports.push(opts);
          if (result instanceof Error) throw result;
          return result;
        },
        showShippoLabelAlert: (r) => { seen.alerts.push(r); },
        // The real ones, from lib/watch-schedule.js — the shared scheduler both
        // watches now read their browser state and their interval through.
        browserWatchState: () => ({ online, visible: !hidden }),
        effectiveInterval: (base, backoffMs) => Math.max(base, backoffMs || 0),
        integrationBackoffMs: () => backoff,
        noteIntegrationSuccess: (id) => { seen.health.push(['ok', id]); },
        noteIntegrationFailure: (id, error) => { seen.health.push(['fail', id, error.message]); },
        console: { warn() {} },
      },
      moduleState: 'let _shippoLastCheckAt = 0;\nlet _shippoChecking = false;',
      returns: '{ refreshShippoLabelsIfDue }',
    });
    return { ...harness, seen };
  }

  it('reads one page and skips the money sweeps', async () => {
    // The steady state has to stay a single request, or a five-minute check
    // becomes three paged sweeps of the whole account.
    const { refreshShippoLabelsIfDue, seen } = watchHarness();
    await refreshShippoLabelsIfDue();
    expect(seen.imports).toEqual([{
      silent: true, maxPages: 1, skipInvoices: true, skipRefunds: true,
    }]);
  });

  it('says nothing when nothing new was bought', async () => {
    const { refreshShippoLabelsIfDue, seen } = watchHarness({ result: { imported: 0 } });
    await refreshShippoLabelsIfDue();
    expect(seen.alerts).toEqual([]);
  });

  it('raises the card when labels arrived', async () => {
    const { refreshShippoLabelsIfDue, seen } = watchHarness({
      result: { imported: 2, autoLinked: 1, needsReview: 1 },
    });
    await refreshShippoLabelsIfDue();
    expect(seen.alerts).toEqual([{ imported: 2, autoLinked: 1, needsReview: 1 }]);
  });

  it('does not ask when no Shippo key is configured', async () => {
    const { refreshShippoLabelsIfDue, seen } = watchHarness({ key: '' });
    expect(await refreshShippoLabelsIfDue()).toBeNull();
    expect(seen.imports).toEqual([]);
  });

  it('does not ask while offline or while the tab is hidden', async () => {
    const offline = watchHarness({ online: false });
    await offline.refreshShippoLabelsIfDue();
    expect(offline.seen.imports).toEqual([]);

    const hidden = watchHarness({ hidden: true });
    await hidden.refreshShippoLabelsIfDue();
    expect(hidden.seen.imports).toEqual([]);
  });

  it('swallows a failed check instead of interrupting the publisher', async () => {
    const { refreshShippoLabelsIfDue, seen } = watchHarness({ result: new Error('offline') });
    expect(await refreshShippoLabelsIfDue()).toBeNull();
    expect(seen.alerts).toEqual([]);
  });

  it('records the outcome instead of throwing it away', async () => {
    // This used to end at console.warn, on the belief that the sync chip
    // already reported a dead connection — it does not.
    const ok = watchHarness();
    await ok.refreshShippoLabelsIfDue();
    expect(ok.seen.health).toEqual([['ok', 'shippo']]);

    const bad = watchHarness({ result: new Error('Shippo API error 401') });
    await bad.refreshShippoLabelsIfDue();
    expect(bad.seen.health).toEqual([['fail', 'shippo', 'Shippo API error 401']]);
  });

  it('waits longer between checks while Shippo keeps refusing', async () => {
    const healthy = watchHarness();
    await healthy.refreshShippoLabelsIfDue();
    expect(healthy.seen.intervals[0]).toBe(5 * 60 * 1000);

    const failing = watchHarness({ backoff: 40 * 60 * 1000 });
    await failing.refreshShippoLabelsIfDue();
    expect(failing.seen.intervals[0]).toBe(40 * 60 * 1000);
  });

  it('releases the busy flag after a failure, so the next check can run', async () => {
    const { refreshShippoLabelsIfDue, seen } = watchHarness({ result: new Error('offline') });
    await refreshShippoLabelsIfDue();
    await refreshShippoLabelsIfDue();
    expect(seen.imports).toHaveLength(2);
  });
});

describe('the shared alert corner', () => {
  it('holds both cards so neither lands on top of the other', () => {
    expect(indexContent).toContain('id="app-alert-region"');
    expect(indexContent).toContain('id="app-alert-stack"');
    // The shipped order card still exists, now inside the region.
    expect(indexContent).toContain('id="new-order-alert"');
    const region = indexContent.slice(
      indexContent.indexOf('id="app-alert-region"'),
      indexContent.indexOf('<!-- Styled confirm dialog'),
    );
    expect(region).toContain('id="new-order-alert"');
    expect(region).toContain('id="app-alert-stack"');
  });

  it('starts the label watch once the catalogue has loaded', () => {
    expect(appSource).toContain('startShippoLabelWatch();');
  });
});

describe('the alert stack itself', () => {
  const entry = (id, patch = {}) => ({ id, icon: '🏷️', title: `${id} title`, detail: 'detail', ...patch });

  it('keeps several pieces of news at once', () => {
    clearAppAlerts();
    pushAppAlert(entry('orders'));
    pushAppAlert(entry('shippo-labels'));
    expect(appAlertEntries().map(e => e.id)).toEqual(['orders', 'shippo-labels']);
  });

  it('updates what it already said rather than stacking a duplicate', () => {
    // These come from checks that repeat every few minutes.
    clearAppAlerts();
    pushAppAlert(entry('shippo-labels', { title: '1 label imported' }));
    pushAppAlert(entry('shippo-labels', { title: '3 labels imported' }));
    const entries = appAlertEntries();
    expect(entries).toHaveLength(1);
    expect(entries[0].title).toBe('3 labels imported');
  });

  it('removes only the entry that was dismissed', () => {
    clearAppAlerts();
    pushAppAlert(entry('orders'));
    pushAppAlert(entry('shippo-labels'));
    dismissAppAlert('shippo-labels');
    expect(appAlertEntries().map(e => e.id)).toEqual(['orders']);
  });

  it('refuses an entry with nothing to say', () => {
    clearAppAlerts();
    expect(pushAppAlert({ id: 'x' })).toBeNull();
    expect(pushAppAlert({ title: 'no id' })).toBeNull();
    expect(appAlertEntries()).toEqual([]);
  });

  it('survives being dismissed with junk', () => {
    clearAppAlerts();
    pushAppAlert(entry('orders'));
    dismissAppAlert('');
    dismissAppAlert(null);
    expect(appAlertEntries()).toHaveLength(1);
  });
});

describe('the worklist can clear its own backlog', () => {
  it('offers linking beside the existing dismiss-all', () => {
    // Both controls moved with the review into the Review inbox.
    expect(indexContent).toContain('data-ri-action="linkCertain"');
    expect(appSource).toContain('async function clearShippingReconciliationList');
  });

  it('records an automatic link as automatic, never as the publisher’s', () => {
    expect(appSource).toContain("writeShippingLink(expense, orderNumber, 'recipient-auto')");
  });
});
