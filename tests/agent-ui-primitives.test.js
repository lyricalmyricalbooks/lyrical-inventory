import { describe, it, expect } from 'vitest';
import {
  statusBadge,
  permissionTierBadge,
  humanizeFields,
  diffBlockHtml,
  stepLedgerHtml,
  emptyStateHtml,
} from '../src/agent/ui-primitives.js';

describe('agent ui-primitives', () => {
  describe('statusBadge', () => {
    it.each([
      ['verified', 'ok', '✓', 'Verified'],
      ['done', 'ok', '✓', 'Done'],
      ['ready', 'info', '•', 'Ready'],
      ['open', 'info', '•', 'Open'],
      ['pending', 'muted', '◷', 'Pending'],
      ['waiting', 'muted', '◷', 'Waiting'],
      ['Investigating', 'muted', '◷', 'Investigating'],
      ['draft', 'muted', '◷', 'Draft'],
      ['unknown', 'warn', '!', 'Unknown — verify first'],
      ['degraded', 'warn', '!', 'Degraded'],
      ['offline', 'warn', '!', 'Offline'],
      ['postponed', 'warn', '!', 'Postponed'],
      ['blocked', 'bad', '×', 'Blocked'],
      ['failed', 'bad', '×', 'Failed'],
      ['cancelled', 'bad', '×', 'Cancelled'],
    ])('renders %s with tone %s, aria-hidden icon, and default label', (kind, tone, icon, label) => {
      const html = statusBadge(kind);
      expect(html).toContain(`ag-badge ag-badge-${tone}`);
      expect(html).toContain(`aria-hidden="true">${icon}<`);
      expect(html).toContain(label);
    });

    it('uses and escapes custom labels', () => {
      const html = statusBadge('verified', 'Paid <in full> & "settled"');
      expect(html).toContain('ag-badge-ok');
      expect(html).toContain('Paid &lt;in full&gt; &amp; &quot;settled&quot;');
      expect(html).not.toContain('<in full>');
    });

    it('falls back to warning badge and escapes unrecognized or empty kinds', () => {
      const custom = statusBadge('<script>alert(1)</script>');
      expect(custom).toContain('ag-badge-warn');
      expect(custom).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
      expect(custom).not.toContain('<script>');

      const empty = statusBadge('');
      expect(empty).toContain('ag-badge-warn');
      expect(empty).toContain('Unknown — verify first');
    });

    it('guards against Object.prototype keys like toString and constructor', () => {
      for (const protoKey of ['toString', 'constructor']) {
        const html = statusBadge(protoKey);
        expect(html).toContain('ag-badge-warn');
        expect(html).toContain('aria-hidden="true">!<');
        expect(html).toContain(`<span class="ag-badge-label">${protoKey}</span>`);
      }
    });
  });

  describe('permissionTierBadge', () => {
    it.each([
      ['read', 'Read-only'],
      ['draft', 'Draft only'],
      ['separate-confirm', 'Separate confirmation'],
      ['locked', 'Locked period'],
    ])('renders %s tier with shape-coded icon and label', (tier, label) => {
      const html = permissionTierBadge(tier);
      expect(html).toContain(`data-tier="${tier}"`);
      expect(html).toContain('aria-hidden="true"');
      expect(html).toContain(label);
    });

    it('gives every permission tier a distinct shape glyph', () => {
      const glyphs = ['read', 'draft', 'separate-confirm', 'locked'].map((tier) => {
        const match = permissionTierBadge(tier).match(/aria-hidden="true">([^<]+)</);
        return match?.[1];
      });
      expect(new Set(glyphs).size).toBe(4);
    });

    it('falls back safely and escapes unknown tier values', () => {
      const html = permissionTierBadge('admin" onclick="x');
      expect(html).toContain('ag-badge-warn');
      expect(html).toContain('&quot; onclick=&quot;x');
      expect(html).not.toContain('onclick="x');
    });
  });

  describe('humanizeFields', () => {
    it('converts camelCase and snake_case keys to sentence-case labels and formats scalars', () => {
      const rows = humanizeFields({
        storeName: 'Bay Books',
        unit_cost: 12.5,
        qtyOrdered: 1200,
        isPaid: true,
        needsReview: false,
        emptyText: '',
        missing: undefined,
        cleared: null,
        _internalRev: 7,
        ignoredFn: () => {},
      });
      expect(rows).toEqual([
        { label: 'Store name', value: 'Bay Books' },
        { label: 'Unit cost', value: '12.5' },
        { label: 'Qty ordered', value: '1,200' },
        { label: 'Is paid', value: 'Yes' },
        { label: 'Needs review', value: 'No' },
      ]);
    });

    it('flattens 1-level nested plain objects and avoids raw JSON braces at deeper levels', () => {
      const rows = humanizeFields({
        billingAddress: {
          postalCode: 'H2X 1Y4',
          city: 'Montreal',
          nested: { floor: 2 },
        },
        tags: [{ code: 'fair' }, 'rush'],
      });
      expect(rows).toEqual([
        { label: 'Billing address · postal code', value: 'H2X 1Y4' },
        { label: 'Billing address · city', value: 'Montreal' },
        { label: 'Billing address · nested', value: 'Floor: 2' },
        { label: 'Tags', value: 'Code: fair, rush' },
      ]);
      const joined = rows.map((r) => `${r.label}:${r.value}`).join('|');
      expect(joined).not.toContain('{');
      expect(joined).not.toContain('}');
    });

    it('returns an empty array for non-object inputs', () => {
      expect(humanizeFields(null)).toEqual([]);
      expect(humanizeFields(undefined)).toEqual([]);
      expect(humanizeFields(['a', 'b'])).toEqual([]);
      expect(humanizeFields('text')).toEqual([]);
    });
  });

  describe('diffBlockHtml', () => {
    it('renders changed, added, and removed fields while skipping unchanged ones', () => {
      const html = diffBlockHtml({
        before: {
          vendor: 'Paper Co',
          amount: 42.5,
          qty: 2,
          oldNote: 'Draft',
          unchanged: 'Same',
        },
        after: {
          vendor: 'Paper Co <North>',
          amount: 55,
          qty: 2,
          category: 'Printing',
          unchanged: 'Same',
        },
        labelMap: {
          vendor: 'Supplier',
        },
        currency: 'CAD',
      });

      expect(html).toContain('class="ag-diff"');
      expect(html).toContain('ag-diff-row');
      expect(html).toContain('Supplier');
      expect(html).toContain('<del class="ag-diff-before">Paper Co</del>');
      expect(html).toContain('<strong class="ag-diff-after">Paper Co &lt;North&gt;</strong>');
      expect(html).toContain('<del class="ag-diff-before">CAD 42.50</del>');
      expect(html).toContain('<strong class="ag-diff-after">CAD 55.00</strong>');
      expect(html).toContain('Category');
      expect(html).toContain('Printing');
      expect(html).toContain('Old note');
      expect(html).toContain('<del class="ag-diff-before">Draft</del>');
      expect(html).not.toContain('Unchanged');
      expect(html).not.toContain('CAD 2.00');
      expect(html).not.toContain('{');
      expect(html).not.toContain('}');
    });

    it('formats symbol currencies directly before monetary values', () => {
      const html = diffBlockHtml({
        before: { unitCost: 4.5, qty: 10 },
        after: { unitCost: 5.25, qty: 12 },
        currency: 'CA$',
      });
      expect(html).toContain('CA$4.50');
      expect(html).toContain('CA$5.25');
      expect(html).toContain('<del class="ag-diff-before">10</del>');
      expect(html).toContain('<strong class="ag-diff-after">12</strong>');
    });

    it('handles nested objects, dotted labelMap keys, and XSS escaping with no JSON braces', () => {
      const html = diffBlockHtml({
        before: { shipping: { carrier: 'Canada Post', rate: 12 } },
        after: { shipping: { carrier: '<img src=x onerror=alert(1)>', rate: 14.5 } },
        labelMap: { 'shipping.carrier': 'Carrier choice' },
      });
      expect(html).toContain('Carrier choice');
      expect(html).toContain('&lt;img src=x onerror=alert(1)&gt;');
      expect(html).not.toContain('<img');
      expect(html).not.toContain('{');
      expect(html).not.toContain('}');
    });

    it('shows a calm message when there are no differences', () => {
      const html = diffBlockHtml({ before: { a: 1 }, after: { a: 1 } });
      expect(html).toContain('ag-diff');
      expect(html).toContain('No field changes');
    });
  });

  describe('stepLedgerHtml', () => {
    it('renders details ledger with step count, status badges, formatted durations, and escaped notes', () => {
      const html = stepLedgerHtml([
        { name: 'Check <b>ledger</b>', status: 'verified', durationMs: 42.4, note: 'All & clear' },
        { name: 'Export CSV', status: 'failed', durationMs: 1250, note: 'Timeout' },
      ]);
      expect(html).toContain('<details class="ag-ledger">');
      expect(html).toContain('<summary>2 steps</summary>');
      expect(html).toContain('ag-ledger-row');
      expect(html).toContain('ag-badge-ok');
      expect(html).toContain('ag-badge-bad');
      expect(html).toContain('Check &lt;b&gt;ledger&lt;/b&gt;');
      expect(html).toContain('All &amp; clear');
      expect(html).toContain('42 ms');
      expect(html).toContain('1.3 s');
      expect(html).not.toContain('<b>ledger</b>');
    });

    it('uses singular count for one step and handles empty steps', () => {
      expect(stepLedgerHtml([{ name: 'Load', status: 'done', durationMs: 999 }])).toContain('<summary>1 step</summary>');
      expect(stepLedgerHtml([{ name: 'Load', status: 'done', durationMs: 1000 }])).toContain('1.0 s');
      const empty = stepLedgerHtml([]);
      expect(empty).toContain('<details class="ag-ledger">');
      expect(empty).toContain('<summary>0 steps</summary>');
    });
  });

  describe('emptyStateHtml', () => {
    it('renders escaped title/body and preserves the optional action HTML slot', () => {
      const html = emptyStateHtml(
        'No <proposals> yet',
        'Checks & drafts will appear here.',
        '<button type="button" class="btn">Run check</button>',
      );
      expect(html).toContain('class="ag-empty"');
      expect(html).toContain('No &lt;proposals&gt; yet');
      expect(html).toContain('Checks &amp; drafts will appear here.');
      expect(html).toContain('<button type="button" class="btn">Run check</button>');
      expect(html).not.toContain('<proposals>');
    });

    it('omits empty body and action markup cleanly', () => {
      const html = emptyStateHtml('All caught up', '');
      expect(html).toContain('All caught up');
      expect(html).not.toContain('ag-empty-body');
      expect(html).not.toContain('ag-empty-actions');
    });
  });

  describe('diffBlockHtml explicit moneyKeys', () => {
    it('formats only keys listed in moneyKeys when supplied', () => {
      const html = diffBlockHtml({
        before: { totalItems: 2, shipping: { rate: 10 } },
        after: { totalItems: 5, shipping: { rate: 14.5 } },
        currency: 'CAD',
        moneyKeys: ['shipping.rate'],
      });
      expect(html).toContain('CAD 10.00');
      expect(html).toContain('CAD 14.50');
      expect(html).not.toContain('CAD 5.00');
      expect(html).toContain('>5<');
    });
  });
});
