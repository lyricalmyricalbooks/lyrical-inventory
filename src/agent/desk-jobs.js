// The work behind the pages: opening a job, checking goals, asking, and keeping everything in step.
// `hq` is what desk.js shares with the files beside it.
import { monthIn } from './jobs.js';
import { runIntelTool } from '../lib/publisher-intel-tools.js';
import { handedOver, websiteEdits, websiteSwitches } from './website.js';
import { prepareWork } from './work.js';
import { cloud } from '../data/cloud.js';
import { tellScript } from '../data/sheet-script.js';
import { dedupeFindings, goalDue, reconcileWorkAgainstLive } from './reconcile.js';
import { inspect } from './planner.js';
import { settleQueuedExport } from './expense-op.js';
import { el } from './desk-parts.js';
import { callCloud } from '../lib/cloud-api.js';
import { noteAiOff } from '../lib/ai-switch.js';

// The website's request opens where the job is done. A price, name or ISBN becomes this app's own proposal, built
// from the book as it is now.
export async function openWebsiteRequest(hq, x) {
  const { area, bookId, pack, reason } = x.step || {};
  if (area === 'book') return hq.app.switchTab('website');
  if (area === 'close') return hq.action('month-end', monthIn(reason));
  if (area === 'fair') return pack?.length ? hq.app.openFairKitModal({ packing: Object.fromEntries(pack.map((p) => [p.id, p.copies])) }) : hq.navigate('goals');
  if (area === 'stock' && bookId) return hq.app.editBook(bookId, 'print');
  if (area === 'stock') {
    hq.edit = { area: 'inventory', name: reason };
    hq.report = { area: 'inventory' };
    return hq.navigate('approvals');
  }
  const out = runIntelTool('proposeEdits', { edits: websiteEdits(x), summary: 'From the website' }, hq.intel.intelContext());
  if (!out.ok) throw Error(out.rejected?.[0]?.reason || out.error);
  const batchId = crypto.randomUUID();
  hq.intel.stageAgentBatch(out.batch, batchId);
  await hq.save({ ...x, status: 'reviewed', batchId });
  hq.navigate('approvals');
  void hq.sync(false);
}

export async function openWork(hq, x) {
  if (!hq.ready() || x.conflict || x.status !== 'open') throw Error('Refresh the review first.');
  if (handedOver(x)) return hq.openWebsiteRequest(x);
  const [step] = prepareWork([x.step], hq.app.context());
  const { bookId, area } = step;
  if (area === 'invoice') return hq.action('bill', JSON.stringify([bookId, step.storeId]));
  if (area === 'reminder') return hq.action('remind', JSON.stringify([bookId, step.invoiceId]));
  if (area === 'bank' || area === 'receipts') return hq.action(area, '');
  if (area === 'catalog') return hq.action('bulk', '');
  if (area === 'rule') {
    await hq.home.shared.addRule(step.draft);
    return hq.action('done', x.id);
  }
  if (area === 'log') {
    const quick = await hq.app.quick();
    if (!hq.ready() || quick._quickLogState.phase !== 'idle') throw Error('Finish the open Quick Log first.');
    quick.openQuickLog({ listen: false });
    await quick.readSentence(step.draft, { localOnly: true });
    return;
  }
  if (area === 'stock' || area === 'fair') {
    hq.edit = { bookId, area: 'inventory', name: step.reason };
    if (area === 'fair') hq.navigate('goals');
    else {
      hq.report = { area: 'inventory' };
      hq.navigate('approvals');
    }
    return;
  }
  const tab = {
    author: 'dashboard',
    submissions: 'opencall',
    customer: 'customers',
    website: 'website',
    // A saved Big Cartel job opens the orders, where those sales still are.
    bigcartel: 'website',
    shipping: 'shipping',
    connections: 'sheets',
    subscriptions: 'taxcenter',
    payments: 'reconcile',
    close: 'taxcenter',
  }[area];
  if (bookId) hq.app.switchBook(bookId);
  if (tab) hq.app.switchTab(tab);
}

export async function hashFile(hq, file) {
  if (!file || !crypto?.subtle?.digest) return '';
  try {
    const buf = await file.arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', buf);
    return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return '';
  }
}

