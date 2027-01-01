// @vitest-environment-options {"url":"https://stock.example/"}
// Chasing a late invoice, run in the real app: the automatic reminder, the
// heads-up the day before, the review list, the test email and the buttons.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { getInvoiceSettings } from '../src/core/invoice-records.js';
import { loadApp, makeBook } from './helpers/load-app.js';
import { appAlertEntries, clearAppAlerts } from '../src/lib/app-alert.js';
import { setRoutesCacheForTest } from '../src/lib/cloud-api.js';
import { cloud } from '../src/data/cloud.js';

let app;
let reminders;
let invoices;
let mail;
let onSend;

const $ = (id) => document.getElementById(id);
const all = (sel, root = document) => [...root.querySelectorAll(sel)];
const inv = (id, book = 'bk') => app.main.states[book].invoices.find((i) => i.id === id);
const isOpen = (id) => $(`m-${id}`).style.display === 'flex' && !$(`m-${id}`).classList.contains('closing');
const settings = (over = {}) => localStorage.setItem('lm-invoice-settings', JSON.stringify({ name: 'Quay Press', email: 'press@example.com', remindAuto: true, remindDays: 7, remindMsg: 'A small nudge.', ...over }));
const clock = (when) => vi.setSystemTime(new Date(when));

/** Due 2026-12-01 is eight days late on Wednesday 9 December, so past "after 7 days". */
const LATE = '2026-12-01';
const bill = (id, over = {}) => ({
  id, num: `INV-${id}`, status: 'sent', date: '2026-11-01', dueDate: LATE, storeName: `Shop ${id}`, storeEmail: `${id}@example.com`,
  currency: 'CA$', total: 60, subtotal: 60, items: [{ desc: 'Harbour Lights', qty: 2, price: 30 }], stripe: { url: `https://buy.stripe.com/${id}` }, ...over,
});
const put = (...list) => app.resetBook('bk', { invoices: list });

/** Stands in for the two PDF libraries, which come from the network. */
class FakePdf {
  internal = { pageSize: { getWidth: () => 595, getHeight: () => 842 }, getNumberOfPages: () => 1 };
  addImage() {}
  addPage() {}
  setPage() {}
  link() {}
  output() { return 'data:application/pdf;base64,UERG'; }
}
const pdfWorks = () => { window.html2canvas = async () => ({ width: 780, height: 1000, toDataURL: () => 'data:image/png;base64,AA' }); };

async function answerPrompt(value) {
  await vi.waitFor(() => { if (!isOpen('prompt')) throw new Error('no question open'); }, { timeout: 2000, interval: 5 });
  const asked = { text: $('m-prompt-body').textContent, type: $('m-prompt-input').type, value: $('m-prompt-input').value };
  if (value === null) $('m-prompt-cancel').click();
  else { $('m-prompt-input').value = value; $('m-prompt-ok').click(); }
  await app.settle();
  return asked;
}
async function question() {
  await vi.waitFor(() => { if (!isOpen('confirm')) throw new Error('no question open'); }, { timeout: 2000, interval: 5 });
  return $('m-confirm-body').textContent;
}

beforeAll(async () => {
  app = await loadApp({ books: [
    makeBook({ id: 'bk', title: 'Harbour Lights' }), makeBook({ id: 'other', title: 'Night Walks' }), makeBook({ id: 'testpage', title: 'Test Page' }),
  ] });
  reminders = await import('../src/features/payment-reminders.js');
  invoices = await import('../src/features/invoices.js');
  app.window.switchBook('bk');
  window.jspdf = { jsPDF: FakePdf };
}, 30000);

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  clock('2026-12-09T10:00:00');
  setRoutesCacheForTest({ mail: 'cloud' });
  mail = [];
  pdfWorks();
  onSend = async () => ({ success: true });
  cloud.callServer = async (fn, req) => { mail.push(req.payload); return onSend(req.payload); };
  localStorage.removeItem('lm-invoice-reminder-day');
  localStorage.removeItem('lm-invoice-reminder-notice');
  settings();
  clearAppAlerts();
  for (const id of ['reminder-review', 'consign-payment', 'invoice-settings', 'invoice-view']) app.window.closeM(id);
  await app.resetBook('other', { invoices: [] });
  await app.resetBook('testpage', { invoices: [] });
  await put();
});
afterEach(() => vi.useRealTimers());

