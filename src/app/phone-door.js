// The way in to the phone app (./phone/index.js): its own screens for a phone, in place of the desktop layout below 769px. It
// is its own file, fetched only on a phone, and only for the publisher. An author keeps the page they know.
import { isPublisherSession } from '../core/session.js';
import { storageRead, storageRemove, storageSet } from '../data/device.js';
import { exposeToPage } from '../lib/actions.js';

const CHOICE = 'lm:phone-view'; // 'old' on a device where the owner went back to the old layout
const PHONE = '(max-width: 768px)';

/** @type {typeof import('./phone/index.js') | null} */
let app = null;
let watching = false, loading = false;

const phoneSize = () => typeof window.matchMedia === 'function' && !!window.matchMedia(PHONE).matches;
const wanted = () => isPublisherSession() && phoneSize() && storageRead(CHOICE) !== 'old';

async function follow() {
  if (!wanted()) { app?.stop(); return; }
  if (app) { app.start(); return; }
  if (loading) return;
  loading = true;
  // Nothing of the old page shows while the new one is fetched: both are kept on the device, so this is a blink.
  const page = document.getElementById('pw-app');
  if (page) page.style.visibility = 'hidden';
  try {
    app = await import('./phone/index.js');
    if (wanted()) app.start();
  } catch (e) {
    console.warn('The phone app could not load; the old layout stays', e);
  } finally {
    loading = false;
    if (page) page.style.visibility = '';
  }
}

/** Go back to the old layout on this device, or to the phone app again. @param {boolean} old */
export function chooseOldLayout(old) {
  if (old) storageSet(CHOICE, 'old'); else storageRemove(CHOICE);
  return follow();
}

/** From the old layout's More menu. */
function openPhoneApp() { return chooseOldLayout(false); }

/** Called each time the publisher's or an author's frame is shown; the same screen size can change afterwards. */
export function startPhoneApp() {
  if (!watching) {
    watching = true;
    exposeToPage({ openPhoneApp });
    window.matchMedia?.(PHONE)?.addEventListener?.('change', () => { void follow(); });
  }
  void follow();
}

/** A page of the old layout was opened by something other than the phone app, such as a to-do's button: follow it. @param {string} name */
export function notePageOpened(name) { app?.followPage(name); }
