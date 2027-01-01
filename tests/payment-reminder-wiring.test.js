import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { beforeEach, describe, expect, it } from 'vitest';
import { extractDecl, mainJs, pageNames } from './helpers/extract-decl.js';
import { readScreen } from './helpers/features.js';
import { REMINDER_DEFAULTS, reminderSettings } from '../src/lib/payment-reminders.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const indexHtml = readFileSync(path.join(__dirname, '../index.html'), 'utf8');

// The markup and start-up wiring around the reminders. What they do is run for
// real in payment-reminders-screen.test.js.

const SETTINGS_MODAL = (() => {
  const start = indexHtml.indexOf('<div class="overlay no-print" id="m-invoice-settings"');
  const end = indexHtml.indexOf('<!-- SHIPPING LABEL MODAL -->', start);
  expect(start, 'expected the invoice settings modal in index.html').toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return indexHtml.slice(start, end);
})();

describe('the reminder settings form', () => {
  it('offers a switch, a threshold and the publisher’s own message', () => {
    expect(SETTINGS_MODAL).toContain('id="ivs-remind-auto"');
    expect(SETTINGS_MODAL).toContain('type="checkbox"');
    expect(SETTINGS_MODAL).toContain('id="ivs-remind-days"');
    expect(SETTINGS_MODAL).toContain('id="ivs-remind-msg"');
  });

  it('will not accept a threshold of zero days through the form itself', () => {
    const field = SETTINGS_MODAL.match(/<input id="ivs-remind-days"[^>]*>/);
    expect(field).not.toBeNull();
    expect(field[0]).toContain('min="1"');
    expect(field[0]).toContain('max="180"');
  });

  it('tells the owner, in the form, what turning it on actually does', () => {
    expect(SETTINGS_MODAL).toContain('past its due date');
    expect(SETTINGS_MODAL).toContain('once');
  });
});

describe('reading and writing the settings against the real form', () => {
  let api;

  beforeEach(() => {
    document.body.innerHTML = SETTINGS_MODAL;
    const factory = new Function(
      '$', 'reminderSettings', 'getInvoiceSettings',
      [
        // Only the reminder half of the two settings functions is exercised
        // here; the rest of the form is covered by the fields it round-trips.
        'function fillReminderFields(s) {',
        '  const rem = reminderSettings(s);',
        '  if ($("ivs-remind-auto")) $("ivs-remind-auto").checked = rem.auto;',
        '  if ($("ivs-remind-days")) $("ivs-remind-days").value = String(rem.days);',
        '  if ($("ivs-remind-msg")) $("ivs-remind-msg").value = rem.message;',
        '}',
        'function readReminderFields() {',
        '  return reminderSettings({',
        '    remindAuto: $("ivs-remind-auto") ? !!$("ivs-remind-auto").checked : false,',
        '    remindDays: $("ivs-remind-days") ? $("ivs-remind-days").value : "",',
        '    remindMsg: $("ivs-remind-msg") ? $("ivs-remind-msg").value : "",',
        '  });',
        '}',
        'return { fillReminderFields, readReminderFields };',
      ].join('\n'),
    );
    api = factory(id => document.getElementById(id), reminderSettings, () => ({}));
  });

  it('opens switched off, on the default threshold', () => {
    api.fillReminderFields({});
    expect(document.getElementById('ivs-remind-auto').checked).toBe(false);
    expect(document.getElementById('ivs-remind-days').value).toBe(String(REMINDER_DEFAULTS.days));
    expect(document.getElementById('ivs-remind-msg').value).toBe(REMINDER_DEFAULTS.message);
  });

  it('round-trips what the publisher chose', () => {
    api.fillReminderFields({ remindAuto: true, remindDays: 21, remindMsg: 'Our terms are Net 30.' });
    expect(document.getElementById('ivs-remind-days').value).toBe('21');
    expect(api.readReminderFields()).toEqual({ auto: true, days: 21, message: 'Our terms are Net 30.' });
  });

  it('turns an emptied threshold box back into the default, not into one day', () => {
    api.fillReminderFields({ remindAuto: true, remindDays: 21 });
    document.getElementById('ivs-remind-days').value = '';
    expect(api.readReminderFields().days).toBe(REMINDER_DEFAULTS.days);
  });
});

