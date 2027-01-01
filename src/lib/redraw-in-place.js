// Redrawing a panel without losing the place of whoever is using it.
import { draw } from './draw.js';

/**
 * Redraw a panel from an HTML string without losing the person's place: the
 * focus goes back to the same control and an opened fold stays open. A
 * background repaint (not `fresh`) waits while a number is being typed.
 * @param {HTMLElement} el @param {() => string} page @param {{ fresh?: boolean }} [opts]
 */
export function redrawInPlace(el, page, { fresh = false } = {}) {
  const at = el.contains(document.activeElement) ? /** @type {HTMLElement} */ (document.activeElement) : null;
  if (!fresh && at instanceof HTMLInputElement && at.value !== at.defaultValue) return;
  const html = page();
  if (el.dataset.drawn === html) return;
  const fold = /** @type {HTMLDetailsElement | null} */ (el.querySelector('.gst-help'));
  const open = !!fold?.open;
  let same = '';
  if (at?.id) same = `#${CSS.escape(at.id)}`;
  else if (at?.dataset.action) same = `[data-action="${CSS.escape(at.dataset.action)}"]${['line', 'group', 'cat', 'value', 'id'].filter((k) => at.dataset[k]).map((k) => `[data-${k}="${CSS.escape(at.dataset[k] || '')}"]`).join('')}`;
  draw(el, html);
  el.dataset.drawn = html;
  const again = /** @type {HTMLDetailsElement | null} */ (el.querySelector('.gst-help'));
  if (open && again) again.open = true;
  if (same) /** @type {HTMLElement | null} */ (el.querySelector(same))?.focus({ preventScroll: true });
}
