/** Downloading every receipt as one ZIP. */
import { closeM, openM } from '../lib/modal.js';
import { toCsv } from '../lib/csv.js';
import { downloadBlob } from '../lib/download.js';
import { createZip, textEntry, uniqueZipPath, zipEntryName } from '../lib/zip.js';
import { isCloudReceipt, isLocalReceipt, isOurCloudReceipt, localRefPath, receiptRefsOf } from '../lib/receipt-storage.js';
import { receiptFileName, receiptFolderPath, vendorFrom } from '../lib/receipt-naming.js';
import { readCachedReceipt } from './book-expenses.js';
import { resolveLocalReceiptFile } from './receipt-files.js';
import { loadReceiptFolderHandle } from './receipt-folder.js';
import { cloudReceiptOwners } from './receipt-reclaim.js';
import { $ } from '../lib/dom.js';
import { showToast } from '../lib/toast.js';

// ── RECEIPT EXPORT
// Handing someone an organized folder of receipts, without depending on the
// File System Access API. A zip download works in every browser including a
// phone, needs no permission, and cannot be broken by moving a folder — which
// is the whole reason the old "keep the folder in sync" model kept failing.

/**
 * Every receipt that should appear in an export, with the expense it belongs to.
 * Optionally narrowed to one tax year.
 */
function receiptsForExport(year = null) {
  const rows = [];
  cloudReceiptOwners().forEach(({ exp, subfolder, scope, bid }) => {
    const refs = receiptRefsOf(exp);
    if (!refs.length) return;
    const expYear = String(exp.date || '').slice(0, 4);
    if (year && expYear !== String(year)) return;

    refs.forEach((ref, index) => {
      rows.push({
        ref,
        index,
        exp,
        bookId: bid || '',
        key: `${scope === 'book' ? 'book' : 'business'}:${bid || ''}:${exp.id}`,
        book: scope === 'book' ? subfolder : '',
        meta: {
          date: exp.date,
          desc: exp.desc,
          cat: exp.cat,
          amount: exp.origAmount ?? exp.amount,
          currency: exp.origCurrency || exp.currency,
          book: scope === 'book' ? subfolder : '',
          index,
        },
      });
    });
  });
  return rows;
}

/** The tax years that actually have receipts, newest first. */
function receiptExportYears() {
  const years = new Set();
  receiptsForExport().forEach(r => {
    const y = String(r.exp.date || '').slice(0, 4);
    if (/^\d{4}$/.test(y)) years.add(y);
  });
  return [...years].sort().reverse();
}

/**
 * Get the bytes for one receipt, wherever they happen to be.
 *
 * Three sources in order of fidelity: the folder (originals), the cloud
 * (originals), then the on-device cache (which may hold a downscaled preview).
 * The cache is last because a preview is a worse artifact for an accountant —
 * but it beats a gap in the export.
 */
async function readReceiptBytes(ref, dirHandle) {
  if (isLocalReceipt(ref)) {
    const path = localRefPath(ref);
    if (dirHandle) {
      try {
        const file = await resolveLocalReceiptFile(dirHandle, path);
        return { blob: file, source: 'folder' };
      } catch (_) { /* fall through to the cache */ }
    }
    const cached = await readCachedReceipt(path);
    if (cached) return { blob: cached.blob, source: cached.kind === 'preview' ? 'preview' : 'device' };
    return null;
  }

  if (isOurCloudReceipt(ref)) {
    try {
      const res = await fetch(ref);
      if (res.ok) return { blob: await res.blob(), source: 'cloud' };
      return { error: `HTTP ${res.status}` };
    } catch (e) {
      return { error: `${e.name || 'Error'}: ${e.message || 'download failed'}` };
    }
  }

  // An external link is somebody else's file. It cannot go in the export, so
  // the manifest records the link instead — which is still what an accountant
  // needs to go and look at it.
  if (isCloudReceipt(ref)) return { error: 'external link — kept in the summary sheet', link: ref };
  return null;
}

/**
 * Fetch the bytes for `rows` (from receiptsForExport), named and sorted into
 * folders under `folder`. `paths` says where each expense's files landed, by
 * row key; one that could not be fetched keeps its web link when it has one.
 */
