// Small pieces of the assistant's pages that more than one of its files draws with.
import { escapeHtml } from '../lib/html.js';

export const el = (id) => document.getElementById(id);
export const esc = (v) => escapeHtml(String(v ?? ''));
export const btn = (action, label, id = '', primary = false) =>
  `<button type="button" class="btn sys-target ${primary ? 'gold' : 'ghost'}" data-agent="${action}" data-key="${esc(id)}">${esc(label)}</button>`;
export const options = (items, value) =>
  Object.entries(items)
    .map(([k, v]) => `<option value="${esc(k)}" ${k === value ? 'selected' : ''}>${esc(v)}</option>`)
    .join('');
export const views = {
  assistant: 'Assistant',
  goals: 'Goals',
  approvals: 'Approvals',
  activity: 'Activity',
  settings: 'Settings',
  bulk: 'Bulk edits',
};
export const routes = {
  dashboard: 'Book dashboard',
  pos: 'Register',
  manual: 'Sales',
  consignment: 'Stores',
  customers: 'Customers',
  shipping: 'Shipping',
  website: 'Website',
  bigcartel: 'Big Cartel',
  reconcile: 'Payments',
  taxcenter: 'Tax Centre',
  receipts: 'Receipts',
  opencall: 'Open Call',
  todo: 'To-do',
  today: 'Today',
  'all-overview': 'All books overview',
  intel: 'Assistant',
  backups: 'Backups',
};
export const card = (title, content, buttons = '') =>
  `<article class="ag-card"><h3>${esc(title)}</h3>${content}<div class="ag-line">${buttons}</div></article>`;
export const field = (key, label, value = '', type = 'number') =>
  `<label>${label}<input name="${key}" type="${type}" value="${esc(value)}" ${type === 'number' ? 'min="0" step="' + (['unit', 'season'].includes(key) ? '0.01' : '1') + '" max="100000"' : ''}></label>`;
export const line = (name, value) => `<div class="ag-stat"><span>${esc(name)}</span><strong>${esc(value)}</strong></div>`;
