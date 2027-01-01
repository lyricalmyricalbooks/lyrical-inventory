// Which couriers are connected, from the keys saved in Settings.
import { TAX_CENTER } from '../core/tax-book.js';
import { resolveCanadaPostCredentials } from '../lib/carriers/canadapost.js';

export function chitChatsAccount() {
  const settings = TAX_CENTER.settings || {};
  return { clientId: String(settings.ccClientId || '').trim(), token: String(settings.ccToken || '').trim(), isTest: !!settings.ccTestMode };
}

export function carrierConnections(settings = TAX_CENTER.settings || {}) {
  const cp = resolveCanadaPostCredentials(settings);
  const cc = chitChatsAccount();
  return {
    shippo: !!String(settings.shippoKey || '').trim(),
    canadapost: !!(cp.apiKey && cp.apiSecret) && settings.cpEnabled !== false,
    chitchats: !!(cc.clientId && cc.token) && settings.ccEnabled !== false,
  };
}
