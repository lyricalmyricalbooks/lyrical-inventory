// The one door to the script in the owner's Google Sheet. It keeps the Sheet's rows, reads and sends Gmail, and carries
// calls to the shipping companies, which a web page may not call itself. Nothing else in the app sends it anything.
//
//   askScript(url, 'getBookData', { book })     a question; answers what it sent back, or throws in plain words
//   tellScript(url, 'ocschedule', { op })       something to do; the same
//   postToScript(url, 'proxyzonos', {...})      the same, answering the browser's own Response, for a caller that has
//                                               to know exactly how a purchase went wrong
//   sendText(url, text)                         something already put together, such as a row for the Sheet
//   whoAnswers(url)                             what the script says it is
//
// Whether to go here or to the shop's own server (isCloudRoute) is the caller's choice. Which Sheet is connected is in
// src/core/sheet-address.js.
import { readScriptJson } from '../lib/script-reply.js';

/** @typedef {{ idToken?: string, eventId?: string, signal?: AbortSignal, fetchImpl?: typeof fetch }} ScriptOptions */

// As plain text: with any other kind the browser asks the script for permission first, and Google's scripts can't answer that.
const HEADERS = { 'Content-Type': 'text/plain;charset=utf-8' };

/** @param {Response} res */
async function readAnswer(res) {
  if (!res.ok) {
    throw Object.assign(new Error(`Your Google Sheet script did not answer (HTTP ${res.status})`), { status: res.status, retryable: res.status >= 500 });
  }
  return readScriptJson(res);
}

/** @param {string} url @param {string} body @param {{ mode?: RequestMode, signal?: AbortSignal, fetchImpl?: typeof fetch }} [options] */
export function sendText(url, body, { mode = 'cors', signal, fetchImpl = fetch } = {}) {
  return fetchImpl(url, { method: 'POST', mode, headers: HEADERS, body, ...(signal ? { signal } : {}) });
}

/** @param {string} url @param {string} action @param {any} [payload] @param {ScriptOptions} [options] @returns {Promise<Response>} */
export function postToScript(url, action, payload, { idToken, eventId, signal, fetchImpl = fetch } = {}) {
  return sendText(url, JSON.stringify({ version: 2, action, eventId, idToken, payload }), { signal, fetchImpl });
}

/** @param {string} url @param {string} action @param {any} [payload] @param {ScriptOptions} [options] @returns {Promise<any>} */
export async function tellScript(url, action, payload, options) {
  return readAnswer(await postToScript(url, action, payload, options));
}

/** @param {string} url @param {string} action @param {Record<string, string | number> | string} [params] @param {{ signal?: AbortSignal }} [options] @returns {Promise<any>} */
export async function askScript(url, action, params = {}, { signal } = {}) {
  const query = typeof params === 'string' ? params : Object.entries(params).map(([name, value]) => `${name}=${encodeURIComponent(value)}`).join('&');
  const address = `${url}${url.includes('?') ? '&' : '?'}action=${action}${query ? `&${query}` : ''}`;
  return readAnswer(await fetch(address, { method: 'GET', mode: 'cors', ...(signal ? { signal } : {}) }));
}

/**
 * What answers at this address: what the script says of itself (its service, version and abilities), or null when that
 * can't be read. Throws only when nothing could be reached.
 * @param {string} url
 * @param {{ signal?: AbortSignal, fetchImpl?: typeof fetch }} [options]
 * @returns {Promise<{ ok: boolean, status: number, report: any }>}
 */
export async function whoAnswers(url, { signal, fetchImpl = fetch } = {}) {
  const res = await fetchImpl(url, { method: 'GET', mode: 'cors', ...(signal ? { signal } : {}) });
  return { ok: res.ok, status: res.status, report: res.ok ? await res.json().catch(() => null) : null };
}
