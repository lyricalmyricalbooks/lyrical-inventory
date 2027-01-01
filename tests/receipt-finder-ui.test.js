// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { normalizeFoundReceipt, mergeFinderSnapshot } from '../src/lib/receipt-finder.js';

let cloud; // the door, loaded afresh with the app's own files for every test

const mocks = vi.hoisted(() => ({ saved: null, token: null, save: vi.fn(), load: vi.fn(), clear: vi.fn(),
  loadToken: vi.fn(), saveToken: vi.fn(), clearToken: vi.fn(), aiTest: vi.fn(),
  extract: vi.fn(), list: vi.fn(), message: vi.fn(), headers: vi.fn(), check: vi.fn(), fetchLink: vi.fn() }));
vi.mock('../src/lib/receipt-finder-store.js', () => ({ createReceiptFinderStore: () => ({
  load: mocks.load, save: mocks.save, clear: mocks.clear,
  loadToken: mocks.loadToken, saveToken: mocks.saveToken, clearToken: mocks.clearToken,
}) }));
vi.mock('../src/lib/receipt-finder-client.js', () => ({
  createReceiptFinderClient: () => ({ profile: async () => ({ emailAddress: 'publisher@example.com' }),
    list: mocks.list, message: mocks.message, headers: mocks.headers, attachment: async (_id, file) => file }),
  extractFoundReceipts: mocks.extract, decodeGmailBase64: () => new Uint8Array(),
  checkReceiptFinderService: mocks.check,
  testReceiptAiService: mocks.aiTest,
  describeAiTest: result => result.aiOk
    ? { level: 'ready', headline: 'Google accepted the key.', steps: [] }
    : result.aiStatus === 429
      ? { level: 'warn', headline: 'Google’s AI allowance for your key is used up for now.', steps: ['Wait a few minutes.'], blocksScan: false }
      : { level: 'error', headline: 'Google would not accept the AI key in your script.', steps: ['Use a key that starts with AIza.'], blocksScan: true },
  systemicReceiptFailure: error => error?.stopsScan ? error.message : /\(429\)/.test(String(error?.message ?? error))
    ? 'Google’s AI allowance for your key is used up for now. Wait a few minutes.' : null,
  fetchReceiptLink: mocks.fetchLink,
  FINDER_ENDPOINT_PATTERN: /^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/,
}));

const source = { id: 'm1', account: 'publisher@example.com', body: 'Original invoice evidence. Total: $113.00', from: 'Printer', subject: 'Invoice #123', fileParts: [] };
function state() {
  const draft = normalizeFoundReceipt({ vendor: 'Printer', amount: 113, currency: 'CAD', date: '2026-09-01', reference: '123', confidence: 0.3 }, source);
  return { drafts: [draft], emails: { 'publisher@example.com:m1': { ...source } }, endpoint: 'https://script.google.com/macros/s/test/exec', scans: {}, account: 'publisher@example.com' };
}
let deps;
beforeEach(async () => {
  vi.resetModules(); vi.clearAllMocks();
  ({ cloud } = await import('../src/data/cloud.js'));
  mocks.saved = state();
  mocks.load.mockImplementation(async () => structuredClone(mocks.saved));
  // Merged, exactly as the real store does, so a deletion that never reaches
  // storage shows up here instead of only after a reload in the field.
  mocks.save.mockImplementation(async (_uid, value) => { mocks.saved = structuredClone(mergeFinderSnapshot(mocks.saved, value)); });
  mocks.list.mockResolvedValue({ messages: [{ id: 'm2' }] });
  mocks.message.mockResolvedValue({ ...source, id: 'm2', subject: 'Receipt notice' });
  mocks.extract.mockResolvedValue({ receipts: [{ vendor: 'Courier', amount: 10, currency: 'CAD', date: '2026-09-01', confidence: 0.9 }] });
  mocks.check.mockResolvedValue({ level: 'ready', headline: 'Ready to scan using gemini-2.5-flash.', steps: [] });
  mocks.aiTest.mockResolvedValue({ ok: true, aiOk: true, aiStatus: 200, model: 'gemini-2.5-flash' });
  mocks.token = null;
  mocks.loadToken.mockImplementation(async () => mocks.token);
  mocks.saveToken.mockImplementation(async (_uid, value) => { mocks.token = structuredClone(value); });
  mocks.clearToken.mockImplementation(async () => { mocks.token = null; });
  document.body.innerHTML = '<span id="email-account-pill"></span><div id="email-panel-gmail"></div>';
  Object.defineProperty(navigator, 'onLine', { configurable: true, value: false });
  deps = { user: () => ({ uid: 'publisher', getIdToken: async () => 'id-token' }), publisher: () => true,
    categories: ['Other'], inferCategory: () => 'Other', expenses: () => [], toast: vi.fn(), confirm: async () => true,
    upload: vi.fn(), commit: vi.fn(), accept: vi.fn(), rate: async () => 1 };
  cloud.connectReceiptGmail = vi.fn(async () => ({ token: 'access-token', expiresAt: Date.now() + 3300000 }));
  cloud.watchSignIn = vi.fn();
});
const settle = () => new Promise(resolve => setTimeout(resolve, 20));
async function mount() {
  const module = await import('../src/features/receipt-finder.js');
  await module.mountReceiptFinder(document.getElementById('email-panel-gmail'), deps);
  return module;
}

