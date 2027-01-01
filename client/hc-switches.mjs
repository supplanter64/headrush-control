// Virtual "HeadRush Control" (HC) Footswitch Store & Engine.
//
// Stores user-defined virtual footswitches (HC 1, HC 2, ...) locally on the bridge
// in `<dataDir>/hc-switches.json`, keyed by Rig name.
// Each HC switch supports Toggle, Hold (momentary), and 1- or 2-state Scene modes,
// behaves identically to hardware footswitches (toggling blocks & loading presets),
// and can be triggered from Performance Mode, Hardware Assign, Keyboard, or Web MIDI.
// Zero external dependencies.

import fs from 'node:fs/promises';
import path from 'node:path';

export const MAX_HC_SWITCHES = 12;
export const HC_MODES = ['toggle', 'hold', 'scene'];

export const HC_COLOURS = [
  ['Off', '#5b6068'],
  ['Green', '#3ddc97'],
  ['Dark Green', '#2fa36e'],
  ['Yellow', '#f2d24b'],
  ['Orange', '#f29a3b'],
  ['Red', '#e5534b'],
  ['Pink', '#f06ab4'],
  ['Purple', '#a66cf2'],
  ['Blue', '#4b8bf2'],
  ['Light Blue', '#5cc8f2'],
  ['White', '#e8eaed'],
  ['Grey', '#8b9098'],
  ['Turquoise', '#33d1c4'],
  ['Black', '#32363c'],
];

export const hcColorHex = (idx) => (HC_COLOURS[idx] ?? HC_COLOURS[1])[1];

