// Answering a charge: the answer, its undo, a split, a monthly bill and a found receipt.
import { bankCopies } from '../lib/bank-ledger.js';
import { shopWords } from '../lib/bank-match.js';
import { reconciledLineMap } from '../lib/bank-reconcile.js';
import { cadenceWord, repeatSeries, subscriptionFromSeries } from '../lib/bank-recurring.js';
import { answerOf, cleanBankRules, etransferRecipient, groupReview, HAND_ANSWERS, recipientLabel } from '../lib/bank-sort.js';
import { labelsText, noteOpenDeposits, syncLedger, syncShopSales } from './bank-check-ledger.js';
import { billFor, categoryFor, findRuleFor, guessFor, sorted, subscriptions } from './bank-check-sorting.js';
import { ANSWER_WORD, audit, bank, cannotKeep, lineById, money, pendingCat, save, setLink, shortDay, splitInput } from './bank-check-state.js';
import { render } from './bank-check-view.js';

export function checkPeriodLock(id) {
  const locked = reconciledLineMap(bank.data.reconciliations).get(String(id));
  if (!locked) return null;
  bank.message = `Locked by reconciliation (${locked.account} · ${shortDay(locked.statementDate)}). Reopen that period in Reconcile before making changes.`;
  bank.offer = null;
  render();
  return locked;
}

export async function run(kind, task) {
  if (bank.busy) return;
  bank.busy = kind; bank.message = ''; render();
  try { bank.message = (await task()) || ''; } catch (error) { bank.message = error?.message || 'Something went wrong. Try again.'; } finally { bank.busy = ''; render(); }
}

export async function commit() {
  bank.judged = null;
  render();
  const saved = await save();
  if (!saved) render();
  noteOpenDeposits();
  const shops = await syncShopSales();
  if (shops) {
    bank.message = [bank.message, shops].filter(Boolean).join(' ');
    render();
  }
  const done = await syncLedger().catch(error => { console.warn('[bank-check] ledger filing', error); return null; });
  if (done && (done.filed || done.removed || done.swapped || done.kept || done.healed || done.labels)) {
    const parts = [];
    if (done.filed) parts.push(`${done.filed} charge${done.filed === 1 ? '' : 's'} filed in your expense ledger`);
    if (done.kept && !/kept as/.test(bank.message)) parts.push(`${done.kept} kept as proof of ${done.kept === 1 ? 'a subscription charge' : 'subscription charges'}`);
    if (done.removed && !/refunded/.test(bank.message)) parts.push(`${done.removed} taken back out of it`);
    if (done.swapped) parts.push(`${done.swapped} bank row${done.swapped === 1 ? '' : 's'} replaced by the receipt you filed`);
    if (done.labels) parts.push(labelsText(done.labels).replace(/\.$/, ''));
    if (done.healed) parts.push(`${done.healed} extra ${done.healed === 1 ? 'copy' : 'copies'} of a bank charge taken out, so each cost is counted once`);
    bank.message = [bank.message, `${parts.join(', ')}.`].filter(Boolean).join(' ');
    render();
  }
}

export function answerBill(id, subId) {
  if (checkPeriodLock(id)) return false;
  const line = lineById(id);
  const sub = subscriptions().find(s => s && String(s.id) === String(subId));
  if (!line || !sub) return false;
  bank.data.answers[id] = { as: 'subscription', subId: String(sub.id), at: Date.now() };
  if (bank.data.links[id] === 'none' || bank.data.links[id] === 'nomatch') setLink(id, undefined);
  if (bank.splitOpen === id) bank.splitOpen = '';
  bank.offer = null; bank.madeSub = '';
  bank.message = `${line.description || 'The charge'} is kept as proof of your ${sub.desc || 'subscription'} charge, so it is counted once.`;
  return true;
}

export function recordUndoSnapshot(ids, label) {
  const snapshots = snapshotsOf(ids);
  bank.undoEntry = snapshots.length ? { label, snapshots } : null;
}

