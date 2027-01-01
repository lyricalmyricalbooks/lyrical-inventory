// @vitest-environment jsdom
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { loadApp, makeBook } from './helpers/load-app.js';
import { modalFieldsChanged } from '../src/lib/modal.js';
import { cloud } from '../src/data/cloud.js';

let app;
let win;
let TC;
let uploadedFiles;

const detail = () => document.getElementById('ri-detail');
const button = action => document.querySelector(`#ri-detail [data-ri-action="${action}"]`);

function defaultUploadStub() {
  return async (file, path, opts) => {
    uploadedFiles.push({
      name: file.name,
      type: file.type,
      path,
      contentType: opts?.contentType,
    });
    return `https://firebasestorage.googleapis.com/v0/b/x/o/receipts%2F${encodeURIComponent(path)}?alt=media&token=ok`;
  };
}

function shippoDraft(over = {}) {
  const msgId = over.msgId || `msg_shippo_${Math.random().toString(36).slice(2, 8)}`;
  return {
    ref: `receipt-email:${msgId}:0`,
    msgId,
    _fromSweep: true,
    vendor: 'Shippo',
    description: 'Shipping invoice receipt',
    date: '2026-12-12',
    amount: 0.87,
    currency: 'USD',
    category: 'Shipping & Postage',
    confidence: 0.95,
    emailFrom: 'Shippo <noreply@shippo.com>',
    emailSubject: 'Your Shippo Invoice Receipt',
    sourceSnippet: 'Total: USD 0.87 · Shipping invoice payment',
    ...over,
  };
}

function shippoLabel(over = {}) {
  return {
    id: `lbl_${Math.random().toString(36).slice(2, 8)}`,
    ref: over.ref || 'shippo:tx1',
    desc: 'Shippo shipping label #1028972467850340',
    cat: 'Shipping & Postage',
    date: '2026-12-12',
    amount: 12.0,
    origAmount: 12.0,
    currency: 'CAD',
    origCurrency: 'CAD',
    baseAmount: 12.0,
    receipt: 'https://deliver.goshippo.com/label.pdf?Expires=1900000000',
    receiptFiles: ['https://deliver.goshippo.com/label.pdf?Expires=1900000000'],
    supportingFiles: ['https://deliver.goshippo.com/label.pdf?Expires=1900000000'],
    ...over,
  };
}

async function setup({ expenses = [], recurring = [], drafts = [], fxCache = { 'USD:2026-12-12': 1.4, 'USD:2026-12-11': 1.4 } } = {}) {
  TC().businessExpenses = expenses;
  TC().recurring = recurring;
  TC().settings = { ...(TC().settings || {}), baseCurrency: 'CAD', fxCache };
  win.localStorage.setItem('lm-email-receipt-drafts', JSON.stringify(drafts));
  await app.settle(5);
}

beforeAll(async () => {
  app = await loadApp({ books: [makeBook({ id: 'hound', title: 'The Hound' })] });
  win = app.window;
  TC = () => app.main.TAX_CENTER;
}, 30000);

beforeEach(() => {
  uploadedFiles = [];
  app.setOnline(true);
  cloud.uploadReceipt = defaultUploadStub();
  cloud.saveSettings = async (key, data) => {
    app.cloud.settings[key] = data;
    return true;
  };
  TC().businessExpenses = [];
  TC().recurring = [];
  win.localStorage.removeItem('lm-email-receipt-drafts');
  const toast = document.getElementById('toast');
  if (toast) toast.textContent = '';
});

afterEach(async () => {
  app.setOnline(true);
  cloud.uploadReceipt = defaultUploadStub();
  cloud.saveSettings = async (key, data) => {
    app.cloud.settings[key] = data;
    return true;
  };
  win.openReviewInbox({ filter: 'receipt' });
  let guard = 10;
  while (button('discard') && guard-- > 0) {
    button('discard').click();
    await app.answerConfirm(true);
    await app.settle(5);
  }
  win.closeM?.('review-inbox');
  win.closeM?.('email-receipt-import-modal');
  win.localStorage.removeItem('lm-email-receipt-drafts');
});

