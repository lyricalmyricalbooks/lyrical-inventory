// How every pop-up closes: a tap outside it, Esc, or the phone's back gesture, asking first about unsaved typing.
import { installBackClose } from '../lib/back-close.js';
import { today } from '../lib/calendar-day.js';
import { $ } from '../lib/dom.js';
import { attemptCloseModal, clearFieldError, configureModals, refreshUnsavedMarkers, topOpenModalId } from '../lib/modal.js';
import { bookSpokenOf, nameBookInPopup } from '../features/bento.js';
import { refreshPhoneSegs } from '../features/phone-forms.js';
import { activeBook } from '../core/store.js';
import { populateAddStoreDirectory } from '../features/bookshops.js';
import { shippingScreen } from '../features/shipping-door.js';

// The modal primitives live in src/lib/modal.js and know nothing about this
// app's dialogs. Seeding the date field is the one behaviour that does, so it
// is registered here rather than living in the leaf module.
//
// This runs for EVERY modal, not just the three named ones — any dialog that
// happens to contain a #ret-date field gets today's date. That is the
// long-standing behaviour, preserved deliberately.
// The pop-up on top: the one opened last through openM, or — for the few
// shown some other way — the last open one in the page, as Esc always did.
function topOverlayId() {
  const opened = topOpenModalId();
  if (opened) return opened;
  const open = Array.from(document.querySelectorAll('.overlay')).filter(o =>
    o.style.display !== 'none' &&
    !o.classList.contains('closing') && o.id.startsWith('m-') &&
    !o.hasAttribute('data-no-backdrop-close'));
  return open.length ? open[open.length - 1].id.slice(2) : null;
}

// On an Android phone the back gesture closes the pop-up on top (asking first
// if there is unsaved typing) instead of leaving the app. See back-close.js.
function followModals() {
  const backClose = installBackClose({ getTop: topOpenModalId, requestClose: attemptCloseModal });

  configureModals({
    onStackChange: () => backClose.sync(),
    prepareOpen: (id, el) => {
      const d = id === 'send-books' ? 'send-date' : id === 'record-sale' ? 'sale-date' : 'ret-date';
      if ($(d)) $(d).value = today();
      if (id === 'add-store') {
        populateAddStoreDirectory();
      }
      if (el.hasAttribute('data-about-book')) nameBookInPopup(el, activeBook);
      if (id === 'confirm') nameBookInPopup(el, bookSpokenOf(`${$('m-confirm-title')?.textContent} ${$('m-confirm-body')?.textContent}`));
      refreshPhoneSegs(el);
    },
  });
}

/** Listen for the ways out of a pop-up. */
export function startPopUps() {
  followModals();
  document.addEventListener('DOMContentLoaded', () => {
    // Click the dimmed backdrop (not a child) to close the modal.
    document.addEventListener('click', (e) => {
      const ov = e.target;
      if (!ov || !ov.classList || !ov.classList.contains('overlay')) return;
      if (ov.hasAttribute('data-no-backdrop-close')) return;
      if (!ov.id.startsWith('m-')) return;
      attemptCloseModal(ov.id.slice(2));
    });

    // Esc closes the topmost open modal.
    document.addEventListener('keydown', (e) => {
      if (e.key !== 'Escape') return; // an open menu, list or calendar closes first: drop-lists.js keeps its Esc
      const top = topOverlayId();
      if (!top) return;
      // Handled here, so the browser doesn't also pass Esc to the back-gesture
      // watcher and close a second pop-up.
      e.preventDefault();
      attemptCloseModal(top);
    });

    // Clear a field's error state as soon as the user edits it.
    document.addEventListener('input', (e) => {
      const t = e.target;
      if (t && t.closest && t.closest('.form-group.invalid')) clearFieldError(t);
      // Any dialog, not just Add Book: typing in an open form raises that form's
      // "unsaved changes" flag. refreshUnsavedMarkers drives the Add Book
      // indicator too, so there is no bespoke path left to keep in step.
      if (t && t.closest && t.closest('.overlay[id^="m-"]')) refreshUnsavedMarkers();
    });

    // Same for changes that don't fire `input` — select dropdowns, colour swatches,
    // checkboxes — in any open dialog.
    document.addEventListener('change', (e) => {
      const t = e.target;
      // A dropdown answered by its phone tap buttons only fires `change`, so the
      // error under it clears here (Add sale's payment type on a phone).
      if (t && t.closest && t.closest('.form-group.invalid')) clearFieldError(t);
      if (t && t.closest && t.closest('.overlay[id^="m-"]')) refreshUnsavedMarkers();
    });
  });
  document.addEventListener('click', (e) => {
    const menu = $('custom-ship-dest-menu');
    const trigger = $('custom-ship-dest-trigger');
    if (menu && menu.style.display !== 'none' && !menu.contains(e.target) && !trigger?.contains(e.target)) {
      shippingScreen.module()?.setShippoDestMenuOpenState(false);
    }
  });
}
