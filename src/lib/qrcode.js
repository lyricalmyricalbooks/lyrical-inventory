// Zero-dependency ISO/IEC 18004 QR Code encoder (Byte mode, UTF-8, versions 1–40).
// Replaces the external cdnjs qrcode.min.js script so QR codes render offline
// and never fail with "QR library not ready".

const EC_LEVEL_INDEX = { L: 0, M: 1, Q: 2, H: 3 };
const EC_FORMAT_BITS = { L: 1, M: 0, Q: 3, H: 2 };

// Error-correction codewords per block for [ecIndex][version] (version 1..40).
const ECC_CODEWORDS_PER_BLOCK = [
  [0, 7, 10, 15, 20, 26, 18, 20, 24, 30, 18, 20, 24, 26, 30, 22, 24, 28, 30, 28, 28, 28, 28, 30, 30, 26, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  [0, 10, 16, 26, 18, 24, 16, 18, 22, 22, 26, 30, 22, 22, 24, 24, 28, 28, 26, 26, 26, 26, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28, 28],
  [0, 13, 22, 18, 26, 18, 24, 18, 22, 20, 24, 28, 26, 24, 20, 30, 24, 28, 28, 26, 30, 28, 30, 30, 30, 30, 28, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
  [0, 17, 28, 22, 16, 22, 28, 26, 26, 24, 28, 24, 28, 22, 24, 24, 30, 28, 28, 26, 28, 30, 24, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30, 30],
];

// Number of error-correction blocks for [ecIndex][version] (version 1..40).
const NUM_ERROR_CORRECTION_BLOCKS = [
  [0, 1, 1, 1, 1, 1, 2, 2, 2, 2, 4, 4, 4, 4, 4, 6, 6, 6, 6, 7, 8, 8, 9, 9, 10, 12, 12, 12, 13, 14, 15, 16, 17, 18, 19, 19, 20, 21, 22, 24, 25],
  [0, 1, 1, 1, 2, 2, 4, 4, 4, 5, 5, 5, 8, 9, 9, 10, 10, 11, 13, 14, 16, 17, 17, 18, 20, 21, 23, 25, 26, 28, 29, 31, 33, 35, 37, 38, 40, 43, 45, 47, 49],
  [0, 1, 1, 2, 2, 4, 4, 6, 6, 8, 8, 8, 10, 12, 16, 12, 17, 16, 18, 21, 20, 23, 23, 25, 27, 29, 34, 34, 35, 38, 40, 43, 45, 48, 51, 53, 56, 59, 62, 65, 68],
  [0, 1, 1, 2, 4, 4, 4, 5, 6, 8, 8, 11, 11, 16, 16, 18, 16, 19, 21, 25, 25, 25, 34, 30, 32, 35, 37, 40, 42, 45, 48, 51, 54, 57, 60, 63, 66, 70, 74, 77, 81],
];

const textEncoder = new TextEncoder();

function normalizeEcLevel(level) {
  const key = String(level || 'M').toUpperCase();
  if (!(key in EC_LEVEL_INDEX)) {
    throw new Error(`Unsupported QR error correction level: ${level}`);
  }
  return key;
}

function getNumRawDataModules(version) {
  let result = (16 * version + 128) * version + 64;
  if (version >= 2) {
    const numAlign = Math.floor(version / 7) + 2;
    result -= (25 * numAlign - 10) * numAlign - 55;
    if (version >= 7) result -= 36;
  }
  return result;
}

function getNumDataCodewords(version, ecIndex) {
  return Math.floor(getNumRawDataModules(version) / 8)
    - ECC_CODEWORDS_PER_BLOCK[ecIndex][version] * NUM_ERROR_CORRECTION_BLOCKS[ecIndex][version];
}

function getAlignmentPatternPositions(version) {
  if (version === 1) return [];
  const numAlign = Math.floor(version / 7) + 2;
  const step = version === 32 ? 26 : Math.ceil((version * 4 + 4) / (numAlign * 2 - 2)) * 2;
  const result = [6];
  for (let pos = version * 4 + 10; result.length < numAlign; pos -= step) {
    result.splice(1, 0, pos);
  }
  return result;
}

// GF(256) multiplication with primitive polynomial x^8 + x^4 + x^3 + x^2 + 1 (0x11D).
function gfMultiply(x, y) {
  let z = 0;
  for (let i = 7; i >= 0; i--) {
    z = (z << 1) ^ ((z >>> 7) * 0x11D);
    z ^= ((y >>> i) & 1) * x;
  }
  return z;
}

function computeRsDivisor(degree) {
  const result = new Uint8Array(degree);
  result[degree - 1] = 1;
  let root = 1;
  for (let i = 0; i < degree; i++) {
    for (let j = 0; j < degree; j++) {
      result[j] = gfMultiply(result[j], root);
      if (j + 1 < degree) result[j] ^= result[j + 1];
    }
    root = gfMultiply(root, 0x02);
  }
  return result;
}

function computeRsRemainder(data, divisor) {
  const result = new Uint8Array(divisor.length);
  for (let i = 0; i < data.length; i++) {
    const factor = data[i] ^ result[0];
    result.copyWithin(0, 1);
    result[result.length - 1] = 0;
    for (let j = 0; j < divisor.length; j++) {
      result[j] ^= gfMultiply(divisor[j], factor);
    }
  }
  return result;
}

function appendBits(val, len, outBits) {
  for (let i = len - 1; i >= 0; i--) {
    outBits.push((val >>> i) & 1);
  }
}

function encodeDataCodewords(bytes, version, ecIndex) {
  const dataCapacityBytes = getNumDataCodewords(version, ecIndex);
  const capacityBits = dataCapacityBytes * 8;
  const ccBits = version <= 9 ? 8 : 16;
  const bits = [];

  // Byte mode indicator: 0100
  appendBits(0b0100, 4, bits);
  appendBits(bytes.length, ccBits, bits);
  for (let i = 0; i < bytes.length; i++) {
    appendBits(bytes[i], 8, bits);
  }

  // Terminator (up to 4 zero bits) and byte-boundary padding.
  const termLen = Math.min(4, capacityBits - bits.length);
  for (let i = 0; i < termLen; i++) bits.push(0);
  while (bits.length % 8 !== 0) bits.push(0);

  // Pad codewords alternating 0xEC and 0x11.
  let padByte = 0xEC;
  while (bits.length < capacityBits) {
    appendBits(padByte, 8, bits);
    padByte = padByte === 0xEC ? 0x11 : 0xEC;
  }

  const dataCodewords = new Uint8Array(dataCapacityBytes);
  for (let i = 0; i < bits.length; i++) {
    dataCodewords[i >>> 3] |= bits[i] << (7 - (i & 7));
  }
  return dataCodewords;
}

function addEccAndInterleave(data, version, ecIndex) {
  const numBlocks = NUM_ERROR_CORRECTION_BLOCKS[ecIndex][version];
  const blockEccLen = ECC_CODEWORDS_PER_BLOCK[ecIndex][version];
  const rawCodewords = Math.floor(getNumRawDataModules(version) / 8);
  const numShortBlocks = numBlocks - (rawCodewords % numBlocks);
  const shortBlockLen = Math.floor(rawCodewords / numBlocks);

  const rsDiv = computeRsDivisor(blockEccLen);
  const blocks = [];
  let offset = 0;
  for (let i = 0; i < numBlocks; i++) {
    const datLen = shortBlockLen - blockEccLen + (i < numShortBlocks ? 0 : 1);
    const dat = data.subarray(offset, offset + datLen);
    offset += datLen;
    const ecc = computeRsRemainder(dat, rsDiv);
    const block = new Uint8Array(shortBlockLen + 1);
    block.set(dat, 0);
    // For short blocks, ecc starts at shortBlockLen - blockEccLen, leaving
    // index shortBlockLen unused; we read shortBlockLen - blockEccLen for
    // short blocks' data and then ecc from `datLen`.
    blocks.push({ dat, ecc });
  }

  const result = new Uint8Array(rawCodewords);
  let k = 0;
  const maxDatLen = shortBlockLen - blockEccLen + (numShortBlocks < numBlocks ? 1 : 0);
  for (let i = 0; i < maxDatLen; i++) {
    for (let j = 0; j < numBlocks; j++) {
      if (i < blocks[j].dat.length) {
        result[k++] = blocks[j].dat[i];
      }
    }
  }
  for (let i = 0; i < blockEccLen; i++) {
    for (let j = 0; j < numBlocks; j++) {
      result[k++] = blocks[j].ecc[i];
    }
  }
  return result;
}

function createMatrixBuilder(version) {
  const size = version * 4 + 17;
  const modules = new Uint8Array(size * size);
  const isFunction = new Uint8Array(size * size);

  function setFunc(r, c, dark) {
    const idx = r * size + c;
    modules[idx] = dark ? 1 : 0;
    isFunction[idx] = 1;
  }

  function drawFinderPattern(top, left) {
    for (let dy = -1; dy <= 7; dy++) {
      const r = top + dy;
      if (r < 0 || r >= size) continue;
      for (let dx = -1; dx <= 7; dx++) {
        const c = left + dx;
        if (c < 0 || c >= size) continue;
        const dist = Math.max(Math.abs(dx - 3), Math.abs(dy - 3));
        setFunc(r, c, dist !== 2 && dist !== 4);
      }
    }
  }

  function drawAlignmentPattern(centerR, centerC) {
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        setFunc(centerR + dy, centerC + dx, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
      }
    }
  }

  // Timing patterns
  for (let i = 0; i < size; i++) {
    setFunc(6, i, i % 2 === 0);
    setFunc(i, 6, i % 2 === 0);
  }

  // Finder patterns + separators
  drawFinderPattern(0, 0);
  drawFinderPattern(0, size - 7);
  drawFinderPattern(size - 7, 0);

  // Alignment patterns
  const alignPos = getAlignmentPatternPositions(version);
  for (let i = 0; i < alignPos.length; i++) {
    for (let j = 0; j < alignPos.length; j++) {
      if ((i === 0 && j === 0)
        || (i === 0 && j === alignPos.length - 1)
        || (i === alignPos.length - 1 && j === 0)) {
        continue;
      }
      drawAlignmentPattern(alignPos[i], alignPos[j]);
    }
  }

  // Reserve format info (and dark module)
  for (let i = 0; i <= 5; i++) setFunc(8, i, false);
  setFunc(8, 7, false);
  setFunc(8, 8, false);
  setFunc(7, 8, false);
  for (let i = 9; i < 15; i++) setFunc(14 - i, 8, false);
  for (let i = 0; i < 8; i++) setFunc(8, size - 1 - i, false);
  for (let i = 8; i < 15; i++) setFunc(size - 15 + i, 8, false);
  setFunc(size - 8, 8, true);

  // Reserve version info (version >= 7)
  if (version >= 7) {
    for (let i = 0; i < 18; i++) {
      const a = Math.floor(i / 3);
      const b = size - 11 + (i % 3);
      setFunc(a, b, false);
      setFunc(b, a, false);
    }
  }

  return { size, modules, isFunction, setFunc };
}

function drawCodewords(builder, allCodewords) {
  const { size, modules, isFunction } = builder;
  let bitIndex = 0;
  const totalBits = allCodewords.length * 8;

  for (let right = size - 1; right >= 1; right -= 2) {
    if (right === 6) right = 5;
    for (let vert = 0; vert < size; vert++) {
      for (let j = 0; j < 2; j++) {
        const c = right - j;
        const upward = ((right + 1) & 2) === 0;
        const r = upward ? size - 1 - vert : vert;
        const idx = r * size + c;
        if (!isFunction[idx] && bitIndex < totalBits) {
          modules[idx] = (allCodewords[bitIndex >>> 3] >>> (7 - (bitIndex & 7))) & 1;
          bitIndex++;
        }
      }
    }
  }
}

function maskCondition(mask, r, c) {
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

function applyMask(builder, mask) {
  const { size, modules, isFunction } = builder;
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      const idx = r * size + c;
      if (!isFunction[idx] && maskCondition(mask, r, c)) {
        modules[idx] ^= 1;
      }
    }
  }
}

