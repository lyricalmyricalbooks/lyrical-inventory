// Where this shop's Google Sheet is, and which version of its script this app expects.
import { storageGet, storageSet } from '../lib/safe-storage.js';
import { normalizeAppsScriptUrl } from '../lib/sheets-url.js';

/** The Apps Script `scriptVersion` the client expects. Bump this (and the value in apps-script/Code.gs) whenever Code.gs gains
 *  behaviour that needs a fresh deploy: the connection card flags any older deployed version as outdated. */
export const EXPECTED_SCRIPT_VERSION = 'v68';

/** The Sheet's web-app address, or '' when none is connected. @type {string} */
export let sheetsUrl = storageGet('lm-sheets-url');
/** The spreadsheet itself, to open it. @type {string} */
export let sheetsSpreadsheetUrl = storageGet('lm-sheets-spreadsheet-url');
/**
 * Used ONLY to send the "needs approval" email. The publisher connects the Sheet on their own device, but that email has to
 * leave from the ARTIST's browser, and that device never ran the Sheet setup. So the address is mirrored into shared cloud
 * settings (settings/notifyEndpoint) on connect and loaded on every device.
 * @type {string}
 */
export let notifyUrl = storageGet('lm-notify-url');
/** What the connected Sheet last said it was running. Null until it has answered: an unknown version is not a mismatch.
 *  @type {string | null} */
export let _sheetsDeployedVersion = null;

const savedClean = normalizeAppsScriptUrl(sheetsUrl);
if (savedClean && savedClean !== sheetsUrl) {
  sheetsUrl = savedClean;
  storageSet('lm-sheets-url', savedClean);
}

/** Point the app at a Sheet, for this visit. The caller keeps it on the device. @param {{ url?: string, spreadsheet?: string, notify?: string }} next */
export function setSheetAddress({ url, spreadsheet, notify }) {
  if (url !== undefined) sheetsUrl = url;
  if (spreadsheet !== undefined) sheetsSpreadsheetUrl = spreadsheet;
  if (notify !== undefined) notifyUrl = notify;
}

/** @param {string} version */
export function noteSheetVersion(version) { _sheetsDeployedVersion = version; }

/** The practice book is open: nothing it records may reach the real Sheet. */
export function usePracticeSheet() {
  if (!window._realSheetsUrlSaved) {
    window._realSheetsUrl = sheetsUrl;
    window._realSheetsSpreadsheetUrl = sheetsSpreadsheetUrl;
    window._realNotifyUrl = notifyUrl;
    window._realSheetsUrlSaved = true;
  }
  sheetsUrl = 'https://script.google.com/macros/s/mock-test1/exec';
  sheetsSpreadsheetUrl = 'https://docs.google.com/spreadsheets/d/mock-spreadsheet-test1/edit';
}

/** Any other book: back to the real Sheet, if the practice one was in use. */
export function useRealSheet() {
  if (!window._realSheetsUrlSaved) return;
  sheetsUrl = window._realSheetsUrl || '';
  sheetsSpreadsheetUrl = window._realSheetsSpreadsheetUrl || '';
  notifyUrl = window._realNotifyUrl || '';
  window._realSheetsUrlSaved = false;
}
