// Messages saved in the notifications window before January 2027 hold what
// their button does as code text. They still have to work, without running it.
import { beforeEach, describe, expect, it } from 'vitest';
import { readNotificationLog, savedCalls } from '../src/lib/notification-log.js';

describe('a message saved by an older version', () => {
  it.each([
    ["switchTab('todo')", [['switchTab', 'todo']]],
    [`switchBook("b\\"1"); switchTab('dashboard')`, [['switchBook', 'b"1'], ['switchTab', 'dashboard']]],
    ["switchTab('reconcile');switchStripeSubTab('fees');", [['switchTab', 'reconcile'], ['switchStripeSubTab', 'fees']]],
    ["openNewOrder(event, 'email')", [['$stop'], ['openNewOrder', null, 'email']]],
    ["window.open('https://dashboard.stripe.com/disputes','_blank','noopener')", [['openWebPage', 'https://dashboard.stripe.com/disputes']]],
    ["openReviewInbox({filter:'sale'})", [['openReviewInbox', { filter: 'sale' }]]],
    ['openStripeWatch()', [['openStripeWatch']]],
    ['', ''],
    [undefined, ''],
  ])('%s', (saved, list) => {
    expect(savedCalls(saved)).toEqual(list);
  });

  it('leaves what is saved today as it is', () => {
    expect(savedCalls(['openBankCheck'])).toEqual(['openBankCheck']);
  });

  beforeEach(() => localStorage.clear());
  it('is read that way from the saved list', () => {
    localStorage.setItem('lm-notification-log', JSON.stringify([{ uid: 'a:1', kind: 'a', title: 'Old', action: "switchTab('todo')", at: 1 }]));
    expect(readNotificationLog()[0].action).toEqual([['switchTab', 'todo']]);
  });
});
