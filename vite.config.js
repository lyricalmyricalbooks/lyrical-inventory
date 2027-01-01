import { defineConfig } from 'vite';
import { VitePWA } from 'vite-plugin-pwa';
import fs from 'fs';
import path from 'path';
import { createHash } from 'crypto';
import { fileURLToPath } from 'url';
import { execSync } from 'child_process';
import { firebaseCdnPrecacheEntries } from './scripts/firebase-cdn-precache.mjs';
import { pagePolicy } from './scripts/page-policy.mjs';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

let commitDate = '';
try {
  commitDate = execSync('git log -1 --format=%cI').toString().trim();
} catch (e) {
  commitDate = 'Unknown';
}

function syncAppsScriptPlugin() {
  const codeGsPath = path.resolve(__dirname, 'apps-script/Code.gs');
  // The "Connect your Google Sheet" tab no longer embeds the ~50 KB of Apps
  // Script source inline in index.html — it lazy-fetches this verbatim copy the
  // first time that tab is opened. Keeping it as a plain .txt (assigned via
  // textContent in the client) means no HTML-escaping is needed: Code.gs is the
  // single source of truth, copied here byte-for-byte on every build/edit.
  const gasCodeOutPath = path.resolve(__dirname, 'public/gas-code.txt');

  const update = () => {
    try {
      const codeContent = fs.readFileSync(codeGsPath, 'utf8');
      let current = '';
      try { current = fs.readFileSync(gasCodeOutPath, 'utf8'); } catch { /* first run */ }
      if (current !== codeContent) {
        fs.writeFileSync(gasCodeOutPath, codeContent, 'utf8');
        console.log('\n[Vite] Apps Script copied to public/gas-code.txt successfully.');
      }
    } catch (err) {
      console.error('\n[Vite] Failed to sync Apps Script:', err);
    }
  };

  return {
    name: 'sync-apps-script',
    buildStart() {
      update();
    },
    configureServer(server) {
      server.watcher.add(codeGsPath);
      server.watcher.on('change', (file) => {
        if (file === codeGsPath) {
          update();
          server.hot.send({ type: 'full-reload', path: '/index.html' });
        }
      });
    }
  };
}

// Changes when the assistant's own rules or tools do, not on every update, so it knows to practise again.
const AGENT_FILES = ['agent/rules.js', 'agent/toolset.js', 'agent/entries.js', 'agent/work.js', 'agent/website.js', 'agent/planner.js', 'agent/practice.js', 'agent/practice-steps.js', 'agent/press-rules.js', 'agent/steps/open-call.js', 'agent/steps/readers.js', 'agent/steps/shipping.js', 'agent/steps/money.js', 'agent/steps/fair.js', 'agent/steps/tidy.js', 'agent/steps/app.js', 'agent/practice-result.js', 'lib/vertex-chat.js', 'lib/publisher-intel-tools.js'];
function agentPrint() {
  const hash = createHash('sha256');
  for (const file of AGENT_FILES) hash.update(fs.readFileSync(path.resolve(__dirname, 'src', file)));
  return hash.digest('hex').slice(0, 16);
}

