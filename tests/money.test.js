import { describe, it, expect } from 'vitest';
import {
  CURRENCY_SYMBOL_TO_CODE,
  CODE_TO_SYMBOL,
  getSym,
  normalizeCurrencyCode,
  fmt,
  fmtWhole,
  fmtNum,
  fmtD,
  getBookCurrencyCode,
  paymentSummary,
  buildPaymentMeta,
  cadEquivalentForSale,
  PAYMENT_TYPE_DIRECT_TO_ARTIST,
  isDirectToArtistSale,
} from '../src/lib/money.js';
import {
  hexToRgba,
  getContrastColor,
  getAccentFillPair,
  lightenColor,
  darkenColor,
  getContrastSafeText,
} from '../src/lib/color.js';


describe('getSym', () => {
  it('returns the known symbol for a 3-letter code', () => {
    expect(getSym('EUR')).toBe('€');
    expect(getSym('CAD')).toBe('CA$');
    expect(getSym('USD')).toBe('US$');
    expect(getSym('GBP')).toBe('£');
  });
  it('returns the input unchanged when the code is unknown', () => {
    expect(getSym('XYZ')).toBe('XYZ');
  });
});

describe('normalizeCurrencyCode', () => {
  it('returns the fallback for empty input', () => {
    expect(normalizeCurrencyCode('')).toBe('CAD');
    expect(normalizeCurrencyCode(null)).toBe('CAD');
    expect(normalizeCurrencyCode(undefined, 'EUR')).toBe('EUR');
  });
  it('normalizes mixed-case codes to uppercase', () => {
    expect(normalizeCurrencyCode('eur')).toBe('EUR');
    expect(normalizeCurrencyCode('Usd')).toBe('USD');
  });
  it('converts common symbols to codes', () => {
    expect(normalizeCurrencyCode('€')).toBe('EUR');
    expect(normalizeCurrencyCode('£')).toBe('GBP');
    expect(normalizeCurrencyCode('CA$')).toBe('CAD');
    expect(normalizeCurrencyCode('US$')).toBe('USD');
  });
  it('falls back when given non-letter garbage', () => {
    // Anything that isn't 3 ASCII letters falls back.
    expect(normalizeCurrencyCode('!@#', 'EUR')).toBe('EUR');
    expect(normalizeCurrencyCode('ab', 'CAD')).toBe('CAD');
    expect(normalizeCurrencyCode('toolong', 'CAD')).toBe('CAD');
  });
  it('accepts any 3-letter input as a currency code (by design)', () => {
    // The catalog supports user-defined currencies, so unknown 3-letter
    // codes are intentionally allowed through (uppercased).
    expect(normalizeCurrencyCode('zzz', 'CAD')).toBe('ZZZ');
  });
  it('accepts any 3-letter uppercase code as currency', () => {
    expect(normalizeCurrencyCode('NZD')).toBe('NZD');
    expect(normalizeCurrencyCode('sek')).toBe('SEK');
  });
});

describe('fmt', () => {
  it('formats integer cents-precision amounts with thousands separators', () => {
    expect(fmt(1234.5, 'EUR')).toBe('€1,234.50');
    expect(fmt(1000000, 'USD')).toBe('US$1,000,000.00');
  });
  it('handles zero and small numbers', () => {
    expect(fmt(0, 'EUR')).toBe('€0.00');
    expect(fmt(0.4, 'EUR')).toBe('€0.40');
  });
  it('rounds to two decimals', () => {
    expect(fmt(1.236, 'EUR')).toBe('€1.24');
    expect(fmt(1.234, 'EUR')).toBe('€1.23');
  });
  it('defaults to euro symbol', () => {
    expect(fmt(10)).toBe('€10.00');
  });
});

describe('fmtWhole', () => {
  it('formats currency without cents and rounds to nearest whole number', () => {
    expect(fmtWhole(13435.52, 'CAD')).toBe('CA$13,436');
    expect(fmtWhole(13435.49, 'CAD')).toBe('CA$13,435');
    expect(fmtWhole(1000000, 'USD')).toBe('US$1,000,000');
  });
  it('handles zero and negative amounts', () => {
    expect(fmtWhole(0, 'CAD')).toBe('CA$0');
    expect(fmtWhole(-500.8, 'USD')).toBe('-US$501');
  });
  it('defaults to euro symbol', () => {
    expect(fmtWhole(42.3)).toBe('€42');
  });
});