function writeFormatInfo(builder, ecLevel, mask) {
  const { size, setFunc } = builder;
  const data = (EC_FORMAT_BITS[ecLevel] << 3) | mask;
  let rem = data;
  for (let i = 0; i < 10; i++) {
    rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  }
  const bits = ((data << 10) | rem) ^ 0x5412;

  for (let i = 0; i <= 5; i++) setFunc(8, i, ((bits >>> i) & 1) !== 0);
  setFunc(8, 7, ((bits >>> 6) & 1) !== 0);
  setFunc(8, 8, ((bits >>> 7) & 1) !== 0);
  setFunc(7, 8, ((bits >>> 8) & 1) !== 0);
  for (let i = 9; i < 15; i++) setFunc(14 - i, 8, ((bits >>> i) & 1) !== 0);

  for (let i = 0; i < 8; i++) setFunc(8, size - 1 - i, ((bits >>> i) & 1) !== 0);
  for (let i = 8; i < 15; i++) setFunc(size - 15 + i, 8, ((bits >>> i) & 1) !== 0);
  setFunc(size - 8, 8, true);
}

function writeVersionInfo(builder, version) {
  if (version < 7) return;
  const { size, setFunc } = builder;
  let rem = version;
  for (let i = 0; i < 12; i++) {
    rem = (rem << 1) ^ ((rem >>> 11) * 0x1F25);
  }
  const bits = (version << 12) | rem;
  for (let i = 0; i < 18; i++) {
    const bit = ((bits >>> i) & 1) !== 0;
    const a = Math.floor(i / 3);
    const b = size - 11 + (i % 3);
    setFunc(a, b, bit);
    setFunc(b, a, bit);
  }
}

