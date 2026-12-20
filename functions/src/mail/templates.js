import { APP_URL } from '../config.js';

export function escapeHtml(s) {
  return String(s ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

const LABEL_OVERRIDES = {
  chan: 'Channel',
  qty: 'Quantity',
  num: 'Order #',
  id: 'ID',
  directToArtist: 'Paid Directly to Artist',
  paymentType: 'Payment Type',
};

export function prettyLabel(key) {
  if (LABEL_OVERRIDES[key]) return LABEL_OVERRIDES[key];
  return String(key || '')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/[_-]+/g, ' ')
    .replace(/^\w/, (c) => c.toUpperCase());
}

export function formatNotifyValue(key, val) {
  if (val === null || val === undefined || val === '') return '—';
  if (typeof val === 'boolean') return val ? 'Yes' : 'No';
  if (typeof val === 'number') return String(val);
  if (/(at|date|time)$/i.test(key) && typeof val === 'string' && /^\d{4}-\d{2}-\d{2}T/.test(val)) {
    const d = new Date(val);
    if (!Number.isNaN(d.getTime())) return d.toUTCString().replace('GMT', 'UTC');
  }
  return String(val);
}

function detailsRowsHtml(obj, depth = 0) {
  if (!obj || typeof obj !== 'object' || depth > 3) return '';
  return Object.entries(obj)
    .filter(([, v]) => v !== undefined && v !== null && v !== '')
    .map(([k, v]) => {
      if (v && typeof v === 'object' && !Array.isArray(v)) {
        return `<tr><td colspan="2" style="padding:8px 12px 4px;font-weight:700;color:#475569;font-size:12px;text-transform:uppercase;letter-spacing:.04em;background:#f8fafc;border-top:1px solid #e2e8f0;">${escapeHtml(prettyLabel(k))}</td></tr>${detailsRowsHtml(v, depth + 1)}`;
      }
      const display = Array.isArray(v) ? v.map((x) => (typeof x === 'object' ? JSON.stringify(x) : String(x))).join(', ') : formatNotifyValue(k, v);
      return `<tr><td style="padding:7px 12px;border-top:1px solid #e2e8f0;color:#64748b;font-size:13px;width:38%;vertical-align:top;">${escapeHtml(prettyLabel(k))}</td><td style="padding:7px 12px;border-top:1px solid #e2e8f0;color:#0f172a;font-size:13px;font-weight:500;">${escapeHtml(display)}</td></tr>`;
    })
    .join('');
}

export function buildNotifyEmailHtml(opts = {}) {
  const needsAction = Boolean(opts.needsAction);
  const badgeBg = needsAction ? '#fef3c7' : '#f1f5f9';
  const badgeFg = needsAction ? '#92400e' : '#334155';
  const badgeText = needsAction ? '⚡ ACTION REQUIRED' : 'ℹ️ FYI · NO ACTION NEEDED';
  const rows = detailsRowsHtml(opts.data || {});
  const metaRows = [
    ['Kind', opts.kind || 'Submission'],
    ['Book', opts.bookTitle || opts.bookId || '—'],
    ['Author', opts.authorEmail || '—'],
    ['Submitted', opts.submittedAt ? formatNotifyValue('submittedAt', opts.submittedAt) : '—'],
  ]
    .map(
      ([label, value]) =>
        `<tr><td style="padding:4px 0;color:#64748b;font-size:12px;width:110px;">${escapeHtml(label)}</td><td style="padding:4px 0;color:#0f172a;font-size:13px;font-weight:600;">${escapeHtml(value)}</td></tr>`,
    )
    .join('');

  return `<!DOCTYPE html><html><body style="margin:0;padding:24px;background:#f4f2ee;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#111827;">
  <table role="presentation" style="max-width:600px;width:100%;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e5e0d8;">
    <tr><td style="background:#100f0d;padding:20px 24px;border-bottom:3px solid #c9a24b;">
      <div style="font-size:11px;letter-spacing:.14em;text-transform:uppercase;color:#c9a24b;font-weight:700;">Lyricalmyrical Inventory</div>
      <div style="font-size:20px;color:#ffffff;font-weight:700;margin-top:4px;">${escapeHtml(opts.kind || 'Submission Update')}</div>
    </td></tr>
    <tr><td style="padding:18px 24px 8px;">
      <span style="display:inline-block;padding:6px 12px;border-radius:999px;background:${badgeBg};color:${badgeFg};font-size:12px;font-weight:700;letter-spacing:.04em;">${badgeText}</span>
    </td></tr>
    <tr><td style="padding:8px 24px 16px;">
      <table role="presentation" style="width:100%;background:#faf8f4;border:1px solid #e8e2d7;border-radius:8px;padding:10px 14px;">${metaRows}</table>
    </td></tr>
    ${opts.summary ? `<tr><td style="padding:0 24px 16px;font-size:14px;line-height:1.5;color:#1f2937;">${escapeHtml(opts.summary)}</td></tr>` : ''}
    ${rows ? `<tr><td style="padding:0 24px 20px;"><table role="presentation" style="width:100%;border-collapse:collapse;border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;">${rows}</table></td></tr>` : ''}
    <tr><td style="padding:4px 24px 24px;">
      <a href="${escapeHtml(APP_URL)}" style="display:inline-block;padding:10px 18px;background:#100f0d;color:#ffffff;text-decoration:none;border-radius:8px;font-size:13px;font-weight:600;">Open Inventory App</a>
    </td></tr>
  </table></body></html>`;
}

export function buildAuthorPaymentEmailHtml(opts = {}) {
  const bookTitle = escapeHtml(opts.bookTitle || 'Your book');
  const authorName = escapeHtml(opts.authorName || 'Author');
  const messageHtml = escapeHtml(opts.message || opts.body || '').replace(/\n/g, '<br>');
  const amountBox = opts.amountDue
    ? `<div style="margin:16px 0;padding:14px 16px;background:#faf8f4;border:1px solid #e8e2d7;border-left:4px solid #c9a24b;border-radius:8px;">
         <div style="font-size:11px;text-transform:uppercase;letter-spacing:.08em;color:#64748b;font-weight:700;">Amount Due</div>
         <div style="font-size:24px;font-weight:700;color:#0f172a;margin-top:4px;">${escapeHtml(opts.currency || '')} ${escapeHtml(opts.amountDue)}</div>
       </div>`
    : '';

  return `<!DOCTYPE html><html><body style="margin:0;padding:24px;background:#f4f2ee;font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,sans-serif;color:#111827;">
  <table role="presentation" style="max-width:600px;width:100%;margin:0 auto;background:#ffffff;border-radius:12px;overflow:hidden;border:1px solid #e5e0d8;">
    <tr><td style="background:#100f0d;padding:20px 24px;border-bottom:3px solid #c9a24b;">
      <div style="font-size:11px;letter-spacing:.14em;text-transform:uppercase;color:#c9a24b;font-weight:700;">Lyricalmyrical Books</div>
      <div style="font-size:19px;color:#ffffff;font-weight:700;margin-top:4px;">Payment Request · ${bookTitle}</div>
    </td></tr>
    <tr><td style="padding:22px 24px;font-size:14px;line-height:1.6;color:#1f2937;">
      <p style="margin:0 0 12px;">Hi ${authorName},</p>
      ${amountBox}
      <div style="margin:12px 0;">${messageHtml}</div>
      <div style="margin-top:20px;">
        <a href="${escapeHtml(APP_URL)}" style="display:inline-block;padding:10px 18px;background:#100f0d;color:#ffffff;text-decoration:none;border-radius:8px;font-size:13px;font-weight:600;">Open Author Portal</a>
      </div>
    </td></tr>
  </table></body></html>`;
}
