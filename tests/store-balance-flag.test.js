import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { storeBalanceSlug, storeBalanceComparison } from '../src/lib/consignment.js';
import { readStyles } from './helpers/styles.js';

const read = rel => fs.readFileSync(path.join(process.cwd(), rel), 'utf8').replace(/\r\n/g, '\n');

// A consignment store card keeps its own running totals, and the ledger below
// keeps the events those totals summarise. When the two drift apart the card
// showed a red "Unbalanced" chip whose only explanation lived in a `title`
// tooltip — which a tablet at a fair never shows and a keyboard never reaches.
// These cases pin the replacement: a pill button that opens an explainer naming
// the figure that actually disagrees.

describe('storeBalanceSlug', () => {
  it('passes a normal numeric store id straight through', () => {
    expect(storeBalanceSlug(1755600000000)).toBe('1755600000000');
  });

  it('escapes punctuation so the id is legal inside a DOM id', () => {
    expect(storeBalanceSlug('store 7')).toBe('store_32_7');
    expect(storeBalanceSlug('a.b')).toBe('a_46_b');
  });

  it('never collapses two different store ids onto one popover id', () => {
    // The failure this guards: both cards' buttons opening the same panel, so
    // one store's numbers explain the other's. A lossy "strip punctuation"
    // slug would map all three of these to "ab".
    const ids = ['a b', 'a-b', 'a.b', 'ab'];
    expect(new Set(ids.map(storeBalanceSlug)).size).toBe(ids.length);
  });

  it('still produces a usable id for a missing or empty id', () => {
    expect(storeBalanceSlug(undefined)).toBe('unknown');
    expect(storeBalanceSlug('')).toBe('unknown');
    expect(storeBalanceSlug(null)).toBe('unknown');
  });
});

describe('storeBalanceComparison', () => {
  const store = { sent: 20, sold: 6, returned: 2, outstanding: 12 };

  it('pairs every card figure with what the ledger adds up to', () => {
    const rows = storeBalanceComparison(store, { sent: 20, sold: 6, returned: 2, outstanding: 12 });
    expect(rows.map(r => r.key)).toEqual(['sent', 'sold', 'returned', 'outstanding']);
    expect(rows.every(r => r.off === false)).toBe(true);
    expect(rows.find(r => r.key === 'sold')).toMatchObject({ card: 6, ledger: 6 });
  });

  it('flags only the figures that actually disagree', () => {
    // A sale recorded on the card but never written into the ledger: sold and
    // outstanding drift, sent and returned are still fine.
    const rows = storeBalanceComparison(store, { sent: 20, sold: 5, returned: 2, outstanding: 13 });
    const off = rows.filter(r => r.off).map(r => r.key);
    expect(off).toEqual(['sold', 'outstanding']);
  });

  it('gives every row a plain-language label rather than a field name', () => {
    const labels = storeBalanceComparison(store, {}).map(r => r.label);
    expect(labels).toEqual([
      'Sent to the store',
      'Sold by the store',
      'Returned to you',
      'Still on their shelf',
    ]);
  });

  it('reads missing or nonsense figures as zero instead of rendering undefined', () => {
    const rows = storeBalanceComparison({}, undefined);
    expect(rows.every(r => r.card === 0 && r.ledger === 0 && r.off === false)).toBe(true);

    const [sent] = storeBalanceComparison({ sent: null }, { sent: '4' });
    expect(sent).toMatchObject({ card: 0, ledger: 4, off: true });
  });

  it('survives being handed no store at all', () => {
    expect(storeBalanceComparison(null, null)).toHaveLength(4);
  });
});

describe('store balance flag styling', () => {
  const css = readStyles();

  it('uses semantic tokens rather than raw colour values', () => {
    const block = css.slice(css.indexOf('/* ── STORE BALANCE FLAG'), css.indexOf('/* CONSIGNMENT PRESET STORE DIRECTORY'));
    expect(block).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
  });
});