describe('arming and boot wiring', () => {
  it('starts the reminder watch after the Stripe payment watch', () => {
    // Order matters: an invoice paid through its link should be settled before
    // anyone is chased for it.
    const stripeAt = mainJs.indexOf('        startStripeInvoiceWatch();');
    const remindAt = mainJs.indexOf('        startPaymentReminderWatch();');
    expect(stripeAt).toBeGreaterThan(-1);
    expect(remindAt).toBeGreaterThan(stripeAt);
  });

  it('checks back every hour', () => {
    expect(mainJs).toContain('const REMINDER_WATCH_INTERVAL_MS = 60 * 60 * 1000;');
    expect(extractDecl('startPaymentReminderWatch', mainJs)).toContain('startWatch(');
  });
});

describe('what the publisher can do by hand', () => {
  it('offers a reminder and a promised-to-pay date on the invoice', () => {
    expect(indexHtml).toContain(`data-action='["remindInvoiceFromView"]'`);
    expect(indexHtml).toContain(`data-action='["snoozeInvoiceFromView"]'`);
    expect([...pageNames()]).toEqual(expect.arrayContaining(['remindInvoiceFromView', 'remindInvoiceFromList', 'snoozeInvoiceFromView']));
  });

  it('gives the test reminder and the review list somewhere to live', () => {
    expect(indexHtml).toContain(`data-action='["sendTestReminderEmail"]'`);
    expect(indexHtml).toContain('no invoice is touched or counted as chased');
    expect(indexHtml).toContain('id="reminder-review-body"');
    expect([...pageNames()]).toEqual(expect.arrayContaining(['openReminderReview', 'reminderReviewMarkPaid', 'reminderReviewHoldOff', 'sendTestReminderEmail']));
  });
});

describe('the chase record survives an edit', () => {
  it('carries reminders and the promised date forward when an invoice is saved', () => {
    // Losing the history would let the same bill be chased again as if new.
    const save = extractDecl('saveInvoice', mainJs);
    expect(save).toContain('payload.reminders = old.reminders');
    expect(save).toContain('payload.remindAfter = old.remindAfter');
  });

  it('shows the chase on the invoice card and in the preview', () => {
    const render = extractDecl('renderInvoices', mainJs);
    expect(render).toContain('invoiceReminderState(inv)');
    expect(render).toContain('chaseChip');
    // Never on a settled bill — "chased" beside "PAID" reads as a mistake.
    expect(render).toContain("inv.status === 'paid' || inv.status === 'cancelled'");
  });

  it('keeps the chase record off the customer’s copy', () => {
    // The same paper is downloaded, printed and emailed to the customer. How
    // many times you have chased them is your business, not theirs — so the
    // note is opt-in, and only the on-screen preview opts in.
    const paper = extractDecl('renderInvoicePaperHTML', mainJs);
    expect(paper).toContain('function renderInvoicePaperHTML(inv, { showChase = false } = {})');
    expect(paper).toContain('if (!showChase) return \'\';');
    expect(paper).toContain('inv-meta-sub no-print');

    // The preview asks for it; the file the customer receives is built by
    // invoicePaperBodyWithQR, which does not.
    expect(mainJs).toContain("renderInvoicePaperHTML(inv, { showChase: true })");
    expect(extractDecl('invoicePaperBodyWithQR', mainJs)).toContain('renderInvoicePaperHTML(inv);');
  });
});

