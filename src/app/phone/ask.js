// The assistant. It is the app's own one (src/agent/), with the same memory, the same rules and the same yes before anything
// changes: the phone gives it the whole screen under its own top bar, and its other pages become steps you can go back from.
import { intelScreen } from '../../core/lazy-screens.js';
import { showPage } from './frame.js';
import { dots, item, list, pageTop, sheet, to, tool } from './kit.js';
import { top } from './nav.js';

/** Each page of it: what it is called here, and the button on the assistant's own page that opens it. @type {Record<string, [string, string, string]>} */
const PARTS = {
  '': ['Assistant', 'view', 'chat'],
  record: ['What it did', 'view', 'record'],
  rules: ['Your rules', 'view', 'rules'],
  approvals: ['Needs your yes', 'page', 'approvals'],
  goals: ['Goals', 'page', 'goals'],
  activity: ['Everything it checked', 'page', 'activity'],
  bulk: ['Change many at once', 'page', 'bulk'],
  settings: ['Assistant settings', 'page', 'settings'],
};
const TRIES = 60, EVERY_MS = 100;

/** @param {string} part @returns {import('./kit.js').Screen} */
export const askScreen = (part) => ({ hd: pageTop((PARTS[part] || PARTS[''])[0], part ? '' : dots(sheet('ask-more'))), raw: '' });

/** One of the assistant's own buttons, pressed for you. False when it isn't there yet. @param {string} what @param {string} [key] */
export function pressDesk(what, key = '') {
  const root = document.querySelector('#tab-intel .ag-root');
  if (!root || !document.querySelector('#tab-intel [data-agent="view"], #tab-intel [data-agent="page"]')) return false;
  const hit = [...document.querySelectorAll(`#tab-intel [data-agent="${what}"]`)].find((b) => (b.getAttribute('data-key') || '') === key);
  const b = hit || Object.assign(document.createElement('button'), { type: 'button', hidden: true });
  if (!hit) { b.setAttribute('data-agent', what); b.setAttribute('data-key', key); root.append(b); }
  /** @type {HTMLElement} */ (b).click();
  if (!hit) b.remove();
  return true;
}
let waiting = 0;
/** The page is fetched the first time, so this waits for it. @param {string} part */
export function showAsk(part) {
  const [, what, key] = PARTS[part] || PARTS[''];
  clearInterval(waiting);
  void intelScreen.get().catch(() => {});
  showPage('intel');
  document.documentElement.classList.toggle('ph-ask-in', what === 'page');
  let left = TRIES;
  const press = () => {
    if (top()?.place.screen !== 'ask' || --left < 0) { clearInterval(waiting); return; }
    if (what === 'view' && !document.querySelector('#tab-intel.ag-home') && !pressDesk('page', 'assistant')) return;
    if (pressDesk(what, key)) clearInterval(waiting);
  };
  waiting = window.setInterval(press, EVERY_MS);
  press();
}
/** @returns {import('./kit.js').Sheet} */
export const askSheetMore = () => ({
  t: 'Assistant',
  b: list([
    item('Start a new chat', 'plus', tool('desk', 'new-chat')),
    item('Today’s list', 'tally', tool('desk', 'today')),
    item('Needs your yes', 'check', to('ask', 'approvals')),
    item('What it did', 'doc', to('ask', 'record')),
    item('Your rules', 'flag', to('ask', 'rules')),
    item('Goals', 'target', to('ask', 'goals')),
    item('Change many at once', 'layers', to('ask', 'bulk')),
    item('Checks and a receipt to read', 'search', tool('desk-more')),
    item('Settings', 'sliders', to('ask', 'settings')),
  ]),
});
