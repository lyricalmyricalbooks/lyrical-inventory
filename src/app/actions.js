// The named actions no single screen owns.
import { bookNetScreen, intelScreen, quickLogFeature } from '../core/lazy-screens.js';
import { getState } from '../core/store.js';
import { switchBook, switchTab } from './pages.js';
import { onActionFailure, registerActions } from '../lib/actions.js';
import { reportClientError } from '../lib/client-errors.js';
import { INTEL_ACTION_NAMES } from '../lib/lazy-screen-names.js';
import { attemptCloseModal } from '../lib/modal.js';
import { showToast } from '../lib/toast.js';
import { cyclePhoneBooksSort, togglePhoneChannels } from '../features/all-books.js';
import { askAuthorForPayLink, goToPayLinkSetup } from '../features/author-money.js';
import { showOnlyTodo } from '../features/bento.js';
import { bigCartelActions } from '../features/bigcartel.js';
import { closeAddBookModal, editingBookId, resetBookForm } from '../features/book-form.js';
import { requestArtistPayout } from '../features/dashboard.js';
import { markExpenseReceived } from '../features/expense-card.js';
import { openMoreSheet } from '../features/more-sheet.js';
import { paymentsListActions } from '../features/payments-list.js';
import { closeImportNotice, setImportDateOrder, undoImport } from '../features/sales-import.js';
import { settingsActions } from '../features/settings-home.js';
import { shippingActions } from '../features/shipping-door.js';
import { deviceNewsActions } from '../features/stripe-auto-sales.js';
import { taxCentreActions } from '../features/taxcentre-door.js';

const intelActionStubs = Object.fromEntries(INTEL_ACTION_NAMES.map(name => [
  name, (el, event) => intelScreen.get().then(m => m.intelActions[name](el, event), () => undefined),
]));

/** Register them, and say so when one fails. */
export function startActions() {
  onActionFailure(name => {
    reportClientError('action', /^[\w.-]+$/.test(name) ? name : 'Unknown control');
    showToast('The app couldn’t finish this action. Check whether it took effect before trying again.', 'err', 7000);
  });
  registerActions({
    ...intelActionStubs, ...bigCartelActions, ...shippingActions, ...taxCentreActions,
    'quickLog.open': () => quickLogFeature.call('openQuickLog'),
    // Phone navigation: the bottom bar, the Today tiles and rows, the All Books list.
    'nav.tab': el => switchTab(el.dataset.go),
    'nav.book': el => { switchBook(el.dataset.book); if (el.dataset.go) switchTab(el.dataset.go); },
    'todo.only': el => showOnlyTodo(el),
    'nav.more': () => openMoreSheet(),
    'bookForm.close': () => closeAddBookModal(),
    'nav.booknet': async () => {
      const id = editingBookId;
      if (!(await attemptCloseModal('add-book'))) return;
      resetBookForm();
      await bookNetScreen.call('openBookNetFor', id);
    },
    'phoneBooks.sort': () => cyclePhoneBooksSort(),
    'phoneBooks.channels': () => togglePhoneChannels(),
    // The Settle up ledger's per-receipt button. Ids come back as strings from
    // the data attribute, so the expense is found by its string form.
    'settleUp.markExpenseReceived': el => {
      const e = (getState().expenses || []).find(x => String(x.id) === el.dataset.id);
      if (e) markExpenseReceived(e.id);
    },
    // The money card's own buttons.
    'moneyCard.askPayLink': () => askAuthorForPayLink(),
    'moneyCard.setUpPayLink': () => goToPayLinkSetup(),
    'moneyCard.requestPayout': el => requestArtistPayout(el.dataset.book),
    // On a phone the records under a ledger line start folded.
    'settleUp.toggleItems': el => {
      const list = document.getElementById(el.getAttribute('aria-controls'));
      if (!list) return;
      const open = list.hidden;
      list.hidden = !open;
      el.setAttribute('aria-expanded', String(open));
      el.firstChild.textContent = open ? el.firstChild.textContent.replace(/^Show/, 'Hide') : el.firstChild.textContent.replace(/^Hide/, 'Show');
    },
  });
  registerActions({
    'import.dateOrder': (el) => setImportDateOrder(el.value),
    'import.undo': (el) => undoImport(el.dataset.import),
    'import.closeNotice': (el) => closeImportNotice(el.dataset.import),
  });
  registerActions(settingsActions);
  registerActions(deviceNewsActions);
  registerActions(paymentsListActions);
}