async function collectReceiptFiles(rows, onProgress = (_n) => {}, folder = '') {
  const dirHandle = await loadReceiptFolderHandle().catch(() => null);
  const files = [];
  const manifest = [['Date', 'Vendor', 'Description', 'Category', 'Book', 'Amount', 'Currency', 'File', 'Source']];
  const paths = new Map();
  let missing = 0;
  const usedZipPaths = new Set(['manifest.csv']);
  const landed = (row, where) => paths.set(row.key, [...(paths.get(row.key) || []), where]);

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    onProgress(i + 1);

    const got = await readReceiptBytes(row.ref, dirHandle);
    const vendor = vendorFrom(row.exp.desc) || '';

    if (!got || !got.blob) {
      missing++;
      landed(row, got && got.link ? got.link : 'Could not be fetched');
      manifest.push([
        row.exp.date || '', vendor, row.exp.desc || '', row.exp.cat || '', row.book,
        String(row.meta.amount ?? ''), row.meta.currency || '',
        // A link is more useful in the sheet than the words "not retrievable".
        got && got.link ? got.link : '(not retrievable)',
        got && got.error ? got.error : 'missing',
      ]);
      continue;
    }

    const name = receiptFileName({ ...row.meta, vendor, originalName: localRefPath(row.ref).split('/').pop(), mimeType: got.blob.type });
    // The same name the zip will give it, so the manifest line points at the
    // right file when two receipts collide (e.g. two identical parking tickets).
    const path = uniqueZipPath(zipEntryName([...(folder ? [folder] : []), ...receiptFolderPath(row.meta), name].join('/')), usedZipPaths);
    files.push({ name: path, data: new Uint8Array(await got.blob.arrayBuffer()), date: new Date(row.exp.date || Date.now()) });
    landed(row, path);
    manifest.push([
      row.exp.date || '', vendor, row.exp.desc || '', row.exp.cat || '', row.book,
      String(row.meta.amount ?? ''), row.meta.currency || '', path, got.source,
    ]);
  }
  return { files, manifest, paths, missing };
}

/**
 * Build and download an organized zip of receipts.
 *
 * The manifest is the part an accountant actually works from — it ties every
 * file back to a ledger line, so the folder is auditable without opening each
 * PDF. Anything that could not be retrieved is listed in the manifest too,
 * rather than quietly missing.
 */
async function exportReceiptsZip(year = null) {
  const rows = receiptsForExport(year);
  if (!rows.length) {
    showToast('⚠ No receipts to export for that year', 'warn');
    return { exported: 0, missing: 0 };
  }

  const btn = $('tc-export-run-btn');
  const oldText = btn ? btn.textContent : '';
  const progress = $('tc-export-progress');
  if (btn) { btn.disabled = true; btn.textContent = 'Preparing…'; }

  const { files, manifest, missing } = await collectReceiptFiles(rows, (n) => {
    if (progress) progress.textContent = `Collecting ${n} of ${rows.length}…`;
  });

  if (progress) progress.textContent = 'Building the zip…';
  files.push(textEntry('manifest.csv', toCsv(manifest)));

  const label = year ? `-${year}` : '';
  downloadBlob(createZip(files), `Lyricalmyrical-Receipts${label}.zip`);

  if (btn) { btn.disabled = false; btn.textContent = oldText; }
  if (progress) progress.textContent = '';
  closeM('export-receipts');

  showToast(
    missing
      ? `✓ Exported ${files.length - 1} receipt${files.length - 1 === 1 ? '' : 's'} · ${missing} could not be retrieved (listed in the summary sheet)`
      : `✓ Exported ${files.length - 1} receipt${files.length - 1 === 1 ? '' : 's'} with a summary sheet`,
    missing ? 'warn' : 'ok',
    6000
  );
  return { exported: files.length - 1, missing };
}

function openExportReceiptsModal() {
  const sel = $('tc-export-year');
  if (sel) {
    const years = receiptExportYears();
    sel.innerHTML = `<option value="">All years</option>`
      + years.map(y => `<option value="${y}">${y}</option>`).join('');
    // Default to the most recent year with receipts — the usual reason to
    // export is the tax year just finished.
    if (years.length) sel.value = years[0];
  }
  const progress = $('tc-export-progress');
  if (progress) progress.textContent = '';
  openM('export-receipts');
}

function closeExportReceiptsModal() { closeM('export-receipts'); }

async function runReceiptExport() {
  const year = ($('tc-export-year')?.value || '').trim();
  return exportReceiptsZip(year || null);
}

export {
  closeExportReceiptsModal, collectReceiptFiles, exportReceiptsZip, openExportReceiptsModal, readReceiptBytes,
  receiptExportYears, receiptsForExport, runReceiptExport,
};
