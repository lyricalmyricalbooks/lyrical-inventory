// The backup file goes in the folder that was chosen, and a copy of practice data never does: the real backups are in there.
import { beforeEach, describe, expect, it, vi } from 'vitest';

const downloadText = vi.fn();
vi.mock('../src/main.js', () => ({ withButtonLoading: (_ev, _label, fn) => fn() }));
vi.mock('../src/core/catalogue.js', () => ({ posExtraBooks: {}, putBackCatalog: vi.fn(), putBackCatalogBook: vi.fn() }));
vi.mock('../src/core/session.js', () => ({ isAuthor: () => false, isPublisherSession: () => true }));
vi.mock('../src/core/tax-book.js', () => ({ TAX_CENTER: {}, putBackTaxCenter: vi.fn(), saveTaxCenter: vi.fn() }));
vi.mock('../src/lib/toast.js', () => ({ showToast: vi.fn() }));
vi.mock('../src/features/bento.js', () => ({ coverHtml: () => '' }));
vi.mock('../src/features/customers.js', () => ({
  MAILING_LIST: {}, _customerSuppress: new Set(), _custEmailKey: String, _persistCustomerSuppression: vi.fn(), _persistMailingList: vi.fn(),
  _setCustomerSuppress: vi.fn(), _setMailingList: vi.fn(),
}));
vi.mock('../src/features/invoices.js', () => ({ getInvoiceSettings: () => ({}), saveInvoiceSettingsObj: vi.fn() }));
vi.mock('../src/features/receipts-door.js', () => ({ whenReceiptsLoad: vi.fn() }));
vi.mock('../src/lib/download.js', () => ({ downloadText, downloadCsv: vi.fn() }));

/** A chosen folder, and the one place the browser remembers it. */
function chooseFolder() {
  const written = [];
  const folder = {
    name: 'Real backups', queryPermission: async () => 'granted',
    getFileHandle: async (name) => ({ createWritable: async () => ({ write: async (text) => written.push([name, text]), close: async () => {} }) }),
  };
  const answer = (result) => { const r = { result }; setTimeout(() => r.onsuccess?.()); return r; };
  vi.stubGlobal('indexedDB', { open: () => answer({ transaction: () => ({ objectStore: () => ({ get: () => answer(folder) }) }) }) });
  window.showDirectoryPicker = () => {};
  return written;
}
const save = async (practice) => {
  vi.doMock('../src/test-profile-boot.js', () => ({ TEST_PROFILE_ACTIVE: practice }));
  const written = chooseFolder();
  await (await import('../src/features/backups.js')).exportToJSON();
  return written;
};
beforeEach(() => { vi.resetModules(); downloadText.mockClear(); });

describe('the chosen backup folder', () => {
  it('gets the backup file of the real books', async () => {
    const written = await save(false);
    expect(written).toHaveLength(1);
    expect(written[0][0]).toMatch(/^lyrical-backup-.*\.json$/);
    expect(downloadText).not.toHaveBeenCalled();
  });
  it('never gets a copy of practice data, which is downloaded instead', async () => {
    expect(await save(true)).toEqual([]);
    expect(downloadText).toHaveBeenCalledTimes(1);
  });
});