describe('the automatic reminder', () => {
  it('emails a customer whose invoice is late, once, and writes it down', async () => {
    await put(bill('a'));
    expect(await reminders.sweepPaymentReminders()).toEqual({ sent: 1, failed: 0 });
    expect(mail).toHaveLength(1);
    expect(mail[0]).toMatchObject({ to: 'a@example.com', replyTo: 'press@example.com' });
    expect(mail[0].body).toContain('A small nudge.');
    expect(mail[0].body).toContain('https://buy.stripe.com/a');
    expect(mail[0].body).toContain('60');
    expect(mail[0].attachments).toEqual([{ filename: 'INV-a.pdf', mimeType: 'application/pdf', base64: 'UERG' }]);
    expect(mail[0].body).toMatch(/attached/i);
    expect(inv('a').reminders).toMatchObject([{ kind: 'auto', to: 'a@example.com', status: 'sent' }]);
    expect(appAlertEntries()).toMatchObject([{ id: 'invoice-reminders', actionLabel: 'Open invoices' }]);
    expect(await reminders.sweepPaymentReminders()).toBeNull();
    expect(mail).toHaveLength(1);
  });

  it.each([
    ['it is switched off', () => settings({ remindAuto: false })],
    ['it was never switched on', () => localStorage.removeItem('lm-invoice-settings')],
    ['no email is connected', () => setRoutesCacheForTest({})],
    ['the device is offline', () => app.setOnline(false)],
    ['it is the evening', () => clock('2026-12-09T18:00:00')],
    ['it is the weekend', () => clock('2026-12-12T10:00:00')],
  ])('sends nothing when %s', async (_why, arrange) => {
    await put(bill('a'));
    arrange();
    expect(await reminders.sweepPaymentReminders()).toBeNull();
    expect(mail).toHaveLength(0);
    expect(inv('a').reminders).toBeUndefined();
    // Coming back online is allowed to start the check again.
    settings({ remindAuto: false });
    app.setOnline(true);
    await app.settle();
  });

  it('saves the reminder before the email leaves, so a second device sees it', async () => {
    await put(bill('a'));
    let savedFirst;
    onSend = async () => { savedFirst = app.cloud.lastSave('bk')?.state.invoices[0].reminders?.[0].status; return { success: true }; };
    await reminders.sweepPaymentReminders();
    expect(savedFirst).toBe('sending');
  });

  it('still sends when the PDF cannot be made, without claiming one is attached', async () => {
    await put(bill('a'));
    window.html2canvas = async () => { throw new Error('no canvas'); };
    expect(await reminders.sweepPaymentReminders()).toEqual({ sent: 1, failed: 0 });
    expect(mail[0].attachments).toBeUndefined();
    expect(mail[0].body).not.toMatch(/attached/i);
  });

  it('keeps a failed send on the invoice and does not try again straight away', async () => {
    await put(bill('a'));
    onSend = async () => { throw new Error('mailbox full'); };
    expect(await reminders.sweepPaymentReminders()).toEqual({ sent: 0, failed: 1 });
    expect(inv('a').reminders[0]).toMatchObject({ status: 'failed', error: expect.stringContaining('mailbox full') });
    expect(await reminders.sweepPaymentReminders()).toBeNull();
  });

  it('sends five at a time, oldest first, and twenty a day', async () => {
    // Thirteen have gone out already today. Each send draws the whole bill, so
    // sending the full twenty here took longer than a busy machine is given.
    localStorage.setItem('lm-invoice-reminder-day', JSON.stringify({ day: '2026-12-09', count: 13 }));
    await put(...Array.from({ length: 9 }, (_, i) => bill(`n${i}`, { dueDate: `2026-11-${String(24 - i).padStart(2, '0')}` })));
    expect(await reminders.sweepPaymentReminders()).toEqual({ sent: 5, failed: 0 });
    expect(mail.map((m) => m.to)).toEqual(['n8', 'n7', 'n6', 'n5', 'n4'].map((n) => `${n}@example.com`));
    expect(await reminders.sweepPaymentReminders()).toEqual({ sent: 2, failed: 0 });
    expect(await reminders.sweepPaymentReminders()).toBeNull();
    clock('2026-12-10T10:00:00');
    expect(await reminders.sweepPaymentReminders()).toEqual({ sent: 2, failed: 0 });
  });

  it('skips an invoice that was paid while the others were being sent', async () => {
    await put(bill('a', { dueDate: '2026-11-20' }), bill('b'));
    onSend = async () => { inv('b').status = 'paid'; return { success: true }; };
    expect(await reminders.sweepPaymentReminders()).toEqual({ sent: 1, failed: 0 });
    expect(mail.map((m) => m.to)).toEqual(['a@example.com']);
  });

  it('never emails about a practice book', async () => {
    await app.resetBook('testpage', { invoices: [bill('t')] });
    expect(await reminders.sweepPaymentReminders()).toBeNull();
    expect(reminders.invoicesAwaitingReminder(7)).toEqual([]);
  });
});

