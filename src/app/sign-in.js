// Who is signing in, and what opens for them: every book for the publisher, one book for its author, the door for anyone else.
import { DEFAULT_BOOKS, loadCatalog, ownersFromBooks } from '../core/catalogue.js';
import { isPublisherAccount, loadAuthorViewOverrides, startAuthorSession, startPublisherSession } from '../core/session.js';
import { setSheetAddress } from '../core/sheet-address.js';
import { BOOKS, setBooks } from '../core/store.js';
import { showApp } from './boot.js';
import { showStartupPreview, startupCachedGlobalMode } from './startup-preview.js';
import { exposeToPage } from '../lib/actions.js';
import { $ } from '../lib/dom.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { checkAppUpdate } from '../features/app-update.js';
import { openPayLinkSetupIfAsked } from '../features/author-money.js';
import { syncSheetsConnectionWithCloud } from '../features/sheets-connection.js';
import { cloud } from '../data/cloud.js';
import { storageSet, visitRemove } from '../data/device.js';

async function tryGoogleLogin() {
  const err = $('pw-err');
  err.textContent = 'Contacting Google...';
  try {
    await cloud.signInWithGoogle();
    err.textContent = 'Authenticating...';
  } catch (e) {
    console.error(e);
    err.textContent = 'Sign-in failed or was cancelled.';
    setTimeout(() => { err.textContent = ''; }, 3000);
  }
}

export function logout() {
  cloud.signOutOfCloud().then(() => {
    visitRemove('lm-author-view-overrides');
    window.location.reload();
  });
}

// ── STARTUP ROUTING
export async function initStartup() {
  cloud.watchSignIn(async user => {
    if (window.shopAgent && window.shopAgent.uid !== user?.uid) window.shopAgent.dispose();
    const dismissSplash = () => {
      const splash = document.getElementById('splash-screen');
      if (splash) {
        splash.style.opacity = '0';
        setTimeout(() => splash.style.display = 'none', 400);
      }
    };
    try {
      if (!user) {
        if (location.hostname === 'localhost' || location.hostname === '127.0.0.1') {
          console.log('[Dev Bypass] Localhost/dev environment detected, bypassing login gate as publisher.');
          startPublisherSession();
          try {
            await loadCatalog();
          } catch (e) {
            setBooks({ ...DEFAULT_BOOKS });
          }
          loadAuthorViewOverrides();
          showApp('publisher', null);
          checkAppUpdate();
          dismissSplash();
          return;
        }
        // Not logged in (or just signed out by the no-access branch below, whose message must survive)
        setupGate(_pendingGateMsg);
        const err = document.getElementById('pw-err');
        if (err) err.textContent = '';
        dismissSplash();
        return;
      }

      // The shared mode flags decide which database every read below uses, so
      // all devices agree. Waiting for them before starting those reads cost a
      // whole extra round trip behind the splash screen on every start — on
      // market-stall signal, seconds. So the reads start at once, from the
      // store this device's flags named last time, and are only used if the
      // flags that arrive name the same store. If they don't (the move to
      // Firestore, once, ever), the early answers are dropped unread and read
      // again from the right store. The early reads write nothing; loadCatalog
      // still does any saving itself, after the flags are in.
      const cachedGlobal = startupCachedGlobalMode();
      // On a device that has opened the app before: show the copy this device
      // already holds while the server is asked.
      const publisherAccount = isPublisherAccount(user);
      if (cachedGlobal === true) {
        showStartupPreview(user, publisherAccount)
          .then(shown => { if (shown) dismissSplash(); })
          .catch(e => console.warn('Startup preview skipped', e));
      }
      const flagsLoaded = cloud.loadStorageFlags();
      const early = cachedGlobal === null ? null : {
        global: cachedGlobal,
        catalog: cloud.loadCatalog({ global: cachedGlobal }),
        notify: cloud.loadSettings('notifyEndpoint', { global: cachedGlobal }),
        analytics: cloud.loadSettings('analyticsConfig', { global: cachedGlobal }),
      };
      // A dropped early read that fails must not surface as an unhandled rejection.
      if (early) [early.catalog, early.notify, early.analytics].forEach(p => p.catch(() => {}));
      await flagsLoaded;
      const useEarly = !!early && cloud.appIsMoved() === early.global;

      const loadNotifySettings = async () => {
        try {
          const ep = await (useEarly ? early.notify : cloud.loadSettings('notifyEndpoint'));
          if (ep && ep.url) { setSheetAddress({ notify: ep.url }); storageSet('lm-notify-url', ep.url); }
        } catch (_) { }
      };

      const loadAnalyticsSettings = async () => {
        try {
          const ac = await (useEarly ? early.analytics : cloud.loadSettings('analyticsConfig'));
          if (ac && ac.url) {
            storageSet('lm-analytics-url', ac.url);
          }
        } catch (_) { }
      };

      // NOW that we have a valid token, we pull the protected catalog.
      await Promise.all([loadCatalog(useEarly ? early.catalog : null), loadNotifySettings(), loadAnalyticsSettings()]);
      loadAuthorViewOverrides();

      // Check access
      _pendingGateMsg = null;
      const uEmail = user.email.toLowerCase().trim();
      if (publisherAccount) {
        startPublisherSession();
        // Seed/refresh the rules-readable ownership map now we're authenticated as
        // publisher, so authors' per-book writes resolve under the tightened rules
        // even if the catalog isn't edited this session.
        if (typeof cloud.saveBookOwners === 'function') cloud.saveBookOwners(ownersFromBooks());
        showApp('publisher', null);
        syncSheetsConnectionWithCloud();
        checkAppUpdate();
        dismissSplash();
        return;
      }

      // Artist Check
      const matchedBookId = Object.keys(BOOKS).find(id => {
        const dbEmail = (BOOKS[id].authorEmail || '').toLowerCase().trim();
        return dbEmail === uEmail;
      });

      if (matchedBookId) {
        startAuthorSession(matchedBookId);
        showApp('author', matchedBookId);
        openPayLinkSetupIfAsked();
        dismissSplash();
        return;
      }

      // No match
      // The sign-out re-fires this listener with no user, which would wipe the message.
      _pendingGateMsg = `Your Google account (${user.email}) is not authorized for any books.`;
      cloud.signOutOfCloud();
      setupGate(_pendingGateMsg);
      const err = document.getElementById('pw-err');
      if (err) err.textContent = '';
      dismissSplash();
    } catch (e) {
      console.error('Error during initStartup auth state change:', e);
      dismissSplash();
    }
  });
}

let _pendingGateMsg = null;

export function setupGate(errMsg) {
  $('pw-gate').style.display = '';
  $('pw-app').style.display = 'none';
  document.querySelector('#gate-sub').textContent = 'inventory app';
  document.querySelector('#pw-gate .wm').textContent = 'Lyricalmyrical Books';
  const desc = document.getElementById('gate-desc');
  if (desc) {
    desc.style.display = errMsg ? 'block' : 'none';
    draw(desc, errMsg ? `<span style="color:var(--os-text-bad);font-weight:600;">${escapeHtml(errMsg)}</span>` : '');
  }
}

/** Nobody is signed in yet; wait for the sign-in service. */
export function startSignIn() {
  exposeToPage({ tryGoogleLogin, logout });
  // Nobody is signed in yet.
  window.IS_PUBLISHER = false;
}
