// The browser runs only the app's own code (scripts/page-policy.mjs).
import { describe, expect, it, vi } from 'vitest';
import fs from 'node:fs';
import { OUTSIDE_CODE, pagePolicy, policyFor } from '../scripts/page-policy.mjs';
import { buildHandLabelDocument, HAND_LABEL_ORIENTATION_KEY, wireHandLabel } from '../src/lib/hand-label.js';
import { buildLabelPrintPage, printWhenLoaded } from '../src/lib/batch-shipping.js';

const page = fs.readFileSync('index.html', 'utf8');
const filled = pagePolicy().transformIndexHtml.handler(page);
const scripts = filled.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1].split('; ').find((p) => p.startsWith('script-src'));

describe('the policy in the page', () => {
  it('allows no code written in the markup and none built from text', () => {
    expect(scripts).not.toMatch(/unsafe|\*(?!\.firebaseio\.com)|data:|https:(?!\/\/)/);
    expect(scripts.match(/'sha256-/g)).toHaveLength(2);
  });

  it('comes before the first script, so nothing runs ahead of it', () => {
    expect(filled.indexOf('Content-Security-Policy')).toBeLessThan(filled.indexOf('<script'));
  });

  it('follows the two scripts in the page when they change', () => {
    expect(policyFor(page.replace("localStorage.getItem('lm-theme')", "'dark'"))).not.toBe(policyFor(page));
  });

  it('names outside files one by one, and lets in every one the app loads', () => {
    expect(OUTSIDE_CODE.filter((u) => /cdnjs|sheetjs|plaid/.test(u)).every((u) => u.endsWith('.js'))).toBe(true);
    const sdk = [...fs.readFileSync('src/data/firebase/sdk.js', 'utf8').matchAll(/"(https:\/\/www\.gstatic\.com\/[^"]+)"/g)].map((m) => m[1]);
    expect(sdk.length).toBeGreaterThan(5);
    for (const url of sdk) expect(OUTSIDE_CODE.some((u) => url.startsWith(u)), url).toBe(true);
  });

  it('stops the build if the tag it fills in is gone', () => {
    expect(() => pagePolicy().transformIndexHtml.handler('<html></html>')).toThrow(/page-policy/);
  });
});

describe('the windows the app opens', () => {
  const open = (html) => ({ document: new DOMParser().parseFromString(html, 'text/html'), print: vi.fn() });

  it('a hand-addressed label turns, remembers it and prints, with no code of its own', () => {
    const html = buildHandLabelDocument({ to: { name: 'A' }, from: ['A'] });
    expect(html).not.toContain('<script');
    const win = open(html);
    wireHandLabel(win);
    const side = win.document.querySelector('[data-o="landscape"]');
    side.click();
    expect(win.document.body.className).toBe('landscape');
    expect(win.document.getElementById('page-size').textContent).toContain('6in 4in');
    expect(side.getAttribute('aria-pressed')).toBe('true');
    expect(localStorage.getItem(HAND_LABEL_ORIENTATION_KEY)).toBe('landscape');
    win.document.querySelector('.print').click();
    expect(win.print).toHaveBeenCalledTimes(1);
  });

  it('a batch of labels prints once, after the last one arrives or fails', async () => {
    vi.useFakeTimers();
    try {
      const html = buildLabelPrintPage([{ url: 'https://x.test/a.png', orderNumber: '1' }, { url: 'https://x.test/b.png', orderNumber: '2' }]);
      expect(html).not.toContain('<script');
      const win = open(html);
      const images = [...win.document.images];
      images.forEach((img) => Object.defineProperty(img, 'complete', { value: false }));
      printWhenLoaded(win);
      images[0].onload();
      await vi.advanceTimersByTimeAsync(500);
      expect(win.print).not.toHaveBeenCalled();
      images[1].onerror();
      await vi.advanceTimersByTimeAsync(500);
      expect(win.print).toHaveBeenCalledTimes(1);
    } finally { vi.useRealTimers(); }
  });
});