describe('receipt finder UI', () => {
  it('restores review details offline and keeps uncertain imports disabled', async () => {
    await mount();
    expect(document.body.textContent).toContain('Original invoice evidence');
    expect(document.querySelector('[data-action="import"]').disabled).toBe(true);
    expect(document.querySelector('[data-reviewed]')).not.toBeNull();
  });
  it('saves edits and explicit review, then queues offline without a cloud write', async () => {
    await mount();
    const vendor = document.querySelector('[data-field="vendor"]');
    vendor.value = 'Correct Printer'; vendor.dispatchEvent(new Event('change', { bubbles: true })); await settle();
    const reviewed = document.querySelector('[data-reviewed]');
    reviewed.checked = true; reviewed.dispatchEvent(new Event('change', { bubbles: true })); await settle();
    expect(document.querySelector('[data-action="import"]').disabled).toBe(false);
    document.querySelector('[data-action="import"]').click(); await settle();
    expect(mocks.saved.drafts[0]).toMatchObject({ vendor: 'Correct Printer', reviewed: true, status: 'queued' });
    expect(deps.commit).not.toHaveBeenCalled();
  });
  it('filters without losing saved drafts or changing their real identities', async () => {
    await mount();
    document.querySelector('[data-status="ready"]').click();
    expect(document.querySelector('[data-finder-list]').textContent).toContain('Nothing to file right now');
    document.querySelector('[data-status="needs"]').click();
    expect(document.querySelector('[data-draft]').dataset.draft).toBe('publisher@example.com:m1:0');
  });
  it('dismisses a receipt with one click on its row, without opening it', async () => {
    // The only way to dismiss a receipt used to be a button buried at the
    // bottom of the opened row, after the edit fields, the line items and the
    // original email. The X on the row itself is the whole point now.
    await mount();
    const row = document.querySelector('[data-draft]');
    expect(row.open).toBe(false);
    row.querySelector('[data-dismiss]').click(); await settle();
    expect(mocks.saved.drafts[0].status).toBe('ignored');
    // Clicking it must not also spring the row open — it sits inside the
    // native <summary>, whose default click behaviour is exactly that.
    expect(document.querySelector('[data-draft]').open).toBe(false);
    expect(document.querySelector('[data-draft]').textContent).toContain('Dismissed');
  });
  it('connects read-only and automatically extracts candidate messages', async () => {
    await mount();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    document.querySelector('[data-action="connect"]').click(); await settle();
    document.querySelector('[data-action="scan"]').click(); await settle(); await settle();
    expect(mocks.list).toHaveBeenCalledOnce(); expect(mocks.extract).toHaveBeenCalledOnce();
    expect(mocks.saved.drafts).toHaveLength(2);
    const everything = ['ready', 'needs'].map(pile => { document.querySelector(`[data-status="${pile}"]`).click(); return document.querySelector('[data-finder-list]').textContent; }).join(' ');
    expect(everything).toContain('Courier');
  });
  it('keeps extraction errors visible and retryable', async () => {
    await mount();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    mocks.extract.mockRejectedValue(new Error('Receipt AI is unavailable'));
    document.querySelector('[data-action="connect"]').click(); await settle();
    document.querySelector('[data-action="scan"]').click(); await settle(); await settle();
    expect(document.querySelector('[data-finder-errors]').textContent).toContain('Receipt AI is unavailable');
    expect(mocks.saved.scans['publisher@example.com:m2'].done).not.toBe(true);
  });
  it('escapes email and vendor markup in the review screen', async () => {
    mocks.saved.drafts[0].vendor = '<img src=x onerror=alert(1)>';
    mocks.saved.emails['publisher@example.com:m1'].body = '<script>bad()</script>';
    await mount();
    expect(document.querySelectorAll('img,script')).toHaveLength(0);
    expect(document.querySelector('.finder-email').textContent).toContain('<script>');
  });
  it('names the missing setup steps without starting a scan', async () => {
    // The setup report is checked before a single Gmail request is spent, and
    // the missing step now has to surface in the gate card itself — there is
    // no separate settings panel for it to hide inside any more.
    mocks.check.mockResolvedValue({ level: 'error', headline: 'One thing is still missing.',
      steps: ['Add GEMINI_API_KEY — a Gemini key restricted to the Generative Language API — in the script’s Script Properties. It never goes into this app.'] });
    await mount();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    document.querySelector('[data-action="connect"]').click(); await settle();
    document.querySelector('[data-action="scan"]').click(); await settle(); await settle();
    const gate = document.querySelector('[data-finder-gate]');
    expect(gate.hidden).toBe(false);
    expect(gate.textContent).toContain('GEMINI_API_KEY');
    expect(mocks.list).not.toHaveBeenCalled();
  });
  it('reuses a saved Gmail connection instead of asking for access again', async () => {
    // The connection used to live only in memory, and Google was asked to
    // re-run its full consent screen every time, so the publisher had to
    // grant Gmail access on every single visit.
    mocks.token = { token: 'saved-token', expiresAt: Date.now() + 600000, account: 'publisher@example.com' };
    await mount();
    expect(cloud.connectReceiptGmail).not.toHaveBeenCalled();
    expect(document.querySelector('[data-action="connect"]').textContent).toBe('Disconnect Gmail');
    expect(document.getElementById('email-account-pill').textContent).toContain('publisher@example.com');
  });
  it('treats an expired saved connection as disconnected and discards it', async () => {
    mocks.token = { token: 'stale-token', expiresAt: Date.now() - 1000, account: 'publisher@example.com' };
    await mount();
    expect(mocks.clearToken).toHaveBeenCalledWith('publisher');
    expect(document.querySelector('[data-action="connect"]').textContent).toContain('Reconnect');
    expect(document.querySelector('[data-conn-note]').textContent).toContain('run out');
  });
  it('remembers the connection it just made, with its expiry', async () => {
    await mount();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    document.querySelector('[data-action="connect"]').click(); await settle();
    expect(mocks.token).toMatchObject({ token: 'access-token', account: 'publisher@example.com' });
    expect(mocks.token.expiresAt).toBeGreaterThan(Date.now());
  });
  it('drops the saved connection on disconnect and on sign-out', async () => {
    mocks.token = { token: 'saved-token', expiresAt: Date.now() + 600000, account: 'publisher@example.com' };
    await mount();
    document.querySelector('[data-action="connect"]').click(); await settle();
    expect(mocks.token).toBeNull();
    mocks.token = { token: 'saved-token', expiresAt: Date.now() + 600000, account: 'publisher@example.com' };
    cloud.watchSignIn.mock.calls[0][0](null); await settle();
    expect(mocks.token).toBeNull();
  });
  it('refuses to scan through a deployment that cannot read receipts', async () => {
    // An unknown action on an older Google Sheet script falls through to its
    // row-writing path, so scanning against one would append junk rows to the
    // publisher's spreadsheet. No email may be sent until it says it can read.
    mocks.check.mockResolvedValue({ level: 'error', headline: 'Your Google Sheet script is too old to read receipts.',
      steps: ['Copy the script shown in the Connect your Google Sheet tab and deploy a new version.'] });
    await mount();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    document.querySelector('[data-action="connect"]').click(); await settle();
    document.querySelector('[data-action="scan"]').click(); await settle(); await settle();
    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.extract).not.toHaveBeenCalled();
    expect(deps.toast).toHaveBeenCalledWith(expect.stringContaining('too old'), 'err');
  });
  it('falls back to the connected Google Sheet script when no address is saved', async () => {
    mocks.saved.endpoint = '';
    deps.service = () => 'https://script.google.com/macros/s/sheets/exec';
    await mount();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    document.querySelector('[data-action="connect"]').click(); await settle();
    document.querySelector('[data-action="scan"]').click(); await settle(); await settle();
    expect(mocks.check).toHaveBeenCalledWith({ endpoint: 'https://script.google.com/macros/s/sheets/exec' });
    expect(mocks.extract.mock.calls[0][0].endpoint).toBe('https://script.google.com/macros/s/sheets/exec');
  });
  it('reads candidate emails in parallel rather than one after another', async () => {
    mocks.list.mockResolvedValue({ messages: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] });
    mocks.message.mockImplementation(async id => ({ ...source, id, subject: 'Receipt ' + id }));
    let open = 0, peak = 0;
    mocks.extract.mockImplementation(async () => {
      peak = Math.max(peak, ++open);
      await new Promise(resolve => setTimeout(resolve, 5));
      open--;
      return { receipts: [] };
    });
    await mount();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    document.querySelector('[data-action="connect"]').click(); await settle();
    document.querySelector('[data-action="scan"]').click();
    await new Promise(resolve => setTimeout(resolve, 120));
    expect(mocks.extract).toHaveBeenCalledTimes(3);
    expect(peak).toBeGreaterThan(1);
  });
  it('does not keep the saved copy of an email that held no receipt', async () => {
    // Every scanned email's body and attachment bytes used to be kept forever,
    // so the saved mailbox — and therefore every later save — grew with each
    // scan of an ordinary inbox, whether or not anything was found.
    mocks.extract.mockResolvedValue({ receipts: [] });
    await mount();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    document.querySelector('[data-action="connect"]').click(); await settle();
    document.querySelector('[data-action="scan"]').click(); await settle(); await settle();
    expect(mocks.saved.scans['publisher@example.com:m2'].done).toBe(true);
    expect(mocks.saved.emails['publisher@example.com:m2']).toBeUndefined();
    expect(mocks.saved.emails['publisher@example.com:m1']).toBeDefined();
  });
  it('says plainly when a search matched no mail at all', async () => {
    mocks.list.mockResolvedValue({ messages: [] });
    await mount();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    document.querySelector('[data-action="connect"]').click(); await settle();
    document.querySelector('[data-action="scan"]').click(); await settle(); await settle();
    expect(document.querySelector('[data-finder-status]').textContent).toContain('No emails matched');
    expect(mocks.extract).not.toHaveBeenCalled();
  });
  it('surfaces unreadable emails as an alert rather than only a collapsed list', async () => {
    await mount();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    mocks.extract.mockRejectedValue(new Error('Receipt AI is unavailable'));
    document.querySelector('[data-action="connect"]').click(); await settle();
    document.querySelector('[data-action="scan"]').click(); await settle(); await settle();
    const alert = document.querySelector('[data-finder-alert]');
    expect(alert.className).toContain('is-warn');
    expect(alert.textContent).toContain('couldn’t be read');
    expect(alert.querySelector('[data-action="retry-failed"]')).not.toBeNull();
  });
  it('offers a one-click switch when the saved address is a retired Receipt Finder', async () => {
    // Reported from the field: the publisher had done everything asked of them,
    // but a saved standalone address still won over the connected Sheet script.
    // The app told them to "clear this address" while the only field that does
    // it sat inside a collapsed disclosure, with no button anywhere.
    deps.service = () => 'https://script.google.com/macros/s/sheets/exec';
    mocks.check.mockResolvedValue({ level: 'error', fix: 'use-sheets',
      headline: 'This is an older Receipt Finder script the app can no longer read.',
      steps: ['You no longer need a second script — switch to the Google Sheet script you have already connected.'] });
    await mount();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    document.querySelector('[data-action="connect"]').click(); await settle();
    document.querySelector('[data-action="scan"]').click(); await settle(); await settle();
    // The problem, and its remedy, must be at the top of the panel — not only
    // in the status line and the collapsed Advanced section.
    const gate = document.querySelector('[data-finder-gate]');
    expect(gate.hidden).toBe(false);
    expect(gate.textContent).toContain('older Receipt Finder script');
    const fix = gate.querySelector('[data-action="use-sheets"]');
    expect(fix).not.toBeNull();

    mocks.check.mockResolvedValue({ level: 'ready', headline: 'Ready to scan.', steps: [] });
    fix.click(); await settle();
    expect(mocks.saved.endpoint).toBe('');
    expect(mocks.check).toHaveBeenLastCalledWith({ endpoint: 'https://script.google.com/macros/s/sheets/exec' });
    expect(document.querySelector('[data-finder-gate]').hidden).toBe(true);
  });
  it('does not offer the switch when there is no Google Sheet script to switch to', async () => {
    deps.service = () => '';
    mocks.check.mockResolvedValue({ level: 'error', fix: 'use-sheets', headline: 'The script did not answer.', steps: ['Check the address.'] });
    await mount();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    document.querySelector('[data-action="connect"]').click(); await settle();
    document.querySelector('[data-action="scan"]').click(); await settle(); await settle();
    expect(document.querySelector('[data-action="use-sheets"]')).toBeNull();
    expect(document.querySelector('[data-finder-gate]').textContent).toContain('Check the address.');
  });
  it('discards failures recorded against a service that is no longer in use', async () => {
    // 75 failures from the retired deployment were still on screen after the
    // switch, as a standing alarm about a service the app no longer calls.
    mocks.saved.scans = {
      'publisher@example.com:old1': { error: 'Receipt extraction failed', subject: 'One', endpoint: 'https://script.google.com/macros/s/old/exec' },
      'publisher@example.com:old2': { error: 'Receipt extraction failed', subject: 'Two' },
      'publisher@example.com:kept': { done: true, subject: 'Read fine', count: 0 },
    };
    await mount();
    expect(document.querySelector('[data-finder-alert]').textContent).toContain('2 emails');
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    document.querySelector('[data-action="connect"]').click(); await settle();
    document.querySelector('[data-action="scan"]').click(); await settle(); await settle();
    expect(mocks.saved.scans['publisher@example.com:old1']).toBeUndefined();
    expect(mocks.saved.scans['publisher@example.com:old2']).toBeUndefined();
    // A successfully read email is not a failure and survives the switch.
    expect(mocks.saved.scans['publisher@example.com:kept'].done).toBe(true);
  });
  it('lets the publisher clear old failures without retrying them', async () => {
    mocks.saved.scans = { 'publisher@example.com:old1': { error: 'Receipt extraction failed', subject: 'One' } };
    await mount();
    document.querySelector('[data-action="clear-failures"]').click(); await settle();
    expect(mocks.saved.scans['publisher@example.com:old1']).toBeUndefined();
    expect(document.querySelector('[data-finder-alert]').textContent).toBe('');
    expect(mocks.extract).not.toHaveBeenCalled();
  });
  it('refuses to call a key Ready when Google turns it down', async () => {
    // The publisher had a filled-in GEMINI_API_KEY and a setup check that said
    // Ready, while every scanned email failed. Presence is not acceptance.
    mocks.check.mockResolvedValue({ level: 'ready', headline: 'Ready.', steps: [],
      report: { capabilities: { receiptExtraction: true, receiptSelfTest: true } } });
    mocks.aiTest.mockResolvedValue({ ok: true, aiOk: false, aiStatus: 403 });
    await mount();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    document.querySelector('[data-action="connect"]').click(); await settle();
    document.querySelector('[data-action="scan"]').click(); await settle(); await settle();
    expect(mocks.aiTest).toHaveBeenCalled();
    expect(mocks.list).not.toHaveBeenCalled();
    const gate = document.querySelector('[data-finder-gate]');
    expect(gate.hidden).toBe(false);
    expect(gate.textContent).toContain('would not accept');
  });
  it('skips the live key test on a deployment too old to offer it', async () => {
    mocks.check.mockResolvedValue({ level: 'ready', headline: 'Ready.', steps: [],
      report: { capabilities: { receiptExtraction: true } } });
    await mount();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    document.querySelector('[data-action="connect"]').click(); await settle();
    document.querySelector('[data-action="scan"]').click(); await settle(); await settle();
    expect(mocks.aiTest).not.toHaveBeenCalled();
    expect(mocks.list).toHaveBeenCalled();
  });
  it('names why an email could not be read, in the alert itself', async () => {
    // The count alone was useless: the cause sat in a collapsed list below the
    // results, and the most common cause is something only the owner can fix.
    mocks.saved.scans = {
      'publisher@example.com:a': { error: 'Google would not accept the AI key in your script.', subject: 'One' },
      'publisher@example.com:b': { error: 'Google would not accept the AI key in your script.', subject: 'Two' },
    };
    await mount();
    const alert = document.querySelector('[data-finder-alert]');
    expect(alert.textContent).toContain('2 emails couldn’t be read');
    expect(alert.textContent).toContain('would not accept the AI key');
    // One shared cause must not be reported as several.
    expect(alert.textContent).not.toContain('other reason');
    // One shared cause groups into a single row, not one row per email.
    const rows = document.querySelectorAll('.finder-failure');
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain('2');
    expect(document.querySelector('.finder-failures').open).toBe(true);
    expect(document.querySelectorAll('[data-retry-email]')).toHaveLength(0);
  });
  it('a momentary gap in the signed-in user does not kill a running scan', async () => {
    // startReceiptFinder runs on every modal open and every book reload. It
    // treated an unresolved user as a sign-out, aborting the scan and wiping
    // the mailbox view; real sign-out still arrives on the auth callback.
    const module = await mount();
    const before = document.getElementById('email-panel-gmail').innerHTML;
    deps.user = () => undefined;
    await module.startReceiptFinder(deps);
    expect(document.getElementById('email-panel-gmail').innerHTML).toBe(before);
    expect(document.querySelector('[data-draft]')).not.toBeNull();
  });
  it('will not spend a Gmail read on a key Google has already refused', async () => {
    // Otherwise a scan works through the whole mailbox failing every email in
    // turn against a key that was never going to be accepted.
    mocks.check.mockResolvedValue({ level: 'ready', headline: 'Ready.', steps: [],
      report: { capabilities: { receiptExtraction: true, receiptSelfTest: true } } });
    mocks.aiTest.mockResolvedValue({ ok: true, aiOk: false, aiStatus: 401 });
    await mount();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    document.querySelector('[data-action="connect"]').click(); await settle();
    document.querySelector('[data-action="scan"]').click(); await settle(); await settle();
    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.extract).not.toHaveBeenCalled();
    expect(deps.toast).toHaveBeenCalledWith(expect.stringContaining('would not accept'), 'err');
  });
  it('stops at the first spent-allowance failure instead of spending more on it', async () => {
    // One exhausted allowance became 77 failed emails and 77 more requests
    // against it, every one of which was always going to fail the same way.
    mocks.list.mockResolvedValue({ messages: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }] });
    mocks.message.mockImplementation(async id => ({ ...source, id, subject: 'Receipt ' + id }));
    mocks.extract.mockRejectedValue(new Error('Receipt AI is unavailable (429). Retry later.'));
    await mount();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    document.querySelector('[data-action="connect"]').click(); await settle();
    document.querySelector('[data-action="scan"]').click(); await settle(); await settle();
    // Concurrency means a few may already be in flight, but it must not work
    // through the whole batch.
    expect(mocks.extract.mock.calls.length).toBeLessThan(4);
    const status = document.querySelector('[data-finder-status]').textContent;
    expect(status).toContain('nothing more was spent');
    expect(status).toMatch(/allowance/i);
  });
  it('lets a scan start while rate-limited, since that clears by itself', async () => {
    // A spent allowance is a wait, not a misconfiguration — gating the button
    // on it would leave the publisher unable to try at all.
    mocks.check.mockResolvedValue({ level: 'ready', headline: 'Ready.', steps: [],
      report: { capabilities: { receiptExtraction: true, receiptSelfTest: true } } });
    mocks.aiTest.mockResolvedValue({ ok: true, aiOk: false, aiStatus: 429 });
    await mount();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    document.querySelector('[data-action="connect"]').click(); await settle();
    document.querySelector('[data-action="scan"]').click(); await settle(); await settle();
    expect(mocks.list).toHaveBeenCalled();
    const gate = document.querySelector('[data-finder-gate]').textContent;
    expect(gate).not.toMatch(/would not accept/);
  });
  it('does not spend an AI read on an email with no amount and no attachment', async () => {
    mocks.message.mockResolvedValue({ ...source, id: 'm2', subject: 'Thanks for your order', body: 'We will be in touch soon.' });
    await mount();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    document.querySelector('[data-action="connect"]').click(); await settle();
    document.querySelector('[data-action="scan"]').click(); await settle(); await settle();
    expect(mocks.extract).not.toHaveBeenCalled();
    expect(mocks.saved.scans['publisher@example.com:m2']).toMatchObject({ done: true, skipped: 'no-amount' });
    expect(document.querySelector('[data-finder-status]').textContent).toContain('no AI was spent');
  });
  it('does not spend an AI read on a delivery note, even one that repeats the order total', async () => {
    // The receipt for the same order arrives as its own email; paying the AI
    // to read the "has shipped" note too only ever found nothing.
    mocks.message.mockResolvedValue({ ...source, id: 'm2', subject: 'Your order has shipped', body: 'Order total: $42.00. Track it here.' });
    await mount();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    document.querySelector('[data-action="connect"]').click(); await settle();
    document.querySelector('[data-action="scan"]').click(); await settle(); await settle();
    expect(mocks.extract).not.toHaveBeenCalled();
    expect(mocks.saved.scans['publisher@example.com:m2']).toMatchObject({ done: true, skipped: 'notification' });
  });
  it('never pays to read an email that is already filed as an expense', async () => {
    // Filed by the no-AI Gmail import, which records the message but not the
    // account — still the same email, still not worth a second read.
    deps.expenses = () => [{ emailMsgId: 'm2', amount: 10, currency: 'CAD' }];
    await mount();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    document.querySelector('[data-action="connect"]').click(); await settle();
    document.querySelector('[data-action="scan"]').click(); await settle(); await settle();
    expect(mocks.message).not.toHaveBeenCalled();
    expect(mocks.extract).not.toHaveBeenCalled();
    // Not marked as read: if that expense is deleted, the next scan finds it.
    expect(mocks.saved.scans['publisher@example.com:m2']).toBeUndefined();
    expect(document.querySelector('[data-finder-status]').textContent).toContain('1 was already found or filed');
    // The report names what happened to it, instead of a scan that looks empty.
    const row = document.querySelector('.finder-report-row');
    expect(row.textContent).toContain('Already in your expenses');
  });
  it('lists what the scan did with every email, failures first', async () => {
    mocks.list.mockResolvedValue({ messages: [{ id: 'quiet' }, { id: 'broken' }, { id: 'paid' }] });
    mocks.message.mockImplementation(async id => id === 'quiet'
      ? { ...source, id, subject: 'Newsletter', body: 'Nothing to see', fileParts: [] }
      : { ...source, id, subject: id === 'paid' ? 'Figma receipt' : 'Broken one' });
    mocks.extract.mockImplementation(async ({ email }) => {
      if (email.id === 'broken') throw new Error('The AI could not read this one');
      return { receipts: [{ vendor: 'Figma', amount: 30.51, currency: 'CAD', date: '2026-11-19', confidence: 0.95 }] };
    });
    await mount();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    document.querySelector('[data-action="connect"]').click(); await settle();
    document.querySelector('[data-action="scan"]').click(); await settle(); await settle();
    const rows = [...document.querySelectorAll('.finder-report-row')].map(row => row.textContent.replace(/\s+/g, ' '));
    expect(rows[0]).toContain('Broken one');
    expect(rows[0]).toContain('Couldn’t be read');
    expect(rows[1]).toContain('Figma receipt');
    expect(rows[1]).toContain('New receipt found');
    expect(rows[2]).toContain('Newsletter');
    expect(rows[2]).toContain('no price found in it');
    expect(document.querySelector('.finder-report-tally').textContent).toContain('1 couldn’t be read');
    expect(mocks.saved.lastReport.rows).toHaveLength(3);
  });
  it('moves on when the AI never answers, instead of freezing the scan', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      mocks.list.mockResolvedValue({ messages: [{ id: 'slow' }] });
      mocks.message.mockImplementation(async id => ({ ...source, id, subject: 'Slow one' }));
      mocks.extract.mockImplementation(() => new Promise(() => {}));
      await mount();
      Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
      document.querySelector('[data-action="connect"]').click(); await settle();
      document.querySelector('[data-action="scan"]').click(); await settle();
      // While it waits, the line under the bar says which email and what step.
      await vi.advanceTimersByTimeAsync(5000);
      expect(document.querySelector('[data-progress-now]').textContent).toMatch(/“Slow one”: the AI is reading it|“Slow one”: your Sheet script’s AI is reading it/);
      await vi.advanceTimersByTimeAsync(2 * 60 * 1000);
      await settle(); await settle();
      expect(mocks.saved.scans['publisher@example.com:slow'].error).toContain('more than 2 minutes');
      expect(document.querySelector('[data-action="scan"]').disabled).toBe(false);
    } finally { vi.useRealTimers(); }
  });
  it('tests the reader with a sample receipt and says whether it worked', async () => {
    mocks.extract.mockResolvedValue({ receipts: [{ vendor: 'Sample Paper Co', amount: '22.60', currency: 'CAD' }] });
    await mount();
    document.querySelector('[data-action="test-reader"]').click(); await settle(); await settle();
    expect(mocks.extract.mock.calls[0][0].email.subject).toBe('Your receipt from Sample Paper Co');
    expect(document.querySelector('[data-finder-status]').textContent).toContain('The reader works');
    mocks.extract.mockRejectedValue(new Error('Google would not accept the AI key'));
    document.querySelector('[data-action="test-reader"]').click(); await settle(); await settle();
    expect(document.querySelector('[data-finder-status]').textContent).toContain('The reader is not working: Google would not accept the AI key');
  });
  it('finds invoices and shipping costs together when both chips are on', async () => {
    await mount();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    document.querySelector('[data-action="connect"]').click(); await settle();
    document.querySelector('[data-toggle="invoices"]').click();
    document.querySelector('[data-toggle="shipping"]').click();
    document.querySelector('[data-action="scan"]').click(); await settle(); await settle();
    const query = mocks.list.mock.calls[0][0];
    expect(query).toContain('(invoice OR bill OR shipping OR postage');
  });
  it('picks one period at a time and opens the exact-dates drawer for custom dates', async () => {
    await mount();
    const pressed = () => [...document.querySelectorAll('.finder-period [aria-pressed="true"]')].map(b => b.dataset.preset);
    expect(pressed()).toEqual(['30']);
    document.querySelector('.finder-period [data-preset="7"]').click(); await settle();
    expect(pressed()).toEqual(['7']);
    document.querySelector('.finder-period [data-preset="custom"]').click(); await settle();
    expect(pressed()).toEqual(['custom']);
    expect(document.querySelector('[data-more-filters]').open).toBe(true);
  });
  it('stops at a lapsed Gmail connection without blaming the emails', async () => {
    // A token that died mid-scan used to record every remaining email as
    // "couldn't be read" — 86 of them — for a problem with none of them.
    mocks.list.mockResolvedValue({ messages: [{ id: 'a' }, { id: 'b' }, { id: 'c' }, { id: 'd' }, { id: 'e' }] });
    mocks.message.mockRejectedValue(Object.assign(new Error('Gmail access expired. Reconnect Gmail, then scan again.'), { status: 401, stopsScan: true }));
    await mount();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    document.querySelector('[data-action="connect"]').click(); await settle();
    document.querySelector('[data-action="scan"]').click(); await settle(); await settle();
    expect(mocks.message.mock.calls.length).toBeLessThan(5);
    expect(Object.values(mocks.saved.scans).filter(scan => scan.error)).toHaveLength(0);
    const alert = document.querySelector('[data-finder-alert]');
    expect(alert.textContent).toContain('The last scan stopped early');
    expect(alert.textContent).toContain('Gmail access expired');
    expect(mocks.saved.pageToken || '').toBe('');
  });
  it('will not offer a retry while Gmail is disconnected', async () => {
    mocks.saved.scans = {
      'publisher@example.com:a': { error: 'Receipt extraction failed', subject: 'One' },
      'publisher@example.com:b': { error: 'Receipt extraction failed', subject: 'Two' },
    };
    await mount();
    expect(document.querySelector('[data-action="retry-failed"]').disabled).toBe(true);
    expect(document.querySelector('[data-retry-reason]').disabled).toBe(true);
    // The breakdown sits with the alert, above the results, not below them.
    const errors = document.querySelector('[data-finder-errors]');
    expect(errors.compareDocumentPosition(document.querySelector('[data-finder-list]')) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  });
  it('retries every failure in one pass', async () => {
    mocks.saved.scans = {
      'publisher@example.com:a': { error: 'Receipt extraction failed', subject: 'One' },
      'publisher@example.com:b': { error: 'Receipt extraction failed', subject: 'Two' },
    };
    mocks.message.mockImplementation(async id => ({ ...source, id, subject: 'Receipt ' + id }));
    await mount();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    document.querySelector('[data-action="connect"]').click(); await settle();
    document.querySelector('[data-action="retry-failed"]').click(); await settle(); await settle();
    expect(mocks.check).toHaveBeenCalledTimes(1);
    expect(mocks.extract).toHaveBeenCalledTimes(2);
    expect(Object.values(mocks.saved.scans).every(scan => scan.done)).toBe(true);
    expect(document.querySelector('[data-finder-status]').textContent).toContain('All 2 read');
  });
  it('lists emails set aside as not receipts and reads one again even past the quick skip rule', async () => {
    mocks.saved.scans = {
      'publisher@example.com:quiet': { done: true, subject: 'Thanks for your order', count: 0, skipped: 'no-amount', reader: 4 },
      'publisher@example.com:found': { done: true, subject: 'Already a receipt', count: 1, reader: 4 },
    };
    // Nothing that would pass the quick check: no amount, no attachment.
    mocks.message.mockResolvedValue({ ...source, id: 'quiet', subject: 'Thanks for your order', body: 'We will be in touch soon.', fileParts: [] });
    mocks.extract.mockResolvedValue({ receipts: [] });
    await mount();
    document.querySelector('[data-status="aside"]').click();
    const list = document.querySelector('.finder-setaside');
    expect(list.textContent).toContain('1 email set aside as not receipts');
    expect(list.textContent).toContain('Thanks for your order');
    expect(list.textContent).toContain('no price found in it');
    expect(list.textContent).not.toContain('Already a receipt');
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    document.querySelector('[data-action="connect"]').click(); await settle();
    document.querySelector('[data-reread]').click(); await settle(); await settle();
    expect(mocks.extract).toHaveBeenCalledTimes(1);
    expect(mocks.saved.scans['publisher@example.com:quiet']).toMatchObject({ done: true, count: 0 });
    expect(mocks.saved.scans['publisher@example.com:quiet'].skipped).toBeUndefined();
    expect(document.querySelector('[data-finder-status]').textContent).toContain('still does not look like a receipt');
  });
  it('counts dismissed receipts in the set-aside header, and offers Gmail while disconnected', async () => {
    mocks.saved.scans = {
      'publisher@example.com:quiet': { done: true, subject: 'Your order', from: '"Kobo" <no-reply@kobo.com>', date: '2026-09-20', count: 0, skipped: 'no-amount', reader: 4 },
    };
    mocks.saved.drafts[0].status = 'ignored';
    await mount();
    document.querySelector('[data-status="aside"]').click();
    const list = document.querySelector('.finder-setaside');
    // The tile says 2 (one email, one dismissed receipt); the header must too.
    expect(document.querySelector('[data-status="aside"] .finder-pile-count').textContent).toBe('2');
    expect(list.textContent).toContain('1 email set aside as not receipts');
    expect(list.textContent).toContain('plus 1 receipt you dismissed');
    expect(document.querySelector('.finder-dismissed-head').textContent).toContain('1 receipt you dismissed');
    expect(list.textContent).toMatch(/Kobo · Sep 20 · no price found in it/);
    // Disconnected: no dead Read again buttons, but a way to reconnect and a Gmail link.
    expect(list.querySelector('[data-reread]')).toBeNull();
    expect(list.querySelector('[data-action="connect"]')).not.toBeNull();
    expect(list.querySelector('a.finder-setaside-open').getAttribute('href')).toBe('https://mail.google.com/mail/u/?authuser=publisher%40example.com#all/quiet');
  });
  it('folds the set-aside list, removes one email, and clears the rest without forgetting they were read', async () => {
    mocks.saved.scans = Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`publisher@example.com:n${i}`,
      { done: true, subject: `Newsletter ${i}`, count: 0, skipped: 'no-amount', reader: 4 }]));
    await mount();
    document.querySelector('[data-status="aside"]').click();
    const list = () => document.querySelector('.finder-setaside');
    expect(list().open).toBe(false);
    expect(list().querySelectorAll('.finder-failure')).toHaveLength(5);
    list().querySelector('[data-aside-more]').click();
    expect(list().querySelectorAll('.finder-failure')).toHaveLength(8);
    list().querySelector('[data-aside-clear="publisher@example.com:n7"]').click(); await settle();
    expect(mocks.saved.scans['publisher@example.com:n7']).toMatchObject({ done: true, cleared: true });
    expect(list().textContent).toContain('7 emails set aside as not receipts');
    list().querySelector('[data-aside-clear-all]').click(); await settle();
    expect(Object.values(mocks.saved.scans).every(scan => scan.done && scan.cleared)).toBe(true);
    expect(document.querySelector('.finder-setaside')).toBeNull();
  });
  it('fills in the subject of an email set aside before subjects were read, without any AI', async () => {
    mocks.saved.scans = { 'publisher@example.com:blank': { done: true, count: 0, skipped: 'no-amount', reader: 3 } };
    mocks.headers.mockResolvedValue({ id: 'blank', subject: 'Receipt from Staples', from: 'Staples <noreply@staples.ca>', date: 'Tue, 22 Sep 2026 12:00:00 -0400' });
    await mount();
    document.querySelector('[data-status="aside"]').click();
    expect(document.querySelector('.finder-setaside').textContent).toContain('Subject not saved');
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    document.querySelector('[data-action="connect"]').click(); await settle(); await settle();
    expect(mocks.headers).toHaveBeenCalledWith('blank', 'publisher@example.com');
    expect(mocks.extract).not.toHaveBeenCalled();
    expect(mocks.saved.scans['publisher@example.com:blank']).toMatchObject({ subject: 'Receipt from Staples', date: '2026-09-22' });
    expect(document.querySelector('.finder-setaside').textContent).toContain('Receipt from Staples');
  });
  it('says why a queued receipt is stuck instead of promising it will file itself', async () => {
    mocks.saved.drafts[0].status = 'queued';
    mocks.saved.drafts[0].error = 'Waiting for a currency conversion rate';
    await mount();
    const alert = document.querySelector('[data-finder-alert]');
    expect(alert.className).toContain('is-warn');
    expect(alert.textContent).toContain('Waiting for a currency conversion rate');
    expect(alert.textContent).not.toContain('on their own');
    expect(alert.querySelector('[data-action="retry"]')).not.toBeNull();
    expect(document.querySelector('.finder-listbar [data-action="retry"]').hidden).toBe(false);
  });
  it('reads again an email an older reader found nothing in, but not one the current reader did', async () => {
    // A receipt judged empty by an earlier, vaguer reader was skipped for good
    // as "already checked" — so fixing the reader never reached it.
    mocks.list.mockResolvedValue({ messages: [{ id: 'old' }, { id: 'current' }, { id: 'found' }] });
    mocks.message.mockImplementation(async id => ({ ...source, id, subject: 'Receipt ' + id }));
    mocks.extract.mockResolvedValue({ receipts: [] });
    mocks.saved.scans = {
      'publisher@example.com:old': { done: true, subject: 'Receipt old', count: 0 },
      'publisher@example.com:current': { done: true, subject: 'Receipt current', count: 0, reader: 4 },
      'publisher@example.com:found': { done: true, subject: 'Receipt found', count: 1 },
    };
    await mount();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    document.querySelector('[data-action="connect"]').click(); await settle();
    document.querySelector('[data-action="scan"]').click(); await settle(); await settle();
    expect(mocks.message.mock.calls.map(call => call[0])).toEqual(['old']);
    expect(mocks.saved.scans['publisher@example.com:old']).toMatchObject({ done: true, reader: 4 });
    expect(document.querySelector('[data-finder-status]').textContent).toContain('2 were already checked');
  });
  it('shows the three piles, and Filed only once something is filed', async () => {
    await mount();
    const chips = [...document.querySelectorAll('[data-finder-tabs] [data-status]')].map(chip => chip.dataset.status);
    // Needs you comes first, then Ready and Not receipts; Filed appears only
    // once something is in it.
    expect(chips).toEqual(['needs', 'ready', 'aside']);
    // It opens on the pile that needs the publisher, not on an empty one.
    expect(document.querySelector('[data-status="needs"]').getAttribute('aria-pressed')).toBe('true');
    expect(document.querySelector('[data-action="retry"]').hidden).toBe(true);
  });
  it('scans exactly one day, yesterday by default, in local time', async () => {
    await mount();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    document.querySelector('[data-action="connect"]').click(); await settle();
    document.querySelector('[data-action="scan-day"]').click(); await settle(); await settle();
    const d = new Date(); d.setDate(d.getDate() - 1);
    const day = `${d.getFullYear()}/${String(d.getMonth() + 1).padStart(2, '0')}/${String(d.getDate()).padStart(2, '0')}`;
    const next = new Date(d); next.setDate(next.getDate() + 1);
    const query = mocks.list.mock.calls[0][0];
    expect(query).toContain('after:' + day);
    expect(query).toContain('before:');
    expect(document.querySelector('#finder-from').value).toBe(document.querySelector('#finder-to').value);
  });
  it('treats a period button as a scan once Gmail is connected', async () => {
    await mount();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    document.querySelector('[data-action="connect"]').click(); await settle();
    document.querySelector('.finder-period [data-preset="7"]').click(); await settle(); await settle();
    expect(mocks.list).toHaveBeenCalledOnce();
  });
  it('filters drafts from the piles', async () => {
    await mount();
    // The three count tiles that duplicated these tabs are gone.
    expect(document.querySelector('.finder-stat')).toBeNull();
    const readyCard = document.querySelector('[data-finder-tabs] [data-status="ready"]');
    expect(readyCard).not.toBeNull();
    readyCard.click();
    expect(document.querySelector('[data-finder-list]').textContent).toContain('Nothing to file right now');
    const reviewCard = document.querySelector('[data-finder-tabs] [data-status="needs"]');
    expect(reviewCard).not.toBeNull();
    reviewCard.click();
    expect(document.querySelector('[data-draft]').dataset.draft).toBe('publisher@example.com:m1:0');
  });
  it('clears mailbox content immediately on sign-out', async () => {
    await mount();
    const callback = cloud.watchSignIn.mock.calls[0][0];
    callback(null);
    expect(document.getElementById('email-panel-gmail').textContent).toBe('');
  });
});

