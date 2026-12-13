/**
 * Minimal standard-compliant QR Code (Byte mode, EC Level L, Versions 4-5) SVG generator.
 * Generates scannable UPI payment QR codes with zero external dependencies.
 */

const GF_EXP = new Uint8Array(512);
const GF_LOG = new Uint8Array(256);

(() => {
  let x = 1;
  for (let i = 0; i < 255; i += 1) {
    GF_EXP[i] = x;
    GF_LOG[x] = i;
    x <<= 1;
    if (x & 0x100) x ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) {
    GF_EXP[i] = GF_EXP[i - 255];
  }
})();

function gfMul(a, b) {
  if (a === 0 || b === 0) return 0;
  return GF_EXP[GF_LOG[a] + GF_LOG[b]];
}

function rsGeneratorPoly(degree) {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array(poly.length + 1).fill(0);
    const factor = GF_EXP[i];
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j];
      next[j + 1] ^= gfMul(poly[j], factor);
    }
    poly = next;
  }
  return poly;
}

function rsComputeEcc(data, eccCount) {
  const gen = rsGeneratorPoly(eccCount);
  const res = new Uint8Array(data.length + eccCount);
  res.set(data);
  for (let i = 0; i < data.length; i += 1) {
    const coef = res[i];
    if (coef !== 0) {
      for (let j = 0; j < gen.length; j += 1) {
        res[i + j] ^= gfMul(gen[j], coef);
      }
    }
  }
  return res.slice(data.length);
}

const VERSIONS = [
  { version: 4, size: 33, dataCodewords: 80, eccCodewords: 20, align: [6, 26] },
  { version: 5, size: 37, dataCodewords: 108, eccCodewords: 26, align: [6, 30] },
];

function encodeBytes(text) {
  const utf8 = new TextEncoder().encode(text);
  const spec = VERSIONS.find((v) => utf8.length <= v.dataCodewords - 2) || VERSIONS[VERSIONS.length - 1];
  const bytes = utf8.slice(0, spec.dataCodewords - 2);

  const bits = [];
  const pushBits = (val, len) => {
    for (let i = len - 1; i >= 0; i -= 1) {
      bits.push((val >>> i) & 1);
    }
  };

  // Mode: Byte (0100), Length: 8 bits (for versions 1..9)
  pushBits(0b0100, 4);
  pushBits(bytes.length, 8);
  for (const b of bytes) pushBits(b, 8);

  const maxBits = spec.dataCodewords * 8;
  const termLen = Math.min(4, maxBits - bits.length);
  pushBits(0, termLen);
  while (bits.length % 8 !== 0) bits.push(0);

  const data = [];
  for (let i = 0; i < bits.length; i += 8) {
    let val = 0;
    for (let j = 0; j < 8; j += 1) val = (val << 1) | bits[i + j];
    data.push(val);
  }

  let padToggle = 0;
  while (data.length < spec.dataCodewords) {
    data.push(padToggle === 0 ? 0xec : 0x11);
    padToggle ^= 1;
  }

  const ecc = rsComputeEcc(Uint8Array.from(data), spec.eccCodewords);
  const allCodewords = [...data, ...ecc];
  const allBits = [];
  for (const cw of allCodewords) {
    for (let b = 7; b >= 0; b -= 1) {
      allBits.push((cw >>> b) & 1);
    }
  }
  // Remainder bits: Version 4 has 7, Version 5 has 7
  for (let i = 0; i < 7; i += 1) allBits.push(0);

  return { spec, allBits };
}

function formatInfoBits(mask) {
  // EC Level L = 01
  const data = (0b01 << 3) | mask;
  let rem = data << 10;
  const gen = 0b10100110111;
  for (let i = 14; i >= 10; i -= 1) {
    if ((rem >>> i) & 1) rem ^= gen << (i - 10);
  }
  return ((data << 10) | rem) ^ 0b101010000010010;
}

