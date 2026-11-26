// Zero-dependency ISO/IEC 18004 QR Code generator (Byte mode, ECC Level L, versions 1-5, up to 106 UTF-8 bytes).
// Shared by both Node (terminal QR) and the browser UI (SVG QR).

const VERSIONS = [
  null,
  { size: 21, data: 19, ec: 7, align: [] },
  { size: 25, data: 34, ec: 10, align: [6, 18] },
  { size: 29, data: 55, ec: 15, align: [6, 22] },
  { size: 33, data: 80, ec: 20, align: [6, 26] },
  { size: 37, data: 108, ec: 26, align: [6, 30] },
];

// GF(256) with primitive polynomial 0x11d
const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x;
  EXP[i + 255] = x;
  LOG[x] = i;
  x = (x << 1) ^ (x & 0x80 ? 0x11d : 0);
}
const gfMul = (a, b) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

function rsEncode(data, ecLen) {
  let gen = [1];
  for (let i = 0; i < ecLen; i++) {
    const next = new Array(gen.length + 1).fill(0);
    for (let j = 0; j < gen.length; j++) {
      next[j] ^= gen[j];
      next[j + 1] ^= gfMul(gen[j], EXP[i]);
    }
    gen = next;
  }
  const rem = new Uint8Array(ecLen);
  for (const b of data) {
    const f = b ^ rem[0];
    rem.copyWithin(0, 1);
    rem[ecLen - 1] = 0;
    if (f) for (let j = 0; j < ecLen; j++) rem[j] ^= gfMul(gen[j + 1], f);
  }
  return rem;
}

function encodeData(bytes, dataCap) {
  const bits = [];
  const push = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >> i) & 1); };
  push(0b0100, 4); // Byte mode
  push(bytes.length, 8);
  for (const b of bytes) push(b, 8);
  const maxBits = dataCap * 8;
  for (let i = 0; i < 4 && bits.length < maxBits; i++) bits.push(0);
  while (bits.length % 8) bits.push(0);
  const out = new Uint8Array(dataCap);
  let idx = 0;
  for (let i = 0; i < bits.length; i += 8) {
    let v = 0;
    for (let j = 0; j < 8; j++) v = (v << 1) | bits[i + j];
    out[idx++] = v;
  }
  for (let pad = 0; idx < dataCap; pad++) out[idx++] = pad % 2 === 0 ? 0xec : 0x11;
  return out;
}

const MASKS = [
  (r, c) => (r + c) % 2 === 0,
  (r) => r % 2 === 0,
  (_, c) => c % 3 === 0,
  (r, c) => (r + c) % 3 === 0,
  (r, c) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0,
  (r, c) => ((r * c) % 2) + ((r * c) % 3) === 0,
  (r, c) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0,
  (r, c) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0,
];

function formatBits(mask) {
  const data = (0b01 << 3) | mask; // ECC Level L = 01
  let d = data << 10;
  for (let i = 4; i >= 0; i--) if (d & (1 << (i + 10))) d ^= 0x537 << i;
  return ((data << 10) | d) ^ 0x5412;
}

function penalty(m) {
  const n = m.length;
  let score = 0;
  for (let r = 0; r < n; r++) {
    let runR = 1, runC = 1;
    for (let c = 1; c < n; c++) {
      if (m[r][c] === m[r][c - 1]) runR++; else { if (runR >= 5) score += runR - 2; runR = 1; }
      if (m[c][r] === m[c - 1][r]) runC++; else { if (runC >= 5) score += runC - 2; runC = 1; }
    }
    if (runR >= 5) score += runR - 2;
    if (runC >= 5) score += runC - 2;
  }
  for (let r = 0; r < n - 1; r++) {
    for (let c = 0; c < n - 1; c++) {
      const v = m[r][c];
      if (v === m[r][c + 1] && v === m[r + 1][c] && v === m[r + 1][c + 1]) score += 3;
    }
  }
  let dark = 0;
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (m[r][c]) dark++;
  score += Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5) * 10;
  return score;
}

