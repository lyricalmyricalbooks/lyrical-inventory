import { PLAID_VERSION } from './config.js';
import { readPrivateJson, writePrivateJson } from './store.js';

const MAX_ITEMS = 10;
const PUBLIC_TOKEN_RE = /^public-[A-Za-z0-9-]{10,200}$/;

function plaidEnv(env) {
  return env === 'sandbox' ? 'sandbox' : 'production';
}

function publicItems(items) {
  return (items || []).map(({ itemId, institution, added }) => ({
    itemId,
    institution: institution || '',
    added: added || '',
  }));
}

function mapAccounts(list) {
  return (list || []).map((a) => ({
    account_id: a.account_id,
    name: a.official_name || a.name || '',
    mask: a.mask || '',
    type: a.type || '',
    subtype: a.subtype || '',
  }));
}

function itemHealth(pub, item) {
  const code = item?.error?.error_code || '';
  const needsLogin =
    code === 'ITEM_LOGIN_REQUIRED' ||
    code === 'PENDING_EXPIRATION' ||
    code === 'PENDING_DISCONNECT';
  return {
    ...pub,
    needsLogin,
    problem: code && !needsLogin ? code : '',
    consentExpires: item?.consent_expiration_time || '',
  };
}

async function plaidCall({ env, clientId, secret, path, body = {}, fetchImpl = globalThis.fetch }) {
  const url = `https://${plaidEnv(env)}.plaid.com${path}`;
  const res = await fetchImpl(url, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      'Plaid-Version': PLAID_VERSION,
    },
    body: JSON.stringify({ client_id: clientId, secret, ...body }),
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) {
    const code = json?.error_code || `HTTP_${res.status}`;
    const msg = String(json?.error_message || 'Plaid request failed').slice(0, 200);
    throw new Error(`Plaid said ${code}: ${msg}`);
  }
  return json;
}

/**
 * Handles all Plaid bank-link operations (`status`, `linkToken`, `exchange`,
 * `refresh`, `sync`, `remove`, and one-time safe `importItems` preserving
 * itemIds so existing cursors and `plaid:<transaction_id>` rows never duplicate).
 * Access tokens are AES-256-GCM encrypted in `privateConfig/plaid` and never leave the server.
 */