function finderPenaltyCountPatterns(runHistory) {
  const n = runHistory[1];
  const core = n > 0
    && runHistory[2] === n
    && runHistory[3] === n * 3
    && runHistory[4] === n
    && runHistory[5] === n;
  return (core && runHistory[0] >= n * 4 && runHistory[6] >= n ? 1 : 0)
    + (core && runHistory[6] >= n * 4 && runHistory[0] >= n ? 1 : 0);
}

function finderPenaltyAddHistory(currentRunLength, runHistory, size) {
  if (runHistory[0] === 0) currentRunLength += size;
  runHistory.pop();
  runHistory.unshift(currentRunLength);
}

function computePenaltyScore(builder) {
  const { size, modules } = builder;
  let result = 0;

  // N1 + N3 horizontal
  for (let r = 0; r < size; r++) {
    let runColor = 0;
    let runX = 0;
    const runHistory = [0, 0, 0, 0, 0, 0, 0];
    for (let c = 0; c < size; c++) {
      const color = modules[r * size + c];
      if (color === runColor) {
        runX++;
        if (runX === 5) result += 3;
        else if (runX > 5) result += 1;
      } else {
        finderPenaltyAddHistory(runX, runHistory, size);
        if (runColor === 0) result += finderPenaltyCountPatterns(runHistory) * 40;
        runColor = color;
        runX = 1;
      }
    }
    finderPenaltyAddHistory(runX, runHistory, size);
    if (runColor === 0) result += finderPenaltyCountPatterns(runHistory) * 40;
  }

  // N1 + N3 vertical
  for (let c = 0; c < size; c++) {
    let runColor = 0;
    let runY = 0;
    const runHistory = [0, 0, 0, 0, 0, 0, 0];
    for (let r = 0; r < size; r++) {
      const color = modules[r * size + c];
      if (color === runColor) {
        runY++;
        if (runY === 5) result += 3;
        else if (runY > 5) result += 1;
      } else {
        finderPenaltyAddHistory(runY, runHistory, size);
        if (runColor === 0) result += finderPenaltyCountPatterns(runHistory) * 40;
        runColor = color;
        runY = 1;
      }
    }
    finderPenaltyAddHistory(runY, runHistory, size);
    if (runColor === 0) result += finderPenaltyCountPatterns(runHistory) * 40;
  }

  // N2: 2x2 same-color blocks
  for (let r = 0; r < size - 1; r++) {
    for (let c = 0; c < size - 1; c++) {
      const color = modules[r * size + c];
      if (color === modules[r * size + c + 1]
        && color === modules[(r + 1) * size + c]
        && color === modules[(r + 1) * size + c + 1]) {
        result += 3;
      }
    }
  }

  // N4: dark/light balance
  let dark = 0;
  for (let i = 0; i < modules.length; i++) dark += modules[i];
  const total = size * size;
  const k = Math.ceil(Math.abs(dark * 20 - total * 10) / total) - 1;
  result += Math.max(0, k) * 10;

  return result;
}