export function qrMatrix(text) {
  const bytes = new TextEncoder().encode(String(text));
  const ver = VERSIONS.find((v) => v && bytes.length <= v.data - 2);
  if (!ver) throw new Error(`QR payload too long (${bytes.length} bytes, max 106)`);
  const { size, data: dataCap, ec, align } = ver;

  const data = encodeData(bytes, dataCap);
  const ecc = rsEncode(data, ec);
  const codewords = new Uint8Array(data.length + ecc.length);
  codewords.set(data, 0);
  codewords.set(ecc, data.length);

  const base = Array.from({ length: size }, () => new Uint8Array(size));
  const fn = Array.from({ length: size }, () => new Uint8Array(size));
  const setFn = (r, c, v) => {
    if (r >= 0 && r < size && c >= 0 && c < size) { base[r][c] = v ? 1 : 0; fn[r][c] = 1; }
  };

  // Finder patterns + separators
  for (const [r0, c0] of [[0, 0], [0, size - 7], [size - 7, 0]]) {
    for (let dr = -1; dr <= 7; dr++) {
      for (let dc = -1; dc <= 7; dc++) {
        const inside = dr >= 0 && dr <= 6 && dc >= 0 && dc <= 6;
        const dark = inside && (dr === 0 || dr === 6 || dc === 0 || dc === 6 || (dr >= 2 && dr <= 4 && dc >= 2 && dc <= 4));
        setFn(r0 + dr, c0 + dc, dark);
      }
    }
  }
  // Alignment patterns
  for (const r of align) {
    for (const c of align) {
      if (fn[r][c]) continue;
      for (let dr = -2; dr <= 2; dr++) {
        for (let dc = -2; dc <= 2; dc++) {
          setFn(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
        }
      }
    }
  }
  // Timing patterns
  for (let i = 8; i < size - 8; i++) {
    setFn(6, i, i % 2 === 0);
    setFn(i, 6, i % 2 === 0);
  }
  // Reserve format info (skipping row 6 / col 6 timing pattern) + dark module
  for (let i = 0; i <= 8; i++) if (i !== 6) { setFn(8, i, 0); setFn(i, 8, 0); }
  for (let i = 0; i < 8; i++) { setFn(8, size - 1 - i, 0); setFn(size - 1 - i, 8, 0); }
  setFn(size - 8, 8, 1);

  // Place data + ECC bits in zigzag columns
  let bitIdx = 0;
  const totalBits = codewords.length * 8;
  for (let right = size - 1, up = true; right >= 1; right -= 2, up = !up) {
    if (right === 6) right = 5;
    for (let i = 0; i < size; i++) {
      const r = up ? size - 1 - i : i;
      for (let dx = 0; dx < 2; dx++) {
        const c = right - dx;
        if (fn[r][c]) continue;
        const bit = bitIdx < totalBits ? (codewords[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1 : 0;
        base[r][c] = bit;
        bitIdx++;
      }
    }
  }

  // Pick the lowest-penalty mask
  let best = null, bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const m = base.map((row, r) => row.map((v, c) => (fn[r][c] ? v : v ^ (MASKS[mask](r, c) ? 1 : 0))));
    const fmt = formatBits(mask);
    const b = (i) => (fmt >> i) & 1;
    // Top-left format
    [0, 1, 2, 3, 4, 5, 7, 8].forEach((c, idx) => { m[8][c] = b(14 - idx); });
    [7, 5, 4, 3, 2, 1, 0].forEach((r, idx) => { m[r][8] = b(6 - idx); });
    // Bottom-left & top-right format
    for (let i = 0; i < 7; i++) m[size - 1 - i][8] = b(14 - i);
    for (let i = 0; i < 8; i++) m[8][size - 8 + i] = b(7 - i);
    const sc = penalty(m);
    if (sc < bestScore) { bestScore = sc; best = m; }
  }
  return best;
}

export function qrSvg(text, { margin = 2, dark = '#0e0f11', light = '#ffffff' } = {}) {
  const m = qrMatrix(text);
  const n = m.length;
  const total = n + margin * 2;
  let d = '';
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) {
      if (m[r][c]) d += `M${c + margin},${r + margin}h1v1h-1z`;
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${total} ${total}" shape-rendering="crispEdges"><rect width="${total}" height="${total}" fill="${light}"/><path d="${d}" fill="${dark}"/></svg>`;
}

// Compact Unicode half-block rendering (2 rows per line) for terminal output.
export function qrTerminal(text, { margin = 1 } = {}) {
  const m = qrMatrix(text);
  const n = m.length;
  const at = (r, c) => (r >= 0 && r < n && c >= 0 && c < n ? m[r][c] : 0);
  const lines = [];
  for (let r = -margin; r < n + margin; r += 2) {
    let line = '';
    for (let c = -margin; c < n + margin; c++) {
      // Invert for typical dark terminals: dark module = space, light background = block
      const top = !at(r, c);
      const bot = r + 1 < n + margin ? !at(r + 1, c) : true;
      line += top && bot ? '█' : top ? '▀' : bot ? '▄' : ' ';
    }
    lines.push(line);
  }
  return lines.join('\n');
}