/** How each of these lines stands now, so it can be put back. A locked one is left out. */
export function snapshotsOf(ids) {
  const reconMap = reconciledLineMap(bank.data.reconciliations);
  const snapshots = [];
  const seenRecipients = new Set();
  for (const rawId of ids) {
    const id = String(rawId || '');
    if (!id || reconMap.has(id)) continue;
    const line = lineById(id);
    const recipient = line ? etransferRecipient(line) : '';
    const snap = {
      id,
      hasAnswer: Object.prototype.hasOwnProperty.call(bank.data.answers, id),
      answer: bank.data.answers[id] ? { ...bank.data.answers[id] } : null,
      hasLink: Object.prototype.hasOwnProperty.call(bank.data.links, id),
      link: bank.data.links[id],
      hasSplit: Object.prototype.hasOwnProperty.call(bank.data.splits, id),
      split: bank.data.splits[id] ? { ...bank.data.splits[id], rows: Array.isArray(bank.data.splits[id].rows) ? bank.data.splits[id].rows.map(r => ({ ...r })) : [] } : null,
      hasDepAnswer: Object.prototype.hasOwnProperty.call(bank.data.depositAnswers, id),
      depAnswer: bank.data.depositAnswers[id] ? { ...bank.data.depositAnswers[id] } : null,
      hasDepLink: Object.prototype.hasOwnProperty.call(bank.data.depositLinks, id),
      depLink: bank.data.depositLinks[id] ? { ...bank.data.depositLinks[id] } : null,
      noReceipt: bank.data.noReceipt[id] ? { ...bank.data.noReceipt[id] } : null,
      hasDepCat: Object.prototype.hasOwnProperty.call(bank.data.depositCats, id),
      depCat: bank.data.depositCats[id] ? { ...bank.data.depositCats[id] } : null,
      recipient: '',
      hasWho: false,
      who: null,
    };
    if (recipient && !seenRecipients.has(recipient)) {
      seenRecipients.add(recipient);
      snap.recipient = recipient;
      snap.hasWho = Object.prototype.hasOwnProperty.call(bank.data.who, recipient);
      snap.who = bank.data.who[recipient] ? { ...bank.data.who[recipient] } : null;
    }
    for (const [field, from] of [['combo', bank.data.combos], ['part', bank.data.parts], ['refund', bank.data.refunds]]) snap[field] = from[id] ? { ...from[id] } : null;
    snapshots.push(snap);
  }
  return snapshots;
}

/** Put lines back the way snapshotsOf found them. Returns how many, and how many were locked since. */
export function restoreSnapshots(snapshots) {
  const reconMap = reconciledLineMap(bank.data.reconciliations);
  const now = Date.now();
  let restored = 0;
  let skippedLocked = 0;
  for (const s of snapshots) {
    if (reconMap.has(s.id)) { skippedLocked++; continue; }
    bank.data.answers[s.id] = s.hasAnswer && s.answer ? { ...s.answer, at: now } : { as: '', at: now };
    if (s.hasLink && s.link !== undefined) setLink(s.id, s.link);
    else if (bank.data.links[s.id] === 'none' || bank.data.links[s.id] === 'nomatch') setLink(s.id, undefined);
    // Keep any real filed expense link so syncLedger() deletes the ledger row and clears the link itself.
    if (s.hasSplit && s.split) bank.data.splits[s.id] = { ...s.split, at: now };
    else if (bank.data.splits[s.id]?.rows?.length) bank.data.splits[s.id] = { rows: [], at: now };
    if (s.hasDepAnswer && s.depAnswer) bank.data.depositAnswers[s.id] = { ...s.depAnswer, at: now };
    else if (bank.data.depositAnswers[s.id]) bank.data.depositAnswers[s.id] = { value: '', undone: true, at: now };
    if (s.hasDepLink && s.depLink) bank.data.depositLinks[s.id] = { ...s.depLink, at: now };
    else if (bank.data.depositLinks[s.id]) bank.data.depositLinks[s.id] = { id: '', at: now };
    if (s.hasDepCat && s.depCat) bank.data.depositCats[s.id] = { ...s.depCat, at: now };
    if (bank.data.noReceipt[s.id] || s.noReceipt) bank.data.noReceipt[s.id] = { ...(s.noReceipt || {}), at: now };
    if (s.recipient) {
      bank.data.who[s.recipient] = s.hasWho && s.who ? { ...s.who, at: now } : { as: '', at: now };
    }
    for (const [field, to] of /** @type {Array<[string, Record<string, any>]>} */ ([['combo', bank.data.combos], ['part', bank.data.parts], ['refund', bank.data.refunds]])) {
      if (s[field]) to[s.id] = { ...s[field], at: now };
      else if (to[s.id]) to[s.id] = { at: now };
    }
    cannotKeep.delete(s.id);
    restored++;
  }
  return { restored, skippedLocked };
}

export async function undoLast() {
  if (bank.undoEntry?.receipt) {
    const { id, where, refs } = bank.undoEntry.receipt;
    const done = await bank.deps.dropFoundReceipt(id, where, refs).catch(() => false);
    if (done) bank.undoEntry = null;
    bank.message = done ? 'The receipt is off that cost again.' : 'Could not take the receipt off. Try again when you are connected.';
    render();
    return;
  }
  if (!bank.undoEntry?.snapshots?.length) return;
  const { snapshots, label } = bank.undoEntry;
  const { restored, skippedLocked } = restoreSnapshots(snapshots);
  bank.undoEntry = null;
  bank.offer = null;
  bank.madeSub = '';
  audit('undo', `Undid: ${label || `${restored} change(s)`}`);
  bank.message = `Undid ${restored === 1 ? 'that change' : `${restored} changes`}${skippedLocked ? ` (${skippedLocked} locked skipped)` : ''}.`;
  await commit();
}

