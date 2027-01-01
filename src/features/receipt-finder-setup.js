// Settings of the finder: the reader it uses, the daily check, the senders and trying it out.
import { cloud } from '../data/cloud.js';
import { isCloudRoute } from '../lib/cloud-api.js';
import {
  checkReceiptFinderService, describeAiTest, extractFoundReceipts, receiptDailySchedule, testReceiptAiService,
} from '../lib/receipt-finder-client.js';
import { receiptMoney } from '../lib/receipt-finder.js';
import { normalizeSenderRules, withSenderRule } from '../lib/receipt-signals.js';
import { withTimeLimit } from '../lib/time-limit.js';
import { announce, client, forgetToken } from './receipt-finder-connection.js';
import {
  active, activeEndpoint, AI_LIMIT_MS, dropScan, finder, persist, store, tokenLive, TOO_SLOW_AI, usingCloudGmail,
} from './receipt-finder-state.js';
import { render } from './receipt-finder-view.js';

export async function toggleConnection() {
  if (usingCloudGmail()) {
    window.switchTab?.('sheets');
    window.switchSettingsSubTab?.('cloudservices');
    return;
  }
  if (tokenLive()) {
    await forgetToken();
    announce('Gmail disconnected on this device. Saved receipts remain available.');
    render(); return;
  }
  const granted = await cloud.connectReceiptGmail();
  // Older builds handed back a bare token string; treat that as a full hour.
  const token = typeof granted === 'string' ? granted : granted?.token;
  const expiresAt = typeof granted === 'string' ? Date.now() + 55 * 60 * 1000 : Number(granted?.expiresAt) || 0;
  if (!token) throw new Error('Google did not grant Gmail access');
  finder.accessToken = token; finder.tokenExpiresAt = expiresAt;
  if (!active()) { finder.accessToken = ''; finder.tokenExpiresAt = 0; return; }
  finder.state.account = (await client.profile()).emailAddress.toLowerCase();
  // A scan stopped by the lapsed connection is answered by reconnecting.
  if (/Gmail/.test(finder.state.lastHalt)) finder.state.lastHalt = '';
  await persist();
  // Remembering the grant is the whole point: without this the publisher had to
  // reconnect Gmail on every visit, even seconds after the last one.
  await store.saveToken?.(finder.uid, { token, expiresAt, account: finder.state.account });
  render();
  announce(`Connected to ${finder.state.account} with read-only access. You will stay connected on this device.`);
}

// Drops the saved separate deployment address so the finder falls back to the
// Google Sheet script. This is the whole remedy for a publisher still pointed
// at the retired standalone Receipt Finder.
// The trigger lives in the publisher's Apps Script, so its own answer is the
// only truthful source for whether the daily scan is armed.
async function loadDailySweep(endpoint, report) {
  if (!isCloudRoute('gmail') && report && !report.capabilities?.receiptDailySweep) { finder.dailySweep = null; return; }
  try {
    const idToken = await finder.deps.user()?.getIdToken?.();
    finder.dailySweep = await receiptDailySchedule({ endpoint, idToken, op: 'status' });
    // The publisher asked for an hourly check (2026-11-26). A script new enough
    // to report how often it runs, still set to once a day, is moved over.
    if (finder.dailySweep?.enabled && finder.dailySweep.every === 'day') {
      finder.dailySweep = await receiptDailySchedule({ endpoint, idToken, op: 'set', enabled: true, hour: finder.dailySweep.hour ?? 5, every: 'hour' });
    }
  } catch { finder.dailySweep = null; }
  loadSenderRules().catch(() => {});
}

async function loadSenderRules() {
  if (finder.senderRulesLoaded === finder.uid || typeof cloud.loadSettings !== 'function') return;
  finder.senderRulesLoaded = finder.uid;
  const saved = await cloud.loadSettings('receiptSenders');
  if (saved && active()) { finder.state.senderRules = normalizeSenderRules(saved); await persist(); render(); }
}

export async function setSenderRule(domain, kind) {
  finder.state.senderRules = withSenderRule(finder.state.senderRules, domain, kind);
  await persist();
  render();
  if (typeof cloud.saveSettings === 'function') await cloud.saveSettings('receiptSenders', finder.state.senderRules);
  announce(kind === 'never'
    ? `Emails from ${domain} will not be read for receipts, here or in the hourly check.`
    : `Emails from ${domain} will be read again.`);
}

export async function setDailySweep(enabled) {
  const endpoint = activeEndpoint();
  if (!isCloudRoute('gmail') && !endpoint) throw new Error('Connect Google in Settings › Cloud services (or your legacy Google Sheet script) first');
  const idToken = await finder.deps.user()?.getIdToken?.();
  finder.dailySweep = await receiptDailySchedule({ endpoint, idToken, op: 'set', enabled, hour: finder.dailySweep?.hour ?? 5, every: 'hour' });
  render();
  announce(enabled
    ? 'Gmail is now checked every hour, even with the app closed. Anything found waits in Tax Centre › Import from Email for your review.'
    : 'The hourly check is off. Receipts are only found when you scan by hand.');
}

