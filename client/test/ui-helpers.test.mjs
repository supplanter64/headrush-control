import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_KEYS,
  normalizeKey,
  formatKey,
  formatMidi,
  parseMidiMessage,
} from '../ui/controls-modal.js';
import { clampMenuPosition } from '../ui/menu-pos.js';

describe('Perform keyboard & Web MIDI helpers', () => {
  it('normalizes and formats keyboard and Bluetooth pedal keys', () => {
    assert.equal(normalizeKey('T'), 't');
    assert.equal(normalizeKey('ArrowLeft'), 'ArrowLeft');
    assert.equal(normalizeKey('PageUp'), 'PageUp');
    assert.equal(normalizeKey(''), '');

    assert.equal(formatKey('ArrowLeft'), '← Left');
    assert.equal(formatKey('PageDown'), 'Page Down');
    assert.equal(formatKey(' '), 'Space');
    assert.equal(formatKey('t'), 'T');
    assert.equal(formatKey(''), '—');
    assert.equal(DEFAULT_KEYS.fs10, '0');
  });

  it('parses and formats CC, Note-On, and Program Change MIDI messages', () => {
    // CC >= 64 triggers; CC < 64 (pedal release) is ignored
    assert.deepEqual(parseMidiMessage([0xb0, 20, 127]), {
      type: 'cc', ch: 1, num: 20, val: 127, text: 'Ch 1 · CC 20 = 127',
    });
    assert.equal(parseMidiMessage([0xb0, 20, 0]), null);
    assert.equal(parseMidiMessage([0xb0, 20, 63]), null);

    // Note-On vel > 0 triggers on channel 3 (0x92); vel 0 (Note-Off) is ignored
    assert.deepEqual(parseMidiMessage([0x92, 60, 100]), {
      type: 'note', ch: 3, num: 60, val: 100, text: 'Ch 3 · Note 60 (vel 100)',
    });
    assert.equal(parseMidiMessage([0x92, 60, 0]), null);
    assert.equal(parseMidiMessage([0x82, 60, 64]), null);

    // Program Change on channel 16 (0xcf)
    assert.deepEqual(parseMidiMessage([0xcf, 7]), {
      type: 'pc', ch: 16, num: 7, val: null, text: 'Ch 16 · PC 7',
    });

    assert.equal(formatMidi({ type: 'cc', ch: 1, num: 20 }), 'Ch 1 · CC 20');
    assert.equal(formatMidi({ type: 'note', ch: 0, num: 60 }), 'Any Ch · Note 60');
    assert.equal(formatMidi({ type: 'pc', ch: 2, num: 5 }), 'Ch 2 · PC 5');
    assert.equal(formatMidi(null), '—');
  });
});

describe('clampMenuPosition() viewport clamping', () => {
  it('aligns menu right edge to anchor below button when room is available', () => {
    const pos = clampMenuPosition(
      { top: 20, bottom: 54, left: 1207, right: 1247 },
      { width: 200, height: 250 },
      { width: 1280, height: 800 },
    );
    assert.deepEqual(pos, { left: 1047, top: 60 });
  });

  it('clamps to left padding when anchor is near left edge', () => {
    const pos = clampMenuPosition(
      { top: 20, bottom: 54, left: 12, right: 52 },
      { width: 220, height: 180 },
      { width: 390, height: 844 },
    );
    assert.deepEqual(pos, { left: 10, top: 60 });
  });

  it('clamps to right padding when anchor extends past viewport', () => {
    const pos = clampMenuPosition(
      { top: 20, bottom: 54, left: 370, right: 410 },
      { width: 220, height: 180 },
      { width: 390, height: 844 },
    );
    assert.deepEqual(pos, { left: 160, top: 60 });
  });

  it('flips menu above anchor when opening near the bottom of the screen', () => {
    const pos = clampMenuPosition(
      { top: 720, bottom: 756, left: 600, right: 640 },
      { width: 200, height: 180 },
      { width: 1280, height: 800 },
    );
    assert.deepEqual(pos, { left: 440, top: 534 });
  });
});
