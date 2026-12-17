// Shared RBJ Audio EQ Cookbook biquad math, log-frequency helpers, and HeadRush param scaling
// used by both the interactive Global EQ modal and the Per-Slot EQ & Mix modal.

const NOTE_NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

/** Convert frequency in Hz to nearest musical pitch name (e.g. 440 -> "A4", 82.4 -> "E2"). */
export function freqToNoteName(freqHz) {
  if (!Number.isFinite(freqHz) || freqHz < 16) return '';
  const midi = Math.round(69 + 12 * Math.log2(freqHz / 440));
  if (midi < 0 || midi > 135) return '';
  const note = NOTE_NAMES[((midi % 12) + 12) % 12];
  const octave = Math.floor(midi / 12) - 1;
  return `${note}${octave}`;
}

export function fmtEqFreq(f) {
  if (f >= 1000) return `${(f / 1000).toFixed(f >= 10000 ? 1 : 2)} kHz`;
  return `${Math.round(f)} Hz`;
}

export function fmtEqDb(db) {
  const n = Math.abs(db) < 0.05 ? 0 : db;
  return `${n > 0.05 ? '+' : ''}${n.toFixed(1)} dB`;
}

export function snapEqFreq(f, minHz = 20, maxHz = 20000) {
  const clamped = Math.max(minHz, Math.min(maxHz, f));
  if (clamped < 200) return Math.round(clamped);
  if (clamped < 2000) return Math.round(clamped / 5) * 5;
  return Math.round(clamped / 10) * 10;
}

/** Exact -3 dB bandwidth edge frequencies [fLow, fHigh] around centerFreq for given Q. */
export function bandwidthFreqs(centerFreq, q) {
  const qq = Math.max(0.2, Math.min(12, q));
  const halfInvQ = 0.5 / qq;
  const ratio = halfInvQ + Math.sqrt(halfInvQ * halfInvQ + 1);
  return [centerFreq / ratio, centerFreq * ratio];
}

/** Exact inverse of bandwidthFreqs: compute Q from a dragged bandwidth handle frequency. */
export function qFromBandwidthHandle(centerFreq, handleFreq, side, minQ = 0.2, maxQ = 10.0) {
  const ratio = side === 'right' ? handleFreq / Math.max(1, centerFreq) : centerFreq / Math.max(1, handleFreq);
  const clampedRatio = Math.max(1.04, Math.min(5.2, ratio));
  const q = 1 / (clampedRatio - 1 / clampedRatio);
  return Math.round(Math.max(minQ, Math.min(maxQ, q)) * 20) / 20;
}

/** Convert HeadRush normalized 0..1 parameter to real units. */
export function paramToReal(p, norm) {
  const n = Math.max(0, Math.min(1, Number(norm) || 0));
  if (p.algo === 6) return p.min * Math.pow(p.max / p.min, n);
  if (p.algo === 5) return p.min + (p.max - p.min) * n * n;
  return p.min + (p.max - p.min) * n;
}

/** Convert real units back to HeadRush normalized 0..1 parameter. */
export function realToParam(p, real) {
  const r = Math.max(p.min, Math.min(p.max, Number(real)));
  if (!Number.isFinite(r) || p.max === p.min) return 0;
  if (p.algo === 6) return Math.max(0, Math.min(1, Math.log(r / p.min) / Math.log(p.max / p.min)));
  if (p.algo === 5) return Math.max(0, Math.min(1, Math.sqrt(Math.max(0, (r - p.min) / (p.max - p.min)))));
  return Math.max(0, Math.min(1, (r - p.min) / (p.max - p.min)));
}