export function expenseDeps(hq, uploadFile) {
  return {
    uid: hq.uid,
    authorized: hq.authorized,
    ready: hq.ready,
    getBooks: () => hq.app.context().books,
    getStates: () => hq.app.context().states,
    getBusinessExpenses: () => hq.app.context().input?.taxCenter?.businessExpenses || [],
    getBankData: () => hq.app.bankData?.() || null,
    supportsAtomic: !!(
      cloud.desk?.commitBookExpense &&
      navigator.onLine &&
      hq.app.isFirestoreBook?.(hq.expenseDraft?.bookId || '')
    ),
    hasSheets: !!hq.app.hasSheets?.(),
    commitAtomic: (args) => cloud.desk.commitBookExpense(args),
    verifyExpense: ({ uid: u, bookId, operationId }) => cloud.desk.verifyBookExpense(u, bookId, operationId),
    exportExpenseRow: hq.app.exportExpenseRow,
    uploadReceipt: uploadFile
      ? async (op) => {
          if (!hq.app.saveReceipt) return { status: 'failed', error: 'Receipt saving is unavailable here.' };
          const saved = await hq.app.saveReceipt(uploadFile, op.bookTitle, {
            date: op.approvedValues.date,
            desc: op.approvedValues.desc,
            cat: op.approvedValues.cat,
            amount: op.approvedValues.amount,
            currency: op.approvedValues.currency,
            book: op.bookTitle,
            index: 0,
          });
          return saved?.ref ? { refs: [saved.ref] } : { status: 'failed', error: 'Could not save the receipt.' };
        }
      : undefined,
    onVerified: async (bookId, exp) => {
      hq.app.onExpenseSaved?.(bookId, exp);
    },
    persist: async (op) => {
      await hq.save(op);
    },
  };
}

export async function sheet(hq, action, data) {
  const url = hq.app.sheets();
  if (!url || !hq.authorized() || !navigator.onLine) throw Error('Connect your Google Sheet and go online first.');
  const idToken = await cloud.auth.currentUser.getIdToken();
  if (
    !hq.authorized() ||
    hq.app.sheets() !== url ||
    !/^https:\/\/script\.google\.com\/macros\/s\/[\w-]+\/exec$/.test(url)
  )
    throw Error('Check the Sheet connection.');
  const out = await tellScript(url, action, data, { idToken, signal: AbortSignal.timeout(20000) });
  if (!out.ok || !hq.authorized()) throw Error(out.error || 'Paste the v68 Sheet script and redeploy it.');
  return out;
}

export async function findings(hq) {
  if (!hq.settings().watch || !hq.app.sheets()) return;
  await hq.trackStep('Check scheduled emails', async () => {
    const inbox = await hq.sheet('agentfindings', { op: 'list' });
    const { findings = [] } = inbox;
    hq.schedule = { ...hq.schedule, cadence: hq.schedule?.cadence || 'Scheduled', last: inbox.last, full: inbox.full };
    if (inbox.full) hq.notice = 'Checks paused. Review scheduled findings to free space.';
    const { fresh } = dedupeFindings(
      hq.records(),
      findings.map((f) => ({ ...f, id: 'mail-' + f.id, source: 'mail', sourceId: f.id, revision: f.through || 0 })),
    );
    for (const f of fresh) {
      await hq.save({
        id: f.id,
        kind: 'finding',
        source: 'mail',
        sourceId: f.sourceId,
        dedupeKey: f.dedupeKey,
        name: 'Email check',
        status: 'open',
        receipts: f.receipts,
        deliveries: f.deliveries,
        openCall: f.openCall,
        receiptScan: f.receiptScan,
        capped: f.capped,
        through: f.through,
      });
    }
  });
}

export async function check(hq, g) {
  if (!hq.ready() || g.conflict) throw Error('Waiting for current shop data.');
  if (g.bookId && !hq.app.context().books[g.bookId]) throw Error('A goal refers to a missing title.');
  const r = inspect(hq.app.context(), g.area, g.bookId, g);
  if (r.rows.some((x) => x.unavailable)) throw Error('Some books have not loaded yet.');
  const s = g.bookId && r.rows[0]?.stock;
  const summary =
    r.signals.length +
    ' checks · ' +
    hq.today() +
    (r.quietStores ? ' · ' + r.quietStores + ' quiet stores' : '') +
    (s ? ' · Pack ' + s.packed + ' of ' + s.target + ' · Short ' + s.shortage : '');
  const evidence=r.signals.map(x=>x.id);
  const prior=hq.get(g.id);
  if(!prior || prior.summary!==summary || JSON.stringify(prior.evidence)!==JSON.stringify(evidence)) {
    await hq.save({id:crypto.randomUUID(),kind:'check',goal:g.id,name:g.name,status:'Checked',summary,evidence});
  }
  await hq.save({ ...g, checked: hq.today(), summary, evidence });
  return r;
}

