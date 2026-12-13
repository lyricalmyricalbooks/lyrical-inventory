import { describe, it, expect } from 'vitest';
import { appSource } from './helpers/extract-decl.js';
import {
  describeInvoiceAvailability,
  isExpiringLabelUrl,
  isLabelUrlExpired,
  labelUrlExpiry,
  shippoTxIdFromRef,
  invoiceIndexByTransaction,
  isSettledRefund,
  isoDate,
  parseInvoice,
  parseInvoiceItem,
  parseRefund,
  refundExpense,
  shippoInvoicePageUrl,
  attachInvoiceReceipts,
  isShippoInvoiceReceipt,
  matchShippoReceiptDraftToExpenses,
  shippoLabelCandidates,
  isCrossCurrencyAmountPlausible,
  attachLocalShippoFiles,
} from '../src/lib/carriers/shippo-invoices.js';

describe('parsing invoices from a beta API', () => {
  it('reads the documented shape', () => {
    const inv = parseInvoice({
      object_id: 'inv_1', invoice_date: '2026-08-01T10:00:00Z',
      total: '124.50', currency: 'USD', status: 'PAID',
      period_start: '2026-07-25', period_end: '2026-08-01',
    });
    expect(inv).toMatchObject({
      id: 'inv_1', date: '2026-08-01', total: 124.5, currency: 'USD', status: 'PAID',
      periodStart: '2026-07-25', periodEnd: '2026-08-01',
    });
  });

  it('accepts alternative field names, since the contract may change', () => {
    // The endpoint is beta; the app must not break the moment a field is renamed.
    const inv = parseInvoice({ id: 'inv_2', created: '2026-08-02', amount: 10, currency_code: 'cad' });
    expect(inv).toMatchObject({ id: 'inv_2', date: '2026-08-02', total: 10, currency: 'CAD' });
  });

  it('returns null rather than throwing on an unrecognisable shape', () => {
    expect(parseInvoice(null)).toBeNull();
    expect(parseInvoice({})).toBeNull();
    expect(parseInvoice('nonsense')).toBeNull();
    expect(parseInvoice({ total: 5 })).toBeNull();
  });

  it('defaults a missing currency rather than producing undefined', () => {
    expect(parseInvoice({ object_id: 'x' }).currency).toBe('USD');
  });

  it('strips currency symbols out of a string total', () => {
    expect(parseInvoice({ object_id: 'x', total: '$1,234.56' }).total).toBe(1234.56);
  });
});

describe('invoice items tie a charge to a label', () => {
  it('reads the transaction it billed', () => {
    const item = parseInvoiceItem({
      object_id: 'it_1', invoice: 'inv_1', transaction: 'tx_9', amount: '13.93', currency: 'CAD',
    });
    expect(item).toMatchObject({ invoiceId: 'inv_1', transactionId: 'tx_9', amount: 13.93 });
  });

  it('indexes items by transaction for the join back to an expense', () => {
    const idx = invoiceIndexByTransaction([
      { object_id: 'a', invoice: 'inv_1', transaction: 'tx_1', amount: 1 },
      { object_id: 'b', invoice: 'inv_1', transaction: 'tx_2', amount: 2 },
      { object_id: 'c', invoice: 'inv_1' }, // no transaction — not indexable
    ]);
    expect(idx.size).toBe(2);
    expect(idx.get('tx_2').amount).toBe(2);
  });

  it('accepts already-parsed items without double-parsing', () => {
    const idx = invoiceIndexByTransaction([{ transactionId: 'tx_5', amount: 5, invoiceId: 'inv_1' }]);
    expect(idx.get('tx_5').amount).toBe(5);
  });

  it('ignores junk instead of throwing', () => {
    expect(invoiceIndexByTransaction([null, 'x', {}, undefined]).size).toBe(0);
    expect(invoiceIndexByTransaction(undefined).size).toBe(0);
  });
});