export function answer(id, as, bill = billFor(id), cat = pendingCat.get(id) || '') {
  if (checkPeriodLock(id)) return;
  const line = lineById(id);
  if (!line || !HAND_ANSWERS.includes(as) || as === 'split') return;
  if (!bank.inBatchAnswer) recordUndoSnapshot([id], line.description || 'charge');
  const guessed = as === 'business' || as === 'personal' || as === 'transfer' ? guessFor(line, findRuleFor(line)) : null;
  if (as === 'business' && !cat && guessed?.as === 'business') cat = guessed.category || '';
  pendingCat.delete(id);
  if (as === 'business' && bill) {
    answerBill(id, bill.sub.id);
    bank.message = `${line.description || 'This charge'} is your ${bill.sub.desc || 'subscription'} bill, which the subscription already counts. It is kept as that charge’s proof instead of being filed twice. If it is a separate cost, Move it back and press Not this one.`;
    return;
  }
  bank.madeSub = '';
  const now = Date.now();
  bank.data.answers[id] = as === 'business' && cat ? { as, cat, at: now } : { as, at: now };
  if (bank.data.splits?.[id]?.rows?.length) bank.data.splits[id] = { rows: [], at: now };
  if (bank.splitOpen === id) bank.splitOpen = '';
  if (bank.data.links[id] === 'none') setLink(id, undefined);
  bank.offer = null;
  const recipient = etransferRecipient(line);
  if (recipient) {
    bank.data.who[recipient] = { as, at: now };
    bank.message = `Filed as ${ANSWER_WORD[as].toLowerCase()}. E-transfers to ${recipientLabel(recipient)} will be filed the same way from now on. Use Move back to change that.`;
    return;
  }
  bank.message = `${line.description || 'The charge'} filed as ${as === 'business' && cat ? `business, under ${cat}` : ANSWER_WORD[as].toLowerCase()}.`;
  if (as !== 'business' && as !== 'transfer') return;
  const shop = String(line.description || '').trim().slice(0, 40);
  const existing = cleanBankRules(bank.data.rules).find(r => r.match.toLowerCase() === shop.toLowerCase());
  const same = existing && existing.as === as && existing.auto && (as !== 'business' || !cat || existing.cat === cat);
  if (shop.replace(/[^a-z]/gi, '').length >= 2 && !same) {
    bank.offer = { match: shop, as, cat: as === 'business' ? cat : '' };
    const corrected = guessed && (guessed.as !== as || (as === 'business' && cat && guessed.category && guessed.category !== cat));
    if (corrected) bank.message += ' The app guessed differently, so it will learn from this.';
  }
}

export function moveBack(id) {
  if (checkPeriodLock(id)) return;
  const line = lineById(id);
  if (!line) return;
  const now = Date.now();
  bank.offer = null;
  if (bank.data.splits?.[id]?.rows?.length) bank.data.splits[id] = { rows: [], at: now };
  const refundId = bank.data.refunds[id]?.by;
  if (refundId) {
    bank.data.refunds[id] = { no: refundId, at: now };
    bank.message = `${line.description || 'The charge'} is no longer marked refunded and is back in your expenses.`;
    return;
  }
  if (bankCopies(bank.data.lines, { answers: bank.data.answers, links: bank.data.links }).has(id)) {
    bank.data.answers[id] = { as: 'review', at: now, notCopy: true };
    bank.message = `${line.description || 'The charge'} is back in To review as a charge of its own.`;
    return;
  }
  const recipient = etransferRecipient(line);
  const own = answerOf(bank.data.answers, id);
  if (bank.data.links[id] === 'none') setLink(id, undefined);
  if (HAND_ANSWERS.includes(own) || own === 'author' || own === 'subscription' || own === 'multi_split') {
    cannotKeep.delete(id);
    bank.data.answers[id] = { as: '', at: now };
    if (recipient && answerOf(bank.data.who, recipient) === own) bank.data.who[recipient] = { as: '', at: now };
    bank.message = `${line.description || 'The charge'} is back in To review.`;
    return;
  }
  if (recipient && answerOf(bank.data.who, recipient)) {
    bank.data.who[recipient] = { as: '', at: now };
    bank.message = `E-transfers to ${recipientLabel(recipient)} are back in To review, and the app will ask about them again.`;
    return;
  }
  bank.data.answers[id] = { as: 'review', at: now };
  bank.message = `${line.description || 'The charge'} is back in To review.`;
}