describe('receipt finder: senders, duplicates, links and accuracy', () => {
  it('offers to never read a dismissed receipt’s sender, and saves the list for the hourly check', async () => {
    mocks.saved.drafts[0].from = 'Printer <billing@printer.ca>';
    cloud.saveSettings = vi.fn(async () => true);
    await mount();
    document.querySelector('[data-dismiss]').click(); await settle();
    document.querySelector('[data-status="aside"]').click();
    const never = document.querySelector('[data-never="printer.ca"]');
    expect(never.textContent).toContain('Never read emails from printer.ca');
    never.click(); await settle();
    expect(mocks.saved.senderRules).toEqual({ never: ['printer.ca'], always: [] });
    expect(cloud.saveSettings).toHaveBeenCalledWith('receiptSenders', { never: ['printer.ca'], always: [] });
    expect(document.querySelector('[data-forget-sender="printer.ca"]')).not.toBeNull();
    delete cloud.saveSettings;
  });

  it('skips a never-read sender during a scan without an AI read', async () => {
    mocks.saved.senderRules = { never: ['spam.com'], always: [] };
    mocks.message.mockResolvedValue({ ...source, id: 'm2', from: 'Deals <deals@mail.spam.com>', subject: 'Invoice' });
    await mount();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    document.querySelector('[data-action="connect"]').click(); await settle();
    document.querySelector('[data-action="scan"]').click(); await settle(); await settle();
    expect(mocks.extract).not.toHaveBeenCalled();
    expect(mocks.saved.scans['publisher@example.com:m2']).toMatchObject({ done: true, skipped: 'sender' });
  });

  it('downloads the receipt behind a link and reads it', async () => {
    mocks.extract.mockResolvedValueOnce({ receipts: [] })
      .mockResolvedValueOnce({ receipts: [{ vendor: 'Pay Co', amount: 12, currency: 'CAD', date: '2026-09-02', confidence: 0.9 }] });
    mocks.fetchLink.mockResolvedValue({ file: { name: 'linked-receipt.pdf', mime: 'application/pdf', base64: 'JVBERi0=', size: 5, attachmentId: '', partId: '' } });
    mocks.message.mockResolvedValue({ ...source, id: 'm3', subject: 'Payment received', receiptLink: 'https://pay.example.com/r/3' });
    await mount();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    document.querySelector('[data-action="connect"]').click(); await settle();
    document.querySelector('[data-action="scan"]').click(); await settle(); await settle(); await settle();
    expect(mocks.fetchLink).toHaveBeenCalledWith(expect.objectContaining({ link: 'https://pay.example.com/r/3' }));
    // The second read carries the downloaded file.
    expect(mocks.extract.mock.calls[1][0].email.fileParts[0].mime).toBe('application/pdf');
    const draft = mocks.saved.drafts.find(d => d.messageId === 'm3');
    expect(draft).toMatchObject({ vendor: 'Pay Co', receiptLink: 'https://pay.example.com/r/3' });
    expect(draft.attachments[0].name).toBe('linked-receipt.pdf');
    expect(document.querySelector('[data-finder-links]').textContent).toBe('');
  });

  it('lists an email whose receipt is only behind a link, until marked done', async () => {
    mocks.extract.mockResolvedValue({ receipts: [] });
    mocks.fetchLink.mockResolvedValue({ reason: 'The link needs you to sign in' });
    mocks.message.mockResolvedValue({ ...source, id: 'm2', subject: 'Payment received', receiptLink: 'https://pay.example.com/r/1' });
    await mount();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    document.querySelector('[data-action="connect"]').click(); await settle();
    document.querySelector('[data-action="scan"]').click(); await settle(); await settle();
    const links = document.querySelector('[data-finder-links]');
    expect(links.textContent).toContain('One receipt needs downloading');
    expect(links.querySelector('a[href="https://pay.example.com/r/1"]')).not.toBeNull();
    links.querySelector('[data-link-done="m2"]').click(); await settle();
    expect(document.querySelector('[data-finder-links]').textContent).toBe('');
  });

  it('holds the later of two emails for the same order, and lets you say it is a different purchase', async () => {
    const first = normalizeFoundReceipt({ vendor: 'Paper Co', amount: 20, currency: 'CAD', date: '2026-09-01', reference: 'PS-1', confidence: 0.95 }, { ...source, id: 'a' });
    const second = normalizeFoundReceipt({ vendor: 'Paper Co', amount: 20, currency: 'CAD', date: '2026-09-02', reference: 'PS-1', confidence: 0.95 }, { ...source, id: 'b' });
    first.updatedAt = 1; second.updatedAt = 2; first.spotCheck = false; second.spotCheck = false;
    mocks.saved.drafts = [first, second];
    await mount();
    document.querySelector('[data-status="needs"]').click();
    const row = document.querySelector('[data-draft="publisher@example.com:b:0"]');
    expect(row.textContent).toContain('Same order number as the receipt from Paper Co');
    row.querySelector('[data-not-duplicate]').click(); await settle();
    expect(mocks.saved.drafts.find(d => d.id === second.id).notDuplicate).toBe(true);
  });

  it('files one checked receipt from its panel and says why the others wait', async () => {
    await mount();
    const row = document.querySelector('[data-draft]');
    expect(row.querySelector('.rf-why').textContent).not.toBe('');
    expect(row.querySelector('.rf-check')).not.toBeNull();
    row.querySelector('[data-file-one]').click(); await settle();
    expect(mocks.saved.drafts[0]).toMatchObject({ reviewed: true, status: 'queued' });
  });
  it('moves the searches and switches to Settings, and back', async () => {
    await mount();
    const root = document.querySelector('[data-rf]');
    expect(root.dataset.rfView).toBe('inbox');
    document.querySelector('[data-rf-view-btn="settings"]').click(); await settle();
    expect(root.dataset.rfView).toBe('settings');
    expect(document.querySelector('[data-rf-title]').textContent).toBe('Where receipts come from');
    expect(root.querySelector('[data-rf-settings] [data-preset="7"]')).not.toBeNull();
    document.querySelector('[data-rf-crumb] [data-rf-view-btn="inbox"]').click(); await settle();
    expect(root.dataset.rfView).toBe('inbox');
  });
  it('shows the bank charge a waiting receipt was paid with', async () => {
    const draft = mocks.saved.drafts[0];
    const d = new Date(); d.setDate(d.getDate() - 3);
    draft.date = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    localStorage.setItem('lyrical-bank-check-v1:publisher', JSON.stringify({ lines: [
      { id: 'l1', date: draft.date, description: draft.vendor, amount: draft.amount, currency: draft.currency, source: 'bank:RBC Royal Bank' },
      { id: 'l2', date: draft.date, description: 'UBER TRIP', amount: 13.93, currency: draft.currency, source: 'file:rbc.csv' },
    ], links: {} }));
    try {
      await mount();
      expect(document.querySelector('[data-draft] .rf-bank').textContent).toContain('RBC Royal Bank');
      expect(document.querySelector('[data-rf-tiles]').textContent).toMatch(/No receipt yet\s*1/);
    } finally { localStorage.removeItem('lyrical-bank-check-v1:publisher'); }
  });
  it('records what was corrected and shows the spot-check accuracy', async () => {
    mocks.saved.drafts[0].spotCheck = true;
    await mount();
    const vendor = document.querySelector('[data-field="vendor"]');
    vendor.value = 'Better Printer'; vendor.dispatchEvent(new Event('change', { bubbles: true })); await settle();
    const reviewed = document.querySelector('[data-reviewed]');
    reviewed.checked = true; reviewed.dispatchEvent(new Event('change', { bubbles: true })); await settle();
    const draft = mocks.saved.drafts[0];
    expect(draft.editedFields).toEqual(['vendor']);
    expect(draft.history[0]).toMatchObject({ field: 'vendor', from: 'Printer', to: 'Better Printer' });
    expect(document.querySelector('[data-health-accuracy]').textContent).toBe('Reader accuracy: 0% right on 1 spot check');
  });
});

