// What each book did in the month: its sales, its costs, its author, its stores and its invoices.
import { calcArtistEarnings } from '../lib/earnings.js';
import { invoiceAmountOwed } from '../lib/invoice-payments.js';
import { getBookCurrencyCode, roundCents } from '../lib/money.js';
import { expenseMissingReceipt, isGratuityExpense } from '../lib/receipt-storage.js';
import { ensureCurrency } from './month-end-money.js';
import {
  classifyExpense, evidenceItem, inMonth, isFairSale, isIsoDay, isKnownNumber, isoDay, isPosSale, isReturnEntry,
  normOrderKey, resolveCurrency, uniqueStrings,
} from './month-end-words.js';

/** Walks every book: sales, costs, its author, its stores and its invoices. */
export function readBooks({ month, books, states, monthStart, monthEnd, reportingBase, currencies, globalMissingEvidence, conflicts, pushMissing, ledgerOrderNums, postedOrderExpenses, expensedStripeCharges, salesRecords, posRecords, fairEvents, missingReceiptItems, authorAccounts, storeDiscrepancies, openInvoices, buyerOrders, monthTaxItems, fxItemsToCheck }) {
  for (const [bookId, book] of Object.entries(books || {})) {
    const state = states?.[bookId];
    if (!state || state._loadFailed) {
      pushMissing(globalMissingEvidence, evidenceItem(
        `missing-state:${bookId}`,
        'books',
        `Book "${book?.title || bookId}" did not load; excluded from month totals.`,
        { severity: 'error', sourceId: bookId },
      ));
      continue;
    }

    const bookCur = getBookCurrencyCode(book);
    const hist = Array.isArray(state.hist) ? state.hist : [];

    readSales({ month, reportingBase, currencies, pushMissing, ledgerOrderNums, salesRecords, posRecords, fairEvents, buyerOrders, monthTaxItems, fxItemsToCheck, bookId, book, hist });

    // Book expenses
    readBookCosts({ month, reportingBase, currencies, pushMissing, postedOrderExpenses, expensedStripeCharges, fairEvents, missingReceiptItems, monthTaxItems, fxItemsToCheck, bookId, book, state });

    // Author royalties via calcArtistEarnings (chronological delta for `month`).
    readAuthorAccount({ month, monthStart, monthEnd, currencies, pushMissing, authorAccounts, bookId, book, state, bookCur, hist });

    // Store shelf vs ledger reconciliation (never infer a sale from a discrepancy).
    readStores({ monthEnd, conflicts, pushMissing, storeDiscrepancies, bookId, state, bookCur });

    // Open invoices via invoiceAmountOwed.
    readOpenInvoices({ currencies, openInvoices, bookId, book, state });
  }
}

