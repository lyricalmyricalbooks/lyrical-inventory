// Which code the browser may run in the app (the page's content security policy).
//
// GitHub Pages can't send headers, so the policy rides in a <meta> tag. Only the app's own files, the two small scripts
// written in index.html (by fingerprint) and the exact outside files below may run. Anything else, such as code hidden
// in a customer's name or an email, is refused. A new outside script goes in src/lib/external-scripts.js; a window the
// app opens follows the same policy, so the app wires its buttons (wireHandLabel in src/lib/hand-label.js). Vite puts it in the page, in development and in the build, so the walk-throughs in
// scripts/e2e run under the same policy as the live app.
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as outside from '../src/lib/external-scripts.js';
import { PLAID_LINK_SRC } from '../src/lib/bank-link-client.js';

const firebase = fs.readFileSync(path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../src/data/firebase/sdk.js'), 'utf8').match(/https:\/\/www\.gstatic\.com\/firebasejs\/[\d.]+\//)[0];

export const OUTSIDE_CODE = [
  firebase,
  'https://apis.google.com', // Google's sign-in window
  'https://*.firebaseio.com', // the older database, when a network blocks its live connection
  PLAID_LINK_SRC,
  ...Object.entries(outside).filter(([name]) => name.endsWith('_URL')).map(([, url]) => url),
];

/** The scripts written in a page itself, without the ones that only point at a file. */
const inline = (html) => [...html.matchAll(/<script(?![^>]*\ssrc=)[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
const fingerprint = (code) => `'sha256-${createHash('sha256').update(code.replace(/\r\n?/g, '\n')).digest('base64')}'`;

export const policyFor = (html) => [
  `script-src 'self' ${[...inline(html).map(fingerprint), ...OUTSIDE_CODE].join(' ')}`,
  "worker-src 'self' blob:", // pdf.js starts its helper from a blob
  "object-src 'none'",
  "base-uri 'self'",
].join('; ');

const PLACE = '<meta http-equiv="Content-Security-Policy" content="">';

export const pagePolicy = () => ({
  name: 'page-policy',
  transformIndexHtml: {
    order: 'post',
    handler(html) {
      if (!html.includes(PLACE)) throw new Error('page-policy: index.html has no empty Content-Security-Policy tag to fill in');
      return html.replace(PLACE, () => PLACE.replace('content=""', `content="${policyFor(html)}"`));
    },
  },
});
