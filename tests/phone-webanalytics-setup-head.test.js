import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { readStyles } from './helpers/styles.js';

const phone = readStyles();
const html = readFileSync('index.html', 'utf8');
const rule = (sel) => phone.match(new RegExp(sel.replace(/[.*+?^${}()|[\]\\>]/g, '\\$&') + '\\s*\\{([^}]*)\\}'))?.[1] ?? '';

describe('phone Web Analytics setup heading', () => {
  it('carries the title class in the markup', () => {
    expect(html).toMatch(/<h2 class="wa-setup-title"/);
  });
  it('keeps the title and the connection tag on one row', () => {
    const r = rule('#tab-webanalytics > .row-between');
    expect(r).toMatch(/flex-direction:\s*row/);
    expect(r).toMatch(/flex-wrap:\s*nowrap/);
  });
});