describe('switching it on', () => {
  const press = async (ok) => {
    settings({ remindAuto: false });
    app.window.openInvoiceTemplateSettings();
    $('ivs-remind-auto').checked = true;
    const done = app.window.saveInvoiceSettings();
    const said = await question();
    await app.answerConfirm(ok);
    await done;
    return said;
  };

  it('says how many customers will hear from you, and stays off when you decline', async () => {
    await put(bill('a'), bill('b'));
    expect(await press(false)).toContain('2');
    expect($('ivs-remind-auto').checked).toBe(false);
    expect(getInvoiceSettings().remindAuto).toBe(false);
    expect(mail).toHaveLength(0);
  });

  it('starts chasing as soon as you agree', async () => {
    await put(bill('a'));
    await press(true);
    await vi.waitFor(() => expect(inv('a').reminders[0].status).toBe('sent'));
    expect(getInvoiceSettings().remindAuto).toBe(true);
  });
});

describe('the day before', () => {
  // Due the 2nd is seven days late today, so it is chased tomorrow.
  const tomorrow = (id, over) => bill(id, { dueDate: '2026-12-02', ...over });

  it('says who will be chased tomorrow, once a day, and opens the list', async () => {
    await put(tomorrow('a'), tomorrow('b'));
    clock('2026-12-09T06:30:00');
    expect(reminders.noticeUpcomingReminders()).toEqual({ count: 2 });
    expect(appAlertEntries()).toMatchObject([{ title: '2 invoices will be chased tomorrow', actionLabel: 'Review them', action: ['openReminderReview'] }]);
    expect(typeof app.window.openReminderReview).toBe('function');
    expect(reminders.noticeUpcomingReminders()).toBeNull();
    expect(mail).toHaveLength(0);
  });

  it('is quiet when reminders are off, and on a normal morning', async () => {
    expect(reminders.noticeUpcomingReminders()).toBeNull();
    await put(tomorrow('a'));
    settings({ remindAuto: false });
    expect(reminders.noticeUpcomingReminders()).toBeNull();
    expect(appAlertEntries()).toEqual([]);
  });

  it('lists each one with who, how much and how late', async () => {
    await put(tomorrow('a', { storeName: '<b>Corner</b>' }));
    await app.resetBook('other', { invoices: [tomorrow('z')] });
    app.window.openReminderReview();
    expect(isOpen('reminder-review')).toBe(true);
    expect($('reminder-review-count').textContent).toBe('2 invoices · chased tomorrow');
    const rows = all('.rr-row', $('reminder-review-body'));
    expect(rows[0].textContent).toMatch(/<b>Corner<\/b>.*a@example\.com · Harbour Lights.*60.*INV-a, due.*7 days late/s);
    expect(rows[1].textContent).toContain('Night Walks');
  });

  it('says so when there is nobody to chase', () => {
    app.window.openReminderReview();
    expect($('reminder-review-count').textContent).toBe('Nothing waiting');
    expect($('reminder-review-body').textContent).toContain('Nobody to chase');
  });

  it('opens the payment form for Paid, which writes nothing until it is confirmed', async () => {
    await put(tomorrow('a'));
    app.window.openReminderReview();
    all('.rr-act button').find((b) => b.textContent === 'Paid').click();
    await app.settle();
    expect(isOpen('consign-payment')).toBe(true);
    expect(inv('a').status).toBe('sent');
    expect(app.cloud.saves).toHaveLength(0);
    await app.window.confirmConsignPayment();
    await app.settle();
    expect(inv('a').status).toBe('paid');
    expect($('reminder-review-body').textContent).toContain('Nobody to chase');
  });

  it('holds off until the day they promised', async () => {
    await put(tomorrow('a'));
    app.window.openReminderReview();
    const done = app.window.reminderReviewHoldOff('a');
    expect(await answerPrompt('2026-12-20')).toMatchObject({ type: 'date', value: '2026-12-23', text: expect.stringContaining('Shop a') });
    await done;
    expect(app.toast()).toContain('Holding off on INV-a until');
    expect(app.cloud.lastSave('bk').state.invoices[0].remindAfter).toBe('2026-12-20');
    expect($('reminder-review-body').textContent).toContain('Nobody to chase');
    clock('2026-12-18T10:00:00');
    expect(await reminders.sweepPaymentReminders()).toBeNull();
    clock('2026-12-21T10:00:00');
    expect(await reminders.sweepPaymentReminders()).toEqual({ sent: 1, failed: 0 });
  });

  it('changes nothing when the question is closed', async () => {
    await put(tomorrow('a'));
    const done = app.window.reminderReviewHoldOff('a');
    await answerPrompt(null);
    await done;
    expect(inv('a').remindAfter).toBeUndefined();
    expect(app.cloud.saves).toHaveLength(0);
  });
});

