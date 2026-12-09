import { describe, it, expect } from 'vitest';
import { encodeQrMatrix, renderQrCode, qrToSvg } from '../src/lib/qrcode.js';
import { loadApp, makeBook } from './helpers/load-app.js';

// ── ISO/IEC 18004 round-trip verifier ────────────────────────────────────────
// Unmasks the generated matrix, checks format/version BCH/Golay codes,
// verifies zero Reed-Solomon syndrome on every block, and decodes the
// Byte-mode payload back to UTF-8 text.

const ECC_CODEWORDS_PER_BLOCK = [
  [0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
  [0, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  [0, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
];

const NUM_ERROR_CORRECTION_BLOCKS = [
  [0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
  [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
  [0, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68],
  [0, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81],
];

const FORMAT_EC_MAP = { 1: 0, 0: 1, 3: 2, 2: 3 }; // format bits -> L/M/Q/H index

function gfMul(x, y) {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11D);
    z ^= ((y >>> i) & 1) * x;
  }
  return z;
}

function gfPow2(exp) {
  let v = 1;
  for (let i = 0; i < exp; i++) v = gfMul(v, 2);
  return v;
}

function evalPolySyndrome(block, numEcc) {
  const syndromes = [];
  for (let i = 0; i < numEcc; i++) {
    const root = gfPow2(i);
    let acc = 0;
    for (let j = 0; j < block.length; j++) {
      acc = gfMul(acc, root) ^ block[j];
    }
    syndromes.push(acc);
  }
  return syndromes;
}

function alignmentPositions(version) {
  if (version === 1) return [];
  const n = Math.floor(version / 7) + 2;
  const step = version === 32 ? 26 : Math.ceil((version * 4 + 4) / (n * 2 - 2)) * 2;
  const res = [6];
  for (let p = version * 4 + 10; res.length < n; p -= step) res.splice(1, 0, p);
  return res;
}

function maskBit(mask, r, c) {
  switch (mask) {
    case 0: return (r + c) % 2 === 0;
    case 1: return r % 2 === 0;
    case 2: return c % 3 === 0;
    case 3: return (r + c) % 3 === 0;
    case 4: return (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0;
    case 5: return ((r * c) % 2) + ((r * c) % 3) === 0;
    case 6: return (((r * c) % 2) + ((r * c) % 3)) % 2 === 0;
    case 7: return (((r + c) % 2) + ((r * c) % 3)) % 2 === 0;
    default: return false;
  }
}

function bchFormatSyndrome(bits15) {
  let rem = bits15;
  for (let i = 14; i >= 10; i--) {
    if ((rem >>> i) & 1) rem ^= 0x537 << (i - 10);
  }
  return rem;
}

function golayVersionSyndrome(bits18) {
  let rem = bits18;
  for (let i = 17; i >= 12; i--) {
    if ((rem >>> i) & 1) rem ^= 0x1F25 << (i - 12);
  }
  return rem;
}

function decodeAndVerifyQr({ size, version, modules }) {
  const at = (r, c) => modules[r * size + c];

  // 1. Read both copies of format info and verify BCH(15,5)
  let fmt1 = 0;
  for (let i = 0; i <= 5; i++) fmt1 |= at(8, i) << i;
  fmt1 |= at(8, 7) << 6;
  fmt1 |= at(8, 8) << 7;
  fmt1 |= at(7, 8) << 8;
  for (let i = 9; i < 15; i++) fmt1 |= at(14 - i, 8) << i;
  fmt1 ^= 0x5412;

  let fmt2 = 0;
  for (let i = 0; i < 8; i++) fmt2 |= at(8, size - 1 - i) << i;
  for (let i = 8; i < 15; i++) fmt2 |= at(size - 15 + i, 8) << i;
  fmt2 ^= 0x5412;

  expect(fmt1).toBe(fmt2);
  expect(bchFormatSyndrome(fmt1)).toBe(0);

  const ecFormatBits = (fmt1 >>> 13) & 3;
  const mask = (fmt1 >>> 10) & 7;
  const ecIndex = FORMAT_EC_MAP[ecFormatBits];

  // 2. Verify version info for version >= 7
  if (version >= 7) {
    let v1 = 0;
    let v2 = 0;
    for (let i = 0; i < 18; i++) {
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      v1 |= at(a, b) << i;
      v2 |= at(b, a) << i;
    }
    expect(v1).toBe(v2);
    expect(golayVersionSyndrome(v1)).toBe(0);
    expect(v1 >>> 12).toBe(version);
  }

  // 3. Mark function modules to read data+EC bits
  const isFunc = new Uint8Array(size * size);
  const markFinder = (top, left) => {
    for (let dy = -1; dy <= 7; dy++) {
      for (let dx = -1; dx <= 7; dx++) {
        const r = top + dy;
        const c = left + dx;
        if (r >= 0 && r < size && c >= 0 && c < size) isFunc[r * size + c] = 1;
      }
    }
  };
  markFinder(0, 0);
  markFinder(0, size - 7);
  markFinder(size - 7, 0);
  for (let i = 0; i < size; i++) {
    isFunc[6 * size + i] = 1;
    isFunc[i * size + 6] = 1;
  }
  const aligns = alignmentPositions(version);
  for (let i = 0; i < aligns.length; i++) {
    for (let j = 0; j < aligns.length; j++) {
      if ((i === 0 && j === 0) || (i === 0 && j === aligns.length - 1) || (i === aligns.length - 1 && j === 0)) continue;
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          isFunc[(aligns[i] + dy) * size + (aligns[j] + dx)] = 1;
        }
      }
    }
  }
  for (let i = 0; i <= 8; i++) {
    isFunc[8 * size + i] = 1;
    isFunc[i * size + 8] = 1;
  }
  for (let i = 0; i < 8; i++) {
    isFunc[8 * size + (size - 1 - i)] = 1;
    isFunc[(size - 1 - i) * size + 8] = 1;
  }
  if (version >= 7) {
    for (let i = 0; i < 18; i++) {
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      isFunc[a * size + b] = 1;
      isFunc[b * size + a] = 1;
    }
  }

  // 4. Read raw codewords in zigzag order
  const rawBits = [];
  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        const upward = ((right + 1) & 2) === 0;
        const r = upward ? size - 1 - vert : vert;
        if (!isFunc[r * size + c]) {
          rawBits.push(at(r, c) ^ (maskBit(mask, r, c) ? 1 : 0));
        }
      }
    }
  }

  const rawCodewordsCount = Math.floor(rawBits.length / 8);
  const raw = new Uint8Array(rawCodewordsCount);
  for (let i = 0; i < rawCodewordsCount * 8; i++) {
    raw[i >>> 3] |= rawBits[i] << (7 - (i & 7));
  }

  // 5. De-interleave blocks and verify Reed-Solomon syndromes == 0
  const numBlocks = NUM_ERROR_CORRECTION_BLOCKS[ecIndex][version];
  const blockEccLen = ECC_CODEWORDS_PER_BLOCK[ecIndex][version];
  const numShortBlocks = numBlocks - (rawCodewordsCount % numBlocks);
  const shortBlockLen = Math.floor(rawCodewordsCount / numBlocks);

  const blocks = Array.from({ length: numBlocks }, (_, i) => {
    const datLen = shortBlockLen - blockEccLen + (i < numShortBlocks ? 0 : 1);
    return { dat: new Uint8Array(datLen), ecc: new Uint8Array(blockEccLen) };
  });

  let k = 0;
  const maxDatLen = shortBlockLen - blockEccLen + (numShortBlocks < numBlocks ? 1 : 0);
  for (let i = 0; i < maxDatLen; i++) {
    for (let j = 0; j < numBlocks; j++) {
      if (i < blocks[j].dat.length) blocks[j].dat[i] = raw[k++];
    }
  }
  for (let i = 0; i < blockEccLen; i++) {
    for (let j = 0; j < numBlocks; j++) {
      blocks[j].ecc[i] = raw[k++];
    }
  }

  for (const b of blocks) {
    const full = new Uint8Array(b.dat.length + b.ecc.length);
    full.set(b.dat, 0);
    full.set(b.ecc, b.dat.length);
    const syn = evalPolySyndrome(full, blockEccLen);
    expect(syn.every(v => v === 0)).toBe(true);
  }

  // 6. Concatenate data bytes and decode Byte mode
  const totalData = blocks.reduce((s, b) => s + b.dat.length, 0);
  const data = new Uint8Array(totalData);
  let off = 0;
  for (const b of blocks) {
    data.set(b.dat, off);
    off += b.dat.length;
  }

  const readBits = (bitPos, count) => {
    let val = 0;
    for (let i = 0; i < count; i++) {
      const p = bitPos + i;
      val = (val << 1) | ((data[p >>> 3] >>> (7 - (p & 7))) & 1);
    }
    return val;
  };

  const mode = readBits(0, 4);
  expect(mode).toBe(0b0100);
  const ccBits = version <= 9 ? 8 : 16;
  const len = readBits(4, ccBits);
  const payload = new Uint8Array(len);
  for (let i = 0; i < len; i++) {
    payload[i] = readBits(4 + ccBits + i * 8, 8);
  }
  return new TextDecoder().decode(payload);
}

