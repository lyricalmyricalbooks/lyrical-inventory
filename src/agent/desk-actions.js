// What each button on the assistant's pages does.
// `hq` is what desk.js shares with the files beside it.
import { storageRemove, storageSet } from '../data/device.js';
import { el, esc } from './desk-parts.js';
import { cloud } from '../data/cloud.js';
import { buildStockProjection, isPackingListValid, updateStockCase } from './stock-plan.js';
import { ACTIVITY_FILTERS } from './views/activity-view.js';
import { createProposalGraph, requireSeparateConfirmation, setProposalItemStatus } from './proposal-graph.js';
import { BOOK_EXPENSE_OP_TYPE, retryBookExpenseExport, verifyBookExpenseOp } from './expense-op.js';
import { confirmDialog } from '../lib/modal.js';
import { buildReminderEmail, reminderBlockReason } from '../lib/payment-reminders.js';
import { invoiceAmountOwed } from '../lib/invoice-payments.js';
import { inspect } from './planner.js';
import { workflows } from './work.js';
import { expenseToUndo } from './undo.js';
import { CARDS } from './views/approvals-view.js';

/** Said by a button when the page has to be drawn again and everything saved. */
const REDRAW = true;

/**
 * Each button by its name. `press` holds its name, its key, the record with that key, what is typed in the side panel
 * and the last step that can be taken back.
 * @type {Record<string, (hq: any, press: any) => any>}
 */
