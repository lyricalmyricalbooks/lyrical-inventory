// The window a label opens in: seeing it, printing it, saving it, and the labels bought before.
import { TAX_CENTER } from '../core/tax-book.js';
import { on } from '../lib/actions.js';
import {
  fetchCanadaPostLabelArtifact, generateCanadaPostLabelSvg, getArchivedShipmentContext, getLastPurchasedShipmentContext,
  listArchivedShipments, resolveCanadaPostCredentials,
} from '../lib/carriers/canadapost.js';
import { $ } from '../lib/dom.js';
import { downloadBlob } from '../lib/download.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import { showToast } from '../lib/toast.js';

/**
 * Open or print Canada Post purchased shipping label PDF / Vector In-App Modal
 */
export async function openCanadaPostPurchasedLabel(labelUrl) {
  const context = getLastPurchasedShipmentContext();
  // Prefer the stored shipment, but keep an explicitly-passed artifact address:
  // it is what the official PDF is fetched from.
  return showCanadaPostLabelModal(
    context ? { ...context, labelUrl: labelUrl || context.labelUrl || '' } : null
  );
}

/**
 * Reopen a label bought earlier, redrawn from the stored shipment details.
 * Needs no network and no Canada Post credentials — the postage is already paid.
 */
export function reprintArchivedCanadaPostLabel(pin) {
  const context = getArchivedShipmentContext(pin);
  if (!context) {
    showToast('⚠ That label is no longer stored on this device', 'warn');
    return;
  }
  showCanadaPostLabelModal(context);
}

/**
 * List the labels still held on this device so any of them can be reprinted.
 */
export function showArchivedCanadaPostLabels() {
  const out = $('cp-account-check-result');
  if (!out) return;

  const labels = listArchivedShipments();
  out.style.display = 'block';

  if (!labels.length) {
    draw(out, `
      <div style="font-size:12.5px;color:var(--os-muted);line-height:1.5;">
        No labels stored on this device yet. Every label you buy from here is kept automatically,
        so you can reprint it later even with no internet.
      </div>`);
    return;
  }

  const rows = labels.map(l => `
    <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;padding:6px 0;border-top:1px solid var(--os-hair);">
      <span class="tnum" style="font-family:var(--os-font);font-size:12.5px;">${escapeHtml(l.trackingPin || l.pin)}</span>
      ${l.orderNum ? `<span style="font-size:12.5px;color:var(--os-muted);">${escapeHtml(l.orderNum)}</span>` : ''}
      ${l.destinationName ? `<span style="font-size:12.5px;color:var(--os-muted);">→ ${escapeHtml(l.destinationName)}${l.destinationCountry ? ` (${escapeHtml(l.destinationCountry)})` : ''}</span>` : ''}
      <button class="btn sm tag cp-label-action-btn" type="button" style="margin-left:auto;min-height:36px;padding:6px 12px;" ${on.click('reprintArchivedCanadaPostLabel', String(l.pin))} title="Reopen and reprint this label">
        🖨️ Reprint
      </button>
      <button class="btn sm tag cp-label-action-btn" type="button" style="min-height:36px;padding:6px 12px;color:var(--os-text-bad);" ${on.click('voidCanadaPostLabelAction', String(l.pin))} title="Void and refund label">
        ↩️ Void
      </button>
    </div>
  `).join('');

  const unmanifestedCount = labels.filter(l => !l.isSimulated && l.manifestRequired && l.shipmentStatus !== 'transmitted').length;
  const manifestBanner = unmanifestedCount > 0 ? `
    <div style="display:flex;align-items:center;justify-content:space-between;gap:8px;flex-wrap:wrap;margin:6px 0 8px;padding:8px 10px;border-radius:var(--os-r-field);border:1px solid var(--os-text-warn);background:rgba(217,119,6,0.08);">
      <span style="font-size:12.5px;color:var(--os-ink);"><strong>${unmanifestedCount}</strong> label${unmanifestedCount === 1 ? '' : 's'} waiting for manifest transmission</span>
      <button class="btn sm gold cp-label-action-btn" type="button" data-action="ship.transmitManifest" title="Transmit pending shipments to Canada Post and print the manifest">
        📑 Transmit Manifest
      </button>
    </div>` : '';

  draw(out, `
    <div style="font-size:12.5px;font-weight:700;color:var(--os-ink);margin-bottom:4px;">
      ${labels.length} label${labels.length === 1 ? '' : 's'} stored on this device
    </div>
    <div style="font-size:12.5px;color:var(--os-muted);margin-bottom:4px;">These reprint without internet — the postage is already paid.</div>
    ${manifestBanner}
    ${rows}
  `);
}