export async function plaidAction(input = {}, deps = {}) {
  const fetchImpl = deps.fetchImpl || globalThis.fetch;
  const env = plaidEnv(deps.env);
  const clientId = String(deps.clientId || '').trim();
  const secret = String(deps.secret || '').trim();
  const configured = !!(clientId && secret);
  const encryptionKey = deps.encryptionKey;
  const db = deps.db;
  const op = String(input.op || 'status');

  const loadItems = async () => {
    const doc = await readPrivateJson('plaid', encryptionKey, { db });
    return Array.isArray(doc?.items) ? doc.items : [];
  };
  const saveItems = async (items) => {
    const trimmed = items.slice(-MAX_ITEMS);
    await writePrivateJson('plaid', { items: trimmed }, encryptionKey, { db });
    return trimmed;
  };

  try {
    if (op === 'importItems') {
      let rawList = input.itemsJson ?? input.items;
      if (typeof rawList === 'string') {
        try { rawList = JSON.parse(rawList); } catch {
          throw new Error('That bank list was not valid JSON. Copy the exact PLAID_ITEMS value from Apps Script.');
        }
      }
      if (!Array.isArray(rawList) || !rawList.length) {
        throw new Error('That bank list is empty.');
      }
      const existing = await loadItems();
      const byId = new Map(existing.map((i) => [i.itemId, i]));
      let imported = 0;
      for (const entry of rawList) {
        const itemId = String(entry?.itemId || entry?.item_id || '').trim();
        const token = String(entry?.token || entry?.access_token || '').trim();
        if (!itemId || !token) continue;
        byId.set(itemId, {
          itemId,
          token,
          institution: String(entry?.institution || '').slice(0, 80),
          added: String(entry?.added || new Date().toISOString().slice(0, 10)).slice(0, 10),
        });
        imported++;
      }
      if (!imported) throw new Error('No valid bank items found in PLAID_ITEMS.');
      const saved = await saveItems([...byId.values()]);
      return { ok: true, imported, items: publicItems(saved) };
    }

    if (op === 'status') {
      const rawItems = await loadItems();
      const pubs = publicItems(rawItems);
      if (!configured) {
        return { ok: true, configured: false, env, accountSelection: true, items: pubs };
      }
      const items = await Promise.all(
        rawItems.map(async (item, i) => {
          try {
            const info = await plaidCall({
              env, clientId, secret, path: '/item/get',
              body: { access_token: item.token }, fetchImpl,
            });
            const health = itemHealth(pubs[i], info.item || {});
            if (!health.needsLogin) {
              try {
                const accts = await plaidCall({
                  env, clientId, secret, path: '/accounts/get',
                  body: { access_token: item.token }, fetchImpl,
                });
                health.accounts = mapAccounts(accts.accounts);
              } catch { /* accounts optional */ }
            }
            return health;
          } catch {
            return pubs[i];
          }
        }),
      );
      return { ok: true, configured: true, env, accountSelection: true, items };
    }

    if (!configured) {
      throw new Error('Plaid credentials are not configured in Cloud Secret Manager yet.');
    }

    if (op === 'linkToken') {
      const body = {
        client_name: 'Lyrical Inventory',
        language: 'en',
        country_codes: ['CA', 'US'],
        user: { client_user_id: 'publisher' },
      };
      if (input.itemId) {
        const items = await loadItems();
        const linked = items.find((x) => x.itemId === String(input.itemId));
        if (!linked) throw new Error('That bank connection was not found.');
        body.access_token = linked.token;
        if (input.accountSelection) {
          body.update = { account_selection_enabled: true };
        }
      } else {
        body.products = ['transactions'];
        body.transactions = { days_requested: 730 };
      }
      const res = await plaidCall({ env, clientId, secret, path: '/link/token/create', body, fetchImpl });
      return { ok: true, linkToken: res.link_token };
    }

    if (op === 'exchange') {
      const publicToken = String(input.publicToken || '').trim();
      if (!PUBLIC_TOKEN_RE.test(publicToken)) {
        throw new Error('That bank token was not valid. Try connecting again.');
      }
      const swapped = await plaidCall({
        env, clientId, secret, path: '/item/public_token/exchange',
        body: { public_token: publicToken }, fetchImpl,
      });
      const existing = await loadItems();
      const filtered = existing.filter((x) => x.itemId !== swapped.item_id);
      filtered.push({
        itemId: swapped.item_id,
        token: swapped.access_token,
        institution: String(input.institution || '').slice(0, 80),
        added: new Date().toISOString().slice(0, 10),
      });
      const saved = await saveItems(filtered);
      return { ok: true, items: publicItems(saved) };
    }

    if (op === 'refresh') {
      const items = await loadItems();
      const linked = items.find((x) => x.itemId === String(input.itemId || ''));
      if (!linked) throw new Error('That bank connection was not found.');
      try {
        await plaidCall({
          env, clientId, secret, path: '/transactions/refresh',
          body: { access_token: linked.token }, fetchImpl,
        });
      } catch { /* best effort */ }
      return { ok: true };
    }

    if (op === 'sync') {
      const items = await loadItems();
      const linked = items.find((x) => x.itemId === String(input.itemId || ''));
      if (!linked) throw new Error('That bank connection was not found.');
      const body = { access_token: linked.token, count: 500 };
      if (input.cursor) body.cursor = String(input.cursor).slice(0, 2000);
      const page = await plaidCall({ env, clientId, secret, path: '/transactions/sync', body, fetchImpl });
      const mapTx = (t) => {
        const pfc = t.personal_finance_category || {};
        return {
          transaction_id: t.transaction_id,
          date: t.date,
          name: t.name,
          merchant_name: t.merchant_name,
          amount: t.amount,
          iso_currency_code: t.iso_currency_code,
          pending: t.pending,
          account_id: t.account_id,
          payment_channel: t.payment_channel,
          authorized_date: t.authorized_date || '',
          pending_transaction_id: t.pending_transaction_id || '',
          merchant_entity_id: t.merchant_entity_id || '',
          category: pfc.primary || '',
          category_detail: pfc.detailed || '',
        };
      };
      return {
        ok: true,
        accounts: mapAccounts(page.accounts),
        added: (page.added || []).map(mapTx),
        modified: (page.modified || []).map(mapTx),
        removed: (page.removed || []).map((r) => String(r?.transaction_id || r)),
        nextCursor: page.next_cursor || '',
        hasMore: Boolean(page.has_more),
      };
    }

    if (op === 'remove') {
      const itemId = String(input.itemId || '');
      const items = await loadItems();
      const linked = items.find((x) => x.itemId === itemId);
      if (!linked) throw new Error('That bank connection was not found.');
      try {
        await plaidCall({
          env, clientId, secret, path: '/item/remove',
          body: { access_token: linked.token }, fetchImpl,
        });
      } catch { /* best effort */ }
      const saved = await saveItems(items.filter((x) => x.itemId !== itemId));
      return { ok: true, items: publicItems(saved) };
    }

    throw new Error('Unknown bank action');
  } catch (err) {
    const msg = String(err?.message || '');
    const safe = /^(Plaid|That bank|Unknown bank|No valid bank)/.test(msg)
      ? msg
      : 'The bank link failed. Try again.';
    return { ok: false, error: safe };
  }
}
