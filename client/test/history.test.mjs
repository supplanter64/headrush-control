import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { UndoHistory } from '../history.mjs';

describe('UndoHistory stack, coalescing, and jump planning', () => {
  it('records edits, plans undo/redo jumps, and tracks saved state accurately', () => {
    const h = new UndoHistory({ maxEntries: 50, coalesceMs: 1500 });
    assert.equal(h.isAtSaved(), true);
    assert.equal(h.summary().canUndo, false);

    h.record({ kind: 'props', label: 'Drive 50%', before: 0.2, after: 0.5, now: 1000 });
    h.record({ kind: 'props', label: 'Tone 70%', before: 0.5, after: 0.7, now: 3000 });
    assert.equal(h.isAtSaved(), false);
    assert.equal(h.summary().canUndo, true);
    assert.equal(h.summary().undoLabel, 'Tone 70%');

    // Undo one step
    const p1 = h.planJump(1);
    assert.equal(p1.direction, 'undo');
    assert.equal(p1.steps.length, 1);
    assert.equal(p1.steps[0].label, 'Tone 70%');
    h.commitJump(p1.target);
    assert.equal(h.summary().redoLabel, 'Tone 70%');
    assert.equal(h.isAtSaved(), false);

    // Undo all the way back to initial saved state
    const p0 = h.planJump(0);
    assert.equal(p0.direction, 'undo');
    assert.equal(p0.steps[0].label, 'Drive 50%');
    h.commitJump(0);
    assert.equal(h.isAtSaved(), true);

    // Redo two steps at once (jump 0 -> 2)
    const p2 = h.planJump(2);
    assert.equal(p2.direction, 'redo');
    assert.deepEqual(p2.steps.map((s) => s.label), ['Drive 50%', 'Tone 70%']);
    h.commitJump(2);
    assert.equal(h.cursor, 2);
  });

  it('coalesces rapid edits to the same control without crossing a save boundary', () => {
    const h = new UndoHistory({ maxEntries: 50, coalesceMs: 1500 });
    h.record({ kind: 'props', label: 'Drive 30%', coalesceKey: 'drive', before: 0.2, after: 0.3, now: 1000 });
    h.record({ kind: 'props', label: 'Drive 60%', coalesceKey: 'drive', before: 0.3, after: 0.6, now: 1400 });
    h.record({ kind: 'props', label: 'Drive 80%', coalesceKey: 'drive', before: 0.6, after: 0.8, now: 2000 });
    assert.equal(h.entries.length, 1);
    assert.equal(h.entries[0].before, 0.2);
    assert.equal(h.entries[0].after, 0.8);

    // Mark saved: subsequent edit must NOT coalesce into the pre-save entry
    h.markSaved();
    h.record({ kind: 'props', label: 'Drive 90%', coalesceKey: 'drive', before: 0.8, after: 0.9, now: 2200 });
    assert.equal(h.entries.length, 2);
    assert.equal(h.savedCursor, 1);

    // After coalesceMs window expires, creates a new entry
    h.record({ kind: 'props', label: 'Drive 10%', coalesceKey: 'drive', before: 0.9, after: 0.1, now: 5000 });
    assert.equal(h.entries.length, 3);
  });

  it('discards redo branch on new edit and respects maxEntries cap', () => {
    const h = new UndoHistory({ maxEntries: 3, coalesceMs: 1500 });
    for (let i = 1; i <= 5; i++) {
      h.record({ kind: 'props', label: `Edit ${i}`, before: i - 1, after: i, now: i * 5000 });
    }
    assert.equal(h.entries.length, 3);
    assert.deepEqual(h.entries.map((e) => e.label), ['Edit 3', 'Edit 4', 'Edit 5']);
    assert.equal(h.savedCursor, null); // initial saved state was trimmed

    h.commitJump(1); // back to Edit 3
    h.record({ kind: 'props', label: 'Branch A', before: 3, after: 99, now: 40000 });
    assert.deepEqual(h.entries.map((e) => e.label), ['Edit 3', 'Branch A']);
    assert.equal(h.summary().canRedo, false);
  });

  it('toggles A/B Compare cleanly between edited state and saved original', () => {
    const h = new UndoHistory({ maxEntries: 50, coalesceMs: 1500 });
    assert.equal(h.summary().canCompare, false);

    h.record({ kind: 'props', label: 'Drive', before: 0.2, after: 0.6, now: 1000 });
    h.record({ kind: 'props', label: 'Tone', before: 0.5, after: 0.8, now: 4000 });
    assert.equal(h.summary().canCompare, true);
    assert.equal(h.summary().comparing, false);

    // Enter A/B Compare -> jumps back to savedCursor (0)
    const enter = h.planCompareToggle();
    assert.equal(enter.direction, 'undo');
    assert.equal(enter.target, 0);
    assert.equal(enter.enteringCompare, true);
    assert.equal(enter.nextCompareReturn, 2);
    h.commitCompareToggle(enter.target, enter.nextCompareReturn);
    assert.equal(h.summary().comparing, true);
    assert.equal(h.summary().canCompare, true);

    // Toggle back -> jumps forward to cursor 2
    const exit = h.planCompareToggle();
    assert.equal(exit.direction, 'redo');
    assert.equal(exit.target, 2);
    assert.equal(exit.enteringCompare, false);
    assert.equal(exit.nextCompareReturn, null);
    h.commitCompareToggle(exit.target, exit.nextCompareReturn);
    assert.equal(h.summary().comparing, false);
    assert.equal(h.cursor, 2);
  });
});