describe('fmtNum', () => {
  it('formats numbers to two decimals without a currency symbol', () => {
    expect(fmtNum(1.5)).toBe('1.50');
    expect(fmtNum(0)).toBe('0.00');
    expect(fmtNum(1000)).toBe('1000.00');
  });
});

describe('fmtD', () => {
  it('returns em-dash for empty or invalid input', () => {
    expect(fmtD('')).toBe('—');
    expect(fmtD(null)).toBe('—');
    expect(fmtD('not a date')).toBe('—');
    expect(fmtD('—')).toBe('—');
  });
  it('parses YYYY-MM-DD without timezone shifting', () => {
    // "Jan 1, 2024" style output
    const out = fmtD('2024-01-15');
    expect(out).toMatch(/Jan 15, 2024/);
  });
  it('formats a predefined Date object correctly', () => {
    // We use a date at noon UTC to ensure consistent formatting across timezones
    const d = new Date('2023-10-31T12:00:00Z');
    expect(fmtD(d)).toMatch(/Oct 31, 2023/);
  });
  it('formats a numeric timestamp correctly', () => {
    // 1700050000000 = Wed Nov 15 2023 12:06:40 GMT+0000
    const timestamp = 1700050000000;
    expect(fmtD(timestamp)).toMatch(/Nov 15, 2023/);
  });
});

describe('getBookCurrencyCode', () => {
  it('returns the code when book.currency is a known symbol', () => {
    expect(getBookCurrencyCode({ currency: '€' })).toBe('EUR');
    expect(getBookCurrencyCode({ currency: 'CA$' })).toBe('CAD');
  });
  it('passes through a 3-letter code as-is', () => {
    expect(getBookCurrencyCode({ currency: 'NZD' })).toBe('NZD');
  });
  it('falls back to EUR when book.currency is missing', () => {
    expect(getBookCurrencyCode({})).toBe('EUR');
  });
  it('falls back to EUR when book.currency is not 3 chars and not a known symbol', () => {
    expect(getBookCurrencyCode({ currency: 'XX' })).toBe('EUR');
    expect(getBookCurrencyCode({ currency: 'fivech' })).toBe('EUR');
  });
});

describe('paymentSummary', () => {
  const book = { currency: '€' };
  it('returns empty string for nullish or currency-less payments', () => {
    expect(paymentSummary(null, book)).toBe('');
    expect(paymentSummary({}, book)).toBe('');
  });
  it('omits FX details when payment currency matches book currency', () => {
    expect(paymentSummary({ currency: 'EUR', amount: 12 }, book)).toBe('Paid EUR 12.00');
  });
  it('includes FX rate + converted total when currencies differ', () => {
    const summary = paymentSummary(
      { currency: 'USD', amount: 13.5, rate: 1.07, convertedTotal: 12.62 },
      book
    );
    expect(summary).toBe('Paid USD 13.50 @ 1.0700 → €12.62');
  });
  it('caps a full-precision API rate at 4dp instead of printing 16 digits', () => {
    const summary = paymentSummary(
      { currency: 'USD', amount: 36, rate: 1.4104292782551298, convertedTotal: 50.78 },
      book
    );
    expect(summary).toBe('Paid USD 36.00 @ 1.4104 → €50.78');
  });
  it('reads convertedTotal in the entry\'s own currency, not the book\'s current one', () => {
    // The reported bug: a EUR-era sale on a book since switched to CA$ was
    // rendering "Paid EUR 32.00 → CA$32.00" — same number, wrong currency.
    const summary = paymentSummary(
      { currency: 'USD', amount: 40, rate: 0.85, convertedTotal: 34.17 },
      { currency: 'CA$' },
      { cur: 'EUR' }
    );
    expect(summary).toBe('Paid USD 40.00 @ 0.8500 → €34.17');
  });
  it('treats a payment in the entry\'s stamped currency as native', () => {
    const summary = paymentSummary(
      { currency: 'EUR', amount: 32, rate: null, convertedTotal: 32 },
      { currency: 'CA$' },
      { cur: 'EUR' }
    );
    expect(summary).toBe('Paid EUR 32.00');
  });
  it('skips the rate part when no rate is available', () => {
    const summary = paymentSummary(
      { currency: 'USD', amount: 13.5, convertedTotal: 12.62 },
      book
    );
    expect(summary).toBe('Paid USD 13.50 → €12.62');
  });
});

