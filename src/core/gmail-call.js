// Asking Gmail for something, through the cloud service when it is on and the owner's Google Sheet script when it is not.
import { callCloud, isCloudRoute } from '../lib/cloud-api.js';
import { sheetsUrl } from './sheet-address.js';

/**
 * Ask Gmail for something, through our own server or the owner's Sheet script.
 * @param {string} cloudOp
 * @param {object} cloudPayload
 * @param {string} querySuffix
 * @param {{signal?: AbortSignal}} [opts]
 */
export async function _gmailAction(cloudOp, cloudPayload, querySuffix, { signal } = {}) {
  if (isCloudRoute('gmail')) {
    return callCloud('gmail', cloudOp, cloudPayload);
  }
  const destUrl = sheetsUrl + (sheetsUrl.includes('?') ? '&' : '?') + querySuffix;
  const res = await fetch(destUrl, { method: 'GET', mode: 'cors', ...(signal ? { signal } : {}) });
  if (!res.ok) {
    const err = new Error(`HTTP ${res.status}`);
    err.retryable = res.status >= 500;
    throw err;
  }
  return res.json();
}