const ACTIONS = {
  disable: (hq) => {
    hq.intel.stopIntelTurn();
    hq.active = false;
    storageRemove('lm-agent-enabled');
    hq.hide();
    hq.show();
  },
  close: (hq) => {
    hq.drawer.close();
  },
  drawer: (hq) => {
    hq.open();
  },
  page: (hq, { id }) => {
    hq.edit = null;
    hq.expenseDraft = null;
    hq.inlineEdit = null;
    hq.report = null;
    hq.monthEndPanelHtml = '';
    hq.navigate(id);
    if (id === 'settings' && navigator.onLine) void hq.loadSwitches().then(() => hq.page === 'settings' && hq.draw());
  },
  'month-end-reload': async (hq, { a, id }) => {
    if (!hq.ready()) throw Error('Waiting for current records.');
    const requestedMonth = a === 'month-end-reload' ? String(el('ag-me-month')?.value || '').trim() : id || '';
    if (a === 'month-end-reload' && requestedMonth && !/^\d{4}-\d{2}$/.test(requestedMonth)) {
      throw Error('Choose a valid month (YYYY-MM).');
    }
    const { loadAndRenderMonthEndPanel } = await import('./views/month-end-panel.js');
    if (!hq.authorized() || !hq.ready()) return;
    const currentUid = cloud.auth?.currentUser?.uid || '';
    const ctx = hq.app.context();
    const html = await loadAndRenderMonthEndPanel({
      context: {
        ...ctx,
        ...(typeof hq.app.monthEndFeeds === 'function' ? { monthEndFeeds: () => hq.app.monthEndFeeds() } : {}),
      },
      month: requestedMonth,
      session: {
        signedIn: Boolean(currentUid),
        uid: currentUid,
        isPublisher: Boolean(hq.app.allowed()),
        isAuthor: !hq.app.allowed(),
      },
      expectedPublisherUid: hq.uid,
      esc,
    });
    if (!hq.authorized() || !hq.ready()) return;
    hq.monthEndPanelHtml = html;
    if (a === 'month-end-reload') hq.draw({ preserveDrafts: false });
    else hq.navigate('approvals');
  },
  'month-end': (hq, press) => ACTIONS['month-end-reload'](hq, press),
  'close-month-end': (hq) => {
    hq.monthEndPanelHtml = '';
    hq.draw();
  },
  'stock-case-event': async (hq, { id }) => {
    if (!hq.ready()) throw Error('Waiting for current records.');
    const sep = id.indexOf(':');
    if (sep < 1) return;
    const evType = id.slice(0, sep);
    const bookId = id.slice(sep + 1);
    const ctx = hq.app.context();
    const book = ctx.books[bookId];
    if (!book) throw Error('Open a valid title before updating a stock case.');
    const projection = buildStockProjection(book, ctx.states[bookId], hq.today(), hq.edit || {});
    if (projection.unavailable) throw Error('Stock records are unavailable.');
    hq.hydrateStockCases();
    const existing = hq.stockCaseMap.get(bookId) || null;
    const event =
      evType === 'close'
        ? { type: 'close', physicalCountVerified: true }
        : evType === 'pickup_promised'
          ? { type: 'pickup_promised', note: 'Store pickup promised' }
          : evType === 'delivery_slipped'
            ? { type: 'delivery_slipped', note: 'Printer delivery slipped' }
            : null;
    if (!event) return;
    const nextCase = updateStockCase(existing, projection, event);
    const stored = {
      ...nextCase,
      id: `stock-case-${bookId}`,
      kind: 'stock-case',
      name: `Stock case · ${book.title || bookId}`,
      summary: `Status: ${nextCase.status}`,
    };
    const earlier = hq.get(stored.id);
    await hq.save(stored);
    hq.offerUndo(earlier, stored.id, 'Stock case updated.');
    hq.stockCaseMap.set(bookId, stored);
    hq.stockCaseNotice =
      evType === 'close' && nextCase.status !== 'closed'
        ? 'Case stays open — recount store shelves or clear shortage first.'
        : '';
    hq.report = { ...(hq.report || {}), area: 'inventory' };
    hq.edit = { ...(hq.edit || {}), bookId, area: 'inventory' };
    hq.draw({ preserveDrafts: false });
  },
  chip: (hq, { id }) => {
    const req = el('ag-request');
    if (!req) return;
    req.value = id;
    req.focus();
  },
  'act-filter': (hq, { id }) => {
    hq.activityFilter = ACTIVITY_FILTERS.includes(id) ? id : 'all';
    hq.draw();
  },
  'review-next': (hq) => {
    const items = [...hq.root.querySelectorAll('[data-ag-item]')];
    if (!items.length) return;
    const target = items[hq.reviewCursor % items.length];
    hq.reviewCursor = (hq.reviewCursor + 1) % items.length;
    target.scrollIntoView?.({ block: 'nearest' });
    target.focus?.({ preventScroll: true });
  },
  'cancel-inline-edit': (hq) => {
    hq.inlineEdit = null;
    return REDRAW;
  },
  'inline-prev': (hq) => {
    if (hq.inlineEdit?.mode !== 'intel' || hq.inlineEdit.itemIndex <= 0) return;
    const values = [...hq.inlineEdit.values];
    const currentInput = el('ag-inline-value');
    if (currentInput) values[hq.inlineEdit.itemIndex] = currentInput.value;
    hq.inlineEdit = hq.intelInlineState({ ...hq.inlineEdit, values }, hq.inlineEdit.itemIndex - 1);
    hq.draw({ preserveDrafts: false });
  },
  'new-plan': async (hq) => {
    const ctx = hq.app.context();
    const bid = ctx.activeBook && ctx.activeBook !== 'all' && ctx.books[ctx.activeBook]
      ? ctx.activeBook
      : Object.keys(ctx.books)[0] || '';
    const book = ctx.books[bid];
    if (!book) throw Error('Load a title before creating a linked proposal.');
    const stores = ctx.states[bid]?.stores || [];
    const unbilled = (ctx.states[bid]?.ledger || []).filter(e => e && !e.voided && e.type === 'Sale' && e.status === 'pending' && !e.invoiceId);
    const items = unbilled.slice(0, 10).map((e) => ({
      id: 'sale-' + e.id,
      kind: 'consignmentMove',
      bookId: bid,
      moveType: 'Sale',
      before: { status: e.status, invoiceId: null },
      after: { type: 'Sale', storeName: e.storeName || stores.find(st => st.id === e.storeId)?.name || 'Store', qty: e.qty, amountDue: e.amountDue },
      sources: ['ledger:' + e.id],
    }));
    if (items.length) {
      items.push({
        id: 'inv-draft-' + bid,
        kind: 'invoice',
        ownerBookId: bid,
        dependsOn: items.map((x) => x.id),
        after: { taxRate: 0 },
      });
    }
    if (!items.length) throw Error('No unbilled pending consignment sales found on this title.');
    const graph = createProposalGraph({
      id: 'pg-' + crypto.randomUUID(),
      summary: `Unbilled consignment sales & draft invoice · ${book.title}`,
      items,
      ctx: { ...ctx, bankData: hq.app.bankData?.() || null },
    });
    await hq.save({ ...graph, kind: 'proposal-graph', name: graph.summary, status: 'open' });
    hq.navigate('approvals');
  },
  'pg-toggle': async (hq, { id }) => {
    const [gid, itemId, nextStatus] = JSON.parse(id);
    const g = hq.get(gid);
    if (!g) return;
    const updated = setProposalItemStatus(g, itemId, nextStatus, {
      ...hq.app.context(),
      bankData: hq.app.bankData?.() || null,
    });
    await hq.save({ ...updated, kind: 'proposal-graph', name: updated.summary, status: 'open' });
    return REDRAW;
  },
  'pg-edit': (hq, { id }) => {
    const [gid, itemId] = JSON.parse(id);
    const g = hq.get(gid);
    const it = g?.items?.find((x) => x.id === itemId);
    if (!g || !it) return;
    const fieldChoices = Object.keys(it.after || {});
    const fieldName = fieldChoices[0] || 'qty';
    const beforeVal = it.after?.[fieldName] ?? '';
    hq.expenseDraft = null;
    hq.inlineEdit = {
      mode: 'pg',
      graphId: gid,
      itemId,
      recordTitle: g.summary || it.kind,
      fieldChoices: fieldChoices.length ? fieldChoices : [fieldName],
      fieldName,
      fieldLabel: fieldName,
      beforeValue: beforeVal,
      value: String(beforeVal),
      expectedFieldVersion: Number(it.fieldVersions?.[fieldName] || 0),
      inputType: hq.isNumericField(fieldName, beforeVal) ? 'number' : 'text',
      error: '',
    };
    hq.navigate('approvals');
  },
  'pg-drop': async (hq, { x }) => {
    if (!x) return;
    await hq.save({ ...x, status: 'dismissed' });
    return REDRAW;
  },
  'new-expense': (hq) => {
    const ctx = hq.app.context();
    const defaultBook = ctx.activeBook && ctx.activeBook !== 'all' && ctx.books[ctx.activeBook]
      ? ctx.activeBook
      : Object.keys(ctx.books)[0] || '';
    hq.inlineEdit = null;
    hq.expenseDraft = {
      operationId: crypto.randomUUID(),
      bookId: defaultBook,
      date: ctx.today,
    };
    hq.navigate('approvals');
  },
  'cancel-expense': (hq) => {
    hq.expenseDraft = null;
    return REDRAW;
  },
  'verify-op': async (hq, { x }) => {
    if (!x || x.opType !== BOOK_EXPENSE_OP_TYPE) return;
    if (!cloud.desk?.verifyBookExpense || !navigator.onLine) {
      throw Error('Reconnect to verify saved records on the server.');
    }
    const verified = await verifyBookExpenseOp(x, {
      ...hq.expenseDeps(null),
      supportsAtomic: true,
    });
    hq.notice = verified.summary;
    return REDRAW;
  },
  'retry-export': async (hq, { x }) => {
    if (!x || x.opType !== BOOK_EXPENSE_OP_TYPE) return;
    const retried = await retryBookExpenseExport(x, hq.expenseDeps(null));
    hq.notice = retried.sheetExportStatus === 'exported'
      ? 'Google Sheet export completed.'
      : (retried.sheetExportError || retried.status);
    return REDRAW;
  },
  'review-expense-op': (hq, { x }) => {
    if (!x || x.opType !== BOOK_EXPENSE_OP_TYPE) return;
    hq.inlineEdit = null;
    hq.expenseDraft = {
      operationId: x.operationId,
      bookId: x.bookId,
      ...x.approvedValues,
    };
    hq.navigate('approvals');
  },
  new: (hq, { id }) => {
    hq.edit = {
      area: id || 'overview',
      bookId: id === 'inventory' && hq.app.context().activeBook !== 'all' ? hq.app.context().activeBook : '',
    };
    hq.navigate('goals');
  },
  edit: (hq, { x }) => {
    hq.edit = x;
    return REDRAW;
  },
  'cancel-edit': (hq) => {
    hq.edit = null;
    return REDRAW;
  },
  cancel: async (hq, { a, id, x }) => {
    if (a === 'cancel' && !(await confirmDialog('The agent will stop checking this goal.', {
      title: 'Cancel “' + (x.name || 'this goal') + '”?', okLabel: 'Cancel goal', cancelLabel: 'Keep goal', danger: true,
    }))) return;
    await hq.save({ ...x, status: a === 'cancel' ? 'cancelled' : x.status === 'active' ? 'paused' : 'active' });
    hq.offerUndo(x, id, a === 'cancel' ? 'Goal cancelled.' : x.status === 'active' ? 'Goal paused.' : 'Goal resumed.');
    hq.edit = null;
    return REDRAW;
  },
  pause: (hq, press) => ACTIONS.cancel(hq, press),
  check: async (hq, { x }) => {
    hq.report = await hq.check(x);
    hq.edit = x;
    hq.navigate('approvals');
  },
  all: (hq, { id }) => {
    hq.edit = null;
    hq.monthEndPanelHtml = '';
    hq.report = { area: id || 'overview' };
    hq.navigate('approvals');
  },
  inspect: (hq, press) => ACTIONS.all(hq, press),
  book: (hq, { id }) => {
    hq.app.switchBook(id);
    hq.app.switchTab('dashboard');
  },
  route: (hq, { id }) => {
    hq.drawer.close();
    hq.app.switchTab(id);
  },
  bill: (hq, { id }) => {
    const [book, store] = JSON.parse(id);
    if (!hq.ready() || !hq.app.context().states[book]?.stores?.some((st) => st.id === store))
      throw Error('Store changed. Refresh this review.');
    hq.app.switchBook(book);
    if (hq.app.context().activeBook !== book || !hq.ready()) throw Error('Select the invoice owner first.');
    window.openCreateInvoice(store);
  },
  remind: async (hq, { id }) => {
    const [book, key] = JSON.parse(id);
    const inv = hq.app.context().states[book]?.invoices?.find((i) => i.id === key);
    if (!hq.ready() || reminderBlockReason(inv, { today: hq.today(), days: 1 }))
      throw Error('This invoice is no longer eligible.');
    const amountLabel = [
      inv.currencyCode || inv.currency || hq.app.context().books[book].currency,
      invoiceAmountOwed(inv),
    ].join(' ');
    const draft = buildReminderEmail(inv, { amountLabel, attached: false });
    if (await confirmDialog(draft.text, { title: 'Draft reminder · ' + inv.num, okLabel: 'Review invoice' }))
      window.openMoneyRecord({ to: 'invoice', id: key });
  },
  invoice: (hq, { id }) => {
    window.openMoneyRecord({ to: 'invoice', id });
  },
  chase: async (hq, { id }) => {
    // The app's own reminder: it asks before anything is emailed. The
    // panel closes first so that question is not hidden behind it.
    hq.drawer.close();
    await hq.app.remindInvoice(id);
    return REDRAW;
  },
  signal: (hq, { id }) => {
    hq.drawer.close();
    hq.app.openTodoItem(id);
  },
  receipts: (hq) => {
    hq.drawer.close();
    window.openEmailReceiptImportModal();
  },
  bank: (hq) => {
    hq.drawer.close();
    window.openBankCheck();
  },
  bulk: (hq) => {
    hq.navigate('bulk');
    el('intel-bulk').open = true;
  },
  pack: (hq, { id }) => {
    const ctx = hq.app.context();
    const book = ctx.books[id];
    const state = ctx.states[id];
    const prior = hq.report?.rows?.find((r) => r.id === id)?.stock;
    const proj = buildStockProjection(book, state, hq.today(), hq.edit || {});
    const current = inspect(ctx, 'inventory', id, hq.edit || {}).rows[0]?.stock;
    if (
      !hq.ready() ||
      !current?.packed ||
      current.conflict ||
      JSON.stringify(current) !== JSON.stringify(prior) ||
      (prior?.packingFingerprint && !isPackingListValid({ fingerprint: prior.packingFingerprint, qty: current.packed }, proj).valid)
    ) {
      hq.draw();
      throw Error('Stock changed. Review the new quantities.');
    }
    hq.app.openFairKitModal({ packing: { [id]: current.packed } });
  },
  'ask-question': async (hq, { id }) => {
    await hq.ask(id);
    hq.draw();
  },
  ask: async (hq, { id, text }) => {
    if (id === 'home') {
      const said = el('ag-ask')?.value || '';
      const part = hq.home.given.part();
      const given = part && { name: part.name, text: part.text };
      const quick = said.trim() && !given ? await hq.app.quick().catch(() => null) : null;
      if (!hq.authorized()) return;
      if (quick?.looksLikeLog?.(said)) {
        if (el('ag-ask')) el('ag-ask').value = '';
        await hq.startDraft(quick, said);
        return;
      }
      hq.justLogged = '';
      const asked = () => el('intel-thread')?.querySelectorAll('.intel-msg').length || 0;
      const before = asked();
      // Sent: the box is free for the next thing while the answer is on its way.
      if (said.trim() && el('ag-ask')) el('ag-ask').value = '';
      const putBack = given && hq.home.given.sent();
      try {
        await hq.ask(said, given);
        hq.draw();
      } finally {
        // Nothing was sent (offline, no key): give back what was typed.
        if (asked() === before) putBack?.();
        if (asked() === before && el('ag-ask') && !el('ag-ask').value) el('ag-ask').value = said;
      }
      return;
    }
    const quick = text.trim() ? await hq.app.quick().catch(() => null) : null;
    if (!hq.authorized()) return;
    if (quick?.looksLikeLog?.(text)) {
      hq.drawer.close();
      await hq.startDraft(quick, text);
      return;
    }
    const ctx = hq.app.context();
    await hq.ask(
      text +
        '\nCurrent title ID: ' +
        ctx.activeBook +
        '; screen: ' +
        (document.querySelector('.tab-panel.active')?.id || 'shop'),
    );
  },
  log: async (hq, { id, text }) => {
    const quick = await hq.app.quick();
    if (!hq.authorized()) return;
    if (quick._quickLogState.phase === 'review' && text) throw Error('Finish the open Quick Log first.');
    hq.drawer.close();
    quick.openQuickLog({ listen: false });
    if (id !== 'home' && text) await quick.readSentence(text, { localOnly: true });
  },
  voice: (hq, { id }) => {
    const Speech = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!Speech) throw Error('Voice input is unavailable in this browser.');
    const speech = new Speech();
    const input = el(id === 'home' ? 'ag-ask' : 'ag-request');
    speech.onresult = (e) => {
      if (hq.authorized() && (id === 'home' || hq.drawer.open)) input.value = e.results[0][0].transcript;
    };
    hq.drawer.addEventListener('close', () => speech.abort(), { once: true });
    speech.start();
  },
  work: async (hq, { x }) => {
    await hq.openWork(x);
  },
  rewrite: (hq, { x }) => {
    if (!x?.step) return;
    hq.expenseDraft = null;
    hq.inlineEdit = {
      mode: 'rewrite',
      workId: x.id,
      recordTitle: workflows[x.step.area] || x.name || 'Draft',
      fieldName: 'draft',
      fieldLabel: 'Proposed text',
      beforeValue: x.step.draft || '',
      value: String(x.step.draft || ''),
      inputType: 'textarea',
      error: '',
    };
    hq.navigate('approvals');
  },
  reopen: async (hq, { a, id, x }) => {
    await hq.save({
      ...x,
      status: { done: 'reviewed', postpone: 'postponed', reject: 'rejected', reopen: 'open' }[a],
    });
    hq.offerUndo(x, id, { done: 'Marked done.', postpone: 'Postponed.', reject: 'Rejected.', reopen: 'Back in approvals.' }[a]);
    return REDRAW;
  },
  done: (hq, press) => ACTIONS.reopen(hq, press),
  postpone: (hq, press) => ACTIONS.reopen(hq, press),
  reject: (hq, press) => ACTIONS.reopen(hq, press),
  'cancel-task': async (hq, { id, x }) => {
    if (!x) return;
    hq.intel.stopIntelTurn();
    await hq.save({ ...x, status: 'cancelled', summary: 'Stopped by publisher. Remaining steps cancelled.' });
    hq.offerUndo(x, id, 'Stopped.');
    return REDRAW;
  },
  resume: async (hq, { x }) => {
    await hq.ask(
      x.name +
        (x.steps?.length
          ? '\nPreviously checked: ' + x.steps.join(', ') + '. Refresh evidence before continuing.'
          : ''),
    );
  },
  restore: async (hq, { x }) => {
    if (x.agentId && hq.get('execution-' + x.agentId)) throw Error('Check the existing execution in Activity.');
    if (x.agentId && hq.openBatches().some((b) => b.agentId === x.agentId)) {
      hq.navigate('approvals');
      return;
    }
    if (x.of === 'entries' || x.of === 'press') {
      hq.intel.stageAgentBatch({ kind: x.of, summary: x.name, items: x.items, rejected: [], warnings: [] }, x.agentId);
      hq.navigate('approvals');
    } else await hq.restage(x.items, false, x.agentId);
  },
  undo: async (hq, { x }) => {
    await hq.restage(x.items, true);
  },
  'undo-step': async (hq, { last }) => {
    if (!last) return;
    const now = hq.get(last.id);
    if (!now || JSON.stringify(hq.bare(now)) !== last.after)
      throw Error('This has changed since, so nothing was undone.');
    // A record that did not exist before is retired: nothing lists this kind.
    await hq.save(last.before || { ...hq.bare(now), kind: 'removed' });
    hq.hydrateStockCases();
    hq.edit = null;
    hq.notice = 'Undone.';
    return REDRAW;
  },
  'undo-edits': async (hq, { x }) => {
    if (!x || x.kind !== 'receipt' || x.undoneAt) return;
    if (!hq.ready()) throw Error('Waiting for current records.');
    if (x.conflict) throw Error('Choose which version of this record to keep first.');
    const back = await hq.intel.undoAppliedEdits(x.items);
    if (!back) return REDRAW;
    if (!back.length) throw Error('Could not save, so nothing was undone.');
    const left = x.items.filter((i) => !back.some((b) => b.ref === i.ref));
    await hq.save(left.length ? { ...x, items: left } : { ...x, status: 'Undone', undoneAt: Date.now() });
    if (!left.length) hq.intel.markUndone(x.id.replace('execution-', ''));
    hq.notice = left.length ? 'Some changes could not be saved. Try Undo again.' : 'Undone.';
    return REDRAW;
  },
  'make-invoice': async (hq, { id }) => {
    const [bookId, storeId] = JSON.parse(id);
    if (!hq.ready()) throw Error('Waiting for current records.');
    hq.openMoneyCard('invoice', (await hq.invoicing()).previewShopInvoice(bookId, storeId));
  },
  'mark-paid': async (hq, { id }) => {
    if (!hq.ready()) throw Error('Waiting for current records.');
    const preview = (await hq.invoicing()).previewPayment(id);
    hq.openMoneyCard('payment', preview);
    // An invoice in another currency needs its rate straight away.
    if (preview.currency !== preview.bookCurrency) await hq.paymentTyped(true);
  },
  'money-cancel': (hq) => {
    hq.moneyCard = null;
    return REDRAW;
  },
  'full-invoice': (hq) => {
    if (hq.moneyCard?.type !== 'invoice') return;
    const { bookId, storeId } = hq.moneyCard.preview;
    hq.moneyCard = null;
    hq.draw();
    hq.app.switchBook(bookId);
    if (hq.app.context().activeBook !== bookId || !hq.ready()) throw Error('Select the invoice owner first.');
    window.openCreateInvoice(storeId);
  },
  'save-invoice': async (hq) => {
    if (hq.moneyCard?.type !== 'invoice') return;
    if (!hq.ready()) throw Error('Waiting for current records.');
    const { preview } = hq.moneyCard;
    const dueDate = el('ag-inv-due').value;
    const email = el('ag-inv-email').value.trim();
    const jobs = await hq.invoicing();
    if (!hq.authorized() || hq.moneyCard?.preview !== preview) return;
    const { invoice } = jobs.createShopInvoice(preview, { dueDate, email });
    await hq.recordMoney({
      kind: 'invoice-made',
      title: `Invoice ${invoice.num} · ${hq.amountText(preview.currency, invoice.total)}`,
      detail: [preview.storeName, dueDate && 'due ' + new Date(dueDate + 'T12:00:00').toLocaleDateString(undefined, { day: 'numeric', month: 'short' })].filter(Boolean).join(' · '),
      made: { bookId: preview.bookId, invoiceId: invoice.id, num: invoice.num, updatedAt: invoice.updatedAt },
    });
    return REDRAW;
  },
  'save-payment': async (hq) => {
    if (hq.moneyCard?.type !== 'payment') return;
    if (!hq.ready()) throw Error('Waiting for current records.');
    const { preview } = hq.moneyCard;
    const entry = {
      amount: el('ag-pay-amount').value,
      currency: el('ag-pay-cur').value,
      date: el('ag-pay-date').value,
      rate: el('ag-pay-rate').value,
      method: el('ag-pay-method').value,
    };
    const jobs = await hq.invoicing();
    if (!hq.authorized() || hq.moneyCard?.preview !== preview) return;
    const snapshot = jobs.payInvoice(preview.invoiceId, entry);
    await hq.recordMoney({
      kind: 'invoice-paid',
      title: `${preview.num} marked paid · ${snapshot.received}`,
      detail: [preview.storeName, entry.method].filter(Boolean).join(' · '),
      snapshot,
    });
    return REDRAW;
  },
  'email-invoice': async (hq, { x }) => {
    if (!x || x.kind !== 'invoice-made' || x.undoneAt) return;
    await (await hq.invoicing()).emailMadeInvoice(x.made.invoiceId);
    await hq.save({ ...x, emailed: true });
    return REDRAW;
  },
  'undo-payment': async (hq, { a, x }) => {
    const kind = a === 'undo-invoice' ? 'invoice-made' : 'invoice-paid';
    if (!x || x.kind !== kind || x.undoneAt) return;
    if (!hq.ready()) throw Error('Waiting for current records.');
    if (x.conflict) throw Error('Choose which version of this record to keep first.');
    const jobs = await hq.invoicing();
    const made = kind === 'invoice-made';
    const question = made
      ? `${x.made.num} is removed and its sales go back to not billed.${x.emailed ? ' You opened the email for it, so if you sent it, tell them it is cancelled.' : ''}`
      : `${x.snapshot.num} goes back to unpaid and ${x.snapshot.storeName} owes it again.${x.snapshot.stripeLink ? ' Its Stripe pay link stays off; make a new one from the invoice.' : ''}`;
    if (made && jobs.madeInvoiceBlock(x.made)) throw Error(jobs.madeInvoiceBlock(x.made));
    if (!(await confirmDialog(question, {
      title: made ? 'Delete this invoice?' : 'Undo this payment?',
      okLabel: made ? 'Delete invoice' : 'Undo payment',
      cancelLabel: 'Keep', danger: true,
    }))) return;
    // Read again: another tap or device may have undone it meanwhile.
    const now = hq.get(x.id);
    if (!hq.authorized() || !now || now.undoneAt) return;
    if (made) jobs.removeMadeInvoice(now.made);
    else jobs.undoPayment(now.snapshot);
    await hq.save({ ...now, status: 'Undone', undoneAt: Date.now() });
    hq.notice = made ? 'Invoice removed.' : 'Payment taken back.';
    return REDRAW;
  },
  'undo-invoice': (hq, press) => ACTIONS['undo-payment'](hq, press),
  'undo-log': async (hq, { x }) => {
    if (!x || x.kind !== 'quicklog' || x.undoneAt) return;
    if (!hq.ready()) throw Error('Waiting for current records.');
    if (x.conflict) throw Error('Choose which version of this record to keep first.');
    const quick = await hq.app.quick();
    if (!(await confirmDialog(
      `${x.lines.join('\n')}\n\nOnly this is taken back. Stock and money go back to how they were.`,
      { title: 'Undo this entry?', okLabel: 'Undo', cancelLabel: 'Keep', danger: true },
    ))) return;
    // Read again: another tap or device may have undone it meanwhile.
    const now = hq.get(x.id);
    if (!hq.authorized() || !now || now.undoneAt) return;
    if (quick.missingRows(now.logged))
      throw Error('Not all of this is on this device, so nothing was undone. Let the app sync, or remove it from History or Expenses.');
    const back = quick.takeBack(now.logged);
    await hq.save({ ...now, status: 'Undone', undoneAt: Date.now() });
    hq.notice = back ? 'Taken back out of your books.' : 'Nothing left to undo. It had already been removed.';
    return REDRAW;
  },
  'undo-entries': async (hq, { x }) => {
    if (!x || x.of !== 'entries' || x.undoneAt) return;
    if (!hq.ready()) throw Error('Waiting for current records.');
    if (x.conflict) throw Error('Choose which version of this record to keep first.');
    await hq.intel.bankFor(x.logged);
    const stop = hq.intel.whyNotBack(x.logged);
    if (stop) throw Error(stop);
    const [one, many] = x.logged?.[0]?.kind === 'change' ? ['change', 'changes'] : ['entry', 'entries'];
    if (!(await confirmDialog(
      `${x.lines.join('\n')}\n\n${one === 'change' ? 'Only this is taken back. The records go back to how they were.' : 'Only this is taken back. Stock and money go back to how they were.'}`,
      { title: x.lines.length === 1 ? `Undo this ${one}?` : `Undo these ${x.lines.length} ${many}?`, okLabel: 'Undo', cancelLabel: 'Keep', danger: true },
    ))) return;
    // Read again: another tap or device may have undone it, or used it, meanwhile.
    const now = hq.get(x.id);
    if (!hq.authorized() || !now || now.undoneAt) return;
    const since = hq.intel.whyNotBack(now.logged);
    if (since) throw Error(since);
    await hq.intel.takeBackEntries(now.logged);
    await hq.save({ ...now, status: 'Undone', undoneAt: Date.now() });
    hq.intel.markUndone(now.id.replace('execution-', ''));
    hq.notice = 'Taken back out of your books.';
    return REDRAW;
  },
  'undo-expense': async (hq, { x }) => {
    if (!x || x.opType !== BOOK_EXPENSE_OP_TYPE) return;
    if (!hq.ready()) throw Error('Waiting for current records.');
    if (x.conflict) throw Error('Choose which version of this record to keep first.');
    const env = () => ({ state: hq.app.context().states[x.bookId], bankData: hq.app.bankData?.() });
    const row = expenseToUndo(x, env());
    const sent = ['exported', 'queued', 'unknown'].includes(x.sheetExportStatus);
    if (!(await confirmDialog(
      `“${row.desc}” comes off ${x.bookTitle}${sent ? ' and its row is removed from your Google Sheet' : ''}. The receipt file is kept.`,
      { title: 'Undo this expense?', okLabel: 'Undo', cancelLabel: 'Keep', danger: true },
    ))) return;
    // Checked again: the books can change while the question is on screen.
    expenseToUndo(x, env());
    await hq.app.removeExpense(x.bookId, row.id, { sheetsId: sent ? x.sheetsId : '' });
    if (env().state.expenses?.some((e) => e?.operationId === x.operationId))
      throw Error('The expense could not be removed. Check the Expenses tab.');
    await hq.save({
      ...x,
      expenseStatus: 'undone',
      sheetExportStatus: sent ? 'removed' : 'not sent',
      sheetExportError: '',
      status: 'Undone',
      undoneAt: Date.now(),
      checkItems: [],
    });
    hq.notice = 'Expense removed from your books.';
    return REDRAW;
  },
  revise: (hq, { id }) => {
    const b = hq.approvalMap.get(id);
    const items = (b?.items || []).filter((it) => !b.skipped.includes(it.ref));
    if (!items.length) return;
    hq.expenseDraft = null;
    hq.inlineEdit = hq.intelInlineState(
      { mode: 'intel', batchId: id, agentId: b.agentId, items, values: items.map((it) => it.after), recordTitle: b.summary || 'Proposal' },
      0,
    );
    hq.navigate('approvals');
  },
  later: async (hq, { id }) => {
    const b = hq.approvalMap.get(id);
    await hq.save({
      id: 'later-' + crypto.randomUUID(),
      kind: 'proposal',
      name: b.summary,
      status: 'open',
      items: b.items.filter((it) => !b.skipped.includes(it.ref)),
      ...(CARDS.has(b.kind) ? { of: b.kind } : {}),
    });
    hq.intel.dismissIntelProposal(id);
    hq.notice = 'Saved in Activity for later.';
    return REDRAW;
  },
  limit: async (hq) => {
    const limit = Number(hq.root.querySelector('[name=limit]').value);
    if (!Number.isInteger(limit) || limit < 0 || limit > 1000)
      throw Error('Choose a number of requests between 0 and 1,000.');
    const dollars = hq.root.querySelector('[name=dollars]');
    if (dollars && Number(dollars.value) !== hq.meter?.capDollars) {
      const capDollars = Number(dollars.value);
      if (!Number.isInteger(capDollars) || capDollars < 1 || capDollars > 100)
        throw Error('Choose a whole number of dollars from 1 to 100.');
      await hq.loadMeter({ capDollars });
    }
    await hq.save({ ...hq.settings(), limit });
    hq.notice = 'Limits saved.';
    return REDRAW;
  },
  'ai-switch': async (hq, { id }) => {
    hq.notice = await hq.pressSwitch(id, id === 'website' ? hq.site?.off === true : hq.meter?.off === true);
    return REDRAW;
  },
  practise: (hq) => {
    void hq.practising.start().catch(hq.warn);
  },
  'practise-stop': (hq) => {
    hq.practising.stop();
  },
  forget: async (hq, { id }) => {
    await hq.practising.forget(id);
    void hq.sync();
    return REDRAW;
  },
  schedule: async (hq, { id }) => {
    if (
      id !== 'status' &&
      !(await confirmDialog('Change scheduled email checks to ' + id + '?', {
        title: 'Google Sheet schedule', okLabel: 'Change schedule',
      }))
    )
      return;
    hq.schedule = await hq.sheet('agentschedule', { op: id === 'status' ? 'status' : 'set', cadence: id });
    if (!hq.schedule.cadence) throw Error('Paste the v68 Sheet script and redeploy it.');
    await hq.save({ ...hq.settings(), watch: hq.schedule.cadence !== 'off' });
    await hq.findings();
    return REDRAW;
  },
  digest: async (hq) => {
    const pending = hq.openBatches().length + hq.records().filter((r) => r.kind === 'work' && r.status === 'open').length;
    const openFindings = hq.records().filter((r) => r.kind === 'finding' && r.status === 'open').length;
    const digestText = `Pending decisions: ${pending}\nScheduled email checks: ${openFindings}\nDate: ${hq.today()}`;
    const gate = await requireSeparateConfirmation(
      'message',
      { record: 'Owner-only shop digest', recipient: 'Your publisher email (Sheet owner)', timing: 'Send now' },
      (opts) => confirmDialog(opts.message, opts),
    );
    if (!gate.confirmed) return;
    await hq.sheet('agentdigest', { summary: digestText });
    hq.notice = 'Owner digest sent to your publisher address.';
    return REDRAW;
  },
  ack: async (hq, { id, x }) => {
    await hq.sheet('agentfindings', { op: 'ack', ids: [id.slice(5)] });
    await hq.save({ ...x, status: 'reviewed' });
    return REDRAW;
  },
  accept: async (hq, { id }) => {
    if (!(await confirmDialog('The version you changed on this device will be discarded.', {
      title: 'Keep the newer version?', okLabel: 'Keep newer', cancelLabel: 'Not yet', danger: true,
    }))) return;
    await hq.db.acceptRemote(id);
    return REDRAW;
  },
};

/** Does what one button says. */
export async function action(hq, a, id) {
  if (!hq.authorized()) return hq.hide();
  const last = hq.stepBack;
  hq.stepBack = null;
  hq.error = '';
  hq.notice = '';
  if (a === 'enable') {
    storageSet('lm-agent-owner', hq.uid);
    storageSet('lm-agent-enabled', '1');
    hq.active = true;
    await hq.init();
    return;
  }
  if (!hq.active) return;
  const x = hq.get(id);
  const text = el('ag-request')?.value || '';
  if (Object.hasOwn(ACTIONS, a) && (await ACTIONS[a](hq, { a, id, x, text, last })) !== REDRAW) return;
  hq.draw();
  void hq.sync();
}