function clampInt(val, min, max, fallback) {
  const n = Number.parseInt(String(val), 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function sanitizeSceneSlots(rawSlots) {
  if (!Array.isArray(rawSlots)) return [];
  const bySlot = new Map();
  for (const s of rawSlots) {
    if (!s || typeof s !== 'object') continue;
    const slot = clampInt(s.slot, 1, 14, 0);
    if (!slot) continue;
    // action: 0 = No change, 1 = On, 2 = Off
    const action = clampInt(s.action, 0, 2, 0);
    const preset = typeof s.preset === 'string' ? s.preset.trim().slice(0, 80) : '';
    if (action === 0 && !preset) continue;
    bySlot.set(slot, { slot, action, preset });
  }
  return [...bySlot.values()].sort((a, b) => a.slot - b.slot);
}

function sanitizeSceneState(raw, fallbackIdx) {
  const src = raw && typeof raw === 'object' ? raw : {};
  return {
    name: typeof src.name === 'string' ? src.name.trim().slice(0, 32) : `State ${fallbackIdx + 1}`,
    color: clampInt(src.color, 0, HC_COLOURS.length - 1, fallbackIdx === 0 ? 1 : 8),
    slots: sanitizeSceneSlots(src.slots),
  };
}

/**
 * Normalize and validate a single HC switch record.
 */
export function sanitizeHcSwitch(raw, fallbackN = 1) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const n = clampInt(src.n, 1, MAX_HC_SWITCHES, fallbackN);
  const mode = HC_MODES.includes(src.mode) ? src.mode : 'toggle';
  const label = typeof src.label === 'string' ? src.label.trim().slice(0, 32) : '';
  const color = clampInt(src.color, 0, HC_COLOURS.length - 1, 1);
  const mod = typeof src.module === 'string' ? src.module.trim().slice(0, 64) : '';
  const sceneStates = clampInt(src.sceneStates, 1, 2, 1);
  const rawStates = Array.isArray(src.states) ? src.states : [];
  const states = [
    sanitizeSceneState(rawStates[0], 0),
    sanitizeSceneState(rawStates[1], 1),
  ];
  return { n, mode, label, color, module: mod, sceneStates, states };
}

/**
 * Normalize a rig's array of HC switches (deduplicated by `n`, sorted ascending, capped at MAX_HC_SWITCHES).
 */
export function normalizeRigSwitches(list) {
  if (!Array.isArray(list)) return [];
  const byN = new Map();
  for (let i = 0; i < list.length && byN.size < MAX_HC_SWITCHES; i++) {
    const clean = sanitizeHcSwitch(list[i], i + 1);
    if (!byN.has(clean.n)) byN.set(clean.n, clean);
  }
  return [...byN.values()].sort((a, b) => a.n - b.n);
}

export class HcSwitchStore {
  constructor({ dataDir = null, onChange = null } = {}) {
    this._dataDir = dataDir;
    this._file = dataDir ? path.join(dataDir, 'hc-switches.json') : null;
    this._onChange = onChange;
    this._loaded = false;
    this._rigs = {}; // { [rigName]: HcSwitch[] }
    // Ephemeral runtime state per rig: { [rigName]: { activeSceneN: number|null, sceneState: { [n]: 0|1 }, held: { [n]: boolean } } }
    this._runtime = new Map();
  }

  async _ensureLoaded() {
    if (this._loaded) return;
    this._loaded = true;
    if (!this._file) return;
    try {
      const raw = JSON.parse(await fs.readFile(this._file, 'utf8'));
      const rigs = raw?.rigs && typeof raw.rigs === 'object' ? raw.rigs : {};
      const clean = {};
      for (const [name, list] of Object.entries(rigs)) {
        const key = String(name).trim();
        if (!key) continue;
        const norm = normalizeRigSwitches(list);
        if (norm.length) clean[key] = norm;
      }
      this._rigs = clean;
    } catch {
      this._rigs = {};
    }
  }

  async _save() {
    if (!this._file || !this._dataDir) return;
    await fs.mkdir(this._dataDir, { recursive: true });
    await fs.writeFile(this._file, JSON.stringify({ version: 1, rigs: this._rigs }, null, 2) + '\n', 'utf8');
  }

  _rt(rigName) {
    let rt = this._runtime.get(rigName);
    if (!rt) {
      rt = { activeSceneN: null, sceneState: {}, held: {} };
      this._runtime.set(rigName, rt);
    }
    return rt;
  }

  resetRuntime(rigName) {
    if (rigName) this._runtime.delete(rigName);
    else this._runtime.clear();
  }

  async list(rigName) {
    await this._ensureLoaded();
    const key = String(rigName ?? '').trim();
    if (!key) return [];
    return (this._rigs[key] ?? []).map((sw) => structuredClone(sw));
  }

  /**
   * Enrich a rig's HC switches with live block bypass (`on`) and runtime scene/hold state.
   * @param {string} rigName
   * @param {Array<{slot: number, name?: string, path?: string, on?: boolean}>} chain
   */
  async listEnriched(rigName, chain = []) {
    const switches = await this.list(rigName);
    const key = String(rigName ?? '').trim();
    const rt = this._rt(key);
    const byName = new Map();
    const bySlot = new Map();
    for (const s of chain ?? []) {
      if (s?.name) byName.set(s.name, s);
      if (s?.slot) bySlot.set(s.slot, s);
    }
    return switches.map((sw) => {
      const target = sw.module ? byName.get(sw.module) : null;
      const stateIdx = rt.sceneState[sw.n] === 1 && sw.sceneStates === 2 ? 1 : 0;
      const activeScene = sw.mode === 'scene' && rt.activeSceneN === sw.n;
      const isOn = sw.mode === 'scene'
        ? activeScene
        : (target ? !!target.on : !!rt.held[sw.n]);
      const displayColorIdx = sw.mode === 'scene'
        ? (sw.states[stateIdx]?.color ?? sw.color)
        : sw.color;
      const sceneModules = sw.mode === 'scene'
        ? [...new Set(
          sw.states.slice(0, sw.sceneStates).flatMap((st) =>
            st.slots
              .filter((sl) => sl.action === 1 || sl.action === 2 || sl.preset)
              .map((sl) => bySlot.get(sl.slot)?.name)
              .filter(Boolean)),
        )]
        : [];
      return {
        ...sw,
        on: isOn,
        active: activeScene,
        state: stateIdx,
        held: !!rt.held[sw.n],
        colorHex: hcColorHex(displayColorIdx),
        displayLabel: sw.mode === 'scene'
          ? (sw.states[stateIdx]?.name || sw.label || `HC ${sw.n}`)
          : (sw.label || sw.module || `HC ${sw.n}`),
        sceneModules,
      };
    });
  }

  async add(rigName, initial = {}) {
    await this._ensureLoaded();
    const key = String(rigName ?? '').trim();
    if (!key) throw Object.assign(new Error('No rig loaded'), { status: 400 });
    const existing = this._rigs[key] ?? [];
    if (existing.length >= MAX_HC_SWITCHES) {
      throw Object.assign(new Error(`Maximum of ${MAX_HC_SWITCHES} HC switches per rig reached`), { status: 400 });
    }
    const used = new Set(existing.map((s) => s.n));
    let nextN = 1;
    while (used.has(nextN) && nextN <= MAX_HC_SWITCHES) nextN++;
    const sw = sanitizeHcSwitch({
      mode: 'toggle',
      label: '',
      color: 1,
      module: '',
      sceneStates: 1,
      ...initial,
      n: nextN,
    }, nextN);
    this._rigs[key] = normalizeRigSwitches([...existing, sw]);
    await this._save();
    this._onChange?.(key);
    return sw;
  }

  async update(rigName, n, patch = {}) {
    await this._ensureLoaded();
    const key = String(rigName ?? '').trim();
    if (!key) throw Object.assign(new Error('No rig loaded'), { status: 400 });
    const num = clampInt(n, 1, MAX_HC_SWITCHES, 0);
    const list = this._rigs[key] ?? [];
    const idx = list.findIndex((s) => s.n === num);
    if (idx < 0) throw Object.assign(new Error(`HC ${num} not found for rig "${key}"`), { status: 404 });
    const cur = list[idx];
    const mergedStates = Array.isArray(patch.states)
      ? [
          { ...(cur.states[0] ?? {}), ...(patch.states[0] ?? {}) },
          { ...(cur.states[1] ?? {}), ...(patch.states[1] ?? {}) },
        ]
      : cur.states;
    const updated = sanitizeHcSwitch({
      ...cur,
      ...patch,
      states: mergedStates,
      n: num,
    }, num);
    const nextList = [...list];
    nextList[idx] = updated;
    this._rigs[key] = normalizeRigSwitches(nextList);
    await this._save();
    this._onChange?.(key);
    return updated;
  }

  async remove(rigName, n) {
    await this._ensureLoaded();
    const key = String(rigName ?? '').trim();
    if (!key) throw Object.assign(new Error('No rig loaded'), { status: 400 });
    const num = clampInt(n, 1, MAX_HC_SWITCHES, 0);
    const list = this._rigs[key] ?? [];
    const nextList = list.filter((s) => s.n !== num);
    if (nextList.length === list.length) {
      throw Object.assign(new Error(`HC ${num} not found for rig "${key}"`), { status: 404 });
    }
    if (nextList.length) this._rigs[key] = nextList;
    else delete this._rigs[key];
    const rt = this._runtime.get(key);
    if (rt) {
      if (rt.activeSceneN === num) rt.activeSceneN = null;
      delete rt.sceneState[num];
      delete rt.held[num];
    }
    await this._save();
    this._onChange?.(key);
    return true;
  }

  async renameRig(oldName, newName) {
    await this._ensureLoaded();
    const from = String(oldName ?? '').trim();
    const to = String(newName ?? '').trim();
    if (!from || !to || from === to || !this._rigs[from]) return false;
    this._rigs[to] = this._rigs[from];
    delete this._rigs[from];
    const rt = this._runtime.get(from);
    if (rt) {
      this._runtime.set(to, rt);
      this._runtime.delete(from);
    }
    await this._save();
    this._onChange?.(to);
    return true;
  }

  /**
   * Compute the exact hardware actions to execute when triggering HC `n`.
   * Does not talk to hardware directly so the engine is 100% pure & unit-testable.
   *
   * @param {string} rigName
   * @param {number} n
   * @param {{ press?: boolean, chain?: Array<{slot: number, name?: string, path?: string, on?: boolean}> }} opts
   */
  async planTrigger(rigName, n, { press, chain = [] } = {}) {
    await this._ensureLoaded();
    const key = String(rigName ?? '').trim();
    const num = clampInt(n, 1, MAX_HC_SWITCHES, 0);
    const list = this._rigs[key] ?? [];
    const sw = list.find((s) => s.n === num);
    if (!sw) throw Object.assign(new Error(`HC ${num} not configured for rig "${key}"`), { status: 404 });

    const rt = this._rt(key);
    const byName = new Map();
    const bySlot = new Map();
    for (const s of chain ?? []) {
      if (s?.name) byName.set(s.name, s);
      if (s?.slot) bySlot.set(s.slot, s);
    }

    if (sw.mode === 'toggle' || sw.mode === 'hold') {
      const target = sw.module ? byName.get(sw.module) : null;
      if (!target?.path) {
        return { mode: sw.mode, n: sw.n, actions: [], message: sw.module ? `Block "${sw.module}" not in current rig` : 'No block assigned' };
      }
      let nextOn;
      if (sw.mode === 'hold' && typeof press === 'boolean') {
        nextOn = press;
        rt.held[sw.n] = press;
      } else {
        nextOn = !target.on;
        if (sw.mode === 'hold') rt.held[sw.n] = nextOn;
      }
      return {
        mode: sw.mode,
        n: sw.n,
        nextOn,
        actions: [{ kind: 'bypass', slot: target.slot, name: target.name, path: target.path, on: nextOn }],
      };
    }

    // Scene mode: 1-state always applies state 0; 2-state toggles 0 <-> 1 if already active, else activates state 0.
    const curState = rt.sceneState[sw.n] === 1 ? 1 : 0;
    const nextState = sw.sceneStates === 2
      ? (rt.activeSceneN === sw.n ? (curState === 0 ? 1 : 0) : 0)
      : 0;
    rt.activeSceneN = sw.n;
    rt.sceneState[sw.n] = nextState;

    const stCfg = sw.states[nextState] ?? sw.states[0];
    const actions = [];
    for (const sl of stCfg.slots ?? []) {
      const target = bySlot.get(sl.slot);
      if (!target?.path) continue;
      if (sl.preset) {
        actions.push({ kind: 'preset', slot: target.slot, name: target.name, path: target.path, preset: sl.preset });
      }
      if (sl.action === 1 || sl.action === 2) {
        actions.push({ kind: 'bypass', slot: target.slot, name: target.name, path: target.path, on: sl.action === 1 });
      }
    }
    return {
      mode: 'scene',
      n: sw.n,
      sceneState: nextState,
      sceneName: stCfg.name || sw.label || `HC ${sw.n}`,
      actions,
    };
  }
}
