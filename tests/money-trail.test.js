import { describe, it, expect } from 'vitest';
import {
  cleanMoneyRef, encodeMoneyRef, decodeMoneyRef, stripeChargeOfRow, stripeFeeYearOf, trailDay,
  bankLineMatchedTo, businessExpenseTrail, saleTrail, bookExpenseTrail, findSaleForCharge,
} from '../src/lib/money-trail.js';

describe('money refs', () => {
  it('keeps known destinations and short string fields only', () => {
    expect(cleanMoneyRef({ to: 'ledger', src: 'businessExpense', id: 17, extra: 'x' }))
      .toEqual({ to: 'ledger', src: 'businessExpense', id: '17' });
    expect(cleanMoneyRef({ to: 'eval', id: '1' })).toBeNull();
    expect(cleanMoneyRef({ to: 'sale', id: { a: 1 } })).toBeNull();
    expect(cleanMoneyRef({ to: 'sale', id: 'x'.repeat(201) })).toBeNull();
    expect(cleanMoneyRef(null)).toBeNull();
  });

  it('round-trips through a data attribute and rejects junk', () => {
    const ref = { to: 'sale', book: 'hound', id: 'MAN-1' };
    expect(decodeMoneyRef(encodeMoneyRef(ref))).toEqual(ref);
    expect(decodeMoneyRef('not json')).toBeNull();
    expect(decodeMoneyRef('{"to":"nope"}')).toBeNull();
    expect(encodeMoneyRef({ to: 'nope' })).toBe('');
  });
});

describe('saved ids', () => {
  it('reads the Stripe charge from a sale row, split and re-recorded included', () => {
    expect(stripeChargeOfRow({ sheetsId: 'stripe-ch_123' })).toBe('ch_123');
    expect(stripeChargeOfRow({ sheetsId: 'stripe-ch_123-2' })).toBe('ch_123');
    expect(stripeChargeOfRow({ sheetsId: 'stripe-ch_123-r3' })).toBe('ch_123');
    expect(stripeChargeOfRow({ sheetsId: 'abc' })).toBe('');
    expect(stripeChargeOfRow(null)).toBe('');
  });

  it('reads the year of a Stripe fee expense', () => {
    expect(stripeFeeYearOf('stripe-fees:2026:CAD')).toBe('2026');
    expect(stripeFeeYearOf('stripe-billing:2025:USD')).toBe('2025');
    expect(stripeFeeYearOf('Bank: TD')).toBe('');
  });

  it('writes a short day without the time zone moving it', () => {
    expect(trailDay('2026-11-12')).toBe('Nov 12');
    expect(trailDay('2026-01-01T00:00:00Z')).toBe('Jan 1');
    expect(trailDay('')).toBe('');
    expect(trailDay('soon')).toBe('');
  });
});

const bank = {
  lines: [
    { id: 'L1', date: '2026-11-12', account: 'TD Visa', source: 'bank:x' },
    { id: 'L2', date: '2026-11-14', source: 'bank:RBC' },
  ],
  links: { L2: '900' },
};

describe('business expense trail', () => {
  it('names the bank charge it was filed from and links to it', () => {
    const steps = businessExpenseTrail({ id: 1, bankLine: 'L1' }, { bank });
    expect(steps).toEqual([{ text: 'From a bank charge · Nov 12, TD Visa', ref: { to: 'bank', id: 'L1' } }]);
  });

  it('still links a bank charge when this device has no copy of the bank lines', () => {
    expect(businessExpenseTrail({ id: 1, bankLine: 'L9' }, {})).toEqual([{ text: 'From a bank charge', ref: { to: 'bank', id: 'L9' } }]);
  });

  it('says which charge paid for a receipt the bank screen matched', () => {
    expect(bankLineMatchedTo(bank, 900)?.id).toBe('L2');
    const steps = businessExpenseTrail({ id: 900, emailMsgId: 'm1', emailUrl: 'https://mail.google.com/mail/u/#all/m1' }, { bank, safeUrl: u => u });
    expect(steps.map(s => s.text)).toEqual(['From an emailed receipt · open the email', 'Paid · Nov 14, RBC']);
    expect(steps[0].href).toContain('mail.google.com');
    expect(steps[1].ref).toEqual({ to: 'bank', id: 'L2' });
  });

  it('never shows an email link the safe check refuses', () => {
    const steps = businessExpenseTrail({ id: 2, emailMsgId: 'm', emailUrl: 'javascript:alert(1)' }, { safeUrl: () => '' });
    expect(steps).toEqual([{ text: 'From an emailed receipt' }]);
  });

  it('links the yearly Stripe fee rows to the fees page', () => {
    expect(businessExpenseTrail({ id: 3, ref: 'stripe-fees:2026:CAD' })[0])
      .toEqual({ text: 'From your Stripe card fees for 2026', ref: { to: 'stripeFees', year: '2026' } });
    expect(businessExpenseTrail({ id: 4, ref: 'stripe-billing:2026:CAD' })[0].text).toBe('From your Stripe billing for 2026');
  });

  it('names the subscription an auto-posted cost came from', () => {
    expect(businessExpenseTrail({ id: 5, recurringId: 's1' }, { subscriptionName: () => 'Shopify' })[0].text)
      .toBe('From your subscription “Shopify”');
  });

  it('points an unjoined expense at the bank charge that looks like it', () => {
    const line = { id: 'L7', date: '2026-11-20', account: 'TD Visa' };
    const steps = businessExpenseTrail({ id: 8, desc: 'Tape' }, { bank, bankSuggestion: id => (id === '8' ? line : null) });
    expect(steps).toEqual([{ text: 'Looks like your bank charge of Nov 20, TD Visa · check it', ref: { to: 'bank', id: 'L7' } }]);
    // Already joined: no guess.
    expect(businessExpenseTrail({ id: 900 }, { bank, bankSuggestion: () => line }).map(s => s.text)).toEqual(['Paid · Nov 14, RBC']);
  });

  it('is empty for a plain hand-typed expense or none at all', () => {
    expect(businessExpenseTrail({ id: 6, desc: 'Tape' }, { bank })).toEqual([]);
    expect(businessExpenseTrail(undefined)).toEqual([]);
  });
});

