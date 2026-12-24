// Copies pure shared JS modules from src/lib/ into functions/src/shared/
// so Cloud Functions imports the exact same receipt queries, signal parsers,
// and Canada Post endpoint constants as the frontend — zero duplicated drift.
// Firebase CLI only uploads functions/, so this runs in predeploy and CI.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '..');
const outDir = path.join(root, 'functions', 'src', 'shared');

const SHARED_FILES = [
  ['src/lib/receipt-finder.js', 'receipt-finder.js'],
  ['src/lib/receipt-signals.js', 'receipt-signals.js'],
  ['src/lib/receipt-gst.js', 'receipt-gst.js'],
  ['src/lib/receipt-scan-checks.js', 'receipt-scan-checks.js'],
  ['src/lib/memo-text.js', 'memo-text.js'],
  ['src/lib/calendar-day.js', 'calendar-day.js'],
  ['src/lib/money.js', 'money.js'],
  ['src/lib/cents.js', 'cents.js'],
  ['src/lib/dates.js', 'dates.js'],
  ['src/lib/carriers/canadapost-endpoints.js', 'canadapost-endpoints.js'],
];

const checkOnly = process.argv.includes('--check');

function ensureSync() {
  if (!checkOnly) fs.mkdirSync(outDir, { recursive: true });
  const drifted = [];
  for (const [srcRel, destName] of SHARED_FILES) {
    const srcPath = path.join(root, srcRel);
    const destPath = path.join(outDir, destName);
    const srcContent = fs.readFileSync(srcPath, 'utf8');
    let destContent = null;
    try { destContent = fs.readFileSync(destPath, 'utf8'); } catch { /* missing */ }
    if (destContent !== srcContent) {
      if (checkOnly) {
        drifted.push(`${srcRel} -> functions/src/shared/${destName}`);
      } else {
        fs.writeFileSync(destPath, srcContent, 'utf8');
      }
    }
  }
  if (checkOnly && drifted.length) {
    console.error('[sync-functions-shared] Out of sync:\n' + drifted.map(d => '  - ' + d).join('\n'));
    process.exit(1);
  }
  if (!checkOnly) {
    console.log(`[sync-functions-shared] Synced ${SHARED_FILES.length} shared modules to functions/src/shared/`);
  }
}

ensureSync();
