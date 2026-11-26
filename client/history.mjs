// Zero-dependency bounded Undo/Redo stack with smart coalescing and saved-state tracking.
export class UndoHistory {
  constructor({ maxEntries = 50, coalesceMs = 1500 } = {}) {
    this.maxEntries = maxEntries;
    this.coalesceMs = coalesceMs;
    this.entries = [];
    this.cursor = 0;      // number of applied entries (0..entries.length)
    this.savedCursor = 0; // cursor matching last clean/saved state, or null if unreachable
    this.compareReturnCursor = null; // non-null while auditioning savedCursor in A/B Compare mode
    this._nextId = 1;
  }

  record({ kind, label, coalesceKey = null, before, after, now = Date.now() }) {
    this.compareReturnCursor = null;
    // Branching discards any undone redo entries ahead of cursor.
    if (this.cursor < this.entries.length) {
      this.entries.length = this.cursor;
      if (this.savedCursor !== null && this.savedCursor > this.cursor) {
        this.savedCursor = null;
      }
    }

    // Merge consecutive rapid edits to the same control (e.g. dragging a knob or slider),
    // never coalescing across a saved-state boundary.
    const prev = this.cursor > 0 ? this.entries[this.cursor - 1] : null;
    if (
      coalesceKey &&
      prev &&
      prev.coalesceKey === coalesceKey &&
      this.cursor !== this.savedCursor &&
      now - prev.ts <= this.coalesceMs
    ) {
      prev.after = after;
      prev.label = label;
      prev.ts = now;
      return prev;
    }

    const entry = { id: this._nextId++, kind, label, coalesceKey, before, after, ts: now };
    this.entries.push(entry);
    this.cursor = this.entries.length;

    if (this.entries.length > this.maxEntries) {
      const drop = this.entries.length - this.maxEntries;
      this.entries.splice(0, drop);
      this.cursor -= drop;
      if (this.savedCursor !== null) {
        this.savedCursor -= drop;
        if (this.savedCursor < 0) this.savedCursor = null;
      }
    }
    return entry;
  }

  markSaved() {
    this.savedCursor = this.cursor;
    this.compareReturnCursor = null;
  }

  clear() {
    this.entries = [];
    this.cursor = 0;
    this.savedCursor = 0;
    this.compareReturnCursor = null;
  }

  isAtSaved() {
    return this.savedCursor !== null && this.cursor === this.savedCursor;
  }

  isComparing() {
    return this.compareReturnCursor !== null;
  }

  planCompareToggle() {
    if (this.savedCursor === null) {
      throw Object.assign(new Error('saved state is no longer in history'), { status: 400 });
    }
    if (this.compareReturnCursor !== null) {
      const target = Math.min(this.entries.length, Math.max(0, this.compareReturnCursor));
      return { ...this.planJump(target), nextCompareReturn: null, enteringCompare: false };
    }
    if (this.cursor === this.savedCursor) {
      return { direction: 'none', target: this.cursor, steps: [], nextCompareReturn: null, enteringCompare: false };
    }
    return { ...this.planJump(this.savedCursor), nextCompareReturn: this.cursor, enteringCompare: true };
  }

  commitCompareToggle(targetCursor, nextCompareReturn) {
    this.cursor = targetCursor;
    this.compareReturnCursor = nextCompareReturn;
  }

  planJump(targetCursor) {
    const t = Number(targetCursor);
    if (!Number.isInteger(t) || t < 0 || t > this.entries.length) {
      throw Object.assign(new Error(`history index out of range: ${targetCursor}`), { status: 400 });
    }
    if (t === this.cursor) return { direction: 'none', target: t, steps: [] };
    if (t < this.cursor) {
      const steps = [];
      for (let i = this.cursor - 1; i >= t; i--) steps.push(this.entries[i]);
      return { direction: 'undo', target: t, steps };
    }
    const steps = [];
    for (let i = this.cursor; i < t; i++) steps.push(this.entries[i]);
    return { direction: 'redo', target: t, steps };
  }

  commitJump(targetCursor) {
    this.cursor = targetCursor;
    this.compareReturnCursor = null;
  }

  summary() {
    const canUndo = this.cursor > 0;
    const canRedo = this.cursor < this.entries.length;
    const comparing = this.compareReturnCursor !== null;
    const canCompare = this.savedCursor !== null && (comparing || this.cursor !== this.savedCursor);
    const items = [
      {
        index: 0,
        label: this.savedCursor === 0 ? 'Saved rig state' : 'Initial state',
        current: this.cursor === 0,
        saved: this.savedCursor === 0,
        ts: null,
      },
      ...this.entries.map((e, i) => ({
        index: i + 1,
        id: e.id,
        kind: e.kind,
        label: e.label,
        current: this.cursor === i + 1,
        saved: this.savedCursor === i + 1,
        undone: i + 1 > this.cursor,
        ts: e.ts,
      })),
    ];
    return {
      cursor: this.cursor,
      total: this.entries.length,
      savedCursor: this.savedCursor,
      canUndo,
      canRedo,
      canCompare,
      comparing,
      undoLabel: canUndo ? this.entries[this.cursor - 1].label : null,
      redoLabel: canRedo ? this.entries[this.cursor].label : null,
      items,
    };
  }
}