export function generateQrMatrix(text) {
  const { spec, allBits } = encodeBytes(text);
  const n = spec.size;
  const grid = Array.from({ length: n }, () => new Int8Array(n).fill(-1));
  const reserved = Array.from({ length: n }, () => new Uint8Array(n));

  const setModule = (r, c, val, isFunc = true) => {
    if (r < 0 || r >= n || c < 0 || c >= n) return;
    grid[r][c] = val ? 1 : 0;
    if (isFunc) reserved[r][c] = 1;
  };

  const drawFinder = (top, left) => {
    for (let r = -1; r <= 7; r += 1) {
      for (let c = -1; c <= 7; c += 1) {
        const rr = top + r;
        const cc = left + c;
        if (rr < 0 || rr >= n || cc < 0 || cc >= n) continue;
        const inOuter = r >= 0 && r <= 6 && c >= 0 && c <= 6;
        const isBorder = r === 0 || r === 6 || c === 0 || c === 6;
        const isCenter = r >= 2 && r <= 4 && c >= 2 && c <= 4;
        setModule(rr, cc, inOuter && (isBorder || isCenter), true);
      }
    }
  };

  drawFinder(0, 0);
  drawFinder(0, n - 7);
  drawFinder(n - 7, 0);

  // Alignment pattern
  const center = spec.align[1];
  for (let r = -2; r <= 2; r += 1) {
    for (let c = -2; c <= 2; c += 1) {
      const dark = Math.max(Math.abs(r), Math.abs(c)) !== 1;
      setModule(center + r, center + c, dark, true);
    }
  }

  // Timing patterns
  for (let i = 8; i < n - 8; i += 1) {
    if (!reserved[6][i]) setModule(6, i, i % 2 === 0, true);
    if (!reserved[i][6]) setModule(i, 6, i % 2 === 0, true);
  }

  // Dark module & reserve format info strips
  setModule(n - 8, 8, 1, true);
  for (let i = 0; i < 9; i += 1) {
    if (!reserved[8][i]) reserved[8][i] = 1;
    if (!reserved[i][8]) reserved[i][8] = 1;
  }
  for (let i = n - 8; i < n; i += 1) {
    reserved[8][i] = 1;
    reserved[i][8] = 1;
  }

  // Place data bits in zigzag
  let bitIdx = 0;
  let upward = true;
  for (let col = n - 1; col >= 1; col -= 2) {
    if (col === 6) col -= 1;
    for (let step = 0; step < n; step += 1) {
      const r = upward ? n - 1 - step : step;
      for (let dc = 0; dc < 2; dc += 1) {
        const c = col - dc;
        if (!reserved[r][c]) {
          const rawBit = bitIdx < allBits.length ? allBits[bitIdx] : 0;
          bitIdx += 1;
          // Mask 2: (c % 3 === 0)
          const masked = rawBit ^ (c % 3 === 0 ? 1 : 0);
          grid[r][c] = masked;
        }
      }
    }
    upward = !upward;
  }

  // Write format bits for mask 2
  const fmt = formatInfoBits(2);
  for (let i = 0; i < 15; i += 1) {
    const bit = (fmt >>> i) & 1;
    if (i < 6) setModule(8, i, bit, true);
    else if (i < 8) setModule(8, i + 1, bit, true);
    else setModule(8, n - 15 + i, bit, true);

    if (i < 8) setModule(n - 1 - i, 8, bit, true);
    else if (i < 9) setModule(15 - i, 8, bit, true);
    else setModule(14 - i, 8, bit, true);
  }

  return grid;
}

/**
 * Render an inline SVG QR code string for a UPI payment URI.
 * @param {string} text
 * @param {number} [sizePx=184]
 */
export function renderQrSvg(text, sizePx = 184) {
  const matrix = generateQrMatrix(text);
  const n = matrix.length;
  const quiet = 4;
  const viewSize = n + quiet * 2;
  let pathData = '';
  for (let r = 0; r < n; r += 1) {
    for (let c = 0; c < n; c += 1) {
      if (matrix[r][c] === 1) {
        pathData += `M${c + quiet},${r + quiet}h1v1h-1z`;
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${viewSize} ${viewSize}" width="${sizePx}" height="${sizePx}" role="img" aria-label="Official UPI QR Code"><rect width="${viewSize}" height="${viewSize}" fill="#ffffff" rx="2"/><path d="${pathData}" fill="#0f172a"/></svg>`;
}