/** The month's sales, returns and fairs for one book. */
function readSales({ month, reportingBase, currencies, pushMissing, ledgerOrderNums, salesRecords, posRecords, fairEvents, buyerOrders, monthTaxItems, fxItemsToCheck, bookId, book, hist }) {
  for (const h of hist) {
    if (!h || h.voided || h.gratuity || h.chan === 'Gratuity') continue;
    if (!inMonth(h.date, month)) continue;
    const srcId = String(h.id ?? h.sheetsId ?? h.num ?? `${bookId}:${h.date}`);
    const cur = resolveCurrency(h.cur || h.currency, book);
    const acc = ensureCurrency(currencies, cur);

    if (h.num) ledgerOrderNums.set(normOrderKey(h.num), { id: srcId, bookId, cur, entry: h });

    if (isReturnEntry(h)) {
      const retRaw = h.returnedAmount !== undefined
        ? h.returnedAmount
        : (isKnownNumber(h.qty) && isKnownNumber(h.price)
          ? roundCents(Math.abs(Number(h.qty)) * Number(h.price))
          : null);
      acc.returns.add(retRaw, srcId);
      if (!isKnownNumber(retRaw)) {
        pushMissing(null, evidenceItem(
          `unknown-return:${srcId}`,
          'sales',
          `Return ${srcId} has no usable amount.`,
          { severity: 'error', sourceId: srcId, currency: cur },
        ));
      }
      if (h.tax !== undefined) {
        acc.taxCollected.add(isKnownNumber(h.tax) ? Number(h.tax) : null, srcId);
        monthTaxItems.push({ sourceId: srcId, currency: cur, kind: 'collected', amount: isKnownNumber(h.tax) ? Number(h.tax) : null });
      }
      salesRecords.push({ id: srcId, bookId, currency: cur, type: 'return', amount: isKnownNumber(retRaw) ? roundCents(Number(retRaw)) : null });
      continue;
    }

    if (h.consignmentLink) continue;

    const grossRaw = isKnownNumber(h.qty) && isKnownNumber(h.price)
      ? roundCents(Number(h.qty) * Number(h.price))
      : null;
    const discRaw = h.discount === undefined ? 0 : (isKnownNumber(h.discount) ? roundCents(Math.max(0, Number(h.discount))) : null);
    acc.grossSales.add(grossRaw, srcId);
    acc.discounts.add(discRaw, srcId);
    if (grossRaw === null) {
      pushMissing(null, evidenceItem(
        `unknown-sale:${srcId}`,
        'sales',
        `Sale ${srcId} is missing quantity or unit price.`,
        { severity: 'error', sourceId: srcId, currency: cur },
      ));
    }
    if (discRaw === null) {
      pushMissing(null, evidenceItem(
        `unknown-discount:${srcId}`,
        'sales',
        `Sale ${srcId} has an unknown discount value.`,
        { severity: 'warning', sourceId: srcId, currency: cur },
      ));
    }
    if (h.tax !== undefined) {
      acc.taxCollected.add(isKnownNumber(h.tax) ? Number(h.tax) : null, srcId);
      monthTaxItems.push({ sourceId: srcId, currency: cur, kind: 'collected', amount: isKnownNumber(h.tax) ? Number(h.tax) : null });
      if (!isKnownNumber(h.tax)) {
        pushMissing(null, evidenceItem(
          `unknown-tax:${srcId}`,
          'tax',
          `Sale ${srcId} has an unknown tax amount.`,
          { severity: 'warning', sourceId: srcId, currency: cur },
        ));
      }
    }
    if (h.printCost !== undefined && !isKnownNumber(h.printCost)) {
      acc.printCosts.add(null, srcId);
      pushMissing(null, evidenceItem(
        `unknown-print-cost:${srcId}`,
        'sales',
        `Sale ${srcId} has an unknown print cost.`,
        { severity: 'warning', sourceId: srcId, currency: cur },
      ));
    }

    if (cur !== reportingBase && isKnownNumber(grossRaw)) {
      fxItemsToCheck.push({ sourceId: srcId, date: isoDay(h.date), from: cur, amount: grossRaw, kind: 'sale' });
    }

    const saleRow = {
      id: srcId,
      bookId,
      currency: cur,
      type: 'sale',
      chan: String(h.chan || ''),
      qty: isKnownNumber(h.qty) ? Number(h.qty) : null,
      gross: grossRaw,
      discount: discRaw,
      artistPending: !!h.artistPending,
    };
    salesRecords.push(saleRow);

    if (isPosSale(h)) posRecords.push(saleRow);

    if (isFairSale(h)) {
      const key = `${String(h.event || 'Unnamed fair')}::${cur}`;
      if (!fairEvents.has(key)) {
        fairEvents.set(key, {
          event: String(h.event || 'Unnamed fair'),
          currency: cur,
          copies: 0,
          gross: 0,
          discounts: 0,
          boothFees: 0,
          sources: [],
          missingEvidence: [],
        });
      }
      const ev = fairEvents.get(key);
      ev.copies += Number(h.qty) || 0;
      if (isKnownNumber(grossRaw)) ev.gross = roundCents(ev.gross + grossRaw);
      if (isKnownNumber(discRaw)) ev.discounts = roundCents(ev.discounts + discRaw);
      ev.sources.push(srcId);
    }

    const email = String(h.shipEmail || h.email || h.customerEmail || h.customer?.email || '').trim().toLowerCase();
    if (email) {
      if (!buyerOrders.has(email)) buyerOrders.set(email, new Set());
      buyerOrders.get(email).add(h.num ? `${h.chan || ''}|${h.num}` : srcId);
    }
  }
}