describe('QR Code encoder (src/lib/qrcode.js)', () => {
  it('places valid finder patterns, timing patterns, and dark module', () => {
    const qr = encodeQrMatrix('https://buy.stripe.com/00w6oGeq53dkdD2dza3oA1p', 'H');
    const { size, modules } = qr;
    const at = (r, c) => modules[r * size + c];

    // Check 7x7 finder cores at all 3 corners
    for (const [top, left] of [[0, 0], [0, size - 7], [size - 7, 0]]) {
      for (let dr = 0; dr < 7; dr++) {
        for (let dc = 0; dc < 7; dc++) {
          const dist = Math.max(Math.abs(dr - 3), Math.abs(dc - 3));
          expect(at(top + dr, left + dc)).toBe(dist === 2 ? 0 : 1);
        }
      }
    }

    // Timing patterns on row 6 and col 6
    for (let i = 8; i < size - 8; i++) {
      expect(at(6, i)).toBe(i % 2 === 0 ? 1 : 0);
      expect(at(i, 6)).toBe(i % 2 === 0 ? 1 : 0);
    }

    // Fixed dark module
    expect(at(size - 8, 8)).toBe(1);
  });

  it.each(['L', 'M', 'Q', 'H'])('round-trips short text with zero RS syndrome at level %s', (level) => {
    const qr = encodeQrMatrix('Hello, world!', level);
    expect(decodeAndVerifyQr(qr)).toBe('Hello, world!');
  });

  it('round-trips real Stripe payment links at levels H and M', () => {
    const stripeUrl = 'https://buy.stripe.com/00w6oGeq53dkdD2dza3oA1p';
    expect(decodeAndVerifyQr(encodeQrMatrix(stripeUrl, 'H'))).toBe(stripeUrl);
    expect(decodeAndVerifyQr(encodeQrMatrix(stripeUrl, 'M'))).toBe(stripeUrl);
  });

  it('round-trips long URLs (version >= 7 with Golay version info)', () => {
    const longUrl = 'https://buy.stripe.com/test_a1b2c3d4e5f6g7h8i9j0?amount=64.00&currency=CAD&book_id=un-fantastico-altrove&fair=montreal-art-book-fair-2026';
    const qr = encodeQrMatrix(longUrl, 'H');
    expect(qr.version).toBeGreaterThanOrEqual(7);
    expect(decodeAndVerifyQr(qr)).toBe(longUrl);
  });

  it('round-trips UTF-8 text accurately', () => {
    const text = 'https://buy.stripe.com/café-édition-€27';
    expect(decodeAndVerifyQr(encodeQrMatrix(text, 'M'))).toBe(text);
  });

  it('renderQrCode clears container and appends a sized <canvas>', () => {
    const box = document.createElement('div');
    box.innerHTML = '<span>stale</span>';
    const canvas = renderQrCode(box, {
      text: 'https://buy.stripe.com/00w6oGeq53dkdD2dza3oA1p',
      width: 168,
      height: 168,
      correctLevel: 'H',
    });
    expect(box.children).toHaveLength(1);
    expect(box.firstElementChild).toBe(canvas);
    expect(canvas.tagName).toBe('CANVAS');
    expect(canvas.width).toBe(168);
    expect(canvas.height).toBe(168);
  });

  it('qrToSvg produces a self-contained crisp <svg> with matching viewBox', () => {
    const svg = qrToSvg('https://buy.stripe.com/00w6oGeq53dkdD2dza3oA1p', {
      size: 160,
      colorDark: '#1c1814',
      colorLight: '#ffffff',
      correctLevel: 'M',
    });
    expect(svg).toContain('<svg xmlns="http://www.w3.org/2000/svg" width="160" height="160"');
    expect(svg).toContain('shape-rendering="crispEdges"');
    expect(svg).toContain('<rect ');
    expect(svg).toContain('<path d="M');
  });
});

describe('QR Codes tab integration', () => {
  it('renders a <canvas> for every linked book and never shows "QR library not ready"', async () => {
    const app = await loadApp({
      books: [
        makeBook({ id: 'linked-1', title: 'Un Fantastico Altrove', stripeLink: 'https://buy.stripe.com/00w6oGeq53dkdD2dza3oA1p' }),
        makeBook({ id: 'linked-2', title: 'The Hound', stripeLink: 'https://buy.stripe.com/afa8wRosx6noexVetsfEk03' }),
        makeBook({ id: 'unlinked', title: 'No Link Book' }),
      ],
    });

    app.window.switchTab('qrcodes');
    await app.settle();

    expect(document.body.textContent).not.toContain('QR library not ready');
    expect(document.querySelector('#qr-all-linked-1 canvas')).not.toBeNull();
    expect(document.querySelector('#qr-all-linked-2 canvas')).not.toBeNull();
    expect(document.querySelector('#qr-all-unlinked')).toBeNull();
  }, 30000);
});