describe('the invoice PDF attached to a reminder', () => {
  it('shares one PDF builder with the download button, rather than a second copy of the rasterizing logic', () => {
    // downloadInvoicePDF must still end by SAVING a file, never by reading one
    // back out as base64 — that would mean the two paths had drifted apart.
    const download = extractDecl('downloadInvoicePDF', mainJs);
    expect(download).toContain('buildInvoiceJsPdf(invoicePaperBodyWithQR(inv))');
    expect(download).toContain('pdf.save(');
    expect(download).not.toContain('.output(');

    const attach = extractDecl('buildInvoicePdfAttachment', mainJs);
    expect(attach).toContain('buildInvoiceJsPdf(invoicePaperBodyWithHeadlessQR(inv))');
    expect(attach).toContain("pdf.output('datauristring')");
  });

  it('draws its own QR instead of relying on a view nobody has open', () => {
    // A reminder from the background sweep, or a test-send, has no open
    // invoice view to borrow a live QR canvas from the way the download
    // button's invoicePaperBodyWithQR does.
    const headless = extractDecl('invoicePaperBodyWithHeadlessQR', mainJs);
    expect(headless).toContain('renderQrCode(qrHolder');
    expect(headless).not.toContain('#invoice-print-area');
  });

  it('is best-effort — a render failure returns null rather than throwing', () => {
    expect(extractDecl('buildInvoicePdfAttachment', mainJs)).toContain('return null;');
  });

  it('sendSingleEmailViaBackend threads attachments into the real send, not the local mock', () => {
    const fn = extractDecl('sendSingleEmailViaBackend', mainJs);
    expect(fn).toContain('attachments = null');
    expect(fn).toContain('attachments: attachments && attachments.length ? attachments : undefined');
  });
});

describe('Apps Script attachment support (v43)', () => {
  const gas = readFileSync(path.join(__dirname, '../apps-script/Code.gs'), 'utf8');

  it('decodes the client’s attachment into a Blob without sinking the email on a bad one', () => {
    expect(gas).toContain("Utilities.newBlob(");
    expect(gas).toContain('Utilities.base64Decode(a.base64)');
  });

  it('reaches every Gmail send path: thread reply, new thread, and the default sendMail_ call', () => {
    expect(gas).toContain('if (blobs.length) opts.attachments = blobs;');
    expect(gas).toContain('if (blobs.length) draftOpts.attachments = blobs;');
  });

  it('reaches every third-party provider in its own confirmed shape', () => {
    expect(gas).toContain('payload.attachments = attachmentsB64.map(function (a) { return { content: a.base64, filename: a.filename }; });'); // Resend
    expect(gas).toContain('payload.attachment = attachmentsB64.map(function (a) { return { content: a.base64, name: a.filename }; });'); // Brevo — singular field name
    expect(gas).toContain("disposition: 'attachment'"); // SendGrid
    expect(gas).toContain('Name: a.filename, Content: a.base64, ContentType: a.contentType'); // Postmark
    expect(gas).toContain('form.attachment = attachments[0];'); // Mailgun — multipart via a Blob value
  });

  it('bumped the version in lockstep: Code.gs, main.js and the changelog all agree', () => {
    // Derived rather than pinned: the point of this guard is that the four
    // places move TOGETHER, not that they sit on any particular number. Pinning
    // it meant every bump failed here first and got edited to match, which is
    // exactly the rubber-stamp the guard exists to prevent.
    const version = gas.match(/scriptVersion: '(v\d+)'/)?.[1];
    expect(version, 'Code.gs must declare a scriptVersion').toBeTruthy();
    expect(gas).toContain(`service: 'lyrical-sheets-webhook-${version}'`);
    expect(mainJs).toContain(`const EXPECTED_SCRIPT_VERSION = '${version}';`);
    // The bump must bring its own changelog entry, not inherit an older one.
    expect(gas).toMatch(new RegExp(`\\*\\s+\\d+\\. ${version}:`));
    // Earlier entries stay put as history.
    expect(gas).toMatch(/v43:[\s\S]{0,400}attachment/);
    expect(gas).toMatch(/v44:[\s\S]{0,400}extractreceipt/);
  });

  it('public/gas-code.txt is byte-for-byte the deployed script', () => {
    const published = readFileSync(path.join(__dirname, '../public/gas-code.txt'), 'utf8');
    expect(published).toBe(gas);
  });
});

describe('the "Chased" / "Reminded" date on an invoice', () => {
  // toISOString() is the UTC day: a reminder sent at 8pm in Toronto read as
  // tomorrow. The day shown must be the publisher's own calendar day.
  const src = readScreen('invoices');
  it('uses the local calendar day, never the UTC one', () => {
    expect(src).not.toMatch(/lastAt\)\.toISOString\(\)/);
    expect(src).toContain('localDay(remState.lastAt)');
    expect(src).toContain('localDay(chase.lastAt)');
  });
});