describe('sale trail', () => {
  const sale = { id: 's1', num: 'ST-1', date: '2026-11-03', sheetsId: 'stripe-ch_9', payment: { fee: 1.2, feeCurrency: 'cad' } };

  it('links the card payment, the filed fee and the ledger row for the publisher', () => {
    const steps = saleTrail(sale, { bookId: 'hound', publisher: true, inLedger: true, feeExpenseId: (y, c) => (y === '2026' && c === 'CAD' ? '77' : '') });
    expect(steps).toEqual([
      { text: 'Paid by card · open the payment', ref: { to: 'payment', id: 'ch_9' } },
      { text: 'Card fee filed in your 2026 Stripe fees', ref: { to: 'ledger', src: 'businessExpense', id: '77' } },
      { text: 'Open in Tax Centre', ref: { to: 'ledger', src: 'sale', book: 'hound', id: 's1' } },
    ]);
  });

  it('says when the year’s fees are not filed yet', () => {
    const steps = saleTrail(sale, { bookId: 'hound', publisher: true, feeExpenseId: () => '' });
    expect(steps[1]).toEqual({ text: 'Card fee not filed for 2026 yet', ref: { to: 'stripeFees', year: '2026' } });
  });

  it('shows an author nothing: card fees and the ledger are the publisher’s', () => {
    expect(saleTrail(sale, { bookId: 'hound', publisher: false, inLedger: true })).toEqual([]);
  });

  it('leaves a voided sale out of the ledger and its fee', () => {
    const steps = saleTrail({ ...sale, voided: true }, { bookId: 'hound', publisher: true, inLedger: true, feeExpenseId: () => '77' });
    expect(steps.map(s => s.ref.to)).toEqual(['payment']);
  });

  it('opens History from the ledger', () => {
    const steps = saleTrail({ num: 'MAN-1', date: '2026-01-02' }, { bookId: 'hound', publisher: true, inHistory: true });
    expect(steps).toEqual([{ text: 'Open in History', ref: { to: 'sale', book: 'hound', id: 'MAN-1' } }]);
  });
});

describe('book expense trail', () => {
  it('links the settlement that paid it back and the ledger row', () => {
    const steps = bookExpenseTrail({ id: 5, received: true, receivedDate: '2026-11-03', settlementId: 'p9' }, { bookId: 'hound', publisher: true, inLedger: true });
    expect(steps).toEqual([
      { text: 'Paid back in the settlement of Nov 3', ref: { to: 'payout', book: 'hound', id: 'p9' } },
      { text: 'Open in Tax Centre', ref: { to: 'ledger', src: 'bookExpense', book: 'hound', id: '5' } },
    ]);
  });

  it('gives an author the settlement but not the publisher’s ledger', () => {
    const steps = bookExpenseTrail({ id: 5, received: true, settlementId: 'p9' }, { bookId: 'hound', publisher: false, inLedger: true });
    expect(steps.map(s => s.text)).toEqual(['Paid back in a settlement']);
  });

  it('points the ledger back at the Expenses tab, and skips submissions', () => {
    expect(bookExpenseTrail({ id: 5 }, { bookId: 'hound', inExpenses: true })[0].ref).toEqual({ to: 'bookExpense', book: 'hound', id: '5' });
    expect(bookExpenseTrail({ id: 5, pendingAuth: true }, { bookId: 'hound', inExpenses: true })).toEqual([]);
  });
});

describe('findSaleForCharge', () => {
  const states = {
    a: { hist: [{ num: 'A1', sheetsId: 'stripe-ch_1', voided: true }] },
    b: { hist: [{ num: 'B1', sheetsId: 'stripe-ch_1-r1' }, { num: 'B2', sheetsId: 'stripe-ch_2' }] },
  };

  it('prefers the live sale over a voided one', () => {
    expect(findSaleForCharge(states, 'ch_1')).toEqual({ bookId: 'b', row: states.b.hist[0] });
  });

  it('falls back to the voided sale, and to nothing', () => {
    expect(findSaleForCharge({ a: states.a }, 'ch_1')?.row.num).toBe('A1');
    expect(findSaleForCharge(states, 'ch_404')).toBeNull();
    expect(findSaleForCharge(states, '')).toBeNull();
  });
});