/**
 * In-app Canada Post label inspector.
 *
 * Shows the OFFICIAL label — the PDF artifact Canada Post returns — whenever it
 * can be fetched, because that is the only thing a post office accepts. The
 * app's own drawn sheet is the fallback, and it is labelled as a reference copy
 * so it cannot be printed and taken to the counter by mistake. The two used to
 * be indistinguishable here: the drawn sheet was all this modal ever showed,
 * for real purchases included.
 */
let _cpLabelObjectUrl = '';
let _cpLabelArtifact = null;
export let _cpLabelContext = null;

export async function showCanadaPostLabelModal(shipmentContext) {
  const context = shipmentContext || getLastPurchasedShipmentContext();

  closeCanadaPostLabelModal();
  // Held for the footer buttons: reprinting an archived label must download
  // THAT label, not whichever one happens to be the most recent purchase.
  _cpLabelContext = context;

  // No shipment to show. This used to fall back to a worked example with an
  // invented tracking number, which reads exactly like a real purchased label.
  if (!context) {
    showToast('No label to show yet — buy one, or reopen a stored label from “Reprint a Past Label”', 'warn');
    return;
  }

  const cleanPin = String(context.trackingPin || '').replace(/[^0-9A-Z]/gi, '');
  const trackingUrl = `https://www.canadapost-postescanada.ca/track-reperage/en#/resultList?searchFor=${encodeURIComponent(cleanPin)}`;

  document.body.insertAdjacentHTML('beforeend', `
    <div id="cp-label-modal-overlay" class="cp-label-modal-overlay" ${on.click(['$self'], ['closeCanadaPostLabelModal'])}>
      <div class="cp-label-modal-content" role="dialog" aria-modal="true" aria-labelledby="cp-label-modal-title">
        <div class="cp-label-modal-header">
          <div style="display:flex;align-items:center;gap:10px;min-width:0;">
            <span style="font-size:20px;" aria-hidden="true">🇨🇦</span>
            <div style="min-width:0;">
              <strong id="cp-label-modal-title" style="font-size:14px;color:var(--os-ink);">Canada Post Shipping Label</strong>
              <div style="font-size:12.5px;color:var(--os-muted);margin-top:2px;">
                ${cleanPin
                  ? `Tracking PIN: <strong class="tnum" style="color:var(--os-ink);letter-spacing:0.5px;">${escapeHtml(cleanPin)}</strong>`
                  : 'No tracking number on this shipment'}
              </div>
            </div>
          </div>
          <button class="btn sm tag cp-label-action-btn" type="button" ${on.click('closeCanadaPostLabelModal')} style="min-width:44px;min-height:44px;padding:6px 10px;" aria-label="Close label inspector">✕</button>
        </div>
        <div id="cp-label-status" class="cp-label-status" role="status" aria-live="polite">
          <span class="cp-label-status-spinner" aria-hidden="true"></span>
          <span>Fetching your official label from Canada Post…</span>
        </div>
        <div class="cp-label-modal-body">
          <div id="cp-label-preview-container" class="cp-label-preview-container">
            <div class="skeleton-line" style="height:420px;border-radius:var(--os-r-field);"></div>
          </div>
        </div>
        <div class="cp-label-modal-footer">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <button class="btn gold cp-label-action-btn" id="cp-label-print-btn" type="button" ${on.click('printCanadaPostLabelModal')} disabled>
              <span aria-hidden="true">🖨️</span>
              <span>Print Label (4" × 6")</span>
            </button>
            <button class="btn outline cp-label-action-btn" id="cp-label-download-btn" type="button" ${on.click('downloadCanadaPostLabelModal')} disabled>
              <span aria-hidden="true">📥</span>
              <span>Download</span>
            </button>
          </div>
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            ${cleanPin ? `
              <button class="btn sm tag cp-label-action-btn" type="button" ${on.click('copyCanadaPostPin', String(cleanPin))}>
                <span aria-hidden="true">📋</span>
                <span>Copy PIN</span>
              </button>
              <a href="${escapeHtml(trackingUrl)}" target="_blank" rel="noopener noreferrer" class="btn sm tag cp-label-action-btn" style="text-decoration:none;color:var(--os-ink);">
                <span aria-hidden="true">🔍</span>
                <span>Track Parcel</span>
              </a>
              <button class="btn sm tag cp-label-action-btn" type="button" style="color:var(--os-text-bad);" ${on.click('voidCanadaPostLabelAction', String(cleanPin))} title="Cancel and request postage refund">
                <span aria-hidden="true">↩️</span>
                <span>Void & Refund</span>
              </button>
            ` : ''}
          </div>
        </div>
      </div>
    </div>
  `);

  const { apiKey, apiSecret } = resolveCanadaPostCredentials(TAX_CENTER.settings || {});
  _cpLabelEscHandler = (e) => {
    if (e.key === 'Escape') closeCanadaPostLabelModal();
  };
  document.addEventListener('keydown', _cpLabelEscHandler);

  let artifact = null;
  try {
    artifact = await fetchCanadaPostLabelArtifact({
      labelUrl: context.labelUrl || '',
      apiKey,
      apiSecret,
      shipmentContext: context
    });
  } catch (err) {
    console.warn('Canada Post label fetch failed:', err);
  }

  // The dialog may have been closed while the download was in flight.
  if (!document.getElementById('cp-label-modal-overlay')) return;

  renderCanadaPostLabelArtifact(artifact, context);
}