/**
 * Encodes UTF-8 text into a QR Code module matrix.
 * @param {string} text
 * @param {'L'|'M'|'Q'|'H'} [ecLevel='M']
 * @returns {{ size: number, version: number, ecLevel: string, mask: number, modules: Uint8Array }}
 */
export function encodeQrMatrix(text, ecLevel = 'M') {
  const ec = normalizeEcLevel(ecLevel);
  const ecIndex = EC_LEVEL_INDEX[ec];
  const bytes = textEncoder.encode(String(text ?? ''));

  let version = 0;
  for (let v = 1; v <= 40; v++) {
    const ccBits = v <= 9 ? 8 : 16;
    const requiredBits = 4 + ccBits + bytes.length * 8;
    if (requiredBits <= getNumDataCodewords(v, ecIndex) * 8) {
      version = v;
      break;
    }
  }
  if (!version) {
    throw new Error('Data too long to encode in a QR code');
  }

  const dataCodewords = encodeDataCodewords(bytes, version, ecIndex);
  const allCodewords = addEccAndInterleave(dataCodewords, version, ecIndex);

  const builder = createMatrixBuilder(version);
  drawCodewords(builder, allCodewords);
  writeVersionInfo(builder, version);

  let bestMask = 0;
  let bestPenalty = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    applyMask(builder, mask);
    writeFormatInfo(builder, ec, mask);
    const penalty = computePenaltyScore(builder);
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestMask = mask;
    }
    applyMask(builder, mask);
  }

  applyMask(builder, bestMask);
  writeFormatInfo(builder, ec, bestMask);

  return {
    size: builder.size,
    version,
    ecLevel: ec,
    mask: bestMask,
    modules: builder.modules,
  };
}