describe('refunds', () => {
  const original = {
    ref: 'shippo:tx_1', desc: 'Shippo shipping label #123', cat: 'Shipping & Postage',
    currency: 'USD', amount: 12.5, origCurrency: 'USD', origAmount: 12.5,
    fxRate: 1.37, baseAmount: 17.13, date: '2026-07-01',
  };

  it('reads a refund and the transaction it reverses', () => {
    const r = parseRefund({ object_id: 'rf_1', transaction: 'tx_1', status: 'SUCCESS', object_created: '2026-07-05' });
    expect(r).toMatchObject({ id: 'rf_1', transactionId: 'tx_1', status: 'SUCCESS', date: '2026-07-05' });
  });

  it('only counts refunds that actually returned money', () => {
    expect(isSettledRefund({ status: 'SUCCESS' })).toBe(true);
    expect(isSettledRefund({ status: 'PENDING' })).toBe(false);
    expect(isSettledRefund({ status: 'ERROR' })).toBe(false);
    expect(isSettledRefund(null)).toBe(false);
  });

  it('cancels the original expense exactly, in every column', () => {
    // The bug this fixes: a refunded label stayed in the ledger at full price,
    // overstating postage and understating profit.
    const r = parseRefund({ object_id: 'rf_1', transaction: 'tx_1', status: 'SUCCESS', object_created: '2026-07-05' });
    const entry = refundExpense(r, original, 42);
    expect(entry.amount).toBe(-12.5);
    expect(entry.origAmount).toBe(-12.5);
    // Mirrored, not recomputed — a different rate would leave a permanent drift.
    expect(entry.baseAmount).toBe(-17.13);
    expect(entry.fxRate).toBe(1.37);
    expect(entry.ref).toBe('shippo-refund:rf_1');
    expect(entry.refundOf).toBe('shippo:tx_1');
    expect(entry.cat).toBe('Shipping & Postage');
  });

  it('nets to zero against the original', () => {
    const r = { id: 'rf_1', transactionId: 'tx_1', status: 'SUCCESS', date: '2026-07-05' };
    const entry = refundExpense(r, original);
    expect(entry.amount + original.amount).toBe(0);
    expect(entry.baseAmount + original.baseAmount).toBe(0);
  });

  it('handles an original with no converted amount', () => {
    const entry = refundExpense({ id: 'r', transactionId: 't', date: '2026-01-01' }, { ...original, baseAmount: null });
    expect(entry.baseAmount).toBeNull();
  });

  it('refuses to build an entry with nothing to reverse', () => {
    expect(refundExpense(null, original)).toBeNull();
    expect(refundExpense({ id: 'r' }, null)).toBeNull();
    expect(refundExpense({ id: 'r' }, { ...original, amount: 0, origAmount: 0 })).toBeNull();
  });
});

describe('label links expire — verified against a real transaction', () => {
  // Taken from the live account: transaction created 2026-04-03T21:30:24Z,
  // signature expiring 2027-04-03T21:30:27Z. One year to the second. A label
  // URL stored in the ledger therefore dies on its own first birthday, well
  // inside the six years of records the CRA expects.
  const REAL = 'https://deliver.goshippo.com/3ac1ecda2e9745a4a2e5ff5cb10456b4.pdf?Expires=1806787827&Signature=abc~def&Key-Pair-Id=APKAJRICFXQ2S4YUQRSQ';

  it('recognises a signed label link', () => {
    expect(isExpiringLabelUrl(REAL)).toBe(true);
    expect(isExpiringLabelUrl('https://firebasestorage.googleapis.com/x.pdf')).toBe(false);
    expect(isExpiringLabelUrl('https://deliver.goshippo.com/x.pdf')).toBe(false); // no Expires
  });

  it('reads the expiry, one year after the label was created', () => {
    expect(labelUrlExpiry(REAL).toISOString()).toBe('2027-04-03T21:30:27.000Z');
  });

  it('knows whether a stored link still works', () => {
    expect(isLabelUrlExpired(REAL, new Date('2026-08-14T00:00:00Z'))).toBe(false);
    expect(isLabelUrlExpired(REAL, new Date('2027-06-01T00:00:00Z'))).toBe(true);
  });

  it('recovers the transaction id so a fresh link can be minted', () => {
    // This is what makes the fix possible with no data migration — every
    // imported Shippo expense already carries its transaction id.
    expect(shippoTxIdFromRef('shippo:3ac1ecda2e9745a4a2e5ff5cb10456b4'))
      .toBe('3ac1ecda2e9745a4a2e5ff5cb10456b4');
    expect(shippoTxIdFromRef('shippo-refund:abc')).toBe('');
    expect(shippoTxIdFromRef('manual-entry')).toBe('');
    expect(shippoTxIdFromRef(null)).toBe('');
  });

  it('returns nothing rather than throwing on a non-label URL', () => {
    expect(labelUrlExpiry('not a url')).toBeNull();
    expect(isLabelUrlExpired('not a url')).toBe(false);
  });
});

