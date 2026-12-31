import { describe, it, expect } from 'vitest';
import { appSource } from './helpers/extract-decl.js';

// main.js plus the feature and lib modules (the register lives in features/pos.js).
const mainJs = appSource;

describe('Milestone 1 — Feature 8: Consignment Invoices Hierarchy & Semantic Badges', () => {
  it('renders the Stripe badge as a themed chip-status tone and formats share metadata with tabular figures', () => {
    // main.js checks — the badge now reuses the shared .chip-status family
    // (see tests/invoice-chip-consistency.test.js) instead of a bespoke
    // inline-styled pill, but still carries no raw hex of its own.
    expect(mainJs).toMatch(/stripeChip = isDynamicStripeLink\(inv\)\s*\?\s*`<span class="chip-status gold sm"/);
    expect(mainJs).toMatch(/<strong class="mono-num">\$\{fmt\(share\.total, invCur\)\}<\/strong>/);
  });
});

