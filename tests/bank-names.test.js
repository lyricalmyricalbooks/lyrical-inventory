import { describe, it, expect } from 'vitest';
import { prettyShop, sameShopText } from '../src/lib/bank-names.js';

describe('prettyShop', () => {
  it('turns bank capitals into the name a person would say', () => {
    expect(prettyShop('ADOBE *CREATIVE CLOUD 800-833-6687 ON')).toBe('Adobe Creative Cloud');
    expect(prettyShop('INDIGO BOOKS #942 TORONTO')).toBe('Indigo Books Toronto');
    expect(prettyShop('SQ *CANVA.COM 8443')).toBe('Canva.com');
    expect(prettyShop('AMZN Mktp CA*2K4L19P')).toBe('Amazon');
  });
  it('keeps initials and never returns nothing', () => {
    expect(prettyShop('TD VISA PREAUTH PYMT')).toBe('TD Visa Preauth Pymt');
    expect(prettyShop('#1234')).toBe('#1234');
    expect(prettyShop('')).toBe('');
    expect(prettyShop(null)).toBe('');
  });
  it('says when the tidy name adds nothing', () => {
    expect(sameShopText('Netflix.com', prettyShop('NETFLIX.COM'))).toBe(true);
    expect(sameShopText('INDIGO BOOKS #942 TORONTO', 'Indigo Books Toronto')).toBe(false);
  });
});