describe('degrading when invoices are unavailable', () => {
  it('explains a 404 as "not on this account" and points at the dashboard', () => {
    // Beta endpoint: unavailable is an expected outcome, not a fault.
    const msg = describeInvoiceAvailability(404);
    expect(msg).toMatch(/Settings → Account → Billing/);
    expect(msg).not.toMatch(/error/i);
  });

  it('explains an auth failure differently from a missing endpoint', () => {
    expect(describeInvoiceAvailability(403)).toMatch(/token/i);
    expect(describeInvoiceAvailability(401)).toMatch(/token/i);
  });

  it('reassures that labels still imported on any other failure', () => {
    expect(describeInvoiceAvailability(500)).toMatch(/labels were imported as usual/i);
  });
});

describe('isoDate', () => {
  it('normalises timestamps and passes through plain dates', () => {
    expect(isoDate('2026-08-01T10:00:00Z')).toBe('2026-08-01');
    expect(isoDate('2026-08-01')).toBe('2026-08-01');
  });

  it('returns empty for junk rather than an Invalid Date', () => {
    expect(isoDate('nonsense')).toBe('');
    expect(isoDate('')).toBe('');
    expect(isoDate(null)).toBe('');
  });
});

describe('wiring', () => {
  it('imports refunds and invoices in the Shippo import', () => {
    expect(appSource).toContain('fetchShippoInvoiceItems');
    expect(appSource).toContain('fetchShippoRefunds');
    expect(appSource).toContain('refundExpense');
  });

  it('keeps the label as supporting evidence, not the receipt of record', () => {
    expect(appSource).toContain('labelUrl');
    expect(appSource).toContain('supportingFiles');
  });

  it('opens labels by minting a fresh link rather than a stored expiring one', () => {
    expect(appSource).toContain('async function openShippoLabel');
    expect(appSource).toContain("onclick=\"event.preventDefault(); openShippoLabel(");
  });
});

describe('the receipt straight from Shippo', () => {
  it('reads the documented invoice shape, where money is nested', () => {
    const inv = parseInvoice({
      object_id: 'c575fc2f879843a28aa1425eaccf0f03', invoice_number: '681904607', status: 'POSTED',
      total_charged: { amount: '7.97', currency: 'USD' },
    });
    expect(inv).toMatchObject({ total: 7.97, currency: 'USD', number: '681904607' });
    expect(inv.url).toBe('https://apps.goshippo.com/settings/account/billing/invoices/c575fc2f879843a28aa1425eaccf0f03');
  });

  it('points at the invoice page Shippo itself links to', () => {
    expect(shippoInvoicePageUrl('c575fc2f879843a28aa1425eaccf0f03'))
      .toBe('https://apps.goshippo.com/settings/account/billing/invoices/c575fc2f879843a28aa1425eaccf0f03');
    expect(shippoInvoicePageUrl('')).toBe('');
    expect(shippoInvoicePageUrl('../../x')).toBe('');
  });

  it('attaches the invoice from its item alone, without a list of invoices', () => {
    const e = { ref: 'shippo:c40d0264d41c4aac89e5d8fc79912ce6', receipt: 'https://deliver.goshippo.com/c40d.pdf?Expires=1' };
    const items = invoiceIndexByTransaction([{ invoice: 'c575fc2f879843a28aa1425eaccf0f03', transaction: 'c40d0264d41c4aac89e5d8fc79912ce6' }]);
    expect(attachInvoiceReceipts([e], items).changed).toEqual([e]);
    expect(e.receiptFiles[0]).toBe(shippoInvoicePageUrl('c575fc2f879843a28aa1425eaccf0f03'));
    expect(e.receiptFiles[1]).toMatch(/deliver\.goshippo\.com/);
  });

  it('asks Shippo at its documented invoice-items address', () => {
    const src = appSource;
    expect(src).toContain('api.goshippo.com/invoice-items?');
    expect(src).not.toContain('api.goshippo.com/invoices/items/');
  });
});