describe('Review Inbox — Shippo receipt filing end-to-end', () => {
  it('holds an unmatched USD 0.87 Shippo receipt as Needs you and files it cleanly once marked a separate Shippo charge', async () => {
    const draft = shippoDraft({ msgId: 'msg_screen_087' });
    await setup({ drafts: [draft] });

    win.openReviewInbox({ filter: 'receipt' });
    expect(document.getElementById('ri-list').textContent).toContain('Shippo');
    expect(detail().textContent).toContain('Your Shippo Invoice Receipt');
    expect(detail().textContent).toContain('No matching Shippo shipping label');
    expect(button('file').disabled).toBe(true);
    expect(button('shippoSeparate')).not.toBeNull();

    // Choosing what a Shippo receipt is autosaves without tripping dirty-close warnings.
    button('shippoSeparate').click();
    await app.settle(5);
    expect(modalFieldsChanged('review-inbox')).toBe(false);
    expect(detail().textContent).toContain('marked this as a separate Shippo charge');
    expect(button('file').disabled).toBe(false);
    expect(button('file').textContent).toBe('File this receipt');

    button('file').click();
    await app.settle(12);

    expect(TC().businessExpenses).toHaveLength(1);
    const saved = TC().businessExpenses[0];
    expect(saved).toMatchObject({
      vendor: 'Shippo',
      date: '2026-12-12',
      amount: 0.87,
      currency: 'USD',
      cat: 'Shipping & Postage',
      notShippoLabelMatch: true,
    });
    expect(saved.receipt).toContain('firebasestorage');
    expect(uploadedFiles).toHaveLength(1);
    expect(app.cloud.settings.taxCenter.businessExpenses).toHaveLength(1);
    expect(document.getElementById('ri-summary').textContent).toBe('Nothing is waiting for review.');
  });

  it('holds USD 0.87 as amount-mismatch when a same-day CA$12.00 Shippo label exists, and files separately when chosen', async () => {
    const label = shippoLabel({ ref: 'shippo:tx12cad', amount: 12.0, origAmount: 12.0, baseAmount: 12.0 });
    const draft = shippoDraft({ msgId: 'msg_mismatch_087' });
    await setup({ expenses: [label], drafts: [draft] });

    win.openReviewInbox({ filter: 'receipt' });
    expect(detail().textContent).toContain('receipt amount does not match');
    expect(button('file').disabled).toBe(true);

    button('shippoSeparate').click();
    await app.settle(5);
    expect(button('file').disabled).toBe(false);

    button('file').click();
    await app.settle(12);

    expect(TC().businessExpenses).toHaveLength(2);
    expect(label.amount).toBe(12.0);
    expect(label.shippoEmailReceiptAttached).toBeUndefined();
    const added = TC().businessExpenses.find(e => e.ref !== 'shippo:tx12cad');
    expect(added).toMatchObject({
      vendor: 'Shippo',
      amount: 0.87,
      currency: 'USD',
      notShippoLabelMatch: true,
    });
  });

  it('attaches proof across multiple checked Shippo labels while keeping CAD amounts intact', async () => {
    const l1 = shippoLabel({ id: 'exp_l1', ref: 'shippo:txA', amount: 12.0, origAmount: 12.0, baseAmount: 12.0 });
    const l2 = shippoLabel({ id: 'exp_l2', ref: 'shippo:txB', amount: 14.0, origAmount: 14.0, baseAmount: 14.0 });
    const draft = shippoDraft({ msgId: 'msg_multi_lbl', amount: 18.5 });
    await setup({ expenses: [l1, l2], drafts: [draft] });

    win.openReviewInbox({ filter: 'receipt' });
    expect(detail().querySelectorAll('[data-ri-shippo-ref]')).toHaveLength(2);
    expect(button('file').disabled).toBe(true);

    for (const ref of ['shippo:txA', 'shippo:txB']) {
      const cb = detail().querySelector(`[data-ri-shippo-ref="${ref}"]`);
      cb.checked = true;
      cb.dispatchEvent(new Event('change', { bubbles: true }));
      await app.settle(2);
    }

    expect(button('file').disabled).toBe(false);
    expect(button('file').textContent).toBe('Attach as proof');

    button('file').click();
    await app.settle(12);

    expect(TC().businessExpenses).toHaveLength(2);
    expect(l1.amount).toBe(12.0);
    expect(l2.amount).toBe(14.0);
    expect(l1.shippoEmailReceiptAttached).toBe(true);
    expect(l2.shippoEmailReceiptAttached).toBe(true);
    expect(l1.emailMsgId).toBe('msg_multi_lbl');
    expect(l2.emailMsgId).toBe('msg_multi_lbl');
    expect(app.toast()).toContain('Kept as proof on your Shippo shipping label');
    expect(app.toast()).not.toContain('subscription');
  });

  it('auto-matches a single plausible Shippo label and allows toggling between separate and attach', async () => {
    const label = shippoLabel({ id: 'exp_auto', ref: 'shippo:txAuto', amount: 12.0, origAmount: 12.0, baseAmount: 12.0 });
    const draft = shippoDraft({ msgId: 'msg_auto_match', amount: 8.5 });
    await setup({ expenses: [label], drafts: [draft] });

    win.openReviewInbox({ filter: 'receipt' });
    expect(button('file').disabled).toBe(false);
    expect(button('file').textContent).toBe('Attach as proof');
    expect(button('shippoSeparate')).not.toBeNull();

    button('shippoSeparate').click();
    await app.settle(5);
    expect(button('file').textContent).toBe('File this receipt');
    expect(button('shippoUnsplit')).not.toBeNull();

    button('shippoUnsplit').click();
    await app.settle(5);
    expect(button('file').textContent).toBe('Attach as proof');

    button('file').click();
    await app.settle(12);

    expect(TC().businessExpenses).toHaveLength(1);
    expect(label.shippoEmailReceiptAttached).toBe(true);
    expect(label.amount).toBe(12.0);
    expect(app.toast()).toContain('Kept as proof on your Shippo shipping label');
  });

  it('surfaces _attachError on file-save failure (never "choose what it is first") and files on retry', async () => {
    cloud.uploadReceipt = async () => { throw new Error('Permission denied for cloud upload'); };
    const draft = shippoDraft({ msgId: 'msg_attach_err', shippoMode: 'separate' });
    await setup({ drafts: [draft] });

    win.openReviewInbox({ filter: 'receipt' });
    expect(button('file').disabled).toBe(false);

    button('file').click();
    await app.settle(12);

    expect(TC().businessExpenses).toHaveLength(0);
    expect(app.toast()).toContain('Could not save the receipt file');
    expect(app.toast()).not.toContain('choose what it is first');
    expect(detail().querySelector('.ri-error')?.textContent).toContain('Could not save the receipt file');

    // Recover storage and retry from the Review Inbox.
    cloud.uploadReceipt = defaultUploadStub();
    button('file').click();
    await app.settle(12);

    expect(TC().businessExpenses).toHaveLength(1);
    expect(document.getElementById('ri-summary').textContent).toBe('Nothing is waiting for review.');
  });

  it('rolls back added expenses when saveTaxCenter fails and succeeds on retry', async () => {
    const existing = shippoLabel({ id: 'exp_existing', ref: 'other:1', amount: 20, origAmount: 20, baseAmount: 20 });
    const draft = shippoDraft({ msgId: 'msg_save_fail', shippoMode: 'separate' });
    await setup({ expenses: [existing], drafts: [draft] });

    cloud.saveSettings = async (key) => {
      if (key === 'taxCenter') throw new Error('Firestore unavailable');
      return true;
    };

    win.openReviewInbox({ filter: 'receipt' });
    button('file').click();
    await app.settle(12);

    expect(TC().businessExpenses).toHaveLength(1);
    expect(TC().businessExpenses[0].id).toBe('exp_existing');
    expect(app.toast()).toContain('Could not save your books');
    expect(button('file')).not.toBeNull();

    // Restore cloud save and retry.
    cloud.saveSettings = async (key, data) => {
      app.cloud.settings[key] = data;
      return true;
    };
    button('file').click();
    await app.settle(12);

    expect(TC().businessExpenses).toHaveLength(2);
    expect(document.getElementById('ri-summary').textContent).toBe('Nothing is waiting for review.');
  });

  it('uploadReceiptToCloud accepts MIME types with charset parameters and strips params on upload', async () => {
    const file = new File(['From: Shippo\nTotal: USD 0.87'], 'shippo-note.txt', { type: 'text/plain; charset=utf-8' });
    const url = await win.uploadReceiptToCloud(file, 'email-imports');
    expect(url).toContain('firebasestorage');
    expect(uploadedFiles).toHaveLength(1);
    expect(uploadedFiles[0].contentType).toBe('text/plain');
  });

  it('files a metadata-only _inboxId draft lacking receiptUrls and msgId by synthesizing a receipt file', async () => {
    const draft = shippoDraft({
      msgId: '',
      _inboxId: 'inbox_meta_only',
      _fromSweep: false,
      shippoMode: 'separate',
      receiptUrls: [],
      receipt: '',
    });
    await setup({ drafts: [draft] });

    win.openReviewInbox({ filter: 'receipt' });
    button('file').click();
    await app.settle(12);

    expect(TC().businessExpenses).toHaveLength(1);
    expect(TC().businessExpenses[0].receipt).toContain('firebasestorage');
    expect(uploadedFiles).toHaveLength(1);
    expect(document.getElementById('ri-summary').textContent).toBe('Nothing is waiting for review.');
  });

  it('Full Receipts Table renders Shippo picker, updates separate state cleanly, and files via importEmailReceiptDrafts', async () => {
    const draft = shippoDraft({ msgId: 'msg_erd_table' });
    await setup({ drafts: [draft] });

    win.openEmailReceiptImportModal({ review: true });
    await app.settle(5);

    const results = document.getElementById('email-receipt-results');
    expect(results.textContent).toContain('Shippo label not matched');
    const select = results.querySelector('[data-erd-field="shippoPick"]');
    expect(select).not.toBeNull();

    select.value = 'separate';
    select.dispatchEvent(new Event('change', { bubbles: true }));
    await app.settle(5);

    const updated = document.getElementById('email-receipt-results');
    expect(updated.textContent).toContain('Marked as a separate Shippo charge');
    expect(updated.textContent).not.toContain('Shippo label not matched');

    await win.importEmailReceiptDrafts();
    await app.settle(12);

    expect(TC().businessExpenses).toHaveLength(1);
    expect(TC().businessExpenses[0]).toMatchObject({
      vendor: 'Shippo',
      amount: 0.87,
      currency: 'USD',
      notShippoLabelMatch: true,
    });
  });
});
