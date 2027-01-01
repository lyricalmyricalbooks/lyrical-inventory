// Connecting a bank, getting its new charges, and disconnecting it.
import { dismissAppAlert, pushAppAlert } from '../lib/app-alert.js';
import { bankHealthAlert, banksNeedingYou, bankWantsLogin } from '../lib/bank-health.js';
import { forgetGone } from '../lib/bank-ledger.js';
import { openPlaidLink, plaidCall, syncBank } from '../lib/bank-link-client.js';
import { mergeLines } from '../lib/bank-match.js';
import { run } from './bank-check-answers.js';
import { askAiForLeftovers, keepUp } from './bank-check-by-itself.js';
import { explainPayouts, syncLedger } from './bank-check-ledger.js';
import { bank, save } from './bank-check-state.js';
import { render } from './bank-check-view.js';

async function idToken() { return bank.deps.user()?.getIdToken?.(); }

export async function loadPlaid() {
  const endpoint = bank.deps.service?.();
  if (!endpoint) { bank.plaid = null; return; }
  try { bank.plaid = await plaidCall({ endpoint, idToken: await idToken(), op: 'status' }); } catch { bank.plaid = null; return; }
  if (bank.plaid?.configured) {
    const card = bankHealthAlert(banksNeedingYou(bank.plaid.items));
    if (card) pushAppAlert(card); else dismissAppAlert('bank-health');
  }
}

function markNeedsLogin(itemId) {
  if (!bank.plaid?.items) return;
  bank.plaid = { ...bank.plaid, items: bank.plaid.items.map(item => (item.itemId === itemId ? { ...item, needsLogin: true } : item)) };
}

export const BANK_CLICKS = [
  [(ds) => 'bankConnect' in ds, async () => {
    await run('connect', async () => {
      const endpoint = bank.deps.service();
      const { linkToken } = await plaidCall({ endpoint, idToken: await idToken(), op: 'linkToken' });
      const picked = await openPlaidLink(linkToken);
      if (!picked) return '';
      bank.plaid = { ...bank.plaid, ...(await plaidCall({ endpoint, idToken: await idToken(), op: 'exchange', ...picked })) };
      return `${picked.institution || 'Your bank'} is connected. Press Get new charges to bring in its activity.`;
    });
  }],
  [(ds) => 'bankSync' in ds, async () => {
    await run('sync', async () => {
      const endpoint = bank.deps.service();
      const token = await idToken();
      const before = bank.data.lines.length;
      let unfinished = false;
      const wantLogin = [];
      for (const item of bank.plaid?.items || []) {
        let got;
        try {
          got = await syncBank({ endpoint, idToken: token, item, cursor: bank.data.cursors[item.itemId] || '', lines: bank.data.lines });
        } catch (error) {
          if (!bankWantsLogin(error)) throw error;
          markNeedsLogin(item.itemId);
          wantLogin.push(item.institution || 'Your bank');
          continue;
        }
        bank.data.lines = mergeLines([], got.lines);
        bank.data.gone = forgetGone(bank.data.gone, got.gone);
        bank.data.cursors[item.itemId] = got.cursor;
        unfinished ||= !got.done;
        await save();
      }
      if (wantLogin.length) {
        const card = bankHealthAlert(banksNeedingYou(bank.plaid?.items));
        if (card) pushAppAlert(card);
      }
      const loginNote = wantLogin.length ? ` ${wantLogin.join(' and ')} ${wantLogin.length === 1 ? 'wants' : 'want'} you to log in again first: press Log in again next to ${wantLogin.length === 1 ? 'it' : 'each'} above.` : '';
      const added = bank.data.lines.length - before;
      const ledger = await syncLedger().catch(() => null);
      if (added > 0) { bank.shownMonth = ''; explainPayouts().then(keepUp).catch(error => console.warn('[bank-check] by itself', error)); bank.aiTried = false; setTimeout(() => askAiForLeftovers(), 0); bank.deps.onBankUpdated?.(); }
      const filedNote = ledger?.filed ? ` ${ledger.filed} business charge${ledger.filed === 1 ? '' : 's'} filed in your expense ledger.` : '';
      return `${added > 0 ? `${added} new charge${added === 1 ? '' : 's'} came in.` : 'No new charges.'}${filedNote}${unfinished ? ' There are more: press Get new charges again.' : ''}${loginNote}`;
    });
  }],
  [(ds) => ds.bankReconnect, async (ds) => {
    const item = (bank.plaid?.items || []).find(x => x.itemId === ds.bankReconnect);
    const name = item?.institution || 'Your bank';
    await run(`reconnect:${ds.bankReconnect}`, async () => {
      const endpoint = bank.deps.service();
      const { linkToken } = await plaidCall({ endpoint, idToken: await idToken(), op: 'linkToken', itemId: ds.bankReconnect });
      const done = await openPlaidLink(linkToken);
      if (!done) return '';
      await loadPlaid();
      const still = banksNeedingYou(bank.plaid?.items).find(need => need.itemId === ds.bankReconnect);
      return still && still.kind === 'login'
        ? `${name} still wants you to log in. Try again, or Disconnect and connect it fresh.`
        : `${name} is connected again. Press Get new charges to bring in what it missed.`;
    });
  }],
  [(ds) => ds.bankAccounts, async (ds) => {
    const item = (bank.plaid?.items || []).find(x => x.itemId === ds.bankAccounts);
    const name = item?.institution || 'Your bank';
    if (!bank.plaid?.accountSelection) {
      bank.message = 'Update your backend service (or legacy Google Sheet script) first so you can add a credit card to an existing bank.';
      render();
      return;
    }
    await run(`accounts:${ds.bankAccounts}`, async () => {
      const endpoint = bank.deps.service();
      const token = await idToken();
      const { linkToken } = await plaidCall({ endpoint, idToken: token, op: 'linkToken', itemId: ds.bankAccounts, accountSelection: true });
      const done = await openPlaidLink(linkToken);
      if (!done) return '';
      await plaidCall({ endpoint, idToken: token, op: 'refresh', itemId: ds.bankAccounts }).catch(() => {});
      await loadPlaid();
      return `Updated accounts for ${name}. Press Get new charges to bring in charges from any card or account you added (if a new card is still loading at the bank, try again in a minute).`;
    });
  }],
  [(ds) => ds.bankDisconnect, async (ds) => {
    const item = (bank.plaid?.items || []).find(x => x.itemId === ds.bankDisconnect);
    if (bank.deps.confirm && !(await bank.deps.confirm(`Disconnect ${item?.institution || 'this bank'}? Charges already here stay. Plaid’s Trial does not give the connection slot back.`))) return;
    await run('disconnect', async () => {
      bank.plaid = { ...bank.plaid, ...(await plaidCall({ endpoint: bank.deps.service(), idToken: await idToken(), op: 'remove', itemId: ds.bankDisconnect })) };
      delete bank.data.cursors[ds.bankDisconnect];
      await save({ dropCursor: ds.bankDisconnect });
      return `${item?.institution || 'The bank'} is disconnected.`;
    });
  }],
];