export default defineConfig({
  base: './',
  define: {
    __GIT_COMMIT_DATE__: JSON.stringify(commitDate),
    __AGENT_PRINT__: JSON.stringify(agentPrint()),
  },
  server: {
    proxy: {
      '/api': {
        target: 'http://127.0.0.1:8787',
        changeOrigin: true,
        secure: false,
      }
    }
  },
  test: {
    // There was no test config at all before this, so vitest ran with no DOM.
    // That is the reason so much of the suite asserts on the *text* of
    // src/main.js rather than on behaviour: with no document to render into,
    // grepping the source was the only option, and a test that greps for a
    // function name passes just as happily when that function is broken.
    //
    // jsdom is the default rather than opt-in per file so that writing a real
    // test is the path of least resistance. Node globals stay available, so the
    // existing pure-logic and filesystem tests are unaffected.
    environment: 'jsdom',
    include: ['tests/**/*.test.js'],
    // Nothing here touches the network or a real Firebase project; a test that
    // hangs is a bug in the test, not something to wait 30s for.
    testTimeout: 10000,
    // Default 'threads' pool spins up a fresh jsdom environment per test file
    // (237 times, ~223s of the suite's ~106s wall time in overlapping workers).
    // vmThreads reuses the environment within a worker via a vm context, cutting
    // that overhead while still isolating each file's module registry/globals.
    pool: 'vmThreads',
    // What lets a test import the real src/main.js (see
    // tests/helpers/load-app.js). The Firebase SDK is loaded straight from the
    // gstatic CDN and the PWA hook is a plugin virtual module; under test both
    // resolve to inert local stubs instead. The CDN pattern matches any SDK
    // version so a Firebase upgrade doesn't silently break the harness.
    alias: [
      {
        find: /^https:\/\/www\.gstatic\.com\/firebasejs\/[^/]+\/[\w-]+\.js$/,
        replacement: path.resolve(__dirname, 'tests/helpers/stubs/firebase-sdk.js'),
      },
      {
        find: /^virtual:pwa-register$/,
        replacement: path.resolve(__dirname, 'tests/helpers/stubs/pwa-register.js'),
      },
    ],
  },
  plugins: [
    pagePolicy(),
    syncAppsScriptPlugin(),
    VitePWA({
      registerType: 'prompt',
      // gas-code.txt is lazy-fetched by the "Connect your Google Sheet" tab;
      // precaching it (a background fetch after load, not render-blocking) keeps
      // that tab working offline without bloating the initial HTML parse.
      includeAssets: ['favicon.ico', 'apple-touch-icon-180x180.png', 'maskable-icon-512x512.png', 'gas-code.txt', 'sw-notify.js', 'pwa-192x192.png'],
      workbox: {
        // woff2: the app's own letters (Archivo, DM Mono), so the look holds with no network.
        globPatterns: ['**/*.{js,css,html,woff2}'],
        // What happens when one of the app's phone/desktop notifications is
        // pressed. Android only shows notifications sent by the service worker,
        // so the press is handled there; see public/sw-notify.js.
        importScripts: ['sw-notify.js'],
        // The app is one main script (src/main.js and everything it imports),
        // and it is the one file the app cannot start without. Workbox skips
        // precaching any file over its 2 MiB default — silently, apart from a
        // build error — which would leave the app unable to open offline. The
        // bundle passed 2 MiB with the website link; 3 MiB keeps it precached
        // with room to spare. Splitting the bundle is the longer-term fix: Open
        // Call now loads on demand, and scripts/check-bundle-size.mjs fails CI
        // when any file passes 85% of this limit.
        maximumFileSizeToCacheInBytes: 3 * 1024 * 1024,
        // The Firebase SDK is imported from www.gstatic.com by src/data/firebase/sdk.js,
        // which main.js loads at the start — if those modules can't load, no
        // app code runs and the app opens blank. Precaching them guarantees the
        // app can start with no signal. The list is read from that file
        // so an SDK version bump can't silently fall out of the precache (the
        // helper throws if it finds nothing).
        additionalManifestEntries: firebaseCdnPrecacheEntries(path.resolve(__dirname, 'src/data/firebase/sdk.js')),
        // Cache cross-origin assets at runtime so the app keeps its typography
        // and lazy-loaded libraries (jsPDF/html2canvas, xlsx, qrcode) offline
        // after the first online visit. Without this, an offline invoice PDF
        // dropped to system fonts and "Download PDF" failed with no network.
        runtimeCaching: [
          {
            urlPattern: /^https:\/\/fonts\.googleapis\.com\/.*/i,
            handler: 'StaleWhileRevalidate',
            // Capped like the font files below, so years of font updates
            // can't pile up on the device.
            options: { cacheName: 'google-fonts-stylesheets', expiration: { maxEntries: 10, maxAgeSeconds: 60 * 60 * 24 * 365 } }
          },
          {
            urlPattern: /^https:\/\/fonts\.gstatic\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'google-fonts-webfonts',
              expiration: { maxEntries: 30, maxAgeSeconds: 60 * 60 * 24 * 365 },
              cacheableResponse: { statuses: [0, 200] }
            }
          },
          {
            urlPattern: /^https:\/\/(cdnjs\.cloudflare|cdn\.sheetjs)\.com\/.*/i,
            handler: 'CacheFirst',
            options: {
              // A new name (Dec 2026): copies saved before the scripts carried a
              // fingerprint can't be checked, so the browser would refuse them.
              cacheName: 'cdn-libs-checked',
              expiration: { maxEntries: 20, maxAgeSeconds: 60 * 60 * 24 * 365 },
              cacheableResponse: { statuses: [0, 200] }
            }
          },
          {
            // Fallback for any Firebase SDK module the precache above doesn't
            // list (the URLs are versioned, so a cached copy never goes stale).
            urlPattern: /^https:\/\/www\.gstatic\.com\/firebasejs\//i,
            handler: 'CacheFirst',
            options: {
              cacheName: 'firebase-sdk',
              expiration: { maxEntries: 20, maxAgeSeconds: 60 * 60 * 24 * 365 },
              cacheableResponse: { statuses: [0, 200] }
            }
          }
        ]
      },
      manifest: {
        name: 'Lyricalmyrical Inventory',
        short_name: 'Lyrical-Inv',
        description: 'Inventory management for Lyricalmyrical Books',
        // id and scope pin the app's identity to this folder. The Android app
        // (android/twa-manifest.json) opens this same address, and an installed
        // copy is matched to its web app by id, so neither should change.
        id: './',
        scope: './',
        lang: 'en',
        categories: ['business', 'productivity'],
        theme_color: '#100F0D',
        background_color: '#262624',
        display: 'standalone',
        start_url: './',
        icons: [
          {
            src: 'pwa-64x64.png',
            sizes: '64x64',
            type: 'image/png'
          },
          {
            src: 'pwa-192x192.png',
            sizes: '192x192',
            type: 'image/png'
          },
          {
            src: 'pwa-512x512.png',
            sizes: '512x512',
            type: 'image/png'
          },
          {
            // Opaque, for places that show the icon as a plain square (the
            // Android app's launcher icon on older phones, the Play listing).
            src: 'android-icon-512x512.png',
            sizes: '512x512',
            type: 'image/png'
          },
          {
            // Maskable only: "any maskable" let browsers use this padded
            // version where the full-bleed one belongs. Regenerate both with
            // npm run android:assets.
            src: 'maskable-icon-512x512.png',
            sizes: '512x512',
            type: 'image/png',
            purpose: 'maskable'
          }
        ]
      }
    })
  ]
});