export async function useSheetsScript() {
  const sheets = finder.deps?.service?.();
  if (!sheets) throw new Error('Connect your Google Sheet first, in the “Connect your Google Sheet” tab.');
  finder.state.endpoint = '';
  finder.serviceReadyFor = ''; finder.serviceProblem = null;
  await persist();
  announce('Now using your Google Sheet script to read receipts.');
  await runSetupCheck();
  render();
}

export async function clearRecordedFailures() {
  let dropped = 0;
  for (const [key, scan] of Object.entries(finder.state.scans)) {
    if (scan.error) { dropScan(key); dropped++; }
  }
  await persist(); render();
  announce(dropped ? `Cleared ${dropped} earlier failure${dropped === 1 ? '' : 's'}. Those emails will be read again on the next scan.` : 'There were no failures to clear.');
}

// The gate card is the only place this result is shown now — there is no
// separate settings panel to paint it into — so this just records it and
// leaves the actual rendering to renderGate() on the next render() call.
function paintSetupCheck(result) {
  finder.serviceProblem = result.level === 'ready' ? null : result;
}

// Reads the deployment's own setup report so a missing key is named in the
// gate, before a scan spends Gmail requests and paid AI calls on every email.
// Only reachable from the "Use my Google Sheet script" fix in the gate now —
// there is no separate manual check button to trigger it from.
async function runSetupCheck() {
  const endpoint = activeEndpoint();
  try {
    if (finder.deps.hasAppAi?.() && !endpoint) {
      paintSetupCheck({ level: 'ready', headline: 'App AI keys are saved. Scans use Gemini first, then OpenRouter.', steps: [] });
      announce('App AI keys are saved and ready to scan.');
      return;
    }
    /** @type {Record<string, any>} */
    let result = await checkReceiptFinderService({ endpoint });
    // Settings being present is not the same as them working. When the
    // deployment can prove it, make it actually call Gemini once — a key Google
    // refuses used to report Ready here and then fail one email at a time.
    if (result.level === 'ready' && result.report?.capabilities?.receiptSelfTest) {
      try {
        result = describeAiTest(await testReceiptAiService({ endpoint, idToken: await finder.deps.user().getIdToken() }));
      } catch (error) {
        if (error.name === 'AbortError') throw error;
        result = { level: 'error', headline: error.message, steps: ['Check that you are online and that the deployment is still active.'] };
      }
    }
    // If the script's AI key is broken (402, 401, 403…) but the user has
    // working in-app keys, report a warning rather than a hard failure —
    // the app will use the in-app key automatically when scanning.
    if (result.blocksScan && finder.deps.hasAppAi?.()) {
      finder.serviceReadyFor = 'app-ai';
      paintSetupCheck({ level: 'warn',
        headline: 'Script AI key problem — scanning will use your in-app AI key instead.',
        steps: [result.steps?.[0] || result.headline] });
      announce('Script AI key has a problem, but your in-app AI key will be used for scanning.');
      await dropFailuresFromOtherService(endpoint);
      return;
    }
    paintSetupCheck(result);
    if (result.level === 'ready') { finder.serviceReadyFor = endpoint; await dropFailuresFromOtherService(endpoint); }
    announce(result.level === 'ready' ? 'Receipt service is set up and ready to scan.' : `Receipt service is not ready yet. ${result.headline}`);
  } catch (error) {
    if (error.name === 'AbortError') return;
    finder.serviceProblem = { level: 'error', headline: error.message, steps: [] };
  } finally {
    // The gate mirrors this check, so it has to be repainted here too.
    render();
  }
}

// An unknown action on an older Google Sheet deployment falls through to its
// row-writing path, which would append junk to the publisher's spreadsheet. The
// deployment has to confirm it can read receipts before a single email is sent.
// Per-email failures belong to whichever service produced them. Once the
// publisher switches services, those failures say nothing about the new one —
// leaving them on screen turns a solved problem into a standing alarm, and
// leaving them in the record stops the emails being read again.
async function dropFailuresFromOtherService(endpoint) {
  if (finder.state.lastEndpoint === endpoint) return;
  let dropped = 0;
  for (const [key, scan] of Object.entries(finder.state.scans)) {
    if (scan.error && scan.endpoint !== endpoint) { dropScan(key); dropped++; }
  }
  finder.state.lastEndpoint = endpoint;
  await persist();
  if (dropped) render();
}

