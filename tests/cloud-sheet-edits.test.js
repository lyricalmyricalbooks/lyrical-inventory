import { expect, it, vi } from 'vitest';
import { loadApp, makeBook } from './helpers/load-app.js';
import { setRoutesCacheForTest } from '../src/lib/cloud-api.js';
import { cloud } from '../src/data/cloud.js';

it('queues sale corrections and voids without a legacy script URL', async () => {
  const book = makeBook({ id: 'bk' });
  const { main, window } = await loadApp({ books: [book] });
  expect(main.sheetsUrl).toBeFalsy();
  const write = vi.fn(async () => ({}));
  cloud.writeSheetsOutbox = write;
  setRoutesCacheForTest({ sheets: 'cloud' });
  const sale = { sheetsId: 'sale1', qty: 2, price: 12, shippingPaid: 4 };
  main.syncHistRowToSheets(sale, book, { shipping: false });
  window.syncHistoryVoidDeletion(sale, true, book);
  window.syncLedgerVoid({ sheetsId: 'store1' }, true, book);
  expect(write.mock.calls.map(([id, row]) => [id, row.type, row.action])).toEqual([
    ['sale1', 'order', undefined],
    ['sale1', 'order', 'delete'],
    ['sale1-shipping', 'shipping', 'delete'],
    ['store1', 'consignment', 'delete'],
  ]);
}, 30000);
