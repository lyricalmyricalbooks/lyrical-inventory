import { describe, it, expect } from 'vitest';
import fs from 'node:fs';

const layout = fs.readFileSync('src/lib/phone-layout.js', 'utf8');

describe('Dashboard expenses-owed list on a phone', () => {
  it('lets a tap anywhere on the card open its details', () => {
    expect(layout).toMatch(/'d-exp-body': \{[^}]*card: true/);
  });
});

