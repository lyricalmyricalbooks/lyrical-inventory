// Converts inline PDF receipt parts into extracted text + JPEG page images
// for non-Gemini Vertex Model Garden models (e.g. DeepSeek V4.1 Flash) that
// accept text and image_url parts but reject raw application/pdf file parts.
import { ensurePdfJs, pdfSource } from './external-scripts.js';

export function isGoogleGeminiVertexModel(model) {
  const id = String(model || '').trim().toLowerCase();
  if (id.startsWith('google/')) return true;
  return !id.includes('/') && id.startsWith('gemini-');
}

function getInlinePdf(part) {
  const file = part?.inlineData || part?.inline_data;
  if (!file) return null;
  const mime = String(file.mimeType || file.mime_type || '').split(';')[0].trim().toLowerCase();
  if (mime !== 'application/pdf') return null;
  const data = String(file.data || '');
  if (!data) return null;
  return { mime, data };
}

function decodeBase64ToBytes(base64) {
  const clean = String(base64 || '').replace(/\s+/g, '');
  const binary = atob(clean);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return bytes;
}

function joinTextItems(items) {
  if (!Array.isArray(items) || !items.length) return '';
  let out = '';
  for (const item of items) {
    const str = typeof item?.str === 'string' ? item.str : '';
    if (str) {
      if (out && !out.endsWith('\n') && !out.endsWith(' ')) out += ' ';
      out += str;
    }
    if (item?.hasEOL && out && !out.endsWith('\n')) {
      out += '\n';
    }
  }
  return out.trim();
}

async function renderPageToJpegBase64(page, { scale, maxDimension, jpegQuality }) {
  const baseViewport = page.getViewport({ scale });
  const longest = Math.max(baseViewport.width, baseViewport.height);
  const adjustedScale = longest > maxDimension && longest > 0
    ? scale * (maxDimension / longest)
    : scale;
  const viewport = adjustedScale === scale
    ? baseViewport
    : page.getViewport({ scale: adjustedScale });

  const canvas = document.createElement('canvas');
  canvas.width = Math.max(1, Math.ceil(viewport.width));
  canvas.height = Math.max(1, Math.ceil(viewport.height));
  try {
    const ctx = canvas.getContext('2d');
    if (!ctx) return '';
    // Paint white before rendering so transparent PDF backgrounds don't turn black in JPEG.
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await page.render({ canvasContext: ctx, viewport }).promise;
    const dataUrl = canvas.toDataURL('image/jpeg', jpegQuality);
    return String(dataUrl || '').replace(/^data:image\/jpeg;base64,/i, '');
  } finally {
    canvas.width = 0;
    canvas.height = 0;
  }
}

export async function expandPdfPartsForModel(parts, opts = {}) {
  const {
    model,
    signal,
    loadPdfJs = ensurePdfJs,
    renderPage = renderPageToJpegBase64,
    maxPages = 5,
    scale = 1.6,
    maxDimension = 1600,
    jpegQuality = 0.85,
    maxImageChars = 4_500_000,
    maxTextChars = 16_000,
  } = opts;

  if (!Array.isArray(parts) || !parts.length) return parts;
  if (isGoogleGeminiVertexModel(model)) return parts;
  if (!parts.some((p) => getInlinePdf(p))) return parts;

  let pdfjsLib;
  try {
    pdfjsLib = await loadPdfJs();
  } catch {
    return parts;
  }
  if (!pdfjsLib || typeof pdfjsLib.getDocument !== 'function') return parts;

  const out = [];
  let totalImageChars = 0;

  for (const part of parts) {
    const pdf = getInlinePdf(part);
    if (!pdf) {
      out.push(part);
      continue;
    }

    let doc = null;
    try {
      const bytes = decodeBase64ToBytes(pdf.data);
      doc = await pdfjsLib.getDocument(pdfSource(bytes)).promise;
      const totalPages = Math.max(0, Number(doc?.numPages) || 0);
      const pageCount = Math.min(totalPages, maxPages);

      const textPages = [];
      const pageImages = [];
      let pagesRead = 0;

      for (let pageNum = 1; pageNum <= pageCount; pageNum++) {
        if (signal?.aborted) throw new DOMException('Aborted', 'AbortError');
        const page = await doc.getPage(pageNum);
        pagesRead += 1;
        try {
          try {
            const textContent = await page.getTextContent();
            const pageText = joinTextItems(textContent?.items);
            if (pageText) textPages.push(pageText);
          } catch {
            // Text extraction is best-effort; image rendering may still succeed.
          }

          try {
            const jpegBase64 = await renderPage(page, { scale, maxDimension, jpegQuality });
            if (jpegBase64 && totalImageChars + jpegBase64.length <= maxImageChars) {
              pageImages.push(jpegBase64);
              totalImageChars += jpegBase64.length;
            }
          } catch {
            // Page rendering is best-effort; extracted text may still succeed.
          }
        } finally {
          page?.cleanup?.();
        }
      }

      const combinedText = textPages.join('\n\n').trim().slice(0, maxTextChars);
      if (combinedText || pageImages.length) {
        if (combinedText) {
          out.push({
            text: `[PDF attachment text — ${pagesRead} of ${totalPages} page(s)]\n${combinedText}`,
          });
        }
        for (const data of pageImages) {
          out.push({ inlineData: { mimeType: 'image/jpeg', data } });
        }
      } else {
        out.push(part);
      }
    } catch (err) {
      if (err?.name === 'AbortError') throw err;
      out.push(part);
    } finally {
      await doc?.destroy?.();
    }
  }

  return out;
}