/**
 * Renders a QR code into a container as a crisp <canvas> (suitable for both
 * on-screen display and `canvas.toDataURL('image/png')` downloads).
 * @param {Element} container
 * @param {{ text?: string, width?: number, height?: number, colorDark?: string, colorLight?: string, correctLevel?: 'L' | 'M' | 'Q' | 'H', quietZone?: number }} [options]
 */
export function renderQrCode(container, {
  text,
  width = 168,
  height = width,
  colorDark = '#000000',
  colorLight = '#ffffff',
  correctLevel = 'H',
  quietZone = 2,
} = {}) {
  const { size, modules } = encodeQrMatrix(text, correctLevel);
  const total = size + quietZone * 2;

  container.innerHTML = '';
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  canvas.style.display = 'block';
  canvas.style.width = `${width}px`;
  canvas.style.height = `${height}px`;
  canvas.style.imageRendering = 'pixelated';
  canvas.setAttribute('aria-label', 'Payment QR code');

  const ctx = canvas.getContext ? canvas.getContext('2d') : null;
  if (ctx) {
    ctx.fillStyle = colorLight;
    ctx.fillRect(0, 0, width, height);
    ctx.fillStyle = colorDark;
    for (let r = 0; r < size; r++) {
      const y0 = Math.round(((r + quietZone) * height) / total);
      const y1 = Math.round(((r + quietZone + 1) * height) / total);
      for (let c = 0; c < size; c++) {
        if (!modules[r * size + c]) continue;
        const x0 = Math.round(((c + quietZone) * width) / total);
        const x1 = Math.round(((c + quietZone + 1) * width) / total);
        ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
      }
    }
  }

  container.appendChild(canvas);
  return canvas;
}

/**
 * Returns a self-contained crisp inline <svg> string for printable sheets.
 * @param {string} text
 * @param {{ size?: number, colorDark?: string, colorLight?: string, correctLevel?: 'L' | 'M' | 'Q' | 'H', quietZone?: number }} [options]
 */
export function qrToSvg(text, {
  size = 168,
  colorDark = '#000000',
  colorLight = '#ffffff',
  correctLevel = 'M',
  quietZone = 2,
} = {}) {
  const { size: matrixSize, modules } = encodeQrMatrix(text, correctLevel);
  const total = matrixSize + quietZone * 2;
  const parts = [];
  for (let r = 0; r < matrixSize; r++) {
    for (let c = 0; c < matrixSize; c++) {
      if (modules[r * matrixSize + c]) {
        parts.push(`M${c + quietZone},${r + quietZone}h1v1h-1z`);
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges" role="img" aria-label="Payment QR code"><rect width="${total}" height="${total}" fill="${colorLight}"/><path d="${parts.join('')}" fill="${colorDark}"/></svg>`;
}
