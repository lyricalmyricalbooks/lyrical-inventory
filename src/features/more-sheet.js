// The phone's bar along the bottom, and the sheet behind its More button.
import { renderBookChips } from './book-menu.js';
import { exposeToPage, pageOpenedBy, pressPasses } from '../lib/actions.js';
import { draw } from '../lib/draw.js';
import { moreIconFor, moreIconHtml } from '../lib/more-icons.js';

// The phone bottom nav holds four everyday destinations (Sell raised in the
// middle); everything else lives in this sheet. Its contents are cloned from
// the sidebar each time it opens so grouping, visibility and live badges never
// drift apart.
const MNAV_TABS = ['today', 'history', 'pos', 'all-overview'];

export function syncMoreNavState(name) {
  const more = document.getElementById('mnav-more');
  if (!more) return;
  const destination = name;
  more.classList.toggle('active', !MNAV_TABS.includes(destination));
  document.querySelectorAll('#mnav .mnav-btn').forEach(button => {
    const selected = button === more ? more.classList.contains('active') : button.dataset.tab === destination;
    button.classList.toggle('active', !!selected);
    if (selected) button.setAttribute('aria-current', 'page'); else button.removeAttribute('aria-current');
  });
  refreshMoreDot();
}

// The dot on More means "a tool in here has something for you". It follows the
// sidebar's own badges, so screen readers hear it in the button's name too.
export function refreshMoreDot() {
  const dot = document.getElementById('mnav-more-dot');
  if (!dot) return;
  const hasBadge = [...document.querySelectorAll('#pub-sidebar .nav-badge, #pub-sidebar .health-badge, #pub-sidebar .bc-gap-badge')]
    .some((b) => !b.hidden && b.style.display !== 'none' && b.closest('.snav') && !MNAV_TABS.some((t) => pressPasses(b.closest('.snav'), t)));
  dot.hidden = !hasBadge;
  const more = document.getElementById('mnav-more');
  if (hasBadge) more?.setAttribute('aria-label', 'More, something needs your attention');
  else more?.removeAttribute('aria-label');
  const phoneDot = document.getElementById('phone-menu-dot');
  if (phoneDot) phoneDot.hidden = !hasBadge;
  document.getElementById('phone-menu-btn')?.setAttribute('aria-label', hasBadge ? 'Open menu, something needs your attention' : 'Open menu');
}

function iconiseMoreTile(button) {
  const name = moreIconFor(pageOpenedBy(button));
  const stamp = button.querySelector('.snav-ic');
  if (!name || !stamp) return;
  stamp.removeAttribute('data-ink');
  draw(stamp, moreIconHtml(name));
}

export function openMoreSheet() {
  const sheet = document.getElementById('more-sheet');
  const body = document.getElementById('more-sheet-body');
  const sidebar = document.getElementById('pub-sidebar');
  if (!sheet || !body || !sidebar) return;
  body.replaceChildren();
  renderBookChips(document.getElementById('more-sheet-books'), { onPick: closeMoreSheet });
  // The sidebar's six groups (Sell, Books, Orders and shipping, Money, People,
  // Settings and help) carry their own labels, and Today leads them.
  sidebar.querySelectorAll(':scope > .pub-nav, :scope > .o3-grouplabel').forEach((node) => {
    const copy = /** @type {HTMLElement} */ (node.cloneNode(true));
    copy.querySelectorAll('[id]').forEach((el) => el.removeAttribute('id'));
    // Line icons in place of the sidebar's emoji and letter stamps.
    copy.querySelectorAll('.snav').forEach((b) => iconiseMoreTile(b));
    body.appendChild(copy);
  });
  // Hide the destinations already on the bottom bar. A phone's side menu keeps
  // them all, since it also opens from the header menu button.
  const phone = window.matchMedia?.('(max-width: 768px)').matches;
  body.querySelectorAll('.snav').forEach((b) => {
    if (!phone && MNAV_TABS.some((t) => pressPasses(b, t))) b.hidden = true;
    const current = document.querySelector('.tab-panel.active')?.id?.replace(/^tab-/, '');
    if (current && pressPasses(b, current)) b.setAttribute('aria-current', 'page');
  });
  if (typeof sheet.showModal === 'function') sheet.showModal(); else sheet.setAttribute('open', '');
  document.getElementById('mnav-more')?.setAttribute('aria-expanded', 'true');
  document.getElementById('phone-menu-btn')?.setAttribute('aria-expanded', 'true');
}

export function closeMoreSheet() {
  const sheet = document.getElementById('more-sheet');
  if (!sheet) return;
  if (typeof sheet.close === 'function' && sheet.open) sheet.close(); else sheet.removeAttribute('open');
  document.getElementById('mnav-more')?.setAttribute('aria-expanded', 'false');
  document.getElementById('phone-menu-btn')?.setAttribute('aria-expanded', 'false');
}

/** Let the page's buttons reach this. */
export function startMoreSheet() {
  exposeToPage({ openMoreSheet, closeMoreSheet });
  document.addEventListener('click', (e) => {
    const sheet = document.getElementById('more-sheet');
    if (!sheet?.open) return;
    // Tapping the dimmed backdrop (the dialog element itself) or any tool closes it.
    if (e.target === sheet || e.target.closest?.('#more-sheet-body .snav')) closeMoreSheet();
  });
  document.getElementById('more-sheet')?.addEventListener('close', () => {
    document.getElementById('mnav-more')?.setAttribute('aria-expanded', 'false');
    document.getElementById('phone-menu-btn')?.setAttribute('aria-expanded', 'false');
  });
}
