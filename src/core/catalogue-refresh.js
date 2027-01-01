// Reading the catalogue again, with the payment links and costs kept beside it.
import { loadCatalog, saveCatalogWithDeletions } from './catalogue.js';
import { loadPaymentLinks, loadProductionCosts, loadWebsitePaymentMethods } from './book-payment-settings.js';

export async function syncCatalog() {
  await loadCatalog();
  await loadPaymentLinks();
  await loadProductionCosts();
  await loadWebsitePaymentMethods();
  if (window.IS_PUBLISHER) {
    try {
      await saveCatalogWithDeletions();
    } catch (_) { }
  }
}