describe('Shippo email receipt matching and local file merging', () => {
  it('identifies Shippo invoice receipt emails and drafts accurately', () => {
    expect(isShippoInvoiceReceipt({ vendor: 'Shippo', description: 'Shippo invoice payment for 1 shipping transaction' })).toBe(true);
    expect(isShippoInvoiceReceipt({ vendor: 'Billing' }, { from: 'noreply@shippo.com', subject: 'Your Shippo Invoice Receipt' })).toBe(true);
    expect(isShippoInvoiceReceipt({ vendor: 'Canada Post', description: 'Shipping label' })).toBe(false);
  });

  it('matches a single-label USD Shippo email to a CAD Shippo label by purchase time', () => {
    const labelExp = {
      id: 1,
      ref: 'shippo:f1ee8a8a91b54d12b1da229ef8a88f20',
      date: '2026-11-28',
      amount: 9.86,
      currency: 'CAD',
      origAmount: 9.86,
      origCurrency: 'CAD',
      labelCreatedAt: '2026-11-28T15:00:00Z',
    };
    const draft = {
      messageId: '1a2236645d151151',
      vendor: 'Shippo',
      description: 'Shippo invoice payment for 1 shipping transaction',
      date: '2026-11-28',
      currency: 'USD',
      amount: 6.91,
      emailDate: '2026-11-28T15:00:12Z',
    };
    const res = matchShippoReceiptDraftToExpenses([labelExp], draft);
    expect(res.kind).toBe('match');
    expect(res.expenses).toEqual([labelExp]);
  });

  it('matches a single-label USD Shippo email to the only same-day CAD label when labelCreatedAt is missing', () => {
    const labelExp = {
      id: 2,
      ref: 'shippo:abc12345',
      date: '2026-11-28',
      amount: 9.86,
      currency: 'CAD',
    };
    const draft = {
      messageId: 'msg_same_day',
      vendor: 'Shippo',
      description: 'Shippo invoice payment for 1 shipping transaction',
      date: '2026-11-28',
      currency: 'USD',
      amount: 6.91,
    };
    const res = matchShippoReceiptDraftToExpenses([labelExp], draft);
    expect(res.kind).toBe('match');
    expect(res.expenses).toEqual([labelExp]);
  });

  it('matches a multi-label Shippo email to all matching labels by invoiceId or same-day count', () => {
    const l1 = { id: 1, ref: 'shippo:tx1', date: '2026-11-28', amount: 10.0, currency: 'CAD', invoiceId: 'inv_multi' };
    const l2 = { id: 2, ref: 'shippo:tx2', date: '2026-11-28', amount: 12.0, currency: 'CAD', invoiceId: 'inv_multi' };
    const draft = {
      messageId: 'msg_multi',
      vendor: 'Shippo',
      description: 'Shippo invoice payment for 2 shipping transactions',
      date: '2026-11-28',
      currency: 'USD',
      amount: 16.0,
      reference: 'inv_multi',
    };
    const res = matchShippoReceiptDraftToExpenses([l1, l2], draft);
    expect(res.kind).toBe('match');
    expect(res.expenses).toEqual([l1, l2]);
  });

  it('holds ambiguous or unmatched Shippo emails instead of creating duplicates', () => {
    const l1 = { id: 1, ref: 'shippo:tx1', date: '2026-11-28', amount: 10.0, currency: 'CAD' };
    const l2 = { id: 2, ref: 'shippo:tx2', date: '2026-11-28', amount: 12.0, currency: 'CAD' };
    const draft = {
      messageId: 'msg_ambig',
      vendor: 'Shippo',
      description: 'Shippo invoice payment for 1 shipping transaction',
      date: '2026-11-28',
      currency: 'USD',
      amount: 7.5,
    };
    expect(matchShippoReceiptDraftToExpenses([l1, l2], draft).kind).toBe('hold');
    expect(matchShippoReceiptDraftToExpenses([l1, l2], draft).reason).toBe('ambiguous');
    expect(matchShippoReceiptDraftToExpenses([], draft).reason).toBe('unmatched');
  });

  it('returns already-attached when the same Shippo email was already merged', () => {
    const l1 = { id: 1, ref: 'shippo:tx1', date: '2026-11-28', amount: 9.86, currency: 'CAD', emailMsgId: 'msg_1', shippoEmailReceiptAttached: true };
    const draft = { messageId: 'msg_1', vendor: 'Shippo', description: 'Shippo invoice payment for 1 shipping transaction', date: '2026-11-28' };
    expect(matchShippoReceiptDraftToExpenses([l1], draft).kind).toBe('already-attached');
  });

  it('attachLocalShippoFiles preserves CAD amount, puts local receipt + local label in receiptFiles, and drops expiring links', () => {
    const exp = {
      id: 1,
      ref: 'shippo:tx1',
      desc: 'Shippo shipping label #1028972467850340',
      amount: 9.86,
      origAmount: 9.86,
      currency: 'CAD',
      origCurrency: 'CAD',
      baseAmount: 9.86,
      receipt: 'https://apps.goshippo.com/settings/account/billing/invoices/inv123',
      receiptFiles: [
        'https://apps.goshippo.com/settings/account/billing/invoices/inv123',
        'https://deliver.goshippo.com/tx1.pdf?Expires=1806787827',
      ],
      supportingFiles: ['https://deliver.goshippo.com/tx1.pdf?Expires=1806787827'],
    };
    attachLocalShippoFiles(exp, {
      receiptFiles: ['local://2026/Shipping & Postage/2026-11-28_Shippo_6.91USD.html'],
      labelFile: 'local://2026/Shipping & Postage/2026-11-28_Shippo_9.86CAD.pdf',
      invoiceId: 'inv123',
      msgId: 'msg_1',
    });
    expect(exp.amount).toBe(9.86);
    expect(exp.currency).toBe('CAD');
    expect(exp.receipt).toBe('local://2026/Shipping & Postage/2026-11-28_Shippo_6.91USD.html');
    expect(exp.receiptFiles).toEqual([
      'local://2026/Shipping & Postage/2026-11-28_Shippo_6.91USD.html',
      'local://2026/Shipping & Postage/2026-11-28_Shippo_9.86CAD.pdf',
    ]);
    expect(exp.supportingFiles).toEqual(['local://2026/Shipping & Postage/2026-11-28_Shippo_9.86CAD.pdf']);
    expect(exp.shippoEmailReceiptAttached).toBe(true);
    expect(exp.emailMsgId).toBe('msg_1');
  });

  it('holds cross-currency Shippo receipts when the USD total is implausible for a CAD label', () => {
    const label = {
      id: 1,
      ref: 'shippo:tx1',
      date: '2026-12-12',
      amount: 12.0,
      currency: 'CAD',
    };
    const draft = {
      messageId: 'msg_fee',
      vendor: 'Shippo',
      date: '2026-12-12',
      amount: 0.87,
      currency: 'USD',
      emailSubject: 'Your Shippo Invoice Receipt',
      description: 'Shippo invoice payment',
    };
    expect(isCrossCurrencyAmountPlausible(0.87, 'USD', [label], { fxRate: 1.4 })).toBe(false);
    const res = matchShippoReceiptDraftToExpenses([label], draft, null, { fxRate: 1.4 });
    expect(res.kind).toBe('hold');
    expect(res.reason).toBe('amount-mismatch');
  });

  it('matches a cross-currency single label within +-1 day when the converted amount is plausible', () => {
    const label = {
      id: 2,
      ref: 'shippo:tx2',
      date: '2026-12-11',
      amount: 12.0,
      currency: 'CAD',
    };
    const draft = {
      messageId: 'msg_tz',
      vendor: 'Shippo',
      date: '2026-12-12',
      amount: 8.5,
      currency: 'USD',
      emailSubject: 'Your Shippo Invoice Receipt',
      description: 'Shippo invoice payment',
    };
    expect(isCrossCurrencyAmountPlausible(8.5, 'USD', [label], { fxRate: 1.4 })).toBe(true);
    const res = matchShippoReceiptDraftToExpenses([label], draft, null, { fxRate: 1.4 });
    expect(res.kind).toBe('match');
    expect(res.expenses).toEqual([label]);
  });

  it('supports manual separate Shippo charge and manual single/multi-label target overrides', () => {
    const l1 = { id: 1, ref: 'shippo:tx1', date: '2026-12-10', amount: 12.0, currency: 'CAD' };
    const l2 = { id: 2, ref: 'shippo:tx2', date: '2026-12-11', amount: 14.0, currency: 'CAD' };
    const base = {
      messageId: 'msg_manual',
      vendor: 'Shippo',
      date: '2026-12-12',
      amount: 0.87,
      currency: 'USD',
      emailSubject: 'Your Shippo Invoice Receipt',
    };

    const sep = matchShippoReceiptDraftToExpenses([l1, l2], { ...base, shippoMode: 'separate' });
    expect(sep.kind).toBe('separate');

    const attachOne = matchShippoReceiptDraftToExpenses([l1, l2], {
      ...base,
      shippoMode: 'attach',
      shippoTargetRefs: ['shippo:tx1'],
    });
    expect(attachOne.kind).toBe('match');
    expect(attachOne.manual).toBe(true);
    expect(attachOne.expenses).toEqual([l1]);

    const attachMany = matchShippoReceiptDraftToExpenses([l1, l2], {
      ...base,
      shippoMode: 'attach',
      shippoTargetRefs: ['shippo:tx1', 'shippo:tx2'],
    });
    expect(attachMany.kind).toBe('match');
    expect(attachMany.manual).toBe(true);
    expect(attachMany.expenses).toEqual([l1, l2]);
  });

  it('filters unreceipted Shippo label candidates and sorts by date proximity', () => {
    const near = { id: 1, ref: 'shippo:near', date: '2026-12-11', amount: 10, currency: 'CAD' };
    const sameDay = { id: 2, ref: 'shippo:same', date: '2026-12-12', amount: 11, currency: 'CAD' };
    const far = { id: 3, ref: 'shippo:far', date: '2026-12-01', amount: 12, currency: 'CAD' };
    const alreadyDone = { id: 4, ref: 'shippo:done', date: '2026-12-12', amount: 9, currency: 'CAD', shippoEmailReceiptAttached: true };
    const nonShippo = { id: 5, ref: 'other:5', date: '2026-12-12', amount: 5, currency: 'CAD' };
    const veryOld = { id: 6, ref: 'shippo:old', date: '2026-10-01', amount: 8, currency: 'CAD' };

    const out = shippoLabelCandidates(
      [far, alreadyDone, near, nonShippo, sameDay, veryOld],
      { date: '2026-12-12' },
    );
    expect(out.candidates.map(e => e.ref)).toEqual(['shippo:same', 'shippo:near', 'shippo:far', 'shippo:old']);
    expect(out.totalUnreceipted).toBe(4);
    expect(out.hasOlder).toBe(true);
    const capped = shippoLabelCandidates([far, alreadyDone, near, nonShippo, sameDay, veryOld], { date: '2026-12-12' }, { limit: 3 });
    expect(capped.candidates.map(e => e.ref)).toEqual(['shippo:same', 'shippo:near', 'shippo:far']);
  });
});