/** The month's costs for one book. */
function readBookCosts({ month, reportingBase, currencies, pushMissing, postedOrderExpenses, expensedStripeCharges, fairEvents, missingReceiptItems, monthTaxItems, fxItemsToCheck, bookId, book, state }) {
  for (const exp of Array.isArray(state.expenses) ? state.expenses : []) {
    if (!exp || exp.voided || exp.deleted || isGratuityExpense(exp)) continue;
    if (!inMonth(exp.date, month)) continue;
    const srcId = String(exp.id ?? `${bookId}:exp:${exp.date}`);
    const cur = resolveCurrency(exp.currency || exp.origCurrency, book);
    const acc = ensureCurrency(currencies, cur);
    const bucket = classifyExpense(exp);
    const amtRaw = isKnownNumber(exp.amount) ? roundCents(Number(exp.amount)) : null;

    acc[bucket].add(amtRaw, srcId);
    if (amtRaw === null) {
      pushMissing(null, evidenceItem(
        `unknown-expense:${srcId}`,
        'expenses',
        `Expense ${srcId} (${exp.desc || bucket}) has an unknown amount.`,
        { severity: 'error', sourceId: srcId, currency: cur },
      ));
    }

    if (bucket === 'postage') {
      if (exp.orderNum) postedOrderExpenses.add(normOrderKey(exp.orderNum));
      const refMatch = /^(?:shippo|canadapost|postage|chitchats):(.+)$/i.exec(String(exp.ref || ''));
      if (refMatch) postedOrderExpenses.add(normOrderKey(refMatch[1]));
    }
    if (exp.stripeChargeId) expensedStripeCharges.add(String(exp.stripeChargeId));
    if (exp.event && bucket === 'fees' && isKnownNumber(amtRaw)) {
      const key = `${String(exp.event)}::${cur}`;
      if (!fairEvents.has(key)) {
        fairEvents.set(key, {
          event: String(exp.event),
          currency: cur,
          copies: 0,
          gross: 0,
          discounts: 0,
          boothFees: 0,
          sources: [],
          missingEvidence: [],
        });
      }
      const ev = fairEvents.get(key);
      ev.boothFees = roundCents(ev.boothFees + amtRaw);
      ev.sources.push(srcId);
    }

    if (exp.tax !== undefined) {
      acc.taxPaid.add(isKnownNumber(exp.tax) ? Number(exp.tax) : null, srcId);
      monthTaxItems.push({ sourceId: srcId, currency: cur, kind: 'paid', amount: isKnownNumber(exp.tax) ? Number(exp.tax) : null });
      if (!isKnownNumber(exp.tax)) {
        pushMissing(null, evidenceItem(
          `unknown-exp-tax:${srcId}`,
          'tax',
          `Expense ${srcId} has an unknown tax amount.`,
          { severity: 'warning', sourceId: srcId, currency: cur },
        ));
      }
    }

    if (expenseMissingReceipt(exp)) {
      const miss = evidenceItem(
        `missing-receipt:${srcId}`,
        'receipts',
        `Expense ${srcId} (${exp.desc || 'untitled'}) is missing a receipt.`,
        { severity: 'warning', sourceId: srcId, currency: cur },
      );
      missingReceiptItems.push(miss);
      pushMissing(null, miss);
    }

    if (cur !== reportingBase && isKnownNumber(amtRaw)) {
      fxItemsToCheck.push({ sourceId: srcId, date: isoDay(exp.date), from: cur, amount: amtRaw, kind: 'expense' });
    }
  }
}