describe('buildPaymentMeta', () => {
  const book = { currency: '€' };
  it('multiplies qty * unitPrice for the native-currency total', () => {
    const meta = buildPaymentMeta({ book, qty: 3, unitPrice: 12.5, fxEnabled: false });
    expect(meta).toEqual({
      currency: 'EUR',
      amount: 37.5,
      rate: null,
      convertedTotal: 37.5,
    });
  });
  it('preserves fx values when fxEnabled', () => {
    const meta = buildPaymentMeta({
      book,
      qty: 2,
      unitPrice: 20,
      fxEnabled: true,
      fxCur: 'USD',
      fxAmt: 44,
      fxRate: 1.1,
    });
    expect(meta).toEqual({
      currency: 'USD',
      amount: 44,
      rate: 1.1,
      convertedTotal: 40, // 2 * 20 in native currency
    });
  });
  it('drops a zero/negative fxRate to null', () => {
    const meta = buildPaymentMeta({
      book,
      qty: 1,
      unitPrice: 10,
      fxEnabled: true,
      fxCur: 'USD',
      fxAmt: 11,
      fxRate: 0,
    });
    expect(meta.rate).toBeNull();
  });
  it('coerces non-numeric qty/unitPrice to 0', () => {
    const meta = buildPaymentMeta({ book, qty: 'oops', unitPrice: null, fxEnabled: false });
    expect(meta.amount).toBe(0);
    expect(meta.convertedTotal).toBe(0);
  });
});

describe('cadEquivalentForSale', () => {
  it('uses the native total when the book sells in CAD', () => {
    expect(cadEquivalentForSale({ nativeCurrency: 'CAD', totalNative: 20 })).toBe(20);
  });
  it('normalizes CAD symbols for the native currency', () => {
    expect(cadEquivalentForSale({ nativeCurrency: 'CA$', totalNative: 12.5 })).toBe(12.5);
  });
  it('uses the CAD cash collected when a non-CAD book is paid in CAD', () => {
    expect(cadEquivalentForSale({
      nativeCurrency: 'EUR', totalNative: 10,
      payment: { currency: 'CAD', amount: 16.02 },
    })).toBe(16.02);
  });
  it('returns blank for a non-CAD book paid in a non-CAD currency', () => {
    // Left for the Sheets backend to convert via stored rate / live FX.
    expect(cadEquivalentForSale({
      nativeCurrency: 'EUR', totalNative: 10,
      payment: { currency: 'EUR', amount: 10 },
    })).toBe('');
  });
  it('returns blank for a non-CAD book with no payment info', () => {
    expect(cadEquivalentForSale({ nativeCurrency: 'GBP', totalNative: 8 })).toBe('');
  });
  it('ignores a CAD payment with a zero/missing amount', () => {
    expect(cadEquivalentForSale({
      nativeCurrency: 'USD', totalNative: 5,
      payment: { currency: 'CAD', amount: 0 },
    })).toBe('');
  });
  it('defaults a missing native currency to CAD (native total wins)', () => {
    expect(cadEquivalentForSale({ totalNative: 7.25 })).toBe(7.25);
  });
  it('coerces a non-numeric total to 0 for a CAD book', () => {
    expect(cadEquivalentForSale({ nativeCurrency: 'CAD', totalNative: 'oops' })).toBe(0);
  });
});

describe('hexToRgba', () => {
  it('converts hex to rgba with the given alpha', () => {
    expect(hexToRgba('#FF0000', 0.5)).toBe('rgba(255,0,0,0.5)');
    expect(hexToRgba('#00FF00', 1)).toBe('rgba(0,255,0,1)');
    expect(hexToRgba('#0000FF', 0)).toBe('rgba(0,0,255,0)');
  });
});

describe('CURRENCY_SYMBOL_TO_CODE / CODE_TO_SYMBOL round-trip', () => {
  it('every symbol in the symbol→code map decodes back via getSym', () => {
    for (const [, code] of Object.entries(CURRENCY_SYMBOL_TO_CODE)) {
      expect(CODE_TO_SYMBOL[code]).toBeDefined();
    }
  });
});

