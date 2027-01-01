// @vitest-environment jsdom
// The receipts windows, pressed for real. These replaced checks that only read the source as text.
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadApp, makeBook } from './helpers/load-app.js';

let app, receipts, gmail, ai, mail;
const el = (id) => document.getElementById(id);
const tax = () => app.main.TAX_CENTER;

beforeAll(async () => {
  app = await loadApp({ books: [makeBook({ id: 'bk' })] });
  receipts = await import('../src/features/receipts.js');
  gmail = await import('../src/features/gmail-receipts.js');
  ai = await import('../src/features/receipt-ai.js');
  ({ mail } = await import('../src/features/email-receipt-state.js'));
}, 30000);

beforeEach(() => {
  Object.assign(mail, { drafts: [], found: [], contents: {}, selectedIds: new Set(), archiveFound: [], archiveSelectedIds: new Set(), inboxItems: [], readAbort: null, readCache: {}, archivePresetIdx: -1 });
  tax().businessExpenses = [];
});
afterEach(() => vi.unstubAllGlobals());

const draft = (over = {}) => ({ vendor: 'Ink & Co', description: 'Ink', date: '2026-05-01', amount: 20, currency: 'CAD', category: 'Other', include: true, ref: '', ...over });

describe('email receipts', () => {
  it('remembers a ticked email, so drawing the list again keeps it', () => {
    gmail.toggleEmailRowSelection('m1', true);
    expect([...mail.selectedIds]).toEqual(['m1']);
    gmail.toggleEmailRowSelection('m1', false);
    expect(mail.selectedIds.size).toBe(0);
  });

  it('stops a reading that is still going when the window closes, and puts the category strip away', () => {
    const reading = new AbortController();
    mail.readAbort = reading;
    el('email-bulk-category-bar').style.display = 'flex';
    receipts.closeEmailReceiptImportModal();
    expect(reading.signal.aborted).toBe(true);
    expect(el('email-bulk-category-bar').style.display).toBe('none');
  });

  it('shows the category strip only while there are receipts to sort', () => {
    receipts.renderEmailReceiptDrafts([draft()]);
    expect(el('email-bulk-category-bar').style.display).toBe('flex');
    receipts.renderEmailReceiptDrafts([]);
    expect(el('email-bulk-category-bar').style.display).toBe('none');
  });

  it('offers every Gmail search in words', () => {
    gmail.renderDirectGmailChips();
    expect([...el('email-direct-chips').querySelectorAll('button')].map(b => b.textContent.trim()))
      .toEqual(['Past 7 days', 'Past 30 days', 'Has a PDF or photo', 'Invoices & bills', 'Shipping costs']);
  });

  it('opening the window keeps what the add-on and the sweep found, and clears what was typed in by hand', () => {
    mail.drafts = [draft({ _fromSweep: true, ref: 'receipt-email:a', msgId: 'a' }), draft({ _inboxId: 'i1', vendor: 'Paper Trail' }), draft({ vendor: 'Typed by hand' })];
    receipts.openEmailReceiptImportModal();
    expect(mail.drafts.map(d => d.vendor)).toEqual(['Ink & Co', 'Paper Trail']);
  });

  it('what the add-on sends joins the receipts already waiting', () => {
    mail.drafts = [draft({ _fromSweep: true, ref: 'receipt-email:a', msgId: 'a' })];
    mail.inboxItems = [{ id: 'i9', vendor: 'Paper Trail', amount: 8, currency: 'CAD', date: '2026-05-02' }];
    receipts.loadGmailInboxDrafts();
    expect(mail.drafts.map(d => d.vendor).sort()).toEqual(['Ink & Co', 'Paper Trail']);
  });

  it('a receipt thrown away leaves the list', () => {
    mail.drafts = [draft({ _fromSweep: true, ref: 'receipt-email:a', msgId: 'a' }), draft({ _fromSweep: true, ref: 'receipt-email:b', msgId: 'b', vendor: 'Keep me' })];
    receipts.dismissEmailReceiptDraft(0);
    expect(mail.drafts.map(d => d.vendor)).toEqual(['Keep me']);
  });
});


describe('one rate-limit pause', () => {
  it('the receipt reader waits out a pause the Assistant ran into', async () => {
    const quota = await import('../src/lib/gemini-quota.js');
    const asked = vi.fn(async () => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"receipts":[]}' }] } }] }), { status: 200, headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', asked);
    tax().settings = { ...tax().settings, aiProvider: '', claudeOn: false, openRouterKey: '', geminiKey: 'k' };
    quota._geminiNoteThrottle(80);
    const started = Date.now();
    await ai._callAiForReceipts('k', [{ text: 'hi' }], { schema: {}, maxOutputTokens: 64 });
    expect(Date.now() - started).toBeGreaterThanOrEqual(70);
  });
});