describe('the test email', () => {
  beforeEach(() => { app.window.openInvoiceTemplateSettings(); });

  it('sends the real bill to you with the words typed in the form, and records nothing', async () => {
    await put(bill('a'));
    $('ivs-remind-msg').value = 'Typed but not saved.';
    await app.window.sendTestReminderEmail();
    expect(mail).toHaveLength(1);
    expect(mail[0].to).toBe('press@example.com');
    expect(mail[0].subject).toMatch(/^\[TEST\] /);
    expect(mail[0].attachments).toHaveLength(1);
    expect(mail[0].body).toContain('Typed but not saved.');
    expect(mail[0].body).toContain('https://buy.stripe.com/a');
    expect(app.toast()).toContain('reads as INV-a for Shop a');
    expect(inv('a').reminders).toBeUndefined();
    expect(app.cloud.saves).toHaveLength(0);
    expect(localStorage.getItem('lm-invoice-reminder-day')).toBeNull();
    expect(getInvoiceSettings().remindMsg).toBe('A small nudge.');
  });

  it('prefers the bill closest to being chased', async () => {
    await put(bill('later', { dueDate: '2027-01-30' }), bill('tomorrow', { dueDate: '2026-12-02' }));
    await app.window.sendTestReminderEmail();
    inv('later').dueDate = LATE;
    await app.window.sendTestReminderEmail();
    expect(mail.map((m) => /INV-\w+/.exec(m.subject + m.body)[0])).toEqual(['INV-tomorrow', 'INV-later']);
  });

  it('uses a made-up invoice only when nothing real can be used', async () => {
    await put(bill('draft', { status: 'draft' }), bill('paid', { status: 'paid' }), bill('nomail', { storeEmail: '' }));
    await app.resetBook('testpage', { invoices: [bill('t')] });
    await app.window.sendTestReminderEmail();
    expect(mail[0].body).toContain('INV-SAMPLE-0001');
    expect(mail[0].body).toContain('https://buy.stripe.com/example');
    expect(app.toast()).toContain('using a sample invoice');
  });

  it('says when the real bill has no payment link, and never lends it the example', async () => {
    await put(bill('a', { stripe: null }));
    await app.window.sendTestReminderEmail();
    expect(mail[0].body).not.toContain('buy.stripe.com');
    expect(app.toast()).toContain('has no payment link');
  });

  it('asks where to send it when no address is on file', async () => {
    $('ivs-email').value = '';
    const done = app.window.sendTestReminderEmail();
    expect((await answerPrompt('me@example.com')).text).toContain('Nobody else receives it.');
    await done;
    expect(mail[0].to).toBe('me@example.com');
  });

  it('needs email connected and a real address, and reports a failure', async () => {
    $('ivs-email').value = 'nonsense';
    await app.window.sendTestReminderEmail();
    expect(app.toast()).toContain('does not look like an email address');
    $('ivs-email').value = 'press@example.com';
    onSend = async () => { throw new Error('mailbox full'); };
    await app.window.sendTestReminderEmail();
    expect(app.toast()).toContain('Could not send the test: mailbox full');
    setRoutesCacheForTest({});
    await app.window.sendTestReminderEmail();
    expect(app.toast()).toContain('Connect email delivery');
    expect(mail).toHaveLength(1);
  });
});