describe('isDirectToArtistSale', () => {
  it('detects the structured flag', () => {
    expect(isDirectToArtistSale({ directToArtist: true })).toBe(true);
  });
  it('detects the legacy paymentType field', () => {
    expect(isDirectToArtistSale({ paymentType: PAYMENT_TYPE_DIRECT_TO_ARTIST })).toBe(true);
  });
  it('detects the legacy payment.type field', () => {
    expect(isDirectToArtistSale({ payment: { type: PAYMENT_TYPE_DIRECT_TO_ARTIST } })).toBe(true);
  });
  it('falls back to note text for old records', () => {
    expect(isDirectToArtistSale({ notes: 'Sold at fair · Payment directly to artist' })).toBe(true);
  });
  it('is false for publisher-collected sales and empty input', () => {
    expect(isDirectToArtistSale({ paymentType: 'Payment directly to publisher' })).toBe(false);
    expect(isDirectToArtistSale({ notes: 'regular sale' })).toBe(false);
    expect(isDirectToArtistSale({})).toBe(false);
    expect(isDirectToArtistSale(null)).toBe(false);
  });
});

describe('getContrastColor', () => {
  it('returns var(--os-rail) for light/bright backgrounds', () => {
    // Pure white
    expect(getContrastColor('#ffffff')).toBe('var(--os-rail)');
    // Gold/Orange (from altrove/collective accent: #c8913a)
    expect(getContrastColor('#c8913a')).toBe('var(--os-rail)');
    // Bright yellow/gold
    expect(getContrastColor('#f0c060')).toBe('var(--os-rail)');
  });

  it('returns #ffffff for dark backgrounds', () => {
    // Pure black
    expect(getContrastColor('#000000')).toBe('#ffffff');
    // Blue (from hound accent: #3a7cc8)
    expect(getContrastColor('#3a7cc8')).toBe('#ffffff');
    // Green (from sistema accent: #2a7a5c)
    expect(getContrastColor('#2a7a5c')).toBe('#ffffff');
    // Brown (from archaeology accent: #7a5c3a)
    expect(getContrastColor('#7a5c3a')).toBe('#ffffff');
  });

  it('handles edge cases gracefully', () => {
    expect(getContrastColor('')).toBe('var(--os-rail)');
    expect(getContrastColor(null)).toBe('var(--os-rail)');
    expect(getContrastColor('#invalid')).toBe('var(--os-rail)');
  });
});

describe('lightenColor', () => {
  it('lightens a hex color by a percentage', () => {
    expect(lightenColor('#000000', 0.5)).toBe('#7f7f7f');
    expect(lightenColor('#ffffff', 0.5)).toBe('#ffffff');
  });

  it('handles invalid colors gracefully', () => {
    expect(lightenColor('', 0.5)).toBe('var(--os-inset)');
    expect(lightenColor(null, 0.5)).toBe('var(--os-inset)');
  });
});

describe('darkenColor', () => {
  it('darkens a hex color by a percentage', () => {
    expect(darkenColor('#ffffff', 0.5)).toBe('#7f7f7f');
    expect(darkenColor('#000000', 0.5)).toBe('#000000');
  });

  it('handles invalid colors gracefully', () => {
    expect(darkenColor('', 0.5)).toBe('var(--os-rail)');
    expect(darkenColor(null, 0.5)).toBe('var(--os-rail)');
  });
});

describe('getContrastSafeText', () => {
  // Relative luminance, for asserting on direction rather than exact hexes.
  const lum = (hex) => {
    const c = hex.replace('#', '');
    const [r, g, b] = [0, 2, 4].map(i => parseInt(c.slice(i, i + 2), 16));
    return (0.299 * r + 0.587 * g + 0.114 * b) / 255;
  };

  describe('on a light surface (default)', () => {
    it('returns a darkened color for light accents', () => {
      const result = getContrastSafeText('#c8913a');
      expect(result).not.toBe('#c8913a');
      expect(result.startsWith('#')).toBe(true);
    });

    it('returns the same color for dark accents', () => {
      expect(getContrastSafeText('#3a7cc8')).toBe('#3a7cc8');
    });

    it('handles edge cases gracefully', () => {
      expect(getContrastSafeText('')).toBe('var(--os-rail)');
      expect(getContrastSafeText(null)).toBe('var(--os-rail)');
    });
  });

  describe('on a dark surface', () => {
    // The rule inverts. Light mode says "a pale accent washes out, darken it";
    // dark mode says the opposite — a deep cover accent disappears against
    // charcoal and has to be lifted. .book-strip-title shipped unreadable
    // because this distinction didn't exist.
    it('LIGHTENS a dark accent instead of leaving it', () => {
      const out = getContrastSafeText('#3a7cc8', true);
      expect(out).not.toBe('#3a7cc8');
      expect(lum(out)).toBeGreaterThan(lum('#3a7cc8'));
    });

    it('lifts even a near-black accent clear of the surface', () => {
      expect(lum(getContrastSafeText('#0e0c0a', true))).toBeGreaterThan(0.4);
    });

    it('leaves an already-bright accent alone', () => {
      expect(getContrastSafeText('#f7d68e', true)).toBe('#f7d68e');
    });

    it('falls back to light-on-dark text for a missing accent', () => {
      expect(getContrastSafeText('', true)).toBe('var(--os-rail-ink)');
      expect(getContrastSafeText(null, true)).toBe('var(--os-rail-ink)');
    });
  });

  it('leaves light-mode output byte-identical (onDark defaults to false)', () => {
    // The dark path must be additive: every existing caller is unchanged.
    for (const hex of ['#c8913a', '#3a7cc8', '#e91e8c', '#f7d68e', '#1e5631']) {
      expect(getContrastSafeText(hex)).toBe(getContrastSafeText(hex, false));
    }
  });
});



