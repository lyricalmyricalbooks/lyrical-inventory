import { describe, it, expect, afterEach } from 'vitest';
import { validateCanadaPostUrl } from '../backend/canadapost-url.js';
import { htmlToPlainText } from '../src/lib/modal.js';
import {
  BOOKS,
  states,
  setBooks,
  setActiveBook,
  getState,
  getBook,
  isSafeKey,
} from '../src/core/store.js';
import { restoreRecords } from '../src/lib/storage-mode.js';
import {
  renderLetterhead,
  renderLetterheadElement,
  sanitizeLetterheadNode,
} from '../src/lib/letterhead.js';

describe('validateCanadaPostUrl (SSRF allowlist)', () => {
  it('allows official Canada Post HTTPS URLs and normalizes origin', () => {
    const url = 'https://api.canadapost-postescanada.ca/prod/devportal-portaildesdeveloppeurs/rating/v1/prices?foo=1';
    expect(validateCanadaPostUrl(url)).toBe(url);
    expect(validateCanadaPostUrl('https://soa-gw.canadapost.ca:443/rs/123/artifact')).toBe(
      'https://soa-gw.canadapost.ca/rs/123/artifact'
    );
    expect(validateCanadaPostUrl('https://ct.soa-gw.canadapost.ca/rs/123/artifact')).toBe(
      'https://ct.soa-gw.canadapost.ca/rs/123/artifact'
    );
  });

  it('rejects non-HTTPS, non-allowlisted hosts, metadata IPs, credentials, ports, and path traversal', () => {
    expect(validateCanadaPostUrl('http://api.canadapost-postescanada.ca/rating')).toBeNull();
    expect(validateCanadaPostUrl('http://169.254.169.254/latest/meta-data/')).toBeNull();
    expect(validateCanadaPostUrl('https://evil.com/api.canadapost-postescanada.ca')).toBeNull();
    expect(validateCanadaPostUrl('https://api.canadapost-postescanada.ca.evil.com/x')).toBeNull();
    expect(validateCanadaPostUrl('https://user:pass@api.canadapost-postescanada.ca/x')).toBeNull();
    expect(validateCanadaPostUrl('https://api.canadapost-postescanada.ca:8443/x')).toBeNull();
    expect(validateCanadaPostUrl('https://api.canadapost-postescanada.ca/prod/../secret')).toBeNull();
    expect(validateCanadaPostUrl('not a url')).toBeNull();
  });
});

describe('htmlToPlainText (multi-character tag stripping)', () => {
  it('strips nested obfuscated script tags completely', () => {
    expect(htmlToPlainText('<scr<script>ipt>alert(1)</script>Hello')).toBe('alert(1)Hello');
    expect(htmlToPlainText('<p>Hi <img/src=x onerror=alert(1)>there</p>')).toBe('Hi there');
  });

  it('preserves email angle brackets and <3 text', () => {
    expect(htmlToPlainText('Send to Jane <jane@example.com>')).toBe('Send to Jane <jane@example.com>');
    expect(htmlToPlainText('I <3 it')).toBe('I <3 it');
  });
});

describe('store.js and restoreRecords prototype-pollution guards', () => {
  afterEach(() => {
    setBooks({});
    setActiveBook(null);
    delete Object.prototype.polluted;
  });

  it('rejects __proto__, constructor, and prototype keys', () => {
    expect(isSafeKey('__proto__')).toBe(false);
    expect(isSafeKey('constructor')).toBe(false);
    expect(isSafeKey('prototype')).toBe(false);
    expect(isSafeKey('hound')).toBe(true);

    const malicious = JSON.parse('{"__proto__":{"polluted":true},"hound":{"id":"hound","maxPrint":100}}');
    setBooks(malicious);
    expect(Object.prototype.hasOwnProperty.call(BOOKS, '__proto__')).toBe(false);
    expect(({}).polluted).toBeUndefined();

    setActiveBook('__proto__');
    expect(getBook()?.id).toBe('hound');
    const st = getState();
    expect(st).toBeDefined();
    expect(Object.prototype.hasOwnProperty.call(states, '__proto__')).toBe(false);
  });

  it('ignores __proto__, constructor, and prototype parts in restoreRecords', () => {
    const state = { hist: [] };
    const added = restoreRecords(state, [
      { part: '__proto__', row: { polluted: true } },
      { part: 'constructor', row: { polluted: true } },
      { part: 'prototype', row: { polluted: true } },
      { part: 'hist', row: { date: '2026-01-01', qty: 1, price: 10 } },
    ]);
    expect(added).toBe(1);
    expect(state.hist).toHaveLength(1);
    expect(({}).polluted).toBeUndefined();
  });
});

describe('renderLetterheadElement & sanitizeLetterheadNode', () => {
  it('strips dangerous tags/attributes and builds safe DOM matching renderLetterhead', () => {
    const container = document.createElement('div');
    container.innerHTML = '<p>Hello <b>World</b></p><script>alert(1)</script><img src=x onerror=alert(1)>';
    const sanitized = sanitizeLetterheadNode(container);
    expect(sanitized).toBe('<p>Hello <strong>World</strong></p>');

    const letter = {
      name: 'Lyricalmyrical <Press>',
      address: '123 Main St',
      email: 'hi@example.com',
      website: 'https://example.com',
      recipient: 'Jane <Doe>',
      date: '2026-12-06',
      subject: 'Hello <script>alert(1)</script>',
      bodyHtml: '<p>Body <em>text</em><script>evil()</script></p>',
      signoff: 'Best,',
      signature: 'Team',
    };

    const el = renderLetterheadElement(letter);
    expect(el.tagName).toBe('ARTICLE');
    expect(el.querySelector('script')).toBeNull();
    expect(el.querySelector('.letterhead-subject')?.textContent).toBe('Hello <script>alert(1)</script>');
    expect(el.querySelector('.letterhead-body')?.innerHTML).toBe('<p>Body <em>text</em></p>');

    const html = renderLetterhead(letter);
    expect(html).toContain('Lyricalmyrical &lt;Press&gt;');
    expect(html).not.toContain('<script>');
  });
});
