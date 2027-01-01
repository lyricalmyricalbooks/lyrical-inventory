// Checking tracking numbers that are already on orders, and the Canada Post
// account they were bought on.
import { getShippingReconciliationOrders } from './shipping-orders.js';
import {
  getLastPurchasedShipmentContext, resolveCanadaPostCredentials, validateCanadaPostAccount,
  verifyCanadaPostTrackingPin,
} from '../lib/carriers/canadapost.js';
import { draw } from '../lib/draw.js';
import { escapeHtml } from '../lib/html.js';
import {
  classifyTrackingResult, collectVerifiableShipments, describeTrackingAudit, summarizeTrackingAudit,
} from '../lib/tracking-audit.js';
import { TAX_CENTER } from '../core/tax-book.js';
import { $ } from '../lib/dom.js';
import { showToast } from '../lib/toast.js';

/**
 * Verify the Canada Post account configuration and, when a PIN is supplied,
 * confirm the shipment actually exists on Canada Post's tracking system.
 */
/**
 * Check every shipped order's Canada Post tracking number against Canada Post.
 *
 * Orders shipped before the app stopped inventing tracking numbers may still be
 * carrying one, and it is indistinguishable from a real PIN by eye. This asks
 * Canada Post about each one and lists the parcels it has never heard of.
 */
async function verifyShippedTrackingPinsHandler() {
  const btn = $('cp-verify-shipped-btn');
  const out = $('cp-account-check-result');
  const oldText = btn ? btn.innerHTML : '';

  const { apiKey, apiSecret } = resolveCanadaPostCredentials(TAX_CENTER.settings || {});
  const isTest = !!TAX_CENTER.settings?.cpTestMode;

  if (!apiKey || !apiSecret) {
    showToast('⚠ Add your Canada Post API key and secret in Settings › Shipping first', 'warn');
    return;
  }

  const shipments = collectVerifiableShipments(getShippingReconciliationOrders());
  if (!shipments.length) {
    if (out) {
      out.style.display = 'block';
      draw(out, '<div style="font-size:12.5px;color:var(--os-muted);">No shipped orders with a Canada Post tracking number to check yet.</div>');
    }
    showToast('Nothing to check — no shipped orders carry a Canada Post tracking number', 'ok');
    return;
  }

  if (btn) btn.disabled = true;

  const verdicts = [];
  let outcome = null;
  try {
    for (let i = 0; i < shipments.length; i++) {
      const shipment = shipments[i];
      if (btn) btn.innerHTML = `<span>⏳</span><span>Checking ${i + 1} of ${shipments.length}…</span>`;
      if (out) {
        out.style.display = 'block';
        draw(out, `<div style="font-size:12.5px;color:var(--os-muted);">Asking Canada Post about parcel ${i + 1} of ${shipments.length}…</div>`);
      }

      let verdict;
      try {
        const result = await verifyCanadaPostTrackingPin({ pin: shipment.pin, apiKey, apiSecret, isTest });
        verdict = classifyTrackingResult({ result });
      } catch (err) {
        verdict = classifyTrackingResult({ error: err });
      }
      verdicts.push({ ...shipment, ...verdict });
    }

    const summary = summarizeTrackingAudit(verdicts);
    renderTrackingAuditResult(out, verdicts, summary);
    outcome = { ...summary, missingOrders: verdicts.filter(v => v.status === 'missing').map(v => v.orderNum || v.pin) };

    if (summary.missing) {
      showToast(`⚠ ${summary.missing} tracking number${summary.missing === 1 ? '' : 's'} Canada Post has no record of`, 'warn');
    } else if (summary.unchecked === summary.total) {
      showToast('⚠ Could not reach Canada Post to check any parcels', 'warn');
    } else {
      showToast(`✓ ${summary.verified} tracking number${summary.verified === 1 ? '' : 's'} confirmed with Canada Post`, 'ok');
    }
  } catch (err) {
    console.warn('Tracking sweep failed:', err);
    showToast(`⚠ Tracking check failed: ${err?.message || 'unknown error'}`, 'warn');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = oldText;
    }
  }
  return outcome;
}

/** Render the sweep's findings, problems first. */
function renderTrackingAuditResult(out, verdicts, summary) {
  if (!out) return;

  const order = { missing: 0, unchecked: 1, verified: 2 };
  const sorted = [...verdicts].sort((a, b) => (order[a.status] ?? 3) - (order[b.status] ?? 3));

  const rowFor = v => {
    const tone = v.status === 'missing'
      ? 'color:var(--os-text-bad);'
      : v.status === 'verified'
        ? 'color:var(--os-text-good);'
        : 'color:var(--os-muted);';
    const mark = v.status === 'missing' ? '✕' : v.status === 'verified' ? '✓' : '—';
    return `
      <div style="display:flex;align-items:baseline;gap:8px;flex-wrap:wrap;padding:5px 0;border-top:1px solid var(--os-hair);">
        <span style="${tone}font-weight:700;">${mark}</span>
        <span class="tnum" style="font-family:var(--os-font);font-size:12.5px;">${escapeHtml(v.pin)}</span>
        ${v.orderNum ? `<span style="font-size:12.5px;color:var(--os-muted);">${escapeHtml(v.orderNum)}</span>` : ''}
        <span style="font-size:12.5px;${tone}flex:1;min-width:140px;">${escapeHtml(v.detail || '')}</span>
      </div>
    `;
  };

  const advice = summary.missing
    ? `<div style="font-size:12.5px;color:var(--os-muted);margin-top:8px;line-height:1.5;">
         A parcel Canada Post has no record of was never actually bought — most likely the connection dropped
         during an older purchase. Buy the label again for those orders before telling the customer it is on its way.
       </div>`
    : '';

  out.style.display = 'block';
  draw(out, `
    <div style="font-size:12.5px;font-weight:700;color:var(--os-ink);margin-bottom:6px;">${escapeHtml(describeTrackingAudit(summary))}</div>
    ${sorted.map(rowFor).join('')}
    ${advice}
  `);
}