/** Paint whichever label came back, and say plainly which one it is. */
function renderCanadaPostLabelArtifact(artifact, context) {
  const container = $('cp-label-preview-container');
  const status = $('cp-label-status');
  const printBtn = $('cp-label-print-btn');
  const downloadBtn = $('cp-label-download-btn');
  if (!container || !status) return;

  _cpLabelArtifact = artifact;
  if (_cpLabelObjectUrl) { URL.revokeObjectURL(_cpLabelObjectUrl); _cpLabelObjectUrl = ''; }

  if (artifact && artifact.kind === 'pdf') {
    _cpLabelObjectUrl = URL.createObjectURL(artifact.blob);
    container.classList.add('is-pdf');
    draw(container, `<iframe id="cp-label-frame" class="cp-label-frame" src="${_cpLabelObjectUrl}" title="Official Canada Post shipping label"></iframe>`);
    status.className = 'cp-label-status is-official';
    draw(status, `<span aria-hidden="true">✓</span><span><strong>Official Canada Post label.</strong> Print at 100% scale on 4&quot; × 6&quot; stock or plain paper, and tape it flat over the whole parcel face.</span>`);
    if (printBtn) printBtn.disabled = false;
    if (downloadBtn) downloadBtn.disabled = false;
    return;
  }

  container.classList.remove('is-pdf');

  if (!artifact) {
    status.className = 'cp-label-status is-warn';
    draw(status, `<span aria-hidden="true">⚠</span><span>There is nothing stored for this shipment to show.</span>`);
    draw(container, `
      <div class="cp-label-empty">
        <div class="cp-label-empty-icon" aria-hidden="true">🏷️</div>
        <strong>No label to display</strong>
        <p>This shipment has no stored label details. If you bought it on another device, download it from your Canada Post account.</p>
      </div>`);
    if (printBtn) printBtn.disabled = true;
    if (downloadBtn) downloadBtn.disabled = true;
    return;
  }

  // The drawn copy. Say so before anyone reaches for the printer.
  draw(container, generateCanadaPostLabelSvg(context));
  status.className = 'cp-label-status is-warn';
  draw(status, `
    <span aria-hidden="true">⚠</span>
    <span style="flex:1;">
      <strong>This is a reference copy — Canada Post will not accept it at the counter.</strong>
      The official label could not be downloaded${artifact.reason ? ` (${escapeHtml(artifact.reason)})` : ''}.
      The postage is still paid: sign in to your Canada Post account to print the real label, or retry downloading below.
    </span>
    ${context.labelUrl ? `
      <button class="btn sm gold cp-label-action-btn" type="button" ${on.click('retryFetchCanadaPostLabelArtifact')} style="margin-left:auto;white-space:nowrap;display:inline-flex;align-items:center;gap:6px;">
        <span aria-hidden="true">🔄</span>
        <span>Retry PDF Download</span>
      </button>
    ` : ''}`);
  if (printBtn) {
    printBtn.disabled = true;
    printBtn.textContent = 'Preview only (not mailable)';
  }
  if (downloadBtn) downloadBtn.disabled = false;
}