/** Exact RBJ Audio EQ Cookbook biquad coefficients. */
export function computeBiquadCoeffs(mode, sr, freqHz, qIn, gainDb) {
  const sRate = Math.max(8000, sr);
  const freq = Math.max(15, Math.min(sRate * 0.45, freqHz));
  const q = Math.max(0.2, Math.min(12, qIn));
  const w0 = (2 * Math.PI * freq) / sRate;
  const cosW0 = Math.cos(w0);
  const sinW0 = Math.sin(w0);
  const alpha = sinW0 / (2 * q);
  const aLin = Math.pow(10, gainDb / 40);

  let b0, b1, b2, a0, a1, a2;
  if (mode === 'low_shelf') {
    const twoSqrtAAlpha = 2 * Math.sqrt(aLin) * alpha;
    b0 = aLin * (aLin + 1 - (aLin - 1) * cosW0 + twoSqrtAAlpha);
    b1 = 2 * aLin * (aLin - 1 - (aLin + 1) * cosW0);
    b2 = aLin * (aLin + 1 - (aLin - 1) * cosW0 - twoSqrtAAlpha);
    a0 = aLin + 1 + (aLin - 1) * cosW0 + twoSqrtAAlpha;
    a1 = -2 * (aLin - 1 + (aLin + 1) * cosW0);
    a2 = aLin + 1 + (aLin - 1) * cosW0 - twoSqrtAAlpha;
  } else if (mode === 'high_shelf') {
    const twoSqrtAAlpha = 2 * Math.sqrt(aLin) * alpha;
    b0 = aLin * (aLin + 1 + (aLin - 1) * cosW0 + twoSqrtAAlpha);
    b1 = -2 * aLin * (aLin - 1 + (aLin + 1) * cosW0);
    b2 = aLin * (aLin + 1 + (aLin - 1) * cosW0 - twoSqrtAAlpha);
    a0 = aLin + 1 - (aLin - 1) * cosW0 + twoSqrtAAlpha;
    a1 = 2 * (aLin - 1 - (aLin + 1) * cosW0);
    a2 = aLin + 1 - (aLin - 1) * cosW0 - twoSqrtAAlpha;
  } else if (mode === 'low_cut') {
    b0 = (1 + cosW0) * 0.5;
    b1 = -(1 + cosW0);
    b2 = (1 + cosW0) * 0.5;
    a0 = 1 + alpha;
    a1 = -2 * cosW0;
    a2 = 1 - alpha;
  } else if (mode === 'high_cut') {
    b0 = (1 - cosW0) * 0.5;
    b1 = 1 - cosW0;
    b2 = (1 - cosW0) * 0.5;
    a0 = 1 + alpha;
    a1 = -2 * cosW0;
    a2 = 1 - alpha;
  } else {
    b0 = 1 + alpha * aLin;
    b1 = -2 * cosW0;
    b2 = 1 - alpha * aLin;
    a0 = 1 + alpha / aLin;
    a1 = -2 * cosW0;
    a2 = 1 - alpha / aLin;
  }

  const invA0 = 1 / a0;
  return { b0: b0 * invA0, b1: b1 * invA0, b2: b2 * invA0, a1: a1 * invA0, a2: a2 * invA0 };
}

export function biquadMagDb(c, sr, freqHz) {
  const w = (2 * Math.PI * freqHz) / Math.max(8000, sr);
  const cosW = Math.cos(w);
  const cos2W = Math.cos(2 * w);
  const num = c.b0 * c.b0 + c.b1 * c.b1 + c.b2 * c.b2 + 2 * (c.b0 * c.b1 + c.b1 * c.b2) * cosW + 2 * c.b0 * c.b2 * cos2W;
  const den = 1 + c.a1 * c.a1 + c.a2 * c.a2 + 2 * (c.a1 + c.a1 * c.a2) * cosW + 2 * c.a2 * cos2W;
  const magSq = Math.max(num / Math.max(den, 1e-12), 1e-12);
  return 10 * Math.log10(magSq);
}

/** Parse user-typed frequency text ("1.2k", "440 Hz", "850") to Hz. */
export function parseFreqInput(raw) {
  const s = String(raw ?? '').trim().toLowerCase().replace(/hz$/i, '').trim();
  const mult = s.endsWith('k') ? 1000 : 1;
  const num = parseFloat(mult === 1000 ? s.slice(0, -1) : s);
  return Number.isFinite(num) ? num * mult : null;
}