/** What one book's author is owed at the end of the month. */
function readAuthorAccount({ month, monthStart, monthEnd, currencies, pushMissing, authorAccounts, bookId, book, state, bookCur, hist }) {
  const histThroughEnd = hist.filter((h) => h && isoDay(h.date) <= monthEnd);
  const histBeforeStart = hist.filter((h) => h && isoDay(h.date) < monthStart);
  const earningsEnd = calcArtistEarnings(book, { ...state, hist: histThroughEnd });
  const earningsBefore = calcArtistEarnings(book, { ...state, hist: histBeforeStart });
  const acc = ensureCurrency(currencies, bookCur);
  const hasMonthSales = hist.some((h) => h && !h.voided && !h.gratuity && inMonth(h.date, month) && Number(h.qty) > 0);

  if (!earningsEnd) {
    if (book.authorId && hasMonthSales) {
      acc.royalties.add(null, `author:${bookId}`);
      pushMissing(null, evidenceItem(
        `missing-tiers:${bookId}`,
        'authors',
        `Book "${book.title || bookId}" has an author and monthly sales but no profit tiers configured.`,
        { severity: 'error', sourceId: bookId, currency: bookCur },
      ));
    }
    authorAccounts.push({
      bookId,
      authorId: book.authorId || '',
      authorName: book.authorName || '',
      currency: bookCur,
      monthEarned: book.authorId && hasMonthSales ? null : 0,
      owedToArtist: null,
      owedByArtist: null,
      publisherCutHeldByArtist: null,
      sources: [bookId],
    });
  } else {
    const monthEarned = roundCents(earningsEnd.totalArtistEarned - (earningsBefore?.totalArtistEarned || 0));
    const payoutsInMonth = (state.artistPayouts || []).filter((p) => p && !p.voided && inMonth(p.date, month));
    const monthPaid = payoutsInMonth.reduce((n, p) => roundCents(n + (Number(p.amount) || 0)), 0);
    const roySources = uniqueStrings([
      bookId,
      ...histThroughEnd.filter((h) => inMonth(h.date, month) && !h.voided && !h.gratuity && Number(h.qty) > 0).map((h) => h.id ?? h.num ?? h.date),
      ...payoutsInMonth.map((p) => p.id),
    ]);
    acc.royalties.add(monthEarned, `royalties:${bookId}`);
    acc.outstandingPayables.add(earningsEnd.owedToArtist, `royalty-balance:${bookId}`);
    acc.authorHeldPublisherCut.add(earningsEnd.publisherCutHeldByArtist, `held-cut:${bookId}`);
    authorAccounts.push({
      bookId,
      authorId: book.authorId || '',
      authorName: book.authorName || '',
      currency: bookCur,
      monthEarned,
      monthPaid,
      totalArtistEarned: earningsEnd.totalArtistEarned,
      owedToArtist: earningsEnd.owedToArtist,
      owedByArtist: earningsEnd.owedByArtist,
      netPayable: earningsEnd.netPayable,
      publisherCutHeldByArtist: earningsEnd.publisherCutHeldByArtist,
      sources: roySources,
    });
  }
}

/** Stores whose count doesn't add up, for one book. */
function readStores({ monthEnd, conflicts, pushMissing, storeDiscrepancies, bookId, state, bookCur }) {
  const byStore = new Map();
  for (const st of Array.isArray(state.stores) ? state.stores : []) {
    if (!st || st.id == null) continue;
    const shelf = (Number(st.sent) || 0) - (Number(st.sold) || 0) - (Number(st.returned) || 0);
    byStore.set(String(st.id), { id: String(st.id), name: String(st.name || st.id), shelf, ledgerShelf: 0, sources: [String(st.id)] });
  }
  for (const e of Array.isArray(state.ledger) ? state.ledger : []) {
    if (!e || e.voided || !['Shipment', 'Return', 'Sale'].includes(e.type)) continue;
    if (isIsoDay(e.date) && e.date > monthEnd) continue;
    const st = byStore.get(String(e.storeId));
    if (!st) continue;
    st.ledgerShelf += (e.type === 'Shipment' ? 1 : -1) * (Number(e.qty) || 0);
    if (e.id != null) st.sources.push(String(e.id));
  }
  for (const st of byStore.values()) {
    if (st.shelf !== st.ledgerShelf) {
      const conflict = {
        id: `store-discrepancy:${bookId}:${st.id}`,
        kind: 'store-shelf-discrepancy',
        bookId,
        storeId: st.id,
        currency: bookCur,
        message: `${st.name}: shelf count (${st.shelf}) differs from ledger (${st.ledgerShelf}). Not treated as a sale.`,
        inferredSale: false,
        sources: uniqueStrings(st.sources),
      };
      storeDiscrepancies.push(conflict);
      conflicts.push(conflict);
      pushMissing(null, evidenceItem(
        conflict.id,
        'stores',
        conflict.message,
        { severity: 'warning', sourceId: st.id, currency: bookCur },
      ));
    }
  }
}

