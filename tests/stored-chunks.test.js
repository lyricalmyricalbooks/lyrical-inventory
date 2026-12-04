// A text too big for one Firestore document is kept in pieces and read back
// as the very same text (src/lib/stored-chunks.js).
import { describe, it, expect } from 'vitest';
import {
  CHUNKED, ONE_RECORD_BYTES, PIECE_CHARS, chunkCount, cutPieces, fitsOneRecord, isPieceId, joinStored,
  pieceId, storedForm, textsFromDocs, utf8Bytes, writesFor,
} from '../src/lib/stored-chunks.js';
import { assembleParts } from '../src/lib/merge-state.js';

const big = (chars, ch = 'a') => ch.repeat(chars);

describe('storedForm', () => {
  it('keeps a text that fits exactly as it is, with no pieces', () => {
    expect(storedForm('[1,2,3]')).toEqual({ data: '[1,2,3]', chunks: 0, pieces: [] });
  });

  it('cuts a text past one record into pieces that each fit and join back exactly', () => {
    const text = JSON.stringify(Array.from({ length: 6000 }, (_, i) => ({ id: i, note: 'Café • ünïcode ' + big(200) })));
    expect(fitsOneRecord(text)).toBe(false);
    const form = storedForm(text);
    expect(form.data).toBe(CHUNKED);
    expect(form.chunks).toBe(form.pieces.length);
    expect(form.chunks).toBeGreaterThan(1);
    form.pieces.forEach(p => expect(utf8Bytes(p)).toBeLessThanOrEqual(ONE_RECORD_BYTES));
    expect(form.pieces.join('')).toBe(text);
  });

  it('measures in bytes, so a text of 3-byte letters goes into pieces sooner', () => {
    const chars = Math.ceil(ONE_RECORD_BYTES / 3) + 10; // fits as ASCII, not as 3-byte letters
    expect(fitsOneRecord(big(chars))).toBe(true);
    expect(fitsOneRecord(big(chars, '€'))).toBe(false);
    storedForm(big(chars * 2, '€')).pieces.forEach(p => expect(utf8Bytes(p)).toBeLessThanOrEqual(ONE_RECORD_BYTES));
  });
});

describe('cutPieces', () => {
  it('never splits the two halves of an emoji between pieces', () => {
    const text = 'ab' + '📚'.repeat(10); // each emoji is two characters
    for (const size of [2, 3, 4, 5]) {
      const pieces = cutPieces(text, size);
      expect(pieces.join('')).toBe(text);
      pieces.forEach(p => {
        // A piece that ends in a lone first half can't be stored as UTF-8.
        const last = p.charCodeAt(p.length - 1);
        expect(last >= 0xd800 && last <= 0xdbff).toBe(false);
        expect(Buffer.from(p, 'utf8').toString('utf8')).toBe(p);
      });
    }
  });

  it('uses pieces short enough to stay under a record even at 3 bytes a letter', () => {
    expect(PIECE_CHARS * 3).toBeLessThanOrEqual(ONE_RECORD_BYTES);
  });
});

describe('joinStored and textsFromDocs', () => {
  const pieces = ['[1,', '2,', '3]'];
  const head = { data: CHUNKED, chunks: 3 };

  it('joins a record in pieces and passes a whole record through', () => {
    expect(joinStored(head, i => pieces[i - 1])).toBe('[1,2,3]');
    expect(joinStored({ data: '[]', chunks: 0 }, () => { throw new Error('not asked'); })).toBe('[]');
    expect(joinStored({ data: '[]' }, () => undefined)).toBe('[]'); // written before pieces existed
    expect(joinStored(undefined, () => undefined)).toBeUndefined();
  });

  it('refuses to read a history with a piece missing, instead of reading half of it', () => {
    expect(() => joinStored(head, i => (i === 2 ? undefined : pieces[i - 1]))).toThrow(/Piece 2 of 3 is missing/);
    expect(() => joinStored({ data: '[1]', chunks: 2 }, () => 'x')).toThrow(/marker/);
  });

  it('reads a whole collection: pieces joined, stray pieces of a record that shrank ignored', () => {
    const docs = [
      { id: 'hist', fields: head },
      ...pieces.map((data, i) => ({ id: pieceId('hist', i + 1), fields: { data } })),
      { id: 'ledger', fields: { data: '[]', chunks: 0 } },
      { id: 'ledger@1', fields: { data: 'left over' } },
    ];
    expect(textsFromDocs(docs)).toEqual({ hist: '[1,2,3]', ledger: '[]' });
  });

  it('names pieces after their record', () => {
    expect(pieceId('hist', 2)).toBe('hist@2');
    expect(isPieceId('hist@2')).toBe(true);
    expect(isPieceId('hist')).toBe(false);
    expect(chunkCount({ chunks: 3 })).toBe(3);
    expect(chunkCount({ chunks: '3' })).toBe(3);
    expect(chunkCount({})).toBe(0);
  });
});

describe('writesFor', () => {
  it('always names `chunks`, which is how the cloud rules tell this app from an older one', () => {
    const { sets, deletes } = writesFor('hist', '[]', { ts: 5 });
    expect(sets).toEqual([['hist', { data: '[]', chunks: 0, ts: 5 }]]);
    expect(deletes).toEqual([]);
  });

  it('writes the pieces, and deletes the ones a shorter text no longer needs', () => {
    const grown = writesFor('hist', 'abcdefg', { ts: 1, limit: 3, size: 3 });
    expect(grown.sets).toEqual([
      ['hist', { data: CHUNKED, chunks: 3, ts: 1 }],
      ['hist@1', { data: 'abc', ts: 1 }],
      ['hist@2', { data: 'def', ts: 1 }],
      ['hist@3', { data: 'g', ts: 1 }],
    ]);
    expect(writesFor('hist', 'abcd', { oldChunks: 3, limit: 3, size: 3 }).deletes).toEqual(['hist@3']);
    expect(writesFor('hist', 'ab', { oldChunks: 3, limit: 3, size: 3 }).deletes).toEqual(['hist@1', 'hist@2', 'hist@3']);
  });
});

describe('an older copy of the app', () => {
  it('fails to read a part in pieces (and so does not save over it) rather than reading it as empty', () => {
    // What the app before this change did with a book's documents: read `data` as JSON.
    expect(() => assembleParts({ hist: CHUNKED })).toThrow();
  });
});
