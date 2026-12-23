import { describe, expect, it } from 'vitest';
import { dayLeafHtml, personHtml } from '../src/features/bento.js';

describe('the parts that dress full screens', () => {
  it('draws a person as one initial, always in the same colour, and never lets a name become markup', () => {
    expect(personHtml('Dana Reader')).toContain('>D<');
    expect(personHtml('Dana Reader')).toBe(personHtml('Dana Reader'));
    expect(personHtml('<b>x')).not.toContain('<b>');
    expect(personHtml('')).toContain('bn-person');
  });
  it('draws a date as a calendar leaf, and nothing readable for a missing date', () => {
    expect(dayLeafHtml('2026-12-03T12:00:00')).toContain('<b>3</b>');
    expect(dayLeafHtml('')).not.toContain('NaN');
    expect(dayLeafHtml('not a date')).not.toContain('NaN');
  });
});