export async function retryFetchCanadaPostLabelArtifact() {
  const context = _cpLabelContext || getLastPurchasedShipmentContext();
  if (!context || !context.labelUrl) {
    showToast('No label URL stored to retry download', 'warn');
    return;
  }
  const status = $('cp-label-status');
  if (status) {
    status.className = 'cp-label-status';
    status.innerHTML = `<span class="cp-label-status-spinner" aria-hidden="true"></span><span>Re-fetching official PDF label from Canada Post…</span>`;
  }
  const { apiKey, apiSecret } = resolveCanadaPostCredentials(TAX_CENTER.settings || {});
  _cpLabelEscHandler = (e) => {
    if (e.key === 'Escape') closeCanadaPostLabelModal();
  };
  document.addEventListener('keydown', _cpLabelEscHandler);
  let artifact = null;
  try {
    artifact = await fetchCanadaPostLabelArtifact({
      labelUrl: context.labelUrl,
      apiKey,
      apiSecret,
      shipmentContext: context,
      forceRefresh: true
    });
  } catch (e) {
    console.warn('Retry fetch artifact failed:', e);
  }
  if (!document.getElementById('cp-label-modal-overlay')) return;
  renderCanadaPostLabelArtifact(artifact, context);
}

let _cpLabelEscHandler = null;

export function closeCanadaPostLabelModal() {
  if (_cpLabelEscHandler) {
    document.removeEventListener('keydown', _cpLabelEscHandler);
    _cpLabelEscHandler = null;
  }
  const modal = document.getElementById('cp-label-modal-overlay');
  if (modal) modal.remove();
  if (_cpLabelObjectUrl) { URL.revokeObjectURL(_cpLabelObjectUrl); _cpLabelObjectUrl = ''; }
  _cpLabelArtifact = null;
  _cpLabelContext = null;
}

export function copyCanadaPostPin(pin) {
  try {
    navigator.clipboard?.writeText(String(pin || ''));
    showToast('✓ Tracking PIN copied to clipboard');
  } catch (_) {
    showToast('⚠ Could not copy — select the number and copy it by hand', 'warn');
  }
}

/**
 * Print what is on screen. A PDF prints from its own frame so Canada Post's
 * exact page geometry is preserved; the drawn copy prints through the page's
 * print stylesheet, which crops it to 4x6.
 */
export function printCanadaPostLabelModal() {
  const frame = document.getElementById('cp-label-frame');
  if (frame && _cpLabelArtifact?.kind === 'pdf') {
    try {
      frame.contentWindow.focus();
      frame.contentWindow.print();
      return;
    } catch (err) {
      // Cross-origin-ish blob quirks in some browsers: fall back to opening the
      // PDF in a tab rather than silently printing the wrong thing.
      console.warn('Frame print unavailable, opening label in a new tab:', err);
      if (_cpLabelObjectUrl) {
        window.open(_cpLabelObjectUrl, '_blank', 'noopener');
        showToast('Opened the label in a new tab — print it from there', 'ok');
        return;
      }
    }
  }
  window.print();
}

/**
 * Save the label. A real PDF is saved as a PDF; the drawn copy is saved as an
 * SVG named so the difference survives the download folder.
 */
export function downloadCanadaPostLabelModal() {
  const artifact = _cpLabelArtifact;
  if (!artifact) {
    showToast('⚠ Nothing to download for this shipment', 'warn');
    return;
  }

  const pin = String(_cpLabelContext?.trackingPin || '').replace(/[^0-9A-Z]/gi, '') || 'package';
  const isPdf = artifact.kind === 'pdf';
  const filename = isPdf
    ? `canadapost-label-${pin}.pdf`
    : `canadapost-REFERENCE-COPY-${pin}.svg`;

  downloadBlob(artifact.blob, filename);
  showToast(isPdf ? '✓ Official label downloaded' : '✓ Reference copy downloaded — not valid for mailing', isPdf ? 'ok' : 'warn');
}