async function checkCanadaPostAccountAndPinHandler() {
  const btn = $('cp-check-account-btn');
  const out = $('cp-account-check-result');
  const oldText = btn ? btn.innerHTML : '';
  if (btn) {
    btn.disabled = true;
    btn.innerHTML = '<span>⏳</span><span>Checking…</span>';
  }

  try {
    const { apiKey, apiSecret, customerNumber, contractId } = resolveCanadaPostCredentials(TAX_CENTER.settings || {});
    const isTest = !!TAX_CENTER.settings?.cpTestMode;

    const audit = validateCanadaPostAccount({ apiKey, apiSecret, customerNumber, contractId, isTest });

    const pin = ($('cp-check-pin')?.value || getLastPurchasedShipmentContext()?.trackingPin || '').trim();
    let tracking = null;
    let trackingError = '';
    if (pin) {
      try {
        tracking = await verifyCanadaPostTrackingPin({ pin, apiKey, apiSecret, isTest });
      } catch (err) {
        trackingError = err?.message || 'Tracking lookup failed.';
      }
    }

    if (out) {
      const modePill = audit.environment.mode === 'live'
        ? '<span class="pill green sm">Live Production Mode</span>'
        : '<span class="pill amber sm">Sandbox Test Mode</span>';

      const rows = [];
      rows.push(`<div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">${modePill}<span class="tnum" style="font-size:12.5px;color:var(--os-muted);font-family:var(--os-font);">${escapeHtml(audit.environment.hostname)}</span></div>`);
      rows.push(`<div style="font-size:12.5px;color:var(--os-muted);margin-top:6px;">${escapeHtml(audit.environment.description)}</div>`);
      rows.push(`<div style="font-size:12.5px;margin-top:8px;">Customer number: <span class="tnum" style="font-family:var(--os-font);">${escapeHtml(audit.customerNumber || '—')}</span>${audit.configured ? '' : ' <span class="pill gray sm">not configured</span>'}</div>`);

      audit.errors.forEach(e => {
        rows.push(`<div style="font-size:12.5px;color:var(--os-text-bad);margin-top:6px;">✕ ${escapeHtml(e)}</div>`);
      });
      audit.warnings.forEach(w => {
        rows.push(`<div style="font-size:12.5px;color:var(--os-muted);margin-top:6px;">⚠ ${escapeHtml(w)}</div>`);
      });
      if (audit.ok && !audit.errors.length) {
        rows.push('<div style="font-size:12.5px;color:var(--os-text-good);margin-top:6px;">✓ Account settings look complete — labels will be attached to this customer number.</div>');
      }

      if (pin) {
        if (tracking && tracking.found) {
          rows.push(`<div style="font-size:12.5px;color:var(--os-text-good);margin-top:10px;">✓ Tracking PIN <span class="tnum" style="font-family:var(--os-font);">${escapeHtml(tracking.pin)}</span> found at Canada Post${tracking.status ? ` — ${escapeHtml(tracking.status)}` : ''}.</div>`);
          if (tracking.expectedDeliveryDate) {
            rows.push(`<div style="font-size:12.5px;color:var(--os-muted);margin-top:3px;">Expected delivery: <span class="tnum">${escapeHtml(tracking.expectedDeliveryDate)}</span></div>`);
          }
        } else {
          rows.push(`<div style="font-size:12.5px;color:var(--os-text-bad);margin-top:10px;">✕ Tracking PIN <span class="tnum" style="font-family:var(--os-font);">${escapeHtml(pin)}</span> could not be confirmed. ${escapeHtml(trackingError)}</div>`);
        }
      }

      out.style.display = 'block';
      draw(out, rows.join(''));
    }

    if (!audit.ok) {
      showToast('⚠ Canada Post account settings need attention', 'warn');
    } else if (pin && tracking?.found) {
      showToast('✓ Account and tracking PIN verified', 'ok');
    } else if (pin) {
      showToast('⚠ Tracking PIN could not be confirmed', 'warn');
    } else {
      showToast('✓ Canada Post account settings verified', 'ok');
    }
  } catch (err) {
    console.warn('Canada Post account check failed:', err);
    showToast(`⚠ Account check failed: ${err?.message || 'unknown error'}`, 'warn');
  } finally {
    if (btn) {
      btn.disabled = false;
      btn.innerHTML = oldText;
    }
  }
}

export {
  checkCanadaPostAccountAndPinHandler,
  verifyShippedTrackingPinsHandler,
};
