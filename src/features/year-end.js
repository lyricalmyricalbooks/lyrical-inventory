// Tax Centre › Year end: the row of pages along the top, and whichever one is open.
// Loaded the first time the tab is opened, with every page behind it.
import '../styles/pages/year-end.css';
import { registerActions } from '../lib/actions.js';
import { renderAuthorSlips } from './author-slips.js';
import { renderGst } from './gst-return.js';
import { renderIncomeTax } from './income-tax.js';
import { renderYearEnd } from './stock-count.js';
import { renderTaxPack } from './tax-pack.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { draw } from '../lib/draw.js';

/** @type {Array<[string, string, string, (opts?: { fresh?: boolean }) => void]>} */
const PAGES = [['pack', 'Overview', 'pack-root', renderTaxPack], ['stock', 'Stock count', 'yc-root', renderYearEnd], ['gst', 'GST/HST', 'gst-root', renderGst], ['income', 'Income tax', 'inc-root', renderIncomeTax], ['authors', 'Author slips', 'slip-root', renderAuthorSlips]];
let page = 'pack';
let wired = false;

function renderYearEndTab({ fresh = false } = {}) {
  wire();
  const nav = document.getElementById('ye-nav');
  if (!nav) return;
  const sign = `${page}`;
  if (nav.dataset.page !== sign) {
    nav.dataset.page = sign;
    draw(nav, PAGES.map(([id, name]) => `<button type="button" data-action="yearEnd.page" data-page="${id}"${id === page ? ' aria-current="page"' : ''}>${name}</button>`).join(''));
  }
  for (const [id, , rootId, drawPage] of PAGES) {
    const root = document.getElementById(rootId);
    if (root) root.hidden = id !== page;
    if (id === page) drawPage({ fresh });
  }
}

function wire() {
  if (wired) return;
  wired = true;
  registerActions({
    'yearEnd.page': (el) => {
      page = PAGES.some(([id]) => id === el.dataset.page) ? el.dataset.page : 'pack';
      renderYearEndTab({ fresh: !TAX_CENTER._preview });
      document.querySelector(`#ye-nav [data-page="${page}"]`)?.focus();
      document.getElementById('ye-nav')?.scrollIntoView({ block: 'nearest' });
    },
  });
}

export { renderYearEndTab };