/** Invoices still waiting to be paid, for one book. */
function readOpenInvoices({ currencies, openInvoices, bookId, book, state }) {
  for (const inv of Array.isArray(state.invoices) ? state.invoices : []) {
    if (!inv || ['paid', 'cancelled'].includes(inv.status)) continue;
    const cur = resolveCurrency(inv.currencyCode || inv.currency || inv.cur, book);
    const owed = roundCents(invoiceAmountOwed(inv));
    const invId = String(inv.id ?? inv.num ?? '');
    ensureCurrency(currencies, cur).outstandingReceivables.add(owed, invId);
    openInvoices.push({
      id: invId,
      num: String(inv.num || ''),
      bookId,
      storeId: String(inv.storeId || ''),
      status: String(inv.status || ''),
      currency: cur,
      owed,
      dueDate: isoDay(inv.dueDate),
    });
  }
}

/** The month's costs that belong to no single book. */
export function readBusinessCosts({ month, taxCenter, reportingBase, currencies, pushMissing, missingReceiptItems, monthTaxItems, fxItemsToCheck, subChargeCounts }) {
  const businessExpenses = Array.isArray(taxCenter?.businessExpenses) ? taxCenter.businessExpenses : [];
  for (const exp of businessExpenses) {
    if (!exp || exp.voided || exp.deleted || isGratuityExpense(exp)) continue;
    if (!inMonth(exp.date, month)) continue;
    const srcId = String(exp.id ?? `biz:${exp.date}`);
    const cur = resolveCurrency(exp.currency || exp.origCurrency || reportingBase);
    const acc = ensureCurrency(currencies, cur);
    const bucket = classifyExpense(exp);
    const amtRaw = isKnownNumber(exp.amount) ? roundCents(Number(exp.amount)) : null;

    acc[bucket].add(amtRaw, srcId);
    if (amtRaw === null) {
      pushMissing(null, evidenceItem(
        `unknown-biz-expense:${srcId}`,
        'expenses',
        `Business expense ${srcId} has an unknown amount.`,
        { severity: 'error', sourceId: srcId, currency: cur },
      ));
    }
    if (exp.tax !== undefined) {
      acc.taxPaid.add(isKnownNumber(exp.tax) ? Number(exp.tax) : null, srcId);
      monthTaxItems.push({ sourceId: srcId, currency: cur, kind: 'paid', amount: isKnownNumber(exp.tax) ? Number(exp.tax) : null });
    }
    if (expenseMissingReceipt(exp)) {
      const miss = evidenceItem(
        `missing-receipt:${srcId}`,
        'receipts',
        `Business expense ${srcId} (${exp.desc || 'untitled'}) is missing a receipt.`,
        { severity: 'warning', sourceId: srcId, currency: cur },
      );
      missingReceiptItems.push(miss);
      pushMissing(null, miss);
    }
    if (exp.subscriptionId) {
      const k = String(exp.subscriptionId);
      if (!subChargeCounts.has(k)) subChargeCounts.set(k, []);
      subChargeCounts.get(k).push({ id: srcId, currency: cur, amount: amtRaw });
    }
    if (cur !== reportingBase && isKnownNumber(amtRaw)) {
      fxItemsToCheck.push({ sourceId: srcId, date: isoDay(exp.date), from: cur, amount: amtRaw, kind: 'business-expense' });
    }
  }
}
