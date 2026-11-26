import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { qrMatrix, qrSvg, qrTerminal } from '../ui/qr.js';

// ISO/IEC 18004 Annex C valid 15-bit format strings for ECC Level L (masks 0..7).
const VALID_L_FORMATS = new Set([
  0b111011111000100, // mask 0
  0b111001011110011, // mask 1
  0b111110110101010, // mask 2
  0b111100010011101, // mask 3
  0b110011000101111, // mask 4
  0b110001100011000, // mask 5
  0b110110001000001, // mask 6
  0b110100101110110, // mask 7
]);

describe('QR code generator (ISO/IEC 18004 Byte mode, ECC-L)', () => {
  const cases = [
    { text: 'hi', expectedSize: 21 },
    { text: 'http://192.168.4.40:8787/perform', expectedSize: 25 },
    { text: 'http://headrush-studio.local:8787/perform?bank=A', expectedSize: 29 },
    { text: 'a'.repeat(70), expectedSize: 33 },
    { text: 'a'.repeat(100), expectedSize: 37 },
  ];

  for (const { text, expectedSize } of cases) {
    it(`encodes ${text.length}-byte payload into ${expectedSize}x${expectedSize} matrix with valid invariants`, () => {
      const m = qrMatrix(text);
      const n = m.length;
      assert.equal(n, expectedSize);
      assert.ok(m.every((row) => row.length === n));

      // Finder pattern dark centers (top-left, top-right, bottom-left) + dark module
      assert.equal(m[3][3], 1);
      assert.equal(m[3][n - 4], 1);
      assert.equal(m[n - 4][3], 1);
      assert.equal(m[n - 8][8], 1);

      // Timing patterns alternate starting with 1 at index 8
      for (let i = 8; i < n - 8; i++) {
        const expected = i % 2 === 0 ? 1 : 0;
        assert.equal(m[6][i], expected);
        assert.equal(m[i][6], expected);
      }

      // Format info top-left must match split bottom-left + top-right and be a valid ECC-L BCH code
      const tlBits = [0, 1, 2, 3, 4, 5, 7, 8].map((c) => m[8][c]).concat([7, 5, 4, 3, 2, 1, 0].map((r) => m[r][8]));
      const splitBits = Array.from({ length: 7 }, (_, i) => m[n - 1 - i][8])
        .concat(Array.from({ length: 8 }, (_, i) => m[8][n - 8 + i]));
      assert.deepEqual(tlBits, splitBits);
      const fmtVal = tlBits.reduce((acc, b) => (acc << 1) | b, 0);
      assert.ok(VALID_L_FORMATS.has(fmtVal), `unexpected format bits 0b${fmtVal.toString(2)}`);
    });
  }

  it('rejects payloads longer than 106 UTF-8 bytes', () => {
    assert.throws(() => qrMatrix('x'.repeat(107)), /too long/);
  });

  it('renders crisp SVG and Unicode half-block terminal output', () => {
    const svg = qrSvg('http://192.168.4.40:8787/perform');
    assert.match(svg, /^<svg[^>]+viewBox="0 0 29 29"/);
    assert.ok(svg.includes('<path d="M'));

    const term = qrTerminal('http://192.168.4.40:8787/perform');
    const lines = term.split('\n');
    assert.ok(lines.length >= 13 && lines.length <= 15);
    assert.ok(lines.every((l) => l.length === 27));
  });
});