export async function ensureServiceReady() {
  const endpoint = activeEndpoint();
  if (isCloudRoute('receiptAi')) {
    if (finder.serviceReadyFor === 'cloud-ai') return endpoint;
    announce('Checking your Cloud receipt reading service…');
    /** @type {Record<string, any>} */
    let result = await checkReceiptFinderService({ endpoint });
    if (result.level === 'ready' && result.report?.capabilities?.receiptSelfTest) {
      result = describeAiTest(await testReceiptAiService({ endpoint }));
    }
    paintSetupCheck(result);
    render();
    if (result.level !== 'ready' && result.blocksScan !== false) throw new Error(`${result.headline} ${result.steps[0] || ''}`.trim());
    finder.serviceReadyFor = 'cloud-ai';
    await loadDailySweep(endpoint, result.report);
    return endpoint;
  }
  if (!endpoint && finder.deps.hasAppAi?.()) {
    finder.serviceReadyFor = 'app-ai';
    paintSetupCheck({ level: 'ready', headline: 'App AI keys are saved. Scans use Gemini first, then OpenRouter.', steps: [] });
    return '';
  }
  if (!endpoint) throw new Error('Connect your Google Sheet first — the finder reads receipts through that same script.');
  if (finder.serviceReadyFor === endpoint || finder.serviceReadyFor === 'app-ai') return endpoint;
  announce('Checking your receipt reading service…');
  /** @type {Record<string, any>} */
  let result = await checkReceiptFinderService({ endpoint });
  // Prove the key before spending a single Gmail read on it. Checking only that
  // the setting exists is what let a scan work through a mailbox failing every
  // email in turn against a key Google was never going to accept. One tiny call,
  // then cached for the rest of the session by serviceReadyFor.
  if (result.level === 'ready' && result.report?.capabilities?.receiptSelfTest) {
    result = describeAiTest(await testReceiptAiService({ endpoint, idToken: await finder.deps.user().getIdToken() }));
  }
  // If the script's AI key is blocking (e.g. 402 depleted credits, 401 bad key)
  // but the user has working in-app AI keys, silently fall back to those rather
  // than throwing. The script is still used for email fetching; only the AI
  // extraction step moves client-side.
  if (result.blocksScan && finder.deps.hasAppAi?.()) {
    finder.serviceReadyFor = 'app-ai';
    paintSetupCheck({ level: 'warn',
      headline: 'Script AI key problem — using your in-app AI key instead.',
      steps: [result.steps?.[0] || result.headline] });
    render();
    await dropFailuresFromOtherService(endpoint);
    await loadDailySweep(endpoint, result.report);
    return endpoint;
  }
  paintSetupCheck(result);
  render();
  // Only a problem the publisher has to go and fix stops the scan. A spent
  // allowance clears by itself, so letting them try costs one request and may
  // well work; the scan halts on its own at the first refusal either way.
  if (result.level !== 'ready' && result.blocksScan !== false) throw new Error(`${result.headline} ${result.steps[0] || ''}`.trim());
  finder.serviceReadyFor = endpoint;
  await dropFailuresFromOtherService(endpoint);
  await loadDailySweep(endpoint, result.report);
  return endpoint;
}

// One sample receipt, read end to end by the same reader a scan uses, so
// "is the AI working?" has a yes or no answer in a few seconds instead of a
// scan that finds nothing. Costs one AI read; touches no email.
const SAMPLE_RECEIPT = {
  id: 'sample', from: 'Sample Paper Co <billing@example.com>', subject: 'Your receipt from Sample Paper Co',
  body: 'Thank you for your order.\nReceipt #1001\nPrinter paper, 2 reams    $20.00\nHST    $2.60\nTotal paid: $22.60 CAD\nPaid by Visa ending 4242',
  fileParts: [],
};

export async function testReader() {
  if (finder.busy) return;
  const useAppAi = !!finder.deps.hasAppAi?.();
  const endpoint = activeEndpoint();
  if (!useAppAi && !endpoint) throw new Error('Save an AI key in Settings › AI and receipts, or enable Cloud receipt AI in Settings › Cloud services, then test again.');
  finder.busy = true; render();
  const started = Date.now();
  const who = useAppAi ? 'the app’s own AI key' : (isCloudRoute('receiptAi') ? 'Firebase Cloud AI' : 'your legacy Google Sheet script');
  announce(`Testing the reader with a sample receipt, using ${who}…`);
  try {
    const idToken = useAppAi ? undefined : await finder.deps.user().getIdToken();
    const sample = { ...SAMPLE_RECEIPT, account: finder.state.account, date: new Date().toUTCString() };
    const result = await withTimeLimit(AI_LIMIT_MS, undefined, TOO_SLOW_AI, signal => extractFoundReceipts({
      endpoint, idToken, email: sample, signal, readAi: useAppAi ? finder.deps.readAi : undefined }));
    const secs = Math.max(1, Math.round((Date.now() - started) / 1000));
    const total = result.receipts.map(raw => receiptMoney(raw.amount)).find(value => value !== null);
    announce(total === 22.6
      ? `The reader works. It read the sample receipt (total 22.60) in ${secs} seconds, using ${who}.`
      : `The reader answered in ${secs} seconds but did not find the sample’s total of 22.60, so real receipts may be missed. Try again; if it keeps happening, check the AI key in Settings › AI and receipts.`);
  } catch (error) {
    if (error.name === 'AbortError') return;
    announce(`The reader is not working: ${error.message}`);
  } finally { finder.busy = false; render(); }
}
