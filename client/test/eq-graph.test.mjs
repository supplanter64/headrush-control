import test from 'node:test';
import assert from 'node:assert/strict';
import {
  bandwidthFreqs,
  biquadMagDb,
  computeBiquadCoeffs,
  fmtEqDb,
  fmtEqFreq,
  freqToNoteName,
  paramToReal,
  parseFreqInput,
  qFromBandwidthHandle,
  realToParam,
  snapEqFreq,
} from '../ui/eq-graph.js';

const SR = 48000;

test('freqToNoteName identifies standard musical pitches', () => {
  assert.equal(freqToNoteName(440), 'A4');
  assert.equal(freqToNoteName(82.41), 'E2');
  assert.equal(freqToNoteName(261.63), 'C4');
  assert.equal(freqToNoteName(10), '');
  assert.equal(freqToNoteName(Number.NaN), '');
});

test('fmtEqFreq, fmtEqDb, snapEqFreq, and parseFreqInput format & parse cleanly', () => {
  assert.equal(fmtEqFreq(120), '120 Hz');
  assert.equal(fmtEqFreq(1250), '1.25 kHz');
  assert.equal(fmtEqFreq(12500), '12.5 kHz');

  assert.equal(fmtEqDb(0), '0.0 dB');
  assert.equal(fmtEqDb(-0.02), '0.0 dB');
  assert.equal(fmtEqDb(3.5), '+3.5 dB');
  assert.equal(fmtEqDb(-6.2), '-6.2 dB');

  assert.equal(snapEqFreq(84.4), 84);
  assert.equal(snapEqFreq(512), 510);
  assert.equal(snapEqFreq(3456), 3460);
  assert.equal(snapEqFreq(5, 25, 1000), 25);

  assert.equal(parseFreqInput('1.2k'), 1200);
  assert.equal(parseFreqInput('2.5 kHz'), 2500);
  assert.equal(parseFreqInput('440 Hz'), 440);
  assert.equal(parseFreqInput('850'), 850);
  assert.equal(parseFreqInput('abc'), null);
});

test('bandwidthFreqs and qFromBandwidthHandle round-trip accurately', () => {
  for (const q of [0.5, 0.7, 1.0, 2.0, 4.0]) {
    const [fLow, fHigh] = bandwidthFreqs(1000, q);
    assert.ok(fLow < 1000 && fHigh > 1000);
    assert.ok(Math.abs(fLow * fHigh - 1000 * 1000) < 1e-6, 'geometric mean equals center freq');
    assert.ok(Math.abs(qFromBandwidthHandle(1000, fHigh, 'right') - q) <= 0.05);
    assert.ok(Math.abs(qFromBandwidthHandle(1000, fLow, 'left') - q) <= 0.05);
  }
});

test('paramToReal and realToParam round-trip across linear (0), quadratic (5), and log (6) curves', () => {
  const linear = { min: -18, max: 18, algo: 0 };
  assert.ok(Math.abs(paramToReal(linear, 0.5) - 0) < 1e-9);
  assert.ok(Math.abs(realToParam(linear, 9) - 0.75) < 1e-9);

  const quad = { min: 0.2, max: 10.0, algo: 5 };
  for (const norm of [0, 0.25, 0.5, 0.8, 1]) {
    const r = paramToReal(quad, norm);
    assert.ok(Math.abs(realToParam(quad, r) - norm) < 1e-9);
  }

  const log = { min: 20, max: 16000, algo: 6 };
  for (const norm of [0, 0.2, 0.5, 0.85, 1]) {
    const r = paramToReal(log, norm);
    assert.ok(Math.abs(realToParam(log, r) - norm) < 1e-9);
  }
});

test('computeBiquadCoeffs + biquadMagDb match acoustic expectations for all 5 modes', () => {
  // Peaking: +6 dB at 1 kHz, near 0 dB far away
  const pk = computeBiquadCoeffs('peaking', SR, 1000, 1.0, 6.0);
  assert.ok(Math.abs(biquadMagDb(pk, SR, 1000) - 6.0) < 0.05);
  assert.ok(Math.abs(biquadMagDb(pk, SR, 30)) < 0.15);
  assert.ok(Math.abs(biquadMagDb(pk, SR, 16000)) < 0.25);

  // Peaking 0 dB is flat everywhere
  const flat = computeBiquadCoeffs('peaking', SR, 1000, 1.0, 0);
  assert.ok(Math.abs(biquadMagDb(flat, SR, 1000)) < 1e-6);
  assert.ok(Math.abs(biquadMagDb(flat, SR, 100)) < 1e-6);

  // Low cut (Butterworth Q=0.707): ~-3 dB at cutoff, strongly attenuated below, 0 dB above
  const lc = computeBiquadCoeffs('low_cut', SR, 100, 0.7071, 0);
  assert.ok(Math.abs(biquadMagDb(lc, SR, 100) + 3.01) < 0.15);
  assert.ok(biquadMagDb(lc, SR, 25) < -20);
  assert.ok(Math.abs(biquadMagDb(lc, SR, 4000)) < 0.05);

  // High cut (Butterworth Q=0.707): ~-3 dB at cutoff, 0 dB below, strongly attenuated above
  const hc = computeBiquadCoeffs('high_cut', SR, 5000, 0.7071, 0);
  assert.ok(Math.abs(biquadMagDb(hc, SR, 5000) + 3.01) < 0.15);
  assert.ok(Math.abs(biquadMagDb(hc, SR, 200)) < 0.05);
  assert.ok(biquadMagDb(hc, SR, 16000) < -15);

  // Low shelf +6 dB at 150 Hz: ~+6 dB at 20 Hz, ~+3 dB at 150 Hz, ~0 dB at 5 kHz
  const ls = computeBiquadCoeffs('low_shelf', SR, 150, 0.7071, 6.0);
  assert.ok(Math.abs(biquadMagDb(ls, SR, 20) - 6.0) < 0.25);
  assert.ok(Math.abs(biquadMagDb(ls, SR, 150) - 3.0) < 0.25);
  assert.ok(Math.abs(biquadMagDb(ls, SR, 5000)) < 0.1);

  // High shelf -6 dB at 4 kHz: ~0 dB at 100 Hz, ~-3 dB at 4 kHz, ~-6 dB at 16 kHz
  const hs = computeBiquadCoeffs('high_shelf', SR, 4000, 0.7071, -6.0);
  assert.ok(Math.abs(biquadMagDb(hs, SR, 100)) < 0.1);
  assert.ok(Math.abs(biquadMagDb(hs, SR, 4000) + 3.0) < 0.25);
  assert.ok(Math.abs(biquadMagDb(hs, SR, 16000) + 6.0) < 0.5);
});