describe('receipt finder with app AI keys', () => {
  it('scans without a script URL and passes the shared reader', async () => {
    mocks.saved.endpoint = '';
    deps.hasAppAi = () => true;
    deps.readAi = vi.fn();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    await mount();
    document.querySelector('[data-action="connect"]').click(); await settle();
    document.querySelector('[data-action="scan"]').click(); await settle();
    expect(mocks.extract).toHaveBeenCalledWith(expect.objectContaining({ readAi: deps.readAi, idToken: undefined }));
    expect(mocks.saved.scans['publisher@example.com:m2'].done).toBe(true);
  });
});

describe('receipt finder reconnect pill, filing queue, and stuck draft recovery', () => {
  it('reconnects Gmail when the header account pill is clicked while lapsed', async () => {
    await mount();
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });
    const pill = document.getElementById('email-account-pill');
    expect(pill.textContent).toContain('Reconnect Gmail');
    pill.click(); await settle();
    expect(cloud.connectReceiptGmail).toHaveBeenCalledOnce();
    expect(pill.textContent).toContain('publisher@example.com');
  });

  it('queues a second receipt filed mid-upload and flushes both without stranding it', async () => {
    const second = normalizeFoundReceipt({ vendor: 'Paper Co', amount: 25, currency: 'CAD', date: '2026-09-02', reference: 'INV-2', confidence: 0.95 }, { ...source, id: 'm2' });
    mocks.saved.drafts[0].confidence = 0.95;
    mocks.saved.drafts.push(second);
    mocks.saved.emails['publisher@example.com:m2'] = { ...source, id: 'm2' };
    let releaseUpload;
    let uploadCalls = 0;
    deps.upload = vi.fn(async (_file, path) => {
      uploadCalls++;
      if (uploadCalls === 1) await new Promise(r => { releaseUpload = r; });
      return `https://cloud/${path}`;
    });
    deps.commit = vi.fn(async expense => ({ expense }));
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });

    await mount();
    const rows = document.querySelectorAll('[data-draft]');
    rows[0].querySelector('[data-file-one]').click(); await settle();
    expect(releaseUpload).toBeTypeOf('function');

    // File the second receipt while the first upload is still in flight.
    document.querySelectorAll('[data-draft]')[1].querySelector('[data-file-one]').click(); await settle();
    releaseUpload();
    await settle(); await settle();

    expect(deps.commit).toHaveBeenCalledTimes(2);
    expect(mocks.saved.drafts.every(d => d.status === 'imported')).toBe(true);
    expect(deps.toast).toHaveBeenCalledWith('✓ 2 receipts filed to your expenses', 'ok');
  });

  it('toasts the failure reason and lets the owner unqueue a failed receipt back to edit', async () => {
    mocks.saved.drafts[0].confidence = 0.95;
    deps.upload = vi.fn(async () => { throw new Error('Storage permission denied'); });
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });

    await mount();
    document.querySelector('[data-file-one]').click(); await settle(); await settle();

    expect(mocks.saved.drafts[0]).toMatchObject({ status: 'queued', error: 'Storage permission denied' });
    expect(deps.toast).toHaveBeenCalledWith('Storage permission denied', 'err');

    const unqueue = document.querySelector('[data-unqueue]');
    expect(unqueue).not.toBeNull();
    unqueue.click(); await settle();
    expect(mocks.saved.drafts[0]).toMatchObject({ status: 'draft', error: '' });
  });

  it('saves PDF attachment first and formatted HTML email second into the local folder before falling back to cloud', async () => {
    const pdfBase64 = btoa('%PDF-1.4 test');
    const sourceWithPdf = {
      ...source,
      id: 'm_pdf',
      fileParts: [{ name: 'invoice.pdf', mime: 'application/pdf', attachmentId: 'att1', base64: pdfBase64 }],
    };
    const draftWithPdf = normalizeFoundReceipt({
      vendor: 'Printer', amount: 113, currency: 'CAD', date: '2026-09-01', reference: 'INV-PDF', confidence: 0.95,
    }, sourceWithPdf);
    mocks.saved.drafts = [draftWithPdf];
    mocks.saved.emails['publisher@example.com:m_pdf'] = sourceWithPdf;

    const savedLocally = [];
    deps.prepareFolder = vi.fn(async () => true);
    deps.saveLocal = vi.fn(async (file, meta) => {
      savedLocally.push({ name: file.name, type: file.type, meta });
      return `local://2026/Other/${meta.index + 1}_${file.name}`;
    });
    deps.formatEmailHtml = vi.fn((email, d) => new File(['<html>email</html>'], `${d.vendor}.html`, { type: 'text/html' }));
    deps.upload = vi.fn();
    deps.commit = vi.fn(async expense => ({ expense }));
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });

    await mount();
    document.querySelector('[data-file-one]').click(); await settle(); await settle();

    expect(deps.prepareFolder).toHaveBeenCalledOnce();
    expect(deps.upload).not.toHaveBeenCalled();
    expect(savedLocally.map(x => [x.name, x.type, x.meta.index])).toEqual([
      ['invoice.pdf', 'application/pdf', 0],
      ['Printer.html', 'text/html', 1],
    ]);
    const committedExpense = deps.commit.mock.calls[0][0];
    expect(committedExpense.receipt).toBe('local://2026/Other/1_invoice.pdf');
    expect(committedExpense.receiptFiles).toEqual([
      'local://2026/Other/1_invoice.pdf',
      'local://2026/Other/2_Printer.html',
    ]);
  });

  it('blocks filing an unmatched Shippo receipt in Gmail Finder until marked a separate Shippo charge', async () => {
    const shippoSource = {
      id: 'm_shippo',
      account: 'publisher@example.com',
      from: 'Shippo <noreply@shippo.com>',
      subject: 'Your Shippo Invoice Receipt',
      date: 'Sat, 12 Dec 2026 15:00:00 +0000',
      body: 'Shippo invoice payment. Total: USD 0.87',
      fileParts: [],
    };
    const shippoDraft = normalizeFoundReceipt({
      vendor: 'Shippo',
      description: 'Shipping invoice receipt',
      amount: 0.87,
      currency: 'USD',
      date: '2026-12-12',
      category: 'Shipping & Postage',
      confidence: 0.95,
    }, shippoSource);
    shippoDraft.reviewed = true;
    mocks.saved.drafts = [shippoDraft];
    mocks.saved.emails['publisher@example.com:m_shippo'] = shippoSource;

    deps.categories = ['Other', 'Shipping & Postage'];
    deps.inferCategory = () => 'Shipping & Postage';
    deps.upload = vi.fn(async () => 'https://firebasestorage.googleapis.com/v0/b/x/o/shippo.txt');
    deps.commit = vi.fn(async expense => ({ expense }));
    deps.shippoInfo = vi.fn(draft => (
      draft.shippoMode === 'separate'
        ? { status: 'separate', candidates: [], canSyncShippo: false }
        : { status: 'unmatched', candidates: [{ ref: 'shippo:tx1', label: '2026-12-11 · CA$12.00' }], canSyncShippo: false }
    ));
    Object.defineProperty(navigator, 'onLine', { configurable: true, value: true });

    await mount();

    expect(document.querySelector('.rf-shippo.is-hold')).not.toBeNull();
    const fileBtn = document.querySelector('[data-file-one]');
    expect(fileBtn.disabled).toBe(true);

    document.querySelector('[data-shippo-separate]').click();
    await settle();

    expect(mocks.saved.drafts[0].shippoMode).toBe('separate');
    expect(document.querySelector('.rf-shippo.is-hold')).toBeNull();
    expect(document.querySelector('[data-file-one]').disabled).toBe(false);

    document.querySelector('[data-file-one]').click();
    await settle();
    await settle();

    expect(deps.upload).toHaveBeenCalledOnce();
    expect(deps.commit).toHaveBeenCalledOnce();
    expect(mocks.saved.drafts[0].status).toBe('imported');
  });
});

