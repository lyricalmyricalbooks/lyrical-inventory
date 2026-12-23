// @vitest-environment jsdom
import { afterEach, describe, expect, it } from 'vitest';
import { loadExternalScript, pdfSource, SCRIPT_INTEGRITY, XLSX_SCRIPT_URL } from '../src/lib/external-scripts.js';
import { parseMarkdownToHtml } from '../src/lib/markdown.js';

// Receipts, spreadsheets and open-call emails come from strangers. These pin
// down that opening one can never run its code inside the signed-in app.

describe('files from strangers', () => {
  afterEach(() => { document.head.innerHTML = ''; });

  it('opens every PDF with building code from the file switched off', () => {
    expect(pdfSource(new Uint8Array(1))).toMatchObject({ isEvalSupported: false });
  });

  it('checks the fingerprint of every library fetched from another company', () => {
    loadExternalScript(XLSX_SCRIPT_URL).catch(() => {});
    const tag = document.querySelector(`script[src="${XLSX_SCRIPT_URL}"]`);
    expect(tag.integrity).toBe(SCRIPT_INTEGRITY[XLSX_SCRIPT_URL]);
    expect(tag.crossOrigin).toBe('anonymous');
    tag.dispatchEvent(new Event('error'));
    for (const print of Object.values(SCRIPT_INTEGRITY)) expect(print).toMatch(/^sha384-[A-Za-z0-9+/]{64}$/);
  });

  it('opens a page from a link in an email template, never code', () => {
    for (const bad of ['javascript:alert%281%29', 'JavaScript:x', ' java\tscript:x', 'data:text/html,x', 'vbscript:x']) {
      expect(parseMarkdownToHtml(`[here](${bad})`), bad).toContain('href="#"');
    }
    for (const good of ['https://example.com/a', 'mailto:hello@example.com', 'tel:+14165550100', '{{form_link}}', '/page']) {
      expect(parseMarkdownToHtml(`[here](${good})`)).toContain(`href="${good}"`);
    }
  });
});