describe('getAccentFillPair', () => {
  // WCAG contrast, measured independently of the helper under test.
  const lum = (hex) => {
    const c = (i) => { const v = parseInt(hex.slice(1 + i * 2, 3 + i * 2), 16) / 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; };
    return 0.2126 * c(0) + 0.7152 * c(1) + 0.0722 * c(2);
  };
  const ratio = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const labelHex = (l) => (l === 'var(--os-rail)' ? '#1f1e1b' : '#ffffff');

  // The six covers in the default catalogue, plus the flare and the yellow.
  const COVERS = ['#c8913a', '#3a7cc8', '#7a5c3a', '#2a7a5c', '#8a3a7a', '#E8402A', '#FFC93C'];

  it.each(COVERS)('%s gets a fill whose label clears AA (4.5:1)', (hex) => {
    const { fill, label } = getAccentFillPair(hex);
    expect(ratio(fill, labelHex(label))).toBeGreaterThanOrEqual(4.5);
  });

  it('leaves a cover untouched when one of the labels already reads on it', () => {
    for (const hex of ['#c8913a', '#7a5c3a', '#2a7a5c', '#8a3a7a', '#FFC93C']) {
      expect(getAccentFillPair(hex).fill).toBe(hex);
    }
  });

  it("nudges a mid-tone cover only as far as it has to — The Hound's blue", () => {
    // #3a7cc8 is 4.29:1 with white and 4.33:1 with ink: neither passes, which
    // is what put every gold button below AA while that book was open.
    expect(ratio('#3a7cc8', '#ffffff')).toBeLessThan(4.5);
    expect(ratio('#3a7cc8', '#1f1e1b')).toBeLessThan(4.5);
    const { fill, label } = getAccentFillPair('#3a7cc8');
    expect(label).toBe('#ffffff');            // keeps the label it always had
    expect(fill).not.toBe('#3a7cc8');
    expect(ratio(fill, '#ffffff')).toBeGreaterThanOrEqual(4.5);
    // Still recognisably the same blue: every channel within 8% of the original.
    for (const i of [0, 1, 2]) {
      const o = parseInt('3a7cc8'.slice(i * 2, i * 2 + 2), 16);
      const n = parseInt(fill.slice(1 + i * 2, 3 + i * 2), 16);
      expect(Math.abs(o - n) / o).toBeLessThan(0.08);
    }
  });

  it('measures instead of guessing: a mid grey takes ink, not white', () => {
    // getContrastColor's perceived-brightness guess sits just under its 50%
    // line for #878787 and hands it white — 3.58:1, a failure. Ink reads at
    // 4.78:1 on the same fill, so the measured pair keeps the grey and flips
    // the label.
    expect(getContrastColor('#7f7f7f')).toBe('#ffffff');
    expect(ratio('#878787', '#ffffff')).toBeLessThan(4.5);
    expect(getAccentFillPair('#878787')).toEqual({ fill: '#878787', label: 'var(--os-rail)' });
  });

  it('falls back to the black button on invalid input', () => {
    for (const bad of ['', null, undefined, '#abc', 'red', 'var(--gold)']) {
      expect(getAccentFillPair(bad)).toEqual({ fill: 'var(--os-ink)', label: 'var(--os-on-ink)' });
    }
  });
});
