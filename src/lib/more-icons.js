// The More page's tiles: which line icon each destination gets. The icons are
// the symbols in the sprite at the top of index.html (#ic-NAME), so a tile can
// draw one with <use> and no extra files.
const ICON_FOR_TAB = {
  today: 'today', dashboard: 'dashboard', todo: 'todo', website: 'orders', manual: 'pencil',
  consignment: 'consignment', history: 'history', expenses: 'expenses', intel: 'intel', pos: 'sell',
  taxcenter: 'tax', reconcile: 'payments', money: 'payments', qrcodes: 'qr', customers: 'customers', opencall: 'opencall',
  webanalytics: 'analytics', shipping: 'shipping', sheets: 'settings',
  backups: 'backups', help: 'help', booknet: 'books',
};

/** The icon name for a page of the app, e.g. 'reconcile' → 'payments'. '' if none. */
export function moreIconFor(page) {
  return ICON_FOR_TAB[page] || '';
}

export function moreIconHtml(name) {
  return `<svg class="ic" aria-hidden="true" focusable="false"><use href="#ic-${name}"/></svg>`;
}

const ICON_FOR_SETTING = {
  catalog: 'books', reconcile: 'payments', cloudservices: 'cloud', sync: 'table',
  shipping: 'shipping', ai: 'sparkles', letterhead: 'mail', notifications: 'bell', backups: 'backups', booknet: 'books', moneymenu: 'payments', cloudcosts: 'expenses',
};

/** The icon name for a row on Settings › All settings. */
export function settingsIconFor(part) {
  return ICON_FOR_SETTING[part] || 'settings';
}