export async function refresh(hq) {
  if (!hq.authorized()) return hq.hide();
  if (!hq.active || !hq.intel || hq.running || document.hidden) return;
  hq.running = true;
  try {
    await hq.trackStep('Refresh shop review', async () => {
      if (hq.ready()) {
        const reconciled = reconcileWorkAgainstLive(hq.records(), hq.app.context());
        for (const item of reconciled.resolved) await hq.save(item);
        for (const g of hq.goals().filter((g) => goalDue(g, hq.today()) && !g.conflict)) await hq.check(g);
        hq.lastSuccessAt = new Date().toISOString();
      }
      if (navigator.onLine) {
        await hq.findings().catch((e) => {
          hq.error = e.message;
        });
        await hq.sync(true);
        await hq.settleSheetExports();
        void hq.plans.watch().catch((e) => console.warn('Agent: could not read what became of a plan', e));
        void hq.home.load().then(() => hq.home.tell()).catch((e) => console.warn('Agent: could not reach the shared record', e));
      }
    });
    if (!hq.edit && !hq.inlineEdit && !hq.expenseDraft && !hq.root.contains(document.activeElement)) hq.draw();
    else hq.briefing();
  } catch (e) {
    hq.error = e.message;
  } finally {
    hq.running = false;
  }
}

export async function settleSheetExports(hq) {
  for (const op of hq.records().filter((x) => x.sheetExportStatus === 'queued' && x.sheetsId && !x.conflict)) {
    const next = settleQueuedExport(op, await hq.app.sheetRowState?.(op.sheetsId)?.catch(() => null));
    if (next) await hq.save(next);
  }
}

export async function sync(hq, pull = false) {
  if (hq.syncing && !pull) return;
  hq.syncing = true;
  try {
    await hq.trackStep(pull ? 'Sync updates' : 'Save cloud sync', () => hq.db.sync(pull));
  } catch {
    hq.error = 'Private work saved on this device. Cloud sync needs attention.';
  } finally {
    hq.syncing = false;
  }
}

export async function ask(hq, text, given) {
  if (!text.trim() && !given) throw Error('Enter a question first.');
  hq.home.toChat({ talk: true });
  hq.navigate('assistant');
  el('intel-input').value = text;
  hq.providerOutOfCredits = false;
  await hq.trackStep('Ask assistant', () => hq.intel.sendIntelMessage(given));
  // Nothing was sent (offline, or no AI yet): back to today's list.
  if (!hq.home.chatting()) hq.home.toChat({ talk: false });
}

export async function restage(hq, items, undo = false, agentId) {
  const ctx = hq.intel.intelContext();
  const edits = items.map((i) => ({
    target: i.target,
    id: i.id,
    bookId: i.bookId,
    field: i.fieldName,
    value: undo ? i.before : i.after,
  }));
  if (undo && items.some((i) => i.sidePatch || i.before == null))
    throw Error('Review this correction in its original screen.');
  const out = runIntelTool(
    'proposeEdits',
    { edits, summary: undo ? 'Undo selected changes' : 'Revised changes' },
    ctx,
  );
  if (
    !out.ok ||
    out.batch.items.length !== items.length ||
    out.batch.items.some((v, i) => v.before !== (undo ? items[i].after : items[i].before))
  )
    throw Error('Records have changed. Review the current values before proceeding.');
  hq.intel.stageAgentBatch(out.batch, agentId);
  hq.navigate('approvals');
  return true;
}

/** The owner's own press. Each server keeps its own switch, so off holds with this app closed. */
export async function pressSwitch(hq, which, on) {
  if (!navigator.onLine) throw Error('Connect to the internet to use the switches.');
  if (which === 'website') {
    hq.site = await websiteSwitches({ site: on });
    hq.websiteOn = hq.site.on;
    void hq.home.shared.load({ force: true }).then(() => { if (hq.authorized()) hq.draw(); }).catch(() => {});
    if (!on) return "The website's AI is off. Nothing there can spend.";
    return hq.site.on ? "The website's AI is on." : "The website's AI is on. Its Assistant rests until it passes a practice, which only you can start.";
  }
  await hq.loadMeter({ off: !on });
  if (!on) hq.practising.stop();
  hq.intel.renderIntel?.({ keep: true });
  // Claude is asked through the website, so the website has to know as well.
  try {
    hq.site = await websiteSwitches({ inventory: on });
  } catch {
    return `The inventory app's AI is ${on ? 'on' : 'off'}, but the website could not be told, so ${on ? 'Claude may not answer yet' : 'Claude is stopped on this device only'}. Try the switch again in a minute.`;
  }
  return on ? "The inventory app's AI is on." : "The inventory app's AI is off. Nothing here can spend.";
}

export async function loadMeter(hq, change = {}) {
  const out = await callCloud('money', 'aimeter', change);
  if (!out?.ok) throw Error(out?.error || 'Could not reach the AI limit.');
  hq.meter = out.meter;
  if (typeof hq.meter?.off === 'boolean') noteAiOff(hq.meter.off);
}
