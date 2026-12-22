const pendingScripts = new Map();
const loadedScripts = new Set();

/**
 * Loads a classic browser script once, even when several features request it
 * at the same time. A failed request is removed so a later user action can
 * retry after the connection recovers.
 */
export function loadExternalScript(src) {
  if (loadedScripts.has(src)) return Promise.resolve();
  if (pendingScripts.has(src)) return pendingScripts.get(src);

  const existing = document.querySelector(`script[src="${src}"]`);
  if (existing && existing.dataset.loaded === 'true') {
    loadedScripts.add(src);
    return Promise.resolve();
  }

  const pending = new Promise((resolve, reject) => {
    const script = existing || document.createElement('script');

    const loaded = () => {
      script.dataset.loaded = 'true';
      loadedScripts.add(src);
      resolve();
    };
    const failed = () => {
      pendingScripts.delete(src);
      loadedScripts.delete(src);
      script.remove();
      reject(new Error(`Failed to load ${src}`));
    };

    script.addEventListener('load', loaded, { once: true });
    script.addEventListener('error', failed, { once: true });

    if (!existing) {
      script.src = src;
      script.async = true;
      document.head.appendChild(script);
    }
  });

  pendingScripts.set(src, pending);
  return pending;
}

function forgetExternalScript(src) {
  pendingScripts.delete(src);
  loadedScripts.delete(src);
  document.querySelector(`script[src="${src}"]`)?.remove();
}

export const XLSX_SCRIPT_URL = 'https://cdnjs.cloudflare.com/ajax/libs/xlsx/0.18.5/xlsx.full.min.js';
export const PDFJS_VERSION = '3.11.174';
export const PDFJS_SCRIPT_URL = `https://cdnjs.cloudflare.com/ajax/libs/pdf.js/${PDFJS_VERSION}/pdf.min.js`;
export const PDFJS_WORKER_URL = `https://cdnjs.cloudflare.com/ajax/libs/pdf.js/${PDFJS_VERSION}/pdf.worker.min.js`;

export async function ensureXlsx() {
  if (!window.XLSX) await loadExternalScript(XLSX_SCRIPT_URL);
  if (!window.XLSX) {
    // The file arrived but never installed its global (truncated download,
    // evaluation error). Forget it so the next import fetches it afresh
    // instead of re-awaiting the same resolved promise forever.
    forgetExternalScript(XLSX_SCRIPT_URL);
    throw new Error('Excel support did not finish loading');
  }
  return window.XLSX;
}

// pdf.js, lazily, for rasterising PDFs in the browser (printable reports,
// receipt previews, and sending PDF receipts as images + text to models like
// DeepSeek that reject raw application/pdf file parts). Never fetched on load;
// offline it rejects so callers can fall back cleanly.
export async function ensurePdfJs() {
  if (!window.pdfjsLib) await loadExternalScript(PDFJS_SCRIPT_URL);
  if (!window.pdfjsLib) {
    forgetExternalScript(PDFJS_SCRIPT_URL);
    throw new Error('pdf.js unavailable');
  }
  try {
    window.pdfjsLib.GlobalWorkerOptions.workerSrc = PDFJS_WORKER_URL;
  } catch { /* worker src is best-effort; pdf.js falls back to the main thread */ }
  return window.pdfjsLib;
}
