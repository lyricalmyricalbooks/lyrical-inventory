// The exact file each address must hold (Subresource Integrity). The browser
// refuses to run a copy that differs by one byte, so a break-in at the company
// hosting these files can't put its own code into the app. Changing a version
// means changing its fingerprint here:
//   curl -s <url> | openssl dgst -sha384 -binary | base64
const CDN = 'https://cdnjs.cloudflare.com/ajax/libs';
export const PDFJS_VERSION = '3.11.174';
export const XLSX_SCRIPT_URL = 'https://cdn.sheetjs.com/xlsx-0.20.3/package/dist/xlsx.full.min.js';
export const PDFJS_SCRIPT_URL = `${CDN}/pdf.js/${PDFJS_VERSION}/pdf.min.js`;
export const PDFJS_WORKER_URL = `${CDN}/pdf.js/${PDFJS_VERSION}/pdf.worker.min.js`;
export const JSPDF_SCRIPT_URL = `${CDN}/jspdf/2.5.1/jspdf.umd.min.js`;
export const HTML2CANVAS_SCRIPT_URL = `${CDN}/html2canvas/1.4.1/html2canvas.min.js`;
export const SCRIPT_INTEGRITY = {
  [XLSX_SCRIPT_URL]: 'sha384-EnyY0/GSHQGSxSgMwaIPzSESbqoOLSexfnSMN2AP+39Ckmn92stwABZynq1JyzdT',
  [PDFJS_SCRIPT_URL]: 'sha384-/1qUCSGwTur9vjf/z9lmu/eCUYbpOTgSjmpbMQZ1/CtX2v/WcAIKqRv+U1DUCG6e',
  [JSPDF_SCRIPT_URL]: 'sha384-JcnsjUPPylna1s1fvi1u12X5qjY5OL56iySh75FdtrwhO/SWXgMjoVqcKyIIWOLk',
  [HTML2CANVAS_SCRIPT_URL]: 'sha384-ZZ1pncU3bQe8y31yfZdMFdSpttDoPmOZg2wguVK9almUodir1PghgT0eY7Mrty8H',
};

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

  /** @type {Promise<void>} */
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
      if (SCRIPT_INTEGRITY[src]) {
        script.integrity = SCRIPT_INTEGRITY[src];
        script.crossOrigin = 'anonymous';
      }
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

/**
 * What to hand pdf.js for a PDF. Receipts arrive from strangers by email, and
 * this version of pdf.js can be made to run code hidden in a PDF's fonts
 * (CVE-2024-4367) unless it is told not to build code from the file. Every
 * getDocument call goes through here; tests/hostile-files.test.js checks.
 */
export const pdfSource = (data) => ({ data, isEvalSupported: false });