describe('chasing by hand', () => {
  beforeEach(() => settings({ remindAuto: false }));
  const listButton = (id) => $(`inv-chase-${id}`);

  it('asks first, naming who gets it, and logs it as sent by you', async () => {
    await put(bill('a'));
    invoices.renderInvoices();
    expect(listButton('a').textContent).toContain('Remind');
    const done = app.window.remindInvoiceFromList('a');
    expect(await question()).toBe('8 days past due. Email a@example.com a reminder about INV-a, with a link to pay it?');
    expect(listButton('a').disabled).toBe(true);
    expect(listButton('a').textContent).toContain('Sending');
    await app.answerConfirm(true);
    await done;
    expect(inv('a').reminders).toMatchObject([{ kind: 'manual', status: 'sent' }]);
    expect(app.toast()).toContain('Reminder sent to a@example.com');
    expect(listButton('a').textContent).toContain('Chase again');
    expect(listButton('a').disabled).toBe(false);
  });

  it('gives the button back when you say no', async () => {
    await put(bill('a'));
    invoices.renderInvoices();
    const done = app.window.remindInvoiceFromList('a');
    await app.answerConfirm(false);
    await done;
    expect(listButton('a').disabled).toBe(false);
    expect(listButton('a').textContent).toContain('Remind');
    expect(mail).toHaveLength(0);
    expect(inv('a').reminders).toBeUndefined();
  });

  it('warns when it is not due, was promised, or has been chased before', async () => {
    await put(bill('a', { dueDate: '2026-12-30', remindAfter: '2026-12-20', reminders: [{ at: 1, status: 'sent' }, { at: 2, status: 'sent' }] }));
    const done = reminders.chaseInvoiceNow('a');
    const said = await question();
    await app.answerConfirm(false);
    expect(await done).toEqual({ ok: false, error: 'cancelled by user' });
    expect(said).toMatch(/^Not due until .*They promised to pay by .*You have already reminded them 2 times\. Email/);
  });

  it.each([
    ['paid', { status: 'paid' }, 'already paid'],
    ['cancelled', { status: 'cancelled' }, 'was cancelled'],
    ['still a draft', { status: 'draft' }, 'has not been sent yet'],
    ['missing an address', { storeEmail: ' ' }, 'No email address'],
  ])('refuses one that is %s', async (_what, over, said) => {
    await put(bill('a', over));
    expect((await reminders.chaseInvoiceNow('a', { asked: true })).ok).toBe(false);
    expect(app.toast()).toContain(said);
    expect(mail).toHaveLength(0);
  });

  it('refuses when no email is connected, and reports a failed send', async () => {
    await put(bill('a'));
    setRoutesCacheForTest({});
    expect((await reminders.chaseInvoiceNow('a', { asked: true })).ok).toBe(false);
    setRoutesCacheForTest({ mail: 'cloud' });
    onSend = async () => { throw new Error('mailbox full'); };
    expect(await reminders.chaseInvoiceNow('a', { asked: true })).toMatchObject({ ok: false, error: 'mailbox full' });
    expect(app.toast()).toContain('Reminder failed: mailbox full');
    expect($('m-confirm').style.display).not.toBe('flex');
  });

  it('sends your own words in place of the usual ones', async () => {
    await put(bill('a'));
    await reminders.chaseInvoiceNow('a', { asked: true, message: 'Hello from the quay.' });
    expect(mail[0].body).toContain('Hello from the quay.');
    expect(mail[0].body).not.toContain('A small nudge.');
  });

  it('works from the open invoice, and shows the reminder on it', async () => {
    await put(bill('a'));
    app.window.viewInvoice('a');
    const done = app.window.remindInvoiceFromView();
    await app.answerConfirm(true);
    await done;
    expect(mail).toHaveLength(1);
    expect($('inv-remind-btn').textContent).toContain('Remind again');
  });

  it('keeps a promised date from the open invoice, and lets it be cleared', async () => {
    await put(bill('a'));
    app.window.viewInvoice('a');
    let done = app.window.snoozeInvoiceFromView();
    expect((await answerPrompt('2026-12-20')).type).toBe('date');
    await done;
    expect(inv('a').remindAfter).toBe('2026-12-20');
    done = app.window.snoozeInvoiceFromView();
    expect((await answerPrompt('')).value).toBe('2026-12-20');
    await done;
    expect(inv('a').remindAfter).toBe('');
    expect(app.toast()).toContain('INV-a is back in the chasing list');
  });

  it('shows a disabled button when there is nobody to write to', async () => {
    await put(bill('a', { storeEmail: '' }), bill('d', { status: 'draft' }));
    invoices.renderInvoices();
    const quiet = all('button[disabled]').filter((b) => b.title.startsWith('No email address on this invoice'));
    expect(quiet).toHaveLength(1);
    expect(listButton('d')).toBeNull();
  });
});
