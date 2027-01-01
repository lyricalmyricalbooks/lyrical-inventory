// Asking Gmail for something, through the cloud service when it is on and the owner's Google Sheet script when it is not.
import { askScript } from '../data/sheet-script.js';
import { callCloud, isCloudRoute } from '../lib/cloud-api.js';
import { sheetsUrl } from './sheet-address.js';

/**
 * Ask Gmail for something, through our own server or the owner's Sheet script.
 * @param {string} cloudOp
 * @param {Record<string, any>} cloudPayload
 * @param {string} querySuffix
 * @param {{signal?: AbortSignal}} [opts]
 */
export async function _gmailAction(cloudOp, cloudPayload, querySuffix, { signal } = {}) {
  if (isCloudRoute('gmail')) {
    return callCloud('gmail', cloudOp, cloudPayload);
  }
  const [, action, rest = ''] = querySuffix.match(/^action=([^&]*)&?(.*)$/) || [];
  return askScript(sheetsUrl, action, rest, { signal });
}
