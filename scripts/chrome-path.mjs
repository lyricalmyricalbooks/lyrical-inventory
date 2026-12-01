// Where the dev scripts (e2e, phone shots, style snapshot, Android assets and
// the run-lyrical-inventory driver) find a Chromium to drive. One list, so a
// change in where a machine keeps its browser is fixed in one place.
//
//   1. CHROME_PATH, when set (cloud containers set it to Google Chrome).
//   2. /opt/pw-browsers/chromium: the symlink the cloud image keeps to its
//      current Playwright Chromium. The versioned folders behind it
//      (chromium-1194, chromium-1243, ...) change with each image, so the
//      folder names are only a fallback for older images.
//   3. Nothing found: undefined, and playwright-core uses its own lookup
//      (PLAYWRIGHT_BROWSERS_PATH, or `npx playwright-core install chromium`).
import fs from 'node:fs';
import path from 'node:path';

const PW = '/opt/pw-browsers';

function versioned() {
  try {
    return fs.readdirSync(PW)
      .filter(d => /^chromium-\d+$/.test(d))
      .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]))
      .flatMap(d => ['chrome-linux64/chrome', 'chrome-linux/chrome'].map(f => path.join(PW, d, f)));
  } catch { return []; }
}

export function findChrome() {
  if (process.env.CHROME_PATH) return process.env.CHROME_PATH;
  return [path.join(PW, 'chromium'), ...versioned()].find(p => {
    try { return fs.statSync(p).isFile(); } catch { return false; }
  });
}

/** Launch options for chromium.launch(): the executable when one was found. */
export function chromeLaunchOptions() {
  const executablePath = findChrome();
  return executablePath ? { executablePath } : {};
}
