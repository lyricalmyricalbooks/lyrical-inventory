import { describe, expect, it } from 'vitest';
import { printPage, printReceipt, printTiles } from '../src/lib/print-look.js';

describe('the pages the app prints', () => {
  it('writes every title, label and amount as text, never as markup', () => {
    const odd = '<x>&';
    const html = printPage({ title: odd, when: odd, about: odd, body: printTiles([{ label: odd, value: odd, note: odd }]) })
      + printReceipt({ when: odd, payment: odd, total: odd, lines: [{ title: odd, qty: 1, amount: odd }] });
    expect(html).not.toContain(odd);
    expect(html.match(/&lt;x&gt;&amp;/g)).toHaveLength(12);
  });

  it('turns the paper sideways only for a wide table', () => {
    expect(printPage({ title: 'Stock value', wide: true, body: '' })).toContain('size: landscape');
    expect(printPage({ title: 'Bank check', body: '' })).not.toContain('landscape');
  });

  it('says one copy, two copies', () => {
    const line = (qty) => printReceipt({ when: '', payment: '', total: '', lines: [{ title: 'A', qty, amount: '1' }] });
    expect(line(1)).toContain('1 copy<');
    expect(line(2)).toContain('2 copies<');
  });
});
