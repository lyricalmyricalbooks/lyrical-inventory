// Quick log and the invoice or payment being checked: the card on the home screen, and keeping what was saved.
// `hq` is what desk.js shares with the files beside it.
import { renderLoggedHtml } from './views/home-view.js';
import { btn, el, esc } from './desk-parts.js';
import { renderInvoiceCard, renderPaymentCard, shortNote } from './money-card.js';

// The card belongs to Quick log, which redraws it itself; this only shows or
// hides it, and lists what was just logged with its Undo.
export function paintDraft(hq) {
  const saved = !hq.drafting && hq.justLogged ? hq.get(hq.justLogged) : null;
  const logged = saved && !saved.undoneAt && !hq.moneyCard ? saved : null;
  hq.draft.hidden = !hq.active || hq.page !== 'assistant' || (!hq.drafting && !logged && !hq.moneyCard);
  hq.draft.querySelector('[data-draft="card"]').hidden = !hq.drafting;
  const money = hq.draft.querySelector('[data-draft="money"]');
  money.hidden = !hq.moneyCard;
  // Filled once when it opens, so a redraw never resets what he has typed.
  if (!hq.moneyCard) money.innerHTML = '';
  hq.patchView(hq.draft.querySelector('[data-draft="logged"]'), logged ? renderLoggedHtml({ record: logged, esc, btn }) : '');
}

export async function startDraft(hq, quick, said) {
  if (!hq.ready()) throw Error('Waiting for current records.');
  hq.quickLog = quick;
  hq.justLogged = '';
  hq.moneyCard = null;
  hq.drafting = true;
  hq.typed = said;
  hq.home.toChat();
  // Already on the home screen: stay put, so switching tabs can't undo the scroll below.
  if (hq.page === 'assistant' && el('tab-intel').classList.contains('active')) hq.draw();
  else hq.navigate('assistant');
  const card = hq.draft.querySelector('[data-draft="card"]');
  await quick.draftInline(
    {
      note: card.querySelector('.ql-note'),
      body: card.querySelector('.ql-body'),
      foot: card.querySelector('.ql-inline-foot'),
      onGone: () => {
        hq.drafting = false;
        if (hq.authorized()) hq.draw();
      },
      onAsk: async (question) => {
        await hq.ask(question);
        hq.draw();
      },
      onLogged: (logged, problem) => hq.recordLog(logged, problem),
    },
    said,
  );
  // Bring the whole card up, so Log it is not hidden under the bottom bar.
  if (hq.drafting) setTimeout(() => card.scrollIntoView?.({ block: 'start', behavior: 'smooth' }), 120);
}

export function openMoneyCard(hq, type, preview) {
  hq.quickLog?.cancelInline?.();
  hq.drafting = false;
  hq.justLogged = '';
  hq.drawer.close();
  hq.moneyCard = { type, preview };
  hq.home.toChat();
  if (hq.page !== 'assistant' || !el('tab-intel').classList.contains('active')) hq.navigate('assistant');
  const money = hq.draft.querySelector('[data-draft="money"]');
  money.innerHTML = type === 'invoice'
    ? renderInvoiceCard({ preview, esc, btn })
    : renderPaymentCard({ preview, today: hq.today(), esc, btn });
  hq.draw();
  setTimeout(() => money.scrollIntoView?.({ block: 'start', behavior: 'smooth' }), 120);
}

// Kept in the journal like a logged entry, so Undo survives a reload.
export async function recordMoney(hq, record) {
  const id = 'money-' + crypto.randomUUID();
  hq.moneyCard = null;
  try {
    await hq.save({ id, status: 'done', createdAt: Date.now(), name: record.title, summary: `${record.title} · ${record.detail}`, ...record });
    hq.justLogged = id;
  } catch (err) {
    hq.warn(Error('Saved, but its Undo could not be kept here. Change it from the invoice instead.'));
    console.error('Agent: could not keep the invoice record', err);
  }
}

// Keeps the rate box and the short-payment line in step with what is typed.
export async function paymentTyped(hq, lookUp) {
  const card = hq.moneyCard;
  if (card?.type !== 'payment') return;
  const { preview } = card;
  const money = hq.draft.querySelector('[data-draft="money"]');
  const currency = el('ag-pay-cur').value;
  money.querySelector('[data-short]').textContent = shortNote({ preview, amount: Number(el('ag-pay-amount').value), currency });
  const foreign = currency !== preview.bookCurrency;
  money.querySelector('.ag-pay-rate').hidden = !foreign;
  if (!lookUp) return;
  const input = el('ag-pay-rate');
  input.value = '';
  money.querySelector('[data-rate-label]').textContent = `1 ${currency} in ${preview.bookCurrency}`;
  if (!foreign) return;
  const rate = await (await hq.invoicing()).lookupRate(currency, preview.bookCurrency, el('ag-pay-date').value);
  // A rate typed meanwhile is his, and a stale answer is for another currency.
  if (rate && hq.moneyCard === card && el('ag-pay-cur').value === currency && !input.value) input.value = Number(rate).toFixed(4);
}

// What Log it saved is kept in the agent's journal, so it can still be taken
// back after the screen is reloaded.
export async function recordLog(hq, logged, problem) {
  hq.drafting = false;
  const lines = logged.map((l) => l.line);
  const id = 'log-' + crypto.randomUUID();
  try {
    await hq.save({
      id,
      kind: 'quicklog',
      name: 'Logged from the assistant',
      summary: lines.join('; '),
      status: 'done',
      createdAt: Date.now(),
      said: hq.typed,
      lines,
      logged,
    });
    hq.justLogged = id;
    hq.notice = problem || '';
  } catch (err) {
    hq.warn(Error('Logged, but its Undo could not be kept here. Undo it from History or Expenses instead.'));
    console.error('Agent: could not keep the log record', err);
  }
  if (hq.authorized()) hq.draw();
}