describe('a found receipt added to a cost from the bank check', () => {
  const rows = [{ id: 'L1', line: { id: 'L1', description: 'PRINTER CO', amount: 113, currency: 'CAD', date: '2026-09-02' }, expense: { id: 9 } }];
  const where = { expenseId: '9', bookId: '', bankLine: 'L1' };
  const start = async () => {
    Object.assign(deps, { saveLocal: vi.fn(async file => `local:${file.name}`), keepEmailReceipt: vi.fn(async () => true), releaseEmailReceipt: vi.fn(async () => true) });
    const finder = await import('../src/features/receipt-finder.js');
    await finder.startReceiptFinder(deps);
    return finder;
  };

  it('is kept with that cost, never filed as a second one, and Undo survives a reload', async () => {
    const finder = await start();
    const offer = finder.foundReceiptsFor(rows, () => []).get('L1');
    expect(offer).toMatchObject({ vendor: 'Printer', amount: 113, subject: 'Invoice #123' });
    const refs = await finder.addFoundReceipt(offer.id, where);
    expect(refs).toEqual(['local:email.txt']);
    expect(deps.keepEmailReceipt).toHaveBeenCalledWith(where, refs, expect.objectContaining({ emailMsgId: 'm1', receiptImportId: offer.id }));
    expect(deps.commit).not.toHaveBeenCalled();
    expect(mocks.saved.drafts[0]).toMatchObject({ status: 'imported', joinedTo: '9' });
    expect(finder.foundReceiptsFor(rows, () => []).size).toBe(0);
    expect(await finder.dropFoundReceipt(offer.id, where, refs)).toBe(true);
    expect(mocks.saved.drafts[0].status).toBe('draft');
    expect(finder.foundReceiptsFor(rows, () => []).size).toBe(1);
  });

  it('stays waiting when the cost could not be saved', async () => {
    const finder = await start();
    deps.keepEmailReceipt.mockResolvedValue(false);
    const { id } = finder.foundReceiptsFor(rows, () => []).get('L1');
    expect(await finder.addFoundReceipt(id, where)).toBeNull();
    expect(mocks.saved.drafts[0].status).not.toBe('imported');
  });
});