export function answerGroup(key, as) {
  const group = groupReview(sorted().review).find(g => g.key === key);
  if (!group || !HAND_ANSWERS.includes(as) || as === 'split') return;
  const first = group.items[0];
  const cat = as === 'business' ? (pendingCat.get(key) || (first.suggest?.as === 'business' ? first.suggest.category : '') || '') : '';
  pendingCat.delete(key);
  recordUndoSnapshot(group.items.map(item => item.line.id), `${group.items.length} charges from ${group.label || 'shop'}`);
  bank.inBatchAnswer = true;
  try {
    for (const item of group.items) answer(item.line.id, as, item.bill || null, cat);
  } finally {
    bank.inBatchAnswer = false;
  }
  if (first.recipient) return;
  bank.message = `${group.items.length} charges from ${group.label || 'this shop'} filed as ${cat ? `business, under ${cat}` : ANSWER_WORD[as].toLowerCase()}.`;
  const shop = shopWords(first.line.description).slice(0, 40);
  bank.offer = (as === 'business' || as === 'transfer') && shop.replace(/[^a-z]/gi, '').length >= 2 ? { match: shop, as, cat } : null;
}

export function saveSplit(id) {
  if (checkPeriodLock(id)) return false;
  const line = lineById(id);
  const input = splitInput(id);
  const part = Math.round(Number(String(input?.value || '').replace(',', '.')) * 100) / 100;
  if (!line) return false;
  if (!(part > 0 && part < line.amount)) {
    bank.message = `Type the business part: more than zero and less than ${money(line.amount, line.currency)}. If all of it is business, press Business.`;
    render();
    splitInput(id)?.focus();
    return false;
  }
  bank.data.answers[id] = { as: 'split', amount: part, at: Date.now() };
  if (bank.data.links[id] === 'none') setLink(id, undefined);
  bank.splitOpen = ''; bank.offer = null;
  bank.message = `${money(part, line.currency)} of ${line.description || 'the charge'} filed as business. The rest is personal.`;
  return true;
}

export async function makeSubscription(id) {
  const series = repeatSeries(bank.data.lines).get(id);
  if (!series || !bank.deps.addSubscriptionFromBank) return;
  if (bank.deps.ledgerReady && !bank.deps.ledgerReady()) { bank.message = 'The Tax Centre is still loading. Try again in a moment.'; render(); return; }
  const record = subscriptionFromSeries(series, { cat: categoryFor(lineById(id)) });
  let sub = null;
  try { sub = await bank.deps.addSubscriptionFromBank(record); } catch (error) { console.warn('[bank-check] subscription', error); }
  if (!sub?.id) { bank.message = 'Could not add the subscription. Check your connection and try again.'; render(); return; }
  const now = Date.now();
  let count = 0;
  for (const lineId of series.ids) {
    if (['personal', 'transfer', 'cash', 'author', 'split'].includes(answerOf(bank.data.answers, lineId)) || reconciledLineMap(bank.data.reconciliations).has(lineId)) continue;
    bank.data.answers[lineId] = { as: 'subscription', subId: String(sub.id), at: now };
    if (bank.data.links[lineId] === 'none' || bank.data.links[lineId] === 'nomatch') setLink(lineId, undefined);
    count++;
  }
  bank.offer = null; bank.madeSub = String(sub.id);
  const how = cadenceWord(sub.frequency || series.cadence).toLowerCase();
  bank.message = sub.existing
    ? `${sub.desc} was already one of your subscriptions. ${count} bank charge${count === 1 ? ' is' : 's are'} now kept as its proof, so each is counted once.`
    : `${sub.desc} is now a subscription in the Tax Centre (${how}, from ${shortDay(series.first)}). ${count} bank charge${count === 1 ? ' is' : 's are'} kept as its proof, so each is counted once.`;
  await commit();
}

export async function findReceipt(id) {
  const line = lineById(id);
  if (!line || !bank.deps.findBankReceipt) return;
  const day = offset => new Date(Date.parse(`${line.date}T12:00:00Z`) + offset * 86400000).toISOString().slice(0, 10);
  const query = (shopWords(line.description) || line.description || '').split(' ').slice(0, 3).join(' ');
  const opened = await bank.deps.findBankReceipt({ query, from: day(-5), to: day(3) });
  if (!opened) { bank.message = 'Could not open the Gmail finder. Open the Gmail finder tab and search for the shop there.'; render(); }
}
