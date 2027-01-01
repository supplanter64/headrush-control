#!/usr/bin/env node
// Local bridge between the browser UI and the unit. Zero dependencies.
//   node server.mjs            -> http://localhost:8787
// The browser never talks to the unit directly: this server validates every write
// (the unit itself accepts wrong types) and relays live changes as Server-Sent Events.
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { HeadRush } from './hrclient.mjs';
import { qrTerminal } from './ui/qr.js';
import { extractSchema, diffSchemas } from '../scripts/api-snapshot.mjs';
import { UndoHistory } from './history.mjs';
import { HotspotManager } from './hotspot.mjs';
import { HcSwitchStore } from './hc-switches.mjs';

const PORT = Number(process.env.PORT ?? 8787);
const BIND = process.env.BIND ?? '0.0.0.0'; // set BIND=127.0.0.1 for localhost-only
let activePort = PORT;
let activeBind = BIND;
const UI_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'ui');
const DOCS_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'docs');
const DATA_DIR = process.env.HR_DATA_DIR || path.join(os.homedir(), '.config', 'headrush-control');
const EQ_PRESETS_FILE = path.join(DATA_DIR, 'global-eq-presets.json');
const UI_PREFS_FILE = path.join(DATA_DIR, 'ui-prefs.json');
const VALID_VIEWS = new Set(['advanced', 'basic', 'classic', 'perform']);
let cachedUiPrefs = null;

function normalizeView(v) {
  if (v === 'studio') return 'advanced';
  return VALID_VIEWS.has(v) ? v : null;
}

async function readUiPrefs() {
  if (cachedUiPrefs) return cachedUiPrefs;
  try {
    const raw = JSON.parse(await fs.readFile(UI_PREFS_FILE, 'utf8'));
    const defaultView = normalizeView(raw?.defaultView) ?? 'advanced';
    cachedUiPrefs = { defaultView };
  } catch {
    cachedUiPrefs = { defaultView: 'advanced' };
  }
  return cachedUiPrefs;
}

async function writeUiPrefs(patch) {
  const cur = await readUiPrefs();
  let nextView;
  if (patch?.defaultView !== undefined) {
    nextView = normalizeView(patch.defaultView);
    if (!nextView) {
      throw Object.assign(new Error('defaultView must be advanced, basic, classic, or perform'), { status: 400 });
    }
  }
  const next = { ...cur, ...(nextView ? { defaultView: nextView } : {}) };
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(UI_PREFS_FILE, JSON.stringify(next, null, 2) + '\n', 'utf8');
  cachedUiPrefs = next;
  return next;
}
const hr = new HeadRush({ host: process.env.HR_HOST || undefined });
const unitLabel = () => (hr.host ? (hr.hostName && hr.hostName !== hr.host ? `${hr.hostName} (${hr.host})` : hr.host) : null);

// List non-internal IPv4 addresses on this machine, preferring Wi-Fi/Ethernet (en/eth/wlan)
// over virtual VM/VPN bridges (e.g. Parallels 10.211.x / 10.37.x).
function lanAddresses() {
  const ifaces = os.networkInterfaces();
  const list = [];
  for (const [name, addrs] of Object.entries(ifaces)) {
    for (const a of addrs ?? []) {
      if (a.family !== 'IPv4' || a.internal) continue;
      const virtual = /^(vnic|bridge|utun|tun|tap|docker|vbox|vmnet|awdl|llw)/i.test(name)
        || /^10\.(211\.55|37\.129)\./.test(a.address)
        || /^169\.254\./.test(a.address);
      const phys = /^(en|eth|wlan|wl)/i.test(name) && !virtual;
      list.push({ name, address: a.address, rank: phys ? 0 : virtual ? 2 : 1 });
    }
  }
  list.sort((a, b) => a.rank - b.rank || a.name.localeCompare(b.name));
  // If we found at least one physical LAN IP, hide VM-only virtual interfaces.
  const hasPhysical = list.some((x) => x.rank === 0);
  return (hasPhysical ? list.filter((x) => x.rank < 2) : list).map((x) => ({ name: x.name, address: x.address }));
}

function bridgeInfo() {
  const lanEnabled = activeBind === '0.0.0.0' || activeBind === '::';
  let addrs = lanEnabled ? lanAddresses() : [];
  const apIp = hotspot.activeApIp();
  if (lanEnabled && apIp) {
    const apIface = hotspot.status().interface || 'ap';
    addrs = [{ name: apIface, address: apIp }, ...addrs.filter((a) => a.address !== apIp)];
  }
  return {
    port: activePort,
    bind: activeBind,
    lanEnabled,
    addresses: addrs,
    urls: addrs.map((a) => `http://${a.address}:${activePort}`),
    performUrls: addrs.map((a) => `http://${a.address}:${activePort}/perform`),
  };
}

// Only these objects may be written from the UI.
const WRITABLE = [/^\/Evil\/Engine\/Patch\/(?!(Chain|CurrentBlock|Rig)$)[^/]+$/, /^\/Evil\/Engine\/Tempo$/];

// ---- Live events ------------------------------------------------------------------------
const clients = new Set();
const broadcast = (event, data) => {
  const msg = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of clients) {
    try { res.write(msg); } catch { clients.delete(res); }
  }
};
const hotspot = new HotspotManager({
  dataDir: DATA_DIR,
  getPort: () => activePort,
  onChange: (st) => broadcast('hotspot', st),
});
const hotspotReady = hotspot.loadConfig().catch(() => {});
setInterval(() => {
  for (const res of clients) {
    try { res.write(': ping\n\n'); } catch { clients.delete(res); }
  }
}, 15_000).unref();
// The unit only flags structural changes as unsaved ("dirty"); parameter edits made over the
// API leave dirty=false, and loading another rig then silently throws them away. So the
// bridge keeps its own flag: set on any write from the UI, cleared when a different rig loads.
let edited = false;
// Some HeadRush firmware builds (notably Flex Prime with NAM / Volume pedal rigs) briefly
// flip /Evil/API/Rigs.dirty back to true ~700-1800ms after saveRig or loadRig with zero user
// edits. Track a short post-load/post-save settle window so spurious hardware dirty bounces
// are suppressed until an actual edit occurs (either via the bridge or on the touchscreen).
let cleanRigUntil = 0;
let unitDirtySuppressed = false;
const markRigCleanWindow = (ms = 3500) => {
  cleanRigUntil = Date.now() + ms;
  unitDirtySuppressed = false;
};
const setEdited = (v) => {
  if (v) unitDirtySuppressed = false;
  if (edited !== v) { edited = v; broadcast('edited', { edited }); }
};
const history = new UndoHistory({ maxEntries: 50, coalesceMs: 1500 });
const hcStore = new HcSwitchStore({ dataDir: DATA_DIR });
const broadcastHistory = () => broadcast('history', history.summary());
const recordHistory = (entry) => { history.record(entry); broadcastHistory(); };
const clearHistory = () => { history.clear(); broadcastHistory(); };
let historyBusy = false;

const prettyPathLabel = (p) => {
  if (p === '/Evil/Engine/Tempo') return 'Tempo';
  if (p.startsWith('/Evil/Engine/Patch/')) return p.slice('/Evil/Engine/Patch/'.length).replace(/_/g, ' ');
  return p.split('/').pop() || p;
};

async function applyHistoryEntry(entry, dir) {
  if (entry.kind === 'props') {
    const state = dir === 'undo' ? entry.before : entry.after;
    if (state.typed && Object.keys(state.typed).length) {
      await hr.setParams(state.path, state.typed, { real: !!state.real });
    }
    if (state.raw && Object.keys(state.raw).length) {
      await hr.set(state.path, state.raw);
    }
    return;
  }
  if (entry.kind === 'block') {
    const ser = dir === 'undo' ? entry.before : entry.after;
    if (typeof ser === 'string' && ser) {
      await hr.call(BLOCKS, 'deserializeBlock', [entry.name, entry.side ?? 0, ser]);
    }
    return;
  }
  if (entry.kind === 'fsMove') {
    const { from, to } = entry.after;
    const [a, b] = dir === 'undo' ? [to, from] : [from, to];
    await hr.call(FS, 'moveAssignment', [a - 1, b - 1]);
    await new Promise((r) => setTimeout(r, 150));
    return;
  }
  if (entry.kind === 'snapshot') {
    const snap = dir === 'undo' ? entry.before : entry.after;
    await importRigSnapshot(snap, { allowSkipUnsupported: true, record: false });
  }
}

async function jumpHistory(targetCursor) {
  if (historyBusy) throw Object.assign(new Error('undo/redo already in progress'), { status: 409 });
  const plan = history.planJump(targetCursor);
  if (plan.direction === 'none') {
    return { ok: true, direction: 'none', applied: 0, label: null, history: history.summary() };
  }
  historyBusy = true;
  try {
    for (const step of plan.steps) {
      await applyHistoryEntry(step, plan.direction);
    }
    history.commitJump(plan.target);
    setEdited(!history.isAtSaved());
    broadcastHistory();
    broadcast('structure', { notification: 'historyJump', direction: plan.direction });
    const last = plan.steps[plan.steps.length - 1];
    return {
      ok: true,
      direction: plan.direction,
      applied: plan.steps.length,
      label: last?.label ?? null,
      history: history.summary(),
    };
  } finally {
    historyBusy = false;
  }
}

async function toggleCompareHistory() {
  if (historyBusy) throw Object.assign(new Error('undo/redo already in progress'), { status: 409 });
  const plan = history.planCompareToggle();
  if (plan.direction === 'none') {
    return { ok: true, comparing: history.isComparing(), applied: 0, history: history.summary() };
  }
  historyBusy = true;
  try {
    for (const step of plan.steps) {
      await applyHistoryEntry(step, plan.direction);
    }
    history.commitCompareToggle(plan.target, plan.nextCompareReturn);
    // Keep edited flag true while auditioning original so the user doesn't lose edits by accident.
    setEdited(!history.isAtSaved() || history.isComparing());
    broadcastHistory();
    broadcast('structure', { notification: 'historyCompare', comparing: history.isComparing() });
    return {
      ok: true,
      comparing: history.isComparing(),
      applied: plan.steps.length,
      history: history.summary(),
    };
  } finally {
    historyBusy = false;
  }
}

hr.on('change', (c) => {
  if (c.path === '/Evil/API/Rigs' && c.prop === 'loadedID') {
    setEdited(false);
    markRigCleanWindow();
    clearHistory();
    hcStore.resetRuntime();
    broadcastHcSwitches();
  }
  if (c.path === '/Evil/API/Rigs' && c.prop === 'dirty') {
    if (c.value === true && !edited && Date.now() < cleanRigUntil) {
      unitDirtySuppressed = true;
      broadcast('change', { ...c, value: false });
      return;
    }
    if (c.value === false) unitDirtySuppressed = false;
  } else if (unitDirtySuppressed && Date.now() >= cleanRigUntil) {
    const isPatchEdit = c.path.startsWith('/Evil/Engine/Patch/') && c.prop !== 'Curve';
    const isHwAssignEdit = (c.path === '/Evil/Engine/FootSwitch' || c.path === '/Evil/Engine/Pedal1' || c.path === '/Evil/Engine/Pedal2')
      && !/^ModuleList\d+$/.test(c.prop);
    if (isPatchEdit || isHwAssignEdit) unitDirtySuppressed = false;
  }
  broadcast('change', c);
});
hr.on('notification', (m) => { if (m.notification !== 'propertyValueChanged') broadcast('structure', m); });
// Block categories and detected footswitch count are cached per connected unit.
let fsCountCache = null;
const PRODUCT_NAMES = {
  HG12: 'HeadRush Flex Prime',
  HV01: 'HeadRush Core',
  HG11: 'HeadRush Prime',
};
const PRODUCT_SHORT_NAMES = {
  HG12: 'Flex Prime',
  HV01: 'Core',
  HG11: 'Prime',
};
const PRODUCT_SLUGS = {
  HG12: 'flexprime',
  HV01: 'core',
  HG11: 'prime',
};

let discoveredUnits = [];
let discoverInFlight = null;

function formatDiscoveredUnit(u) {
  const shortFallback = (u.hostName || u.host || 'Unit').replace(/^headrush/i, '').replace(/\.local$/i, '') || u.host;
  return {
    host: u.host,
    hostName: u.hostName ?? u.host,
    product: u.product ?? null,
    modelName: PRODUCT_NAMES[u.product] ?? u.product ?? (u.hostName || u.host),
    shortName: PRODUCT_SHORT_NAMES[u.product] ?? shortFallback,
  };
}

async function refreshDiscoveredUnits() {
  if (discoverInFlight) return discoverInFlight;
  discoverInFlight = (async () => {
    try {
      const raw = await HeadRush.discoverAll(hr.candidates);
      const next = raw.map(formatDiscoveredUnit).sort((a, b) => a.shortName.localeCompare(b.shortName));
      const changed = JSON.stringify(next) !== JSON.stringify(discoveredUnits);
      discoveredUnits = next;
      if (changed) broadcast('units', discoveredUnits);
    } catch {}
    finally { discoverInFlight = null; }
    return discoveredUnits;
  })();
  return discoverInFlight;
}

async function liveSchemaInfo() {
  const subtree = await hr.subtree();
  const live = extractSchema(subtree);
  const slug = PRODUCT_SLUGS[live.unit.product] ?? String(live.unit.product || 'unknown').toLowerCase();
  return { live, slug };
}

async function schemaDiffView() {
  const { live, slug } = await liveSchemaInfo();
  const baselineRel = `docs/api-${slug}.json`;
  const baselinePath = path.join(DOCS_DIR, `api-${slug}.json`);
  let baseline = null;
  try {
    baseline = JSON.parse(await fs.readFile(baselinePath, 'utf8'));
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
  const diff = baseline ? diffSchemas(baseline, live) : null;
  return {
    unit: {
      ...live.unit,
      objectCount: Object.keys(live.objects).length,
      host: unitLabel(),
    },
    baseline: baseline
      ? {
        file: baselineRel,
        found: true,
        objectCount: Object.keys(baseline.objects ?? {}).length,
        modelCount: baseline.unit?.modelCount ?? null,
      }
      : { file: baselineRel, found: false },
    diff,
    checkedAt: new Date().toISOString(),
  };
}

async function footswitchCount() {
  if (fsCountCache) return fsCountCache;
  const m = await hr.schema(FS).catch(() => null);
  const nums = Object.keys(m?.properties ?? {})
    .map((k) => /^FootSwitchOn(\d+)$/.exec(k))
    .filter(Boolean)
    .map((x) => Number(x[1]));
  return (fsCountCache = nums.length ? Math.max(...nums) : 6);
}

async function capabilitiesView(rigsObj) {
  const [r, count] = await Promise.all([
    rigsObj ? Promise.resolve(rigsObj) : hr.get(RIGS).catch(() => ({})),
    footswitchCount(),
  ]);
  return {
    product: r.product ?? null,
    modelName: PRODUCT_NAMES[r.product] ?? r.product ?? null,
    footswitches: count,
    banks: count === 10 ? 2 : 1,
    hasVocals: !!r.hasVocals,
    hasAltOut: !!r.hasAltOut,
    hasExtAmp: !!r.hasExtAmp,
    hasSeperateOutput: !!r.hasSeperateOutput,
  };
}

hr.on('open', () => {
  console.log(`connected to ${unitLabel()}`);
  broadcast('device', hr.status());
});
hr.on('close', () => broadcast('device', hr.status()));
hr.on('host', () => { catalog = null; fsCountCache = null; categories.clear(); setEdited(false); clearHistory(); broadcast('device', hr.status()); });
hr.on('error', () => broadcast('device', hr.status()));
let discoveryTimer = null;
function startUnitDiscovery() {
  hr.connect().catch((e) => console.error('unit:', e.message)); // keeps retrying on its own
  // Keep an up-to-date list of online HeadRush units on LAN so the UI can show a 1-click unit switcher
  // whenever multiple units (e.g. Flex Prime + Core) are powered on. Skip periodic mDNS probes in local tests.
  if (!discoveryTimer && !/^127\.0\.0\.1(?::\d+)?$/.test(process.env.HR_HOST ?? '')) {
    refreshDiscoveredUnits();
    discoveryTimer = setInterval(refreshDiscoveredUnits, 45_000);
    discoveryTimer.unref();
  }
}

// ---- Block view model -------------------------------------------------------------------
async function blockView(name) {
  const p = HeadRush.blockPath(name);
  const [m, v] = await Promise.all([hr.schema(p), hr.get(p)]);
  const props = m.properties ?? {};
  const order = Array.isArray(v.order) && v.order.length ? v.order : Object.keys(props);
  // labels runs parallel to order. A blank label is the unit saying "hide this control for
  // now": e.g. the ms Delay knob while Sync is on (its value is then -1), or knobs the chosen
  // amp model doesn't have. The labels change live as those settings change.
  const hasLabels = Array.isArray(v.labels) && v.labels.length === v.order?.length;
  const labels = hasLabels ? v.labels : order;
  const describe = (k, label) => {
    const pm = props[k];
    if (!pm) return null;
    const o = pm['x-options'] ?? {};
    label = label || k.replace(/([a-z])([A-Z])/g, '$1 $2');
    if (pm.type === 'string' && o.fileType !== undefined) {
      const fullPath = typeof v[k] === 'string' ? v[k] : '';
      return {
        key: k, label, kind: 'file',
        value: fullPath ? fullPath.split('/').pop() : '',
        fullPath,
        fileType: o.fileType,
        startPath: o.startPath ?? '',
      };
    }
    if (pm.type === 'boolean' && Array.isArray(o.strings) && o.strings.length === 2) {
      return { key: k, label, kind: 'toggle', value: v[k], states: o.strings };
    }
    if (pm.type === 'number' && pm.minimum !== undefined) {
      return { key: k, label, kind: 'number', value: v[k], min: pm.minimum, max: pm.maximum,
               format: o.format ?? '%.2f', log: o.normalizeAlgo === 6, algo: o.normalizeAlgo ?? 0, def: o.default };
    }
    if (pm.type === 'integer' && Array.isArray(o.strings)) {
      return { key: k, label, kind: 'choice', value: v[k], min: pm.minimum, options: o.strings };
    }
    if (pm.type === 'boolean' && k !== 'On') return { key: k, label, kind: 'toggle', value: v[k] };
    return null;
  };
  const main = order.map((k, i) => (hasLabels && !labels[i] ? null : describe(k, labels[i] ?? k))).filter(Boolean);
  const shown = new Set(order);
  // Dual-capable blocks (NAM, Amp, Cab, IR, Clones) expose Doubling / DoubleMode / Width / Balance
  // in `order` with blank `labels` because the unit renders them in a dedicated dual header bar.
  let dual = null;
  if (props.Doubling) {
    const [chainInfo, chainSlots] = await Promise.all([
      hr.get(CHAIN).catch(() => ({})),
      hr.chain().catch(() => []),
    ]);
    const slotEntry = chainSlots.find((s) => s.path === p);
    const canDouble = slotEntry ? chainInfo[`CanDouble${slotEntry.slot}`] !== false : true;
    dual = {
      enabled: v.Doubling === true,
      canDouble,
      doublingStates: props.Doubling['x-options']?.strings ?? ['Single', 'Double'],
      mode: v.DoubleMode === true,
      modeStates: props.DoubleMode?.['x-options']?.strings ?? ['Stereo', 'Switch'],
      activeSide: chainInfo.DoubleSwitch === true ? 1 : 0,
      preset2: v.PresetName2 ?? '',
      width: props.Width ? describe('Width', 'Width') : null,
      balance: props.Balance ? describe('Balance', 'Balance') : null,
    };
  }
  // Dual blocks (e.g. Neural Amp Modeler) carry a second set of parameters suffixed "2".
  const groups = [];
  if (main.some((c) => /2$/.test(c.key) && props[c.key.slice(0, -1)])) {
    const isB = (c) => /2$/.test(c.key) && props[c.key.slice(0, -1)];
    const isA = (c) => props[`${c.key}2`];
    const shared = main.filter((c) => !isA(c) && !isB(c));
    const aCtrls = main.filter(isA);
    const bCtrls = main.filter(isB);
    if (dual && !dual.enabled) {
      // Single mode: show only the single-instance controls (hide B row until Double is enabled).
      groups.push({ title: 'Parameters', controls: [...shared, ...aCtrls] });
    } else {
      if (shared.length) groups.push({ title: 'Parameters', controls: shared });
      groups.push({ title: 'A', side: 0, preset: v.PresetName ?? '', controls: aCtrls });
      groups.push({ title: 'B', side: 1, preset: v.PresetName2 ?? '', controls: bCtrls });
    }
  } else {
    groups.push({ title: 'Parameters', controls: main });
  }
  // Slot EQ / mix / phase controls live behind the "Slt" prefix on every block.
  const SLOT_LABELS = { SltEQOn: 'EQ', SltEQHP: 'Low cut', SltEQLP: 'High cut', SltEQF: 'Freq', SltEQG: 'Gain',
                        SltEQQ: 'Q', SltMix: 'Mix', SltPhase: 'Phase L', SltPhaseR: 'Phase R' };
  const slot = Object.keys(SLOT_LABELS).filter((k) => props[k] && !shown.has(k)).map((k) => describe(k, SLOT_LABELS[k])).filter(Boolean);
  groups.push({ title: 'Slot EQ & mix', controls: slot });
  const IO_BLOCKS = ['Input', 'Output', 'Mix', 'Input Vocal', 'Output Vocal'];
  const category = IO_BLOCKS.includes(name) ? name : await categoryOf(name);
  return { name, path: p, on: v.On, preset: v.PresetName, category, dual, groups: groups.filter((g) => g.controls.length) };
}

// ---- Rigs & setlists --------------------------------------------------------------------
const RIGS = '/Evil/API/Rigs', SETLISTS = '/Evil/API/Setlists', DIALOG = '/Evil/API/RigSaveDialog';

async function rigsView() {
  const [r, s] = await Promise.all([hr.get(RIGS), hr.get(SETLISTS)]);
  return {
    setlists: s.SetlistIds.map((id, i) => ({ id, name: s.SetlistNames[i], count: s.SetlistCounts[i] })),
    setlist: { id: s.loadedID, name: s.loadedID ? s.loadedName : 'All rigs' },
    // The rigs in the current view: the loaded setlist, or every rig when setlist id is "".
    rigs: r.RigIds.map((id, i) => ({ id, sr: r.RigSrIds[i] ?? '', name: r.RigNames[i], color: r.RigColors?.[i] ?? 0 })),
    loaded: { id: r.loadedID, sr: r.loadedSrID, name: r.loadedName, dirty: unitDirtySuppressed ? false : r.dirty, color: r.loadedColor ?? 0 },
    palette: PALETTE,
    edited,
  };
}

// loadRigConfirm loads straight away when the unit thinks the rig is clean. When it is dirty
// the unit raises its save dialog (RigSaveDialog.displayDialog) and waits for cancel/discard.
async function loadRig(id, sr, force) {
  if (edited && !force) return { needsConfirm: true };
  const skipUnitDialog = unitDirtySuppressed && !edited;
  await hr.call(RIGS, skipUnitDialog ? 'loadRig' : 'loadRigConfirm', [id, sr ?? '']);
  // Wait for either the new rig to finish loading (NAM/SuperClone rigs can take ~0.5–1.5s)
  // or the unit's unsaved-changes dialog to appear.
  const deadline = Date.now() + 2500;
  let dialog = false;
  let loaded = false;
  while (Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 120));
    const [d, r] = await Promise.all([
      hr.get(DIALOG).catch(() => ({})),
      hr.get(RIGS).catch(() => ({})),
    ]);
    if (d.displayDialog) { dialog = true; break; }
    if (r.loadedID === id && (!sr || r.loadedSrID === sr)) { loaded = true; break; }
  }
  if (!dialog) {
    setEdited(false);
    markRigCleanWindow();
    clearHistory();
    broadcast('structure', { notification: 'rigLoaded', id });
  }
  return { dialog, loaded };
}

// Saving. saveRig overwrites the loaded rig's file. saveRigAs creates a new rig file, loads
// it, and adds it to the current setlist (not when viewing "All rigs").
async function saveRig() {
  markRigCleanWindow();
  const ok = await hr.call(RIGS, 'saveRig', []);
  if (!ok) throw new Error('the unit refused to save this rig');
  setEdited(false);
  history.markSaved();
  broadcastHistory();
  return { ok: true };
}

const cleanName = (n) => String(n ?? '').replace(/[<>:"/\\|?*]/g, '').trim().slice(0, 200);
async function saveRigAs(name) {
  const clean = cleanName(name);
  if (!clean) throw Object.assign(new Error('give the rig a name'), { status: 400 });
  const r = await hr.get(RIGS);
  if (r.AllRigNames.some((n) => n.toLowerCase() === clean.toLowerCase())) {
    throw Object.assign(new Error(`a rig called "${clean}" already exists`), { status: 409 });
  }
  markRigCleanWindow();
  const ok = await hr.call(RIGS, 'saveRigAs', [clean, -1]);
  if (!ok) throw new Error('the unit refused to save the new rig');
  setEdited(false);
  history.markSaved();
  broadcastHistory();
  return { ok: true, name: clean };
}

async function makeNewRig(force) {
  if (edited && !force) return { needsConfirm: true };
  await hr.call(RIGS, 'makeNewRigConfirm', [-1]);
  await new Promise((r) => setTimeout(r, 400));
  const d = await hr.get(DIALOG);
  if (!d.displayDialog) {
    setEdited(false);
    clearHistory();
    broadcast('structure', { notification: 'rigLoaded' });
  }
  return { dialog: !!d.displayDialog };
}

async function renameRig({ id, name }) {
  const clean = cleanName(name);
  if (!clean) throw Object.assign(new Error('give the rig a name'), { status: 400 });
  const r = await hr.get(RIGS);
  const targetId = id || r.loadedID;
  const oldIdx = (r.AllRigIds ?? []).indexOf(targetId);
  const oldName = oldIdx >= 0 ? r.AllRigNames?.[oldIdx] : r.loadedName;
  const dup = r.AllRigNames.some((n, i) => r.AllRigIds[i] !== targetId && n.toLowerCase() === clean.toLowerCase());
  if (dup) throw Object.assign(new Error(`a rig called "${clean}" already exists`), { status: 409 });
  const ok = !id || id === r.loadedID
    ? await hr.call(RIGS, 'renameLoadedRig', [clean])
    : await hr.call(RIGS, 'renameRig', [id, clean]);
  if (ok === false) throw new Error('the unit refused to rename this rig');
  if (oldName) await hcStore.renameRig(oldName, clean).catch(() => {});
  return { ok: true, id: targetId, name: clean };
}

async function deleteRig(id) {
  if (!id || typeof id !== 'string') throw Object.assign(new Error('rig id required'), { status: 400 });
  const ok = await hr.call(RIGS, 'deleteRig', [id]);
  if (ok === false) throw new Error('the unit refused to delete this rig');
  return { ok: true };
}

async function setRigColor(color) {
  if (!Number.isInteger(color) || color < 1 || color > 13) {
    throw Object.assign(new Error('color must be an integer 1–13'), { status: 400 });
  }
  const prev = (await hr.get(RIGS).catch(() => ({}))).loadedColor ?? 1;
  await hr.setParams(RIGS, { loadedColor: color });
  setEdited(true);
  if (prev !== color) {
    recordHistory({
      kind: 'props',
      label: `Rig Color → ${PALETTE[color] ?? color}`,
      coalesceKey: 'rig:color',
      before: { path: RIGS, typed: { loadedColor: prev } },
      after: { path: RIGS, typed: { loadedColor: color } },
    });
  }
  return { ok: true, color, colorName: PALETTE[color] };
}

// ---- Rig Snapshot Export / Import & Unit Backup -----------------------------------------
const RESOURCE_ROOTS = [
  { root: 'Neural Amp Modeler', fileType: 9, label: 'NAM (.nam)', short: 'NAM' },
  { root: 'Impulse Responses', fileType: 2, label: 'Impulse Responses (.wav)', short: 'IR' },
  { root: 'SuperClones', fileType: 8, label: 'SuperClones (.sc)', short: 'SuperClones' },
  { root: 'Amp Clones', fileType: 7, label: 'Amp & Pedal Clones', short: 'Clones' },
  { root: 'Reverbs', fileType: 12, label: 'Reverbs (C-Verb)', short: 'Reverbs' },
];

async function extractBlockResources(client, activeSlots) {
  const resources = [];
  await Promise.all(activeSlots.map(async (s) => {
    const [meta, vals] = await Promise.all([
      client.schema(s.path).catch(() => null),
      client.get(s.path).catch(() => null),
    ]);
    if (!meta?.properties || !vals) return;
    for (const [key, pm] of Object.entries(meta.properties)) {
      const o = pm?.['x-options'];
      if (pm?.type !== 'string' || o?.fileType === undefined || !o?.startPath) continue;
      const raw = String(vals[key] ?? '').replace(/^\/+/, '').trim();
      if (!raw) continue;
      resources.push({ block: s.name, key, fileType: o.fileType, startPath: o.startPath, filePath: raw });
    }
  }));
  resources.sort((a, b) => a.block.localeCompare(b.block) || a.key.localeCompare(b.key));
  return resources;
}

async function checkMissingResources(client, resources = [], lsCache = new Map()) {
  if (!Array.isArray(resources) || !resources.length) return [];
  const missing = [];
  for (const res of resources) {
    const clean = String(res?.filePath ?? '').replace(/^\/+/, '').trim();
    if (!clean || !clean.includes('/')) continue;
    const slash = clean.lastIndexOf('/');
    const dir = clean.slice(0, slash);
    const file = clean.slice(slash + 1);
    const ft = Number(res.fileType);
    if (!Number.isInteger(ft)) continue;
    const cacheKey = `${dir}\0${ft}`;
    let files = lsCache.get(cacheKey);
    if (!files) {
      files = await client.call('/Evil/API/FileAccess', 'ls', [dir, ft]).catch(() => []);
      if (!Array.isArray(files)) files = [];
      lsCache.set(cacheKey, files);
    }
    if (!files.includes(file)) {
      missing.push({ block: res.block, key: res.key, fileType: ft, startPath: res.startPath, filePath: clean });
    }
  }
  return missing;
}

async function exportRigSnapshot(client = hr) {
  const [r, ch, tempo, chain, fs, p1, p2] = await Promise.all([
    client.get(RIGS),
    client.get(CHAIN),
    client.readParams('/Evil/Engine/Tempo'),
    client.chain(),
    client.get(FS),
    client.get('/Evil/Engine/Pedal1'),
    client.get('/Evil/Engine/Pedal2'),
  ]);
  const ioNames = ['Input', 'Output', 'Mix'];
  const activeSlots = chain.filter((s) => s.path);
  const blockNames = [...ioNames, ...activeSlots.map((s) => s.name)];
  const [serialized, slotOn, resources] = await Promise.all([
    Promise.all(blockNames.map(async (name) => [name, await client.call(BLOCKS, 'serializeBlock', [name, 0]).catch(() => null)])),
    Promise.all(activeSlots.map(async (s) => [s.slot, !!(await client.get(s.path).catch(() => ({}))).On])),
    extractBlockResources(client, activeSlots),
  ]);
  const onBySlot = new Map(slotOn);
  return {
    format: 'headrush-rig-snapshot/v1',
    exportedAt: new Date().toISOString(),
    unit: { product: r.product ?? null, host: client.hostName || client.host },
    rig: {
      id: r.loadedID,
      name: r.loadedName,
      color: r.loadedColor ?? 0,
      routing: ch.Routing ?? 0,
      tempo: typeof tempo?.Tempo?.real === 'number' ? Math.round(tempo.Tempo.real * 100) / 100 : 120,
    },
    chain: chain.map((s) => ({ slot: s.slot, name: s.path ? s.name : null, on: s.path ? !!onBySlot.get(s.slot) : false })),
    blocks: Object.fromEntries(serialized.filter(([, v]) => typeof v === 'string' && v)),
    resources,
    hardware: { footswitch: fs, pedal1: p1, pedal2: p2 },
  };
}

async function importRigSnapshot(snap, { client = hr, allowSkipUnsupported = false, record = true, lsCache = new Map() } = {}) {
  if (!snap || snap.format !== 'headrush-rig-snapshot/v1' || !Array.isArray(snap.chain)) {
    throw Object.assign(new Error('invalid rig snapshot file (expected headrush-rig-snapshot/v1)'), { status: 400 });
  }
  const beforeSnap = client === hr && record ? await exportRigSnapshot().catch(() => null) : null;
  const types = client === hr
    ? (await modelCatalog()).types
    : ((await client.get(BLOCKS)).ModuleTypes ?? []);
  const skipped = [];
  const warnings = [];
  const desired = Array.from({ length: 14 }, (_, i) => {
    const entry = snap.chain.find((s) => s.slot === i + 1);
    if (!entry?.name) return { slot: i, idx: 0, name: null, on: false };
    const idx = types.indexOf(entry.name);
    if (idx < 1) {
      if (allowSkipUnsupported) {
        skipped.push(entry.name);
        return { slot: i, idx: 0, name: null, on: false };
      }
      throw Object.assign(new Error(`unsupported block model on this unit: ${entry.name}`), { status: 400 });
    }
    return { slot: i, idx, name: entry.name, on: entry.on !== false };
  });

  let routing = snap.rig?.routing;
  if (Number.isInteger(routing)) {
    if (allowSkipUnsupported && routing >= 5) {
      const destRigs = await client.get(RIGS).catch(() => ({}));
      if (!destRigs.hasVocals) {
        warnings.push(`Routing ${routing} requires vocals; fell back to Straight Path (0)`);
        routing = 0;
      }
    }
    await client.setParams(CHAIN, { Routing: routing });
  }
  // Clear all slots first so no block name exists in two slots at once.
  const curChain = await client.get(CHAIN);
  for (let i = 0; i < 14; i++) {
    if ((curChain[`ModuleType${i + 1}`] ?? 0) !== 0) await client.call(CHAIN, 'setModuleTypeInternal', [i, 0]);
  }
  for (const d of desired) {
    if (d.idx > 0) await client.call(CHAIN, 'setModuleTypeInternal', [d.slot, d.idx]);
  }
  for (let tries = 0; tries < 20; tries++) {
    const now = await client.get(CHAIN);
    if (desired.every((d) => (now[`ModuleType${d.slot + 1}`] ?? 0) === d.idx)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  const blocks = snap.blocks ?? {};
  for (const name of ['Input', 'Output', 'Mix', ...desired.filter((d) => d.name).map((d) => d.name)]) {
    if (typeof blocks[name] === 'string' && blocks[name]) {
      await client.call(BLOCKS, 'deserializeBlock', [name, 0, blocks[name]]).catch(() => {});
    }
  }
  for (const d of desired) {
    if (d.name) await client.setParams(HeadRush.blockPath(d.name), { On: d.on }).catch(() => {});
  }
  if (typeof snap.rig?.tempo === 'number' && snap.rig.tempo >= 30 && snap.rig.tempo <= 240) {
    await client.setParams('/Evil/Engine/Tempo', { Tempo: snap.rig.tempo }, { real: true }).catch(() => {});
  }
  if (Number.isInteger(snap.rig?.color) && snap.rig.color >= 1 && snap.rig.color <= 13) {
    await client.setParams(RIGS, { loadedColor: snap.rig.color }).catch(() => {});
  }
  const activeNames = new Set(desired.filter((d) => d.name).map((d) => d.name));
  const checkableResources = (snap.resources ?? []).filter((r) => activeNames.has(r.block));
  const missingResources = await checkMissingResources(client, checkableResources, lsCache);

  if (client === hr) {
    setEdited(true);
    if (record && beforeSnap) {
      const afterSnap = await exportRigSnapshot().catch(() => snap);
      recordHistory({
        kind: 'snapshot',
        label: `Import “${snap.rig?.name ?? 'rig'}”`,
        before: beforeSnap,
        after: afterSnap,
      });
    }
  }
  return {
    ok: true,
    name: snap.rig?.name ?? 'Imported rig',
    blocks: desired.filter((d) => d.name).length,
    skipped,
    warnings,
    missingResources,
  };
}

async function transferRigToUnit({ targetHost, switchToTarget = false }) {
  const cleanTarget = sanitizeHost(targetHost);
  if (!cleanTarget) throw Object.assign(new Error('targetHost required'), { status: 400 });
  if (cleanTarget === hr.host || cleanTarget === hr.hostName) {
    throw Object.assign(new Error('target unit is the same as the currently connected unit'), { status: 400 });
  }
  const snap = await exportRigSnapshot();
  const dest = new HeadRush({ host: cleanTarget });
  await dest.resolveHost();
  const destRigs = await dest.get(RIGS);
  const destModel = PRODUCT_NAMES[destRigs?.product] ?? destRigs?.product ?? cleanTarget;
  const result = await importRigSnapshot(snap, { client: dest, allowSkipUnsupported: true, record: false });
  if (switchToTarget) {
    await hr.setTarget(cleanTarget).catch(() => {});
    setEdited(true);
  }
  return {
    ...result,
    sourceUnit: snap.unit?.product ? (PRODUCT_NAMES[snap.unit.product] ?? snap.unit.product) : unitLabel(),
    targetHost: cleanTarget,
    targetModel: destModel,
    switched: !!switchToTarget,
  };
}

// ---- Batch Rig Compare & Sync Between Units ---------------------------------------------
async function readUnitRigInventory(rawHost) {
  const host = sanitizeHost(rawHost);
  if (!host) throw Object.assign(new Error('unit host required'), { status: 400 });
  const c = new HeadRush({ host });
  await c.resolveHost();
  const r = await c.get(RIGS);
  const ids = r.AllRigIds ?? r.RigIds ?? [];
  const names = r.AllRigNames ?? r.RigNames ?? [];
  const colors = r.AllRigColors ?? r.RigColors ?? [];
  const rigs = ids.map((id, i) => ({ id, name: names[i] ?? id, color: colors[i] ?? 0 }));
  return {
    host,
    resolvedHost: c.host,
    product: r.product ?? null,
    modelName: PRODUCT_NAMES[r.product] ?? r.product ?? host,
    shortName: PRODUCT_SHORT_NAMES[r.product] ?? host.replace(/\.local$/, ''),
    hasVocals: !!r.hasVocals,
    loadedId: r.loadedID ?? null,
    loadedName: r.loadedName ?? null,
    rigCount: rigs.length,
    rigs,
  };
}

async function compareUnitsView(hostA, hostB) {
  let a = hostA ? sanitizeHost(hostA) : '';
  let b = hostB ? sanitizeHost(hostB) : '';
  if (!a || !b) {
    const units = discoveredUnits.length >= 2 ? discoveredUnits : await refreshDiscoveredUnits();
    if (units.length < 2) {
      throw Object.assign(new Error('At least two HeadRush units must be online on your Wi-Fi to compare rigs'), { status: 400 });
    }
    a = a || (units[0].hostName || units[0].host);
    b = b || (units[1].hostName || units[1].host);
  }
  if (a === b) throw Object.assign(new Error('Choose two different HeadRush units to compare'), { status: 400 });
  const [invA, invB] = await Promise.all([readUnitRigInventory(a), readUnitRigInventory(b)]);
  const mapA = new Map(invA.rigs.map((r) => [r.name.trim().toLowerCase(), r]));
  const mapB = new Map(invB.rigs.map((r) => [r.name.trim().toLowerCase(), r]));
  const onlyA = [];
  const onlyB = [];
  const both = [];
  for (const [k, rA] of mapA) {
    const rB = mapB.get(k);
    if (rB) both.push({ name: rA.name, idA: rA.id, idB: rB.id, colorA: rA.color, colorB: rB.color });
    else onlyA.push(rA);
  }
  for (const [k, rB] of mapB) {
    if (!mapA.has(k)) onlyB.push(rB);
  }
  onlyA.sort((x, y) => x.name.localeCompare(y.name));
  onlyB.sort((x, y) => x.name.localeCompare(y.name));
  both.sort((x, y) => x.name.localeCompare(y.name));
  const summary = ({ rigs: _r, ...rest }) => rest;
  return { unitA: summary(invA), unitB: summary(invB), onlyA, onlyB, both };
}

async function waitForLoadedRig(client, rigId, timeoutMs = 3000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    const r = await client.get(RIGS).catch(() => null);
    if (r?.loadedID === rigId) return true;
    await new Promise((res) => setTimeout(res, 120));
  }
  return false;
}

async function syncRigsBetweenUnits({ sourceHost, targetHost, rigIds, saveOnTarget = true }) {
  const srcHost = sanitizeHost(sourceHost);
  const dstHost = sanitizeHost(targetHost);
  if (!srcHost || !dstHost) throw Object.assign(new Error('sourceHost and targetHost required'), { status: 400 });
  if (srcHost === dstHost) throw Object.assign(new Error('source and target units must be different'), { status: 400 });
  if (!Array.isArray(rigIds) || !rigIds.length || rigIds.length > 20) {
    throw Object.assign(new Error('rigIds must contain 1–20 rig IDs'), { status: 400 });
  }
  const src = new HeadRush({ host: srcHost });
  const dst = new HeadRush({ host: dstHost });
  await Promise.all([src.resolveHost(), dst.resolveHost()]);
  const [srcRigs, dstRigs] = await Promise.all([src.get(RIGS), dst.get(RIGS)]);
  const origSrcId = srcRigs.loadedID;
  const origSrcSr = srcRigs.loadedSrID ?? '';
  const srcNameById = new Map((srcRigs.AllRigIds ?? []).map((id, i) => [id, (srcRigs.AllRigNames ?? [])[i]]));
  const existingDstNames = new Set((dstRigs.AllRigNames ?? []).map((n) => String(n).toLowerCase()));

  const copied = [];
  const failed = [];
  const dstLsCache = new Map();
  try {
    for (const rid of rigIds) {
      const rigName = srcNameById.get(rid);
      if (!rigName) {
        failed.push({ id: rid, error: 'rig not found on source unit' });
        continue;
      }
      try {
        if ((await src.get(RIGS)).loadedID !== rid) {
          await src.call(RIGS, 'loadRigConfirm', [rid, '']);
          const loaded = await waitForLoadedRig(src, rid, 3500);
          if (!loaded) throw new Error('timed out loading rig on source unit (check for unsaved changes dialog)');
        }
        const snap = await exportRigSnapshot(src);
        const imp = await importRigSnapshot(snap, { client: dst, allowSkipUnsupported: true, record: false, lsCache: dstLsCache });
        let savedName = null;
        if (saveOnTarget) {
          const base = cleanName(rigName) || 'Synced Rig';
          let candidate = base;
          let suffix = 2;
          while (existingDstNames.has(candidate.toLowerCase())) {
            candidate = `${base} (${suffix++})`;
          }
          const ok = await dst.call(RIGS, 'saveRigAs', [candidate, -1]);
          if (ok === false) throw new Error(`destination unit refused to save "${candidate}"`);
          existingDstNames.add(candidate.toLowerCase());
          savedName = candidate;
        }
        copied.push({
          id: rid,
          name: rigName,
          savedName,
          blocks: imp.blocks,
          skipped: imp.skipped,
          warnings: imp.warnings,
          missingResources: imp.missingResources ?? [],
        });
      } catch (e) {
        failed.push({ id: rid, name: rigName, error: e.message });
      }
    }
  } finally {
    if (origSrcId) {
      const nowSrc = await src.get(RIGS).catch(() => null);
      if (nowSrc?.loadedID !== origSrcId) {
        await src.call(RIGS, 'loadRigConfirm', [origSrcId, origSrcSr]).catch(() => {});
        await waitForLoadedRig(src, origSrcId, 2500);
      }
    }
  }
  return {
    ok: failed.length === 0,
    sourceModel: PRODUCT_NAMES[srcRigs.product] ?? srcRigs.product ?? srcHost,
    targetModel: PRODUCT_NAMES[dstRigs.product] ?? dstRigs.product ?? dstHost,
    copied,
    failed,
  };
}

async function walkResourceRoot(client, { root, fileType, short }, { maxDepth = 6, maxDirs = 150 } = {}) {
  const results = [];
  const queue = [{ dir: root, depth: 0 }];
  let visited = 0;
  while (queue.length && visited < maxDirs) {
    const batch = queue.splice(0, 6);
    await Promise.all(batch.map(async ({ dir, depth }) => {
      visited++;
      const [folders, files] = await Promise.all([
        depth < maxDepth ? client.call('/Evil/API/FileAccess', 'ls', [dir, 0]).catch(() => []) : Promise.resolve([]),
        client.call('/Evil/API/FileAccess', 'ls', [dir, fileType]).catch(() => []),
      ]);
      for (const f of Array.isArray(files) ? files : []) {
        results.push({ path: `${dir}/${f}`, root, short });
      }
      for (const sub of Array.isArray(folders) ? folders : []) {
        if (sub && !sub.startsWith('.')) queue.push({ dir: `${dir}/${sub}`, depth: depth + 1 });
      }
    }));
  }
  return results;
}

async function readUnitResources(rawHost) {
  const host = sanitizeHost(rawHost);
  if (!host) throw Object.assign(new Error('unit host required'), { status: 400 });
  const c = new HeadRush({ host });
  await c.resolveHost();
  const [r, perRoot] = await Promise.all([
    c.get(RIGS),
    Promise.all(RESOURCE_ROOTS.map((rt) => walkResourceRoot(c, rt))),
  ]);
  const files = perRoot.flat().sort((a, b) => a.path.localeCompare(b.path));
  return {
    host,
    resolvedHost: c.host,
    product: r.product ?? null,
    modelName: PRODUCT_NAMES[r.product] ?? r.product ?? host,
    shortName: PRODUCT_SHORT_NAMES[r.product] ?? host.replace(/\.local$/, ''),
    fileCount: files.length,
    files,
  };
}

async function compareUnitResourcesView(hostA, hostB) {
  let a = hostA ? sanitizeHost(hostA) : '';
  let b = hostB ? sanitizeHost(hostB) : '';
  if (!a || !b) {
    const units = discoveredUnits.length >= 2 ? discoveredUnits : await refreshDiscoveredUnits();
    if (units.length < 2) {
      throw Object.assign(new Error('At least two HeadRush units must be online on your Wi-Fi to compare resources'), { status: 400 });
    }
    a = a || (units[0].hostName || units[0].host);
    b = b || (units[1].hostName || units[1].host);
  }
  if (a === b) throw Object.assign(new Error('Choose two different HeadRush units to compare'), { status: 400 });
  const [resA, resB] = await Promise.all([readUnitResources(a), readUnitResources(b)]);
  const mapA = new Map(resA.files.map((f) => [f.path, f]));
  const mapB = new Map(resB.files.map((f) => [f.path, f]));
  const onlyA = [], onlyB = [], both = [];
  for (const [p, f] of mapA) {
    if (mapB.has(p)) both.push(f);
    else onlyA.push(f);
  }
  for (const [p, f] of mapB) {
    if (!mapA.has(p)) onlyB.push(f);
  }
  const summary = ({ files: _f, ...rest }) => rest;
  return { unitA: summary(resA), unitB: summary(resB), roots: RESOURCE_ROOTS, onlyA, onlyB, both };
}

async function readUnitSetlists(rawHost) {
  const host = sanitizeHost(rawHost);
  if (!host) throw Object.assign(new Error('unit host required'), { status: 400 });
  const c = new HeadRush({ host });
  await c.resolveHost();
  const [r, s] = await Promise.all([c.get(RIGS), c.get(SETLISTS)]);
  const allIds = r.AllRigIds ?? r.RigIds ?? [];
  const allNames = r.AllRigNames ?? r.RigNames ?? [];
  const nameById = new Map(allIds.map((id, i) => [id, allNames[i] ?? id]));
  const ids = s.SetlistIds ?? [];
  const names = s.SetlistNames ?? [];
  const counts = s.SetlistCounts ?? [];
  const setlists = await Promise.all(ids.map(async (id, i) => {
    const raw = await c.call(SETLISTS, 'getSetlist', [id]).catch(() => null);
    let parsed = null;
    try { parsed = raw ? JSON.parse(raw) : null; } catch {}
    const rigIds = parsed?.rigs ?? [];
    const rigs = rigIds.map((rid, j) => ({
      id: rid,
      name: nameById.get(rid) ?? parsed?.rig_names?.[j] ?? rid,
    }));
    const slName = names[i] ?? parsed?.name ?? id;
    return {
      id,
      name: slName,
      count: rigs.length || counts[i] || 0,
      readonly: !!parsed?.readonly || slName === 'HeadRush Cloud',
      rigs,
    };
  }));
  return {
    host,
    resolvedHost: c.host,
    product: r.product ?? null,
    modelName: PRODUCT_NAMES[r.product] ?? r.product ?? host,
    shortName: PRODUCT_SHORT_NAMES[r.product] ?? host.replace(/\.local$/, ''),
    hasVocals: !!r.hasVocals,
    hasSongView: !!r.hasSongView,
    rigNamesLower: new Set(allNames.map((n) => String(n).trim().toLowerCase())),
    setlistCount: setlists.length,
    setlists,
  };
}

async function compareUnitSetlistsView(hostA, hostB) {
  let a = hostA ? sanitizeHost(hostA) : '';
  let b = hostB ? sanitizeHost(hostB) : '';
  if (!a || !b) {
    const units = discoveredUnits.length >= 2 ? discoveredUnits : await refreshDiscoveredUnits();
    if (units.length < 2) {
      throw Object.assign(new Error('At least two HeadRush units must be online on your Wi-Fi to compare setlists'), { status: 400 });
    }
    a = a || (units[0].hostName || units[0].host);
    b = b || (units[1].hostName || units[1].host);
  }
  if (a === b) throw Object.assign(new Error('Choose two different HeadRush units to compare'), { status: 400 });
  const [slA, slB] = await Promise.all([readUnitSetlists(a), readUnitSetlists(b)]);
  const annotate = (list, otherNames) => list.map((sl) => {
    const missing = sl.rigs.filter((r) => !otherNames.has(r.name.trim().toLowerCase()));
    return { ...sl, missingOnOtherCount: missing.length, missingRigNames: missing.map((r) => r.name) };
  });
  const summary = ({ setlists: _s, rigNamesLower: _r, ...rest }) => rest;
  return {
    unitA: summary(slA),
    unitB: summary(slB),
    setlistsA: annotate(slA.setlists, slB.rigNamesLower),
    setlistsB: annotate(slB.setlists, slA.rigNamesLower),
  };
}

async function syncSetlistBetweenUnits({ sourceHost, targetHost, setlistId, copyMissingRigs = true }) {
  const srcHost = sanitizeHost(sourceHost);
  const dstHost = sanitizeHost(targetHost);
  if (!srcHost || !dstHost || !setlistId) {
    throw Object.assign(new Error('sourceHost, targetHost, and setlistId required'), { status: 400 });
  }
  if (srcHost === dstHost) throw Object.assign(new Error('source and target units must be different'), { status: 400 });

  const src = new HeadRush({ host: srcHost });
  const dst = new HeadRush({ host: dstHost });
  await Promise.all([src.resolveHost(), dst.resolveHost()]);

  const [srcRigs, srcSl, dstRigs, dstSl, rawSl] = await Promise.all([
    src.get(RIGS),
    src.get(SETLISTS),
    dst.get(RIGS),
    dst.get(SETLISTS),
    src.call(SETLISTS, 'getSetlist', [setlistId]),
  ]);
  if (!rawSl) throw Object.assign(new Error('source setlist not found'), { status: 404 });
  const parsed = JSON.parse(rawSl);
  const srcSlIdx = (srcSl.SetlistIds ?? []).indexOf(setlistId);
  const slName = (srcSlIdx >= 0 ? srcSl.SetlistNames[srcSlIdx] : parsed.name) || 'Synced Setlist';
  const srcNameById = new Map((srcRigs.AllRigIds ?? []).map((id, i) => [id, (srcRigs.AllRigNames ?? [])[i]]));
  const orderedRigs = (parsed.rigs ?? []).map((rid, i) => ({
    id: rid,
    name: srcNameById.get(rid) ?? parsed.rig_names?.[i] ?? rid,
  }));

  const dstIdByLower = new Map((dstRigs.AllRigNames ?? []).map((n, i) => [String(n).trim().toLowerCase(), (dstRigs.AllRigIds ?? [])[i]]));
  const missingIds = [];
  const seenMissing = new Set();
  for (const r of orderedRigs) {
    const key = r.name.trim().toLowerCase();
    if (!dstIdByLower.has(key) && !seenMissing.has(r.id)) {
      seenMissing.add(r.id);
      missingIds.push(r.id);
    }
  }

  let syncResult = { copied: [], failed: [] };
  if (copyMissingRigs && missingIds.length) {
    syncResult = await syncRigsBetweenUnits({
      sourceHost: srcHost,
      targetHost: dstHost,
      rigIds: missingIds.slice(0, 20),
      saveOnTarget: true,
    });
  }

  // Re-read destination rigs so newly saved rigs have their real destination IDs.
  const dstRigsNow = await dst.get(RIGS);
  const dstIdNowByLower = new Map((dstRigsNow.AllRigNames ?? []).map((n, i) => [String(n).trim().toLowerCase(), (dstRigsNow.AllRigIds ?? [])[i]]));
  const dstNameById = new Map((dstRigsNow.AllRigIds ?? []).map((id, i) => [id, (dstRigsNow.AllRigNames ?? [])[i]]));
  const copiedSavedByOrigId = new Map((syncResult.copied ?? []).map((c) => [c.id, c.savedName || c.name]));

  const targetRigIds = [];
  let reusedRigs = 0;
  for (const r of orderedRigs) {
    const copiedName = copiedSavedByOrigId.get(r.id);
    const lookupKey = (copiedName || r.name).trim().toLowerCase();
    const targetId = dstIdNowByLower.get(lookupKey);
    if (targetId) {
      targetRigIds.push(targetId);
      if (!copiedName) reusedRigs++;
    }
  }

  const existingSetlistNames = new Set((dstSl.SetlistNames ?? []).map((n) => String(n).trim().toLowerCase()));
  const baseName = cleanName(slName) || 'Synced Setlist';
  let savedSetlistName = baseName;
  let suffix = 2;
  while (existingSetlistNames.has(savedSetlistName.toLowerCase())) {
    savedSetlistName = `${baseName} (${suffix++})`;
  }

  const payload = dstRigsNow.hasSongView
    ? {
      id: '',
      name: savedSetlistName,
      data: targetRigIds.map((rid, i) => ({
        song_id: `s${i}`,
        song_name: dstNameById.get(rid) ?? '',
        rig_id: rid,
        rig_name: dstNameById.get(rid) ?? '',
        empty_song: false,
      })),
    }
    : { id: '', name: savedSetlistName, data: targetRigIds.map((rid, order) => ({ id: rid, order })) };

  const newSlId = await dst.call(SETLISTS, 'saveSetlist', [JSON.stringify(payload), savedSetlistName]);
  if (!newSlId) throw new Error(`destination unit refused to save setlist "${savedSetlistName}"`);

  const missingResources = [];
  const seenRes = new Set();
  for (const c of syncResult.copied ?? []) {
    for (const m of c.missingResources ?? []) {
      if (!seenRes.has(m.filePath)) { seenRes.add(m.filePath); missingResources.push(m); }
    }
  }

  return {
    ok: (syncResult.failed?.length ?? 0) === 0,
    sourceModel: PRODUCT_NAMES[srcRigs.product] ?? srcRigs.product ?? srcHost,
    targetModel: PRODUCT_NAMES[dstRigs.product] ?? dstRigs.product ?? dstHost,
    setlistName: slName,
    savedSetlistName,
    newSetlistId: newSlId,
    totalRigs: targetRigIds.length,
    reusedRigs,
    copiedRigs: syncResult.copied?.length ?? 0,
    copied: syncResult.copied ?? [],
    failed: syncResult.failed ?? [],
    missingResources,
  };
}

async function fullUnitBackup() {
  const [rigs, slOver, eq, drums, loadedRig] = await Promise.all([
    hr.rigs(),
    setlistsOverview(),
    globalEqView().catch(() => null),
    drumsView().catch(() => null),
    exportRigSnapshot().catch(() => null),
  ]);
  const setlists = await Promise.all(slOver.setlists.map((s) => setlistDetail(s.id).catch(() => s)));
  return {
    format: 'headrush-unit-backup/v1',
    backedUpAt: new Date().toISOString(),
    unit: hr.status(),
    rigs,
    setlists,
    globalEq: eq,
    drums,
    loadedRigSnapshot: loadedRig,
  };
}

// ---- Footswitches, scenes, tuner --------------------------------------------------------
// Tested on the unit: writing FootSwitchOn<n> toggles a Toggle-mode switch's block exactly as
// a press would, and SceneActive<n>=true recalls a Scene-mode switch's scene. Setting
// LastScene alone does NOT change scene, so it's never used. None of this marks the rig edited.
const FS = '/Evil/Engine/FootSwitch';
const MODES = ['toggle', 'hold', 'scene'];
const PALETTE = ['Off', 'Green', 'Dark Green', 'Yellow', 'Orange', 'Red', 'Pink', 'Purple', 'Blue', 'Light Blue', 'White', 'Grey', 'Turquoise', 'Black'];

async function footswitches() {
  const [f, count] = await Promise.all([hr.get(FS), footswitchCount()]);
  return Array.from({ length: count }, (_, i) => {
    const n = i + 1;
    const mode = MODES[f[`ModeNew${n}`]] ?? 'toggle';
    const states = f[`SceneNumberOfStates${n}`] ?? 1;
    let sceneModules;
    if (mode === 'scene') {
      const mods = new Set();
      const prefixes = states > 1 ? ['', 'State2'] : [''];
      for (const prefix of prefixes) {
        for (let s = 1; s <= 14; s++) {
          const effect = f[`${prefix}Scene${n}_${s}_Effect`];
          if (!effect || effect === 'Empty Slot') continue;
          const sm = f[`${prefix}Scene${n}_${s}_Mode`] ?? 0;
          const pr = f[`${prefix}Scene${n}Slot${s}Preset`] ?? 'No Preset';
          if (sm !== 0 || (pr && pr !== 'No Preset')) mods.add(effect);
        }
      }
      sceneModules = [...mods];
    }
    return {
      n, mode,
      text: f[`FootSwitchText${n}`] || f[`Module${n}`] || '',
      module: f[`Module${n}`], on: !!f[`FootSwitchOn${n}`],
      active: !!f[`SceneActive${n}`], state: f[`SceneState${n}`], states,
      colour: PALETTE[f[`FootSwitchColour${n}`]] ?? 'Off',
      bank: count === 10 ? (n <= 5 ? 'A' : 'B') : null,
      ...(sceneModules ? { sceneModules } : {}),
    };
  });
}

async function pressFootswitch(n) {
  const count = await footswitchCount();
  if (!Number.isInteger(n) || n < 1 || n > count) throw Object.assign(new Error(`footswitch must be 1–${count}`), { status: 400 });
  const f = await hr.get(FS);
  const mode = MODES[f[`ModeNew${n}`]];
  if (mode === 'scene') return hr.setParams(FS, { [`SceneActive${n}`]: true });
  if (mode === 'toggle') {
    if (!f[`Module${n}`] || f[`Module${n}`] === 'Unassigned') throw Object.assign(new Error('this switch has nothing assigned'), { status: 400 });
    return hr.setParams(FS, { [`FootSwitchOn${n}`]: !f[`FootSwitchOn${n}`] });
  }
  throw Object.assign(new Error('hold-mode switches can only be used on the unit'), { status: 400 });
}

// ---- Virtual "HeadRush Control" (HC) Switches -------------------------------------------
async function hcChainSnapshot() {
  const [r, c, b] = await Promise.all([hr.get(RIGS), hr.get(CHAIN), hr.get(BLOCKS)]);
  const rigName = String(r.loadedName ?? '').trim();
  const types = Array.isArray(b.ModuleTypes) ? b.ModuleTypes : [];
  const rawChain = Array.from({ length: 14 }, (_, idx) => {
    const slot = idx + 1;
    const typeIdx = c[`ModuleType${slot}`] ?? 0;
    const name = typeIdx > 0 ? types[typeIdx] : null;
    if (!name || name === 'Empty Slot') return { slot, name: null, path: null };
    return { slot, name, path: HeadRush.blockPath(name) };
  });
  const withOn = await Promise.all(rawChain.map(async (s) => {
    if (!s.path) return s;
    const v = await hr.get(s.path).catch(() => ({}));
    return { ...s, on: !!v.On };
  }));
  return { rigName, chain: withOn };
}

async function hcSwitchesView() {
  const { rigName, chain } = await hcChainSnapshot();
  const switches = await hcStore.listEnriched(rigName, chain);
  return { rig: rigName, switches, chain };
}

function broadcastHcSwitches() {
  if (!clients.size || !hr.status().connected) return;
  hcSwitchesView().then((v) => broadcast('hc_switches', v)).catch(() => {});
}

async function triggerHcSwitch({ n, press } = {}) {
  const { rigName, chain } = await hcChainSnapshot();
  const plan = await hcStore.planTrigger(rigName, n, { press, chain });
  const presetActions = plan.actions.filter((a) => a.kind === 'preset');
  const bypassActions = plan.actions.filter((a) => a.kind === 'bypass');
  if (presetActions.length) {
    await Promise.all(presetActions.map((a) =>
      hr.call(BLOCKS, 'loadBlockPreset', [a.name, a.preset, 0]).catch(() => {})));
  }
  if (bypassActions.length) {
    await Promise.all(bypassActions.map((a) =>
      hr.setParams(a.path, { On: a.on })));
    for (const a of bypassActions) {
      const slot = chain.find((s) => s.slot === a.slot);
      if (slot) slot.on = a.on;
    }
  }
  const switches = await hcStore.listEnriched(rigName, chain);
  broadcast('hc_switches', { rig: rigName, switches, chain });
  return { ok: true, rig: rigName, ...plan, switches, chain };
}

async function stepRig(delta, force) {
  const v = await rigsView();
  if (!v.rigs.length) return { dialog: false };
  let i = v.rigs.findIndex((r) => r.id === v.loaded.id && r.sr === (v.loaded.sr ?? ''));
  i = (i + delta + v.rigs.length) % v.rigs.length;
  return loadRig(v.rigs[i].id, v.rigs[i].sr, force);
}

// Block categories never change, so ask the unit once per block type. Second instances
// ("BBD Delay 2") return "", so look up the base name.
const categories = new Map();
async function categoryOf(name) {
  const base = name.replace(/ 2$/, '');
  if (!categories.has(base)) {
    categories.set(base, await hr.call('/Evil/API/Blocks', 'categoryOfBlock', [base]).catch(() => ''));
  }
  return categories.get(base);
}

// ---- Model browser / block swapping ----------------------------------------------------
// Mirrors the unit's own model selector: categories come from Blocks.BlockSelectorCategories,
// a slot holds Chain.ModuleType<n> = index into Blocks.ModuleTypes (0 = empty), and a model
// can be in a rig at most twice ("Tape Echo" then "Tape Echo 2").
const BLOCKS = '/Evil/API/Blocks', CHAIN = '/Evil/Engine/Patch/Chain';
let catalog = null; // { types, categories: [{ name, display, blocks: [{ name, display }] }] }
async function modelCatalog() {
  if (catalog) return catalog;
  const b = await hr.get(BLOCKS);
  const shown = b.BlockSelectorCategoriesForDisplay ?? [];
  const cats = (b.BlockSelectorCategories ?? []).map((name, i) => ({ name, display: shown[i] || name }))
    .filter((c) => c.name !== 'Unreleased');
  const categories = await Promise.all(cats.map(async (c) => {
    const [raw, disp] = await Promise.all([
      hr.call(BLOCKS, 'categoryBlocks', [c.name, false]), hr.call(BLOCKS, 'categoryBlocks', [c.name, true]),
    ]);
    return { ...c, blocks: raw.map((name, i) => ({ name, display: disp[i] || name })) };
  }));
  const byModel = {};
  for (const c of categories) for (const m of c.blocks) byModel[m.name] = c.name;
  return (catalog = { types: b.ModuleTypes.map(String), categories, byModel });
}

const checkSlot = (slot) => {
  if (!Number.isInteger(slot) || slot < 1 || slot > 14) throw Object.assign(new Error('slot must be 1–14'), { status: 400 });
};

// Availability depends on the slot (the unit greys out models already used twice, or that
// won't fit in the DSP budget), so flags are fetched fresh each time.
async function modelsFor(slot) {
  checkSlot(slot);
  const cat = await modelCatalog();
  const categories = await Promise.all(cat.categories.map(async (c) => {
    const flags = await hr.call(BLOCKS, 'categoryBlocksFlags', [c.name, slot - 1]).catch(() => []);
    return { name: c.name, display: c.display, blocks: c.blocks.map((m, i) => ({ ...m, enabled: !!(flags[i] & 2) })) };
  }));
  return { categories };
}

async function placeBlock(slot, model, preset) {
  checkSlot(slot);
  const key = `ModuleType${slot}`;
  const beforeSnap = await exportRigSnapshot().catch(() => null);
  const prevName = beforeSnap?.chain?.find((s) => s.slot === slot)?.name ?? null;
  if (model == null || model === '') {
    await hr.setParams(CHAIN, { [key]: 0 });
    setEdited(true);
    if (beforeSnap && prevName) {
      const afterSnap = await exportRigSnapshot().catch(() => null);
      if (afterSnap) recordHistory({ kind: 'snapshot', label: `Remove ${prevName} (Slot ${slot})`, before: beforeSnap, after: afterSnap });
    }
    return { ok: true, name: null };
  }
  const cat = await modelCatalog();
  if (!cat.byModel[model]) throw Object.assign(new Error(`unknown model: ${model}`), { status: 400 });
  const chain = await hr.get(CHAIN);
  const others = new Set();
  for (let i = 1; i <= 14; i++) if (i !== slot && chain[`ModuleType${i}`]) others.add(cat.types[chain[`ModuleType${i}`]]);
  const inst = !others.has(model) ? model : !others.has(`${model} 2`) ? `${model} 2` : null;
  if (!inst) throw Object.assign(new Error(`${model} is already in this rig twice`), { status: 409 });
  const idx = cat.types.indexOf(inst);
  if (idx < 1) throw Object.assign(new Error(`the unit has no slot type for ${inst}`), { status: 400 });

  const path = HeadRush.blockPath(inst);
  preset = typeof preset === 'string' ? preset : '';
  if (!preset) {
    // Same as the unit's editor: a blank start clears the block's file (IR, clone, NAM model).
    const meta = await hr.meta(path).catch(() => null);
    const fileProp = Object.entries(meta?.properties ?? {}).find(([, m]) =>
      typeof m?.['x-options']?.startPath === 'string' && typeof m?.['x-options']?.fileType === 'number')?.[0];
    if (fileProp) await hr.set(path, { [fileProp]: '' });
  } else {
    const presets = await hr.call(BLOCKS, 'blockPresets', [model]);
    if (!presets.includes(preset)) throw Object.assign(new Error(`no preset "${preset}" for ${model}`), { status: 400 });
  }
  await hr.call(BLOCKS, 'loadBlockPreset', [inst, preset, 0]);
  await hr.setParams(CHAIN, { [key]: idx });
  await hr.setParams(path, { On: true });
  setEdited(true);
  if (beforeSnap) {
    const afterSnap = await exportRigSnapshot().catch(() => null);
    if (afterSnap) {
      const label = prevName ? `Replace ${prevName} → ${inst}` : `Add ${inst} (Slot ${slot})`;
      recordHistory({ kind: 'snapshot', label, before: beforeSnap, after: afterSnap });
    }
  }
  return { ok: true, name: inst };
}

// Drag a block from one slot to another, the way the unit's editor does it: onto an empty slot
// it just moves; onto a taken slot it is inserted there and the blocks from that slot onward
// shift along to the next free slot (the slot it left counts as free); with no free slot
// after the target, the two blocks swap. The block keeps all its settings.
async function moveBlock(from, to) {
  checkSlot(from); checkSlot(to);
  if (from === to) return { ok: true, moves: {} };
  const beforeSnap = await exportRigSnapshot().catch(() => null);
  const ch = await hr.get(CHAIN);
  const t = Array.from({ length: 14 }, (_, i) => ch[`ModuleType${i + 1}`] ?? 0); // 0-based slots
  const f = from - 1, d = to - 1;
  if (!t[f]) throw Object.assign(new Error(`slot ${from} is empty`), { status: 400 });
  const next = [...t];
  next[f] = 0;
  if (t[d]) {
    let free = -1;
    for (let i = d; i < 14; i++) if (!next[i]) { free = i; break; }
    if (free < 0) next[f] = t[d];                       // swap
    else for (let i = free; i > d; i--) next[i] = next[i - 1]; // shift d..free-1 along by one
  }
  next[d] = t[f];
  const changed = next.map((v, i) => [i, v]).filter(([i, v]) => v !== t[i]);
  // Empty the vacated slots first so a block is never in two slots at once.
  changed.sort((a, b) => (a[1] === 0 ? -1 : 0) - (b[1] === 0 ? -1 : 0));
  for (const [i, v] of changed) await hr.call(CHAIN, 'setModuleTypeInternal', [i, v]);
  // The unit applies these a moment later; wait so the caller reads the new layout.
  for (let tries = 0; tries < 15; tries++) {
    const now = await hr.get(CHAIN);
    if (changed.every(([i, v]) => (now[`ModuleType${i + 1}`] ?? 0) === v)) break;
    await new Promise((r) => setTimeout(r, 100));
  }
  setEdited(true);
  const cat = await modelCatalog();
  if (beforeSnap) {
    const afterSnap = await exportRigSnapshot().catch(() => null);
    if (afterSnap) {
      const movedName = cat.types[t[f]] || `Slot ${from}`;
      recordHistory({ kind: 'snapshot', label: `Move ${movedName} (${from} → ${to})`, before: beforeSnap, after: afterSnap });
    }
  }
  return { ok: true, moves: Object.fromEntries(changed.map(([i, v]) => [i + 1, v ? cat.types[v] : null])) };
}

// ---- Cross-rig Block Clipboard (Copy / Paste / Duplicate) -------------------------------
let blockClipboard = null;
const clipboardSummary = () => (blockClipboard
  ? { name: blockClipboard.name, base: blockClipboard.base, category: blockClipboard.category, doubling: blockClipboard.doubling }
  : null);

async function captureSlotBlock(slot) {
  checkSlot(slot);
  const [ch, cat] = await Promise.all([hr.get(CHAIN), modelCatalog()]);
  const typeIdx = ch[`ModuleType${slot}`] ?? 0;
  if (!typeIdx) throw Object.assign(new Error(`slot ${slot} is empty`), { status: 400 });
  const name = cat.types[typeIdx];
  if (!name) throw Object.assign(new Error(`unknown block in slot ${slot}`), { status: 400 });
  const base = name.replace(/ 2$/, '');
  const p = HeadRush.blockPath(name);
  const [v, category, serializedA] = await Promise.all([
    hr.get(p),
    categoryOf(name),
    hr.call(BLOCKS, 'serializeBlock', [name, 0]),
  ]);
  if (typeof serializedA !== 'string' || !serializedA) {
    throw Object.assign(new Error(`could not serialize ${name}`), { status: 500 });
  }
  const doubling = v.Doubling === true;
  const serializedB = doubling ? await hr.call(BLOCKS, 'serializeBlock', [name, 1]).catch(() => null) : null;
  return {
    name,
    base,
    category,
    on: v.On !== false,
    doubling,
    doubleMode: v.DoubleMode === true,
    serializedA,
    serializedB: typeof serializedB === 'string' && serializedB ? serializedB : null,
  };
}

function findNextEmptySlot(afterSlot, ch) {
  for (let s = afterSlot + 1; s <= 14; s++) if (!ch[`ModuleType${s}`]) return s;
  for (let s = 1; s < afterSlot; s++) if (!ch[`ModuleType${s}`]) return s;
  return null;
}

async function applyBlockToSlot(clip, targetSlot, historyVerb) {
  checkSlot(targetSlot);
  const [beforeSnap, ch, cat] = await Promise.all([
    exportRigSnapshot().catch(() => null),
    hr.get(CHAIN),
    modelCatalog(),
  ]);
  const others = new Set();
  for (let i = 1; i <= 14; i++) if (i !== targetSlot && ch[`ModuleType${i}`]) others.add(cat.types[ch[`ModuleType${i}`]]);
  const inst = !others.has(clip.base) ? clip.base : !others.has(`${clip.base} 2`) ? `${clip.base} 2` : null;
  if (!inst) throw Object.assign(new Error(`${clip.base} is already in this rig twice`), { status: 409 });
  const idx = cat.types.indexOf(inst);
  if (idx < 1) throw Object.assign(new Error(`the unit has no slot type for ${inst}`), { status: 400 });

  const key = `ModuleType${targetSlot}`;
  if ((ch[key] ?? 0) !== idx) {
    await hr.setParams(CHAIN, { [key]: idx });
    for (let tries = 0; tries < 10; tries++) {
      const now = await hr.get(CHAIN);
      if ((now[key] ?? 0) === idx) break;
      await new Promise((r) => setTimeout(r, 60));
    }
  }
  const p = HeadRush.blockPath(inst);
  if (clip.doubling) {
    await hr.setParams(p, { Doubling: true }).catch(() => {});
  }
  await hr.call(BLOCKS, 'deserializeBlock', [inst, 0, clip.serializedA]);
  if (clip.doubling && clip.serializedB) {
    await hr.call(BLOCKS, 'deserializeBlock', [inst, 1, clip.serializedB]).catch(() => {});
    await hr.setParams(p, { DoubleMode: !!clip.doubleMode }).catch(() => {});
  }
  await hr.setParams(p, { On: !!clip.on });
  setEdited(true);
  if (beforeSnap) {
    const afterSnap = await exportRigSnapshot().catch(() => null);
    if (afterSnap) {
      recordHistory({ kind: 'snapshot', label: `${historyVerb} ${clip.base} → Slot ${targetSlot}`, before: beforeSnap, after: afterSnap });
    }
  }
  return { ok: true, slot: targetSlot, name: inst, clipboard: clipboardSummary() };
}

async function copySlotBlock(slot) {
  blockClipboard = await captureSlotBlock(slot);
  return { ok: true, clipboard: clipboardSummary() };
}

async function pasteSlotBlock(slot, mode = 'replace') {
  if (!blockClipboard) throw Object.assign(new Error('nothing copied to clipboard yet'), { status: 400 });
  let targetSlot = slot;
  if (mode === 'after' || !targetSlot) {
    const ch = await hr.get(CHAIN);
    targetSlot = findNextEmptySlot(Number.isInteger(slot) ? slot : 0, ch);
    if (!targetSlot) throw Object.assign(new Error('no empty slots available in this rig'), { status: 409 });
  }
  return applyBlockToSlot(blockClipboard, targetSlot, 'Paste');
}

async function duplicateSlotBlock(slot) {
  const clip = await captureSlotBlock(slot);
  const ch = await hr.get(CHAIN);
  const targetSlot = findNextEmptySlot(slot, ch);
  if (!targetSlot) throw Object.assign(new Error('no empty slots available in this rig'), { status: 409 });
  return applyBlockToSlot(clip, targetSlot, 'Duplicate');
}

async function statusView() {
  await hotspotReady;
  const unit = hr.status();
  if (unit.connected) {
    const [rigs, cpu, caps] = await Promise.all([
      hr.get(RIGS).catch(() => null),
      hr.readParams('/Evil/Engine/CPUMeter').catch(() => null),
      capabilitiesView().catch(() => null),
    ]);
    if (rigs?.product) unit.product = PRODUCT_NAMES[rigs.product] ?? rigs.product;
    if (typeof cpu?.CPUTimeSmoothed?.real === 'number') unit.cpu = Math.round(cpu.CPUTimeSmoothed.real);
    if (caps) unit.capabilities = caps;
  }
  return {
    unit,
    units: discoveredUnits,
    bridge: bridgeInfo(),
    hotspot: hotspot.status(),
    hotspotConfig: hotspot.config(),
    hostPower: hostPowerInfo(),
  };
}

function hostPowerInfo() {
  return {
    supported: process.platform === 'linux',
    platform: process.platform,
    hostname: os.hostname(),
  };
}

function triggerHostPower(action) {
  if (action !== 'reboot' && action !== 'poweroff') {
    throw Object.assign(new Error('invalid host power action'), { status: 400 });
  }
  if (process.platform !== 'linux') {
    throw Object.assign(new Error('Host restart/power off is only supported on Linux'), { status: 400 });
  }
  console.log(`[host-power] Initiating clean Linux host ${action} via UI request`);
  setTimeout(() => {
    try { spawnSync('sync', [], { stdio: 'ignore', timeout: 5000 }); } catch {}
    const sbinBin = action === 'reboot' ? '/sbin/reboot' : '/sbin/poweroff';
    const candidates = [
      ['systemctl', [action]],
      ['sudo', ['-n', 'systemctl', action]],
      ['sudo', ['-n', sbinBin]],
      ['loginctl', [action]],
    ];
    for (const [bin, args] of candidates) {
      try {
        const res = spawnSync(bin, args, { stdio: 'ignore', timeout: 5000 });
        if (res.status === 0) return;
      } catch {}
    }
    console.error(`[host-power] Unable to execute host ${action}: run 'sudo ./scripts/install-systemd.sh power-perms'`);
  }, 250).unref();
  return { ok: true, action };
}

function sanitizeHost(raw) {
  let s = String(raw ?? '').trim();
  if (!s) return '';
  s = s.replace(/^https?:\/\//i, '').replace(/\/.*$/, '').trim();
  if (!/^[a-zA-Z0-9._-]+(?::\d{1,5})?$/.test(s)) throw Object.assign(new Error('invalid hostname or IP address'), { status: 400 });
  return s;
}

async function loadBlockPresetInPlace(name, preset, side = 0) {
  if (!name || typeof name !== 'string') throw Object.assign(new Error('block name required'), { status: 400 });
  const sideIdx = side === 1 ? 1 : 0;
  const base = name.replace(/ 2$/, '');
  const cat = await modelCatalog();
  if (!cat.byModel[base]) throw Object.assign(new Error(`unknown model: ${base}`), { status: 400 });
  const presets = await hr.call(BLOCKS, 'blockPresets', [base]);
  if (!presets.includes(preset)) throw Object.assign(new Error(`no preset "${preset}" for ${base}`), { status: 400 });
  const beforeSer = await hr.call(BLOCKS, 'serializeBlock', [name, sideIdx]).catch(() => null);
  const ok = await hr.call(BLOCKS, 'loadBlockPreset', [name, preset, sideIdx]);
  if (ok === false) throw new Error(`the unit refused to load preset "${preset}"`);
  setEdited(true);
  if (typeof beforeSer === 'string' && beforeSer) {
    const afterSer = await hr.call(BLOCKS, 'serializeBlock', [name, sideIdx]).catch(() => null);
    if (typeof afterSer === 'string' && afterSer && afterSer !== beforeSer) {
      const sideLbl = sideIdx === 1 ? ' (B)' : '';
      recordHistory({ kind: 'block', name, side: sideIdx, label: `${name}${sideLbl} · Preset “${preset}”`, before: beforeSer, after: afterSer });
    }
  }
  return blockView(name);
}

async function saveBlockPreset(name, preset, side = 0) {
  if (!name || typeof name !== 'string') throw Object.assign(new Error('block name required'), { status: 400 });
  const sideIdx = side === 1 ? 1 : 0;
  const base = name.replace(/ 2$/, '');
  const cat = await modelCatalog();
  if (!cat.byModel[base]) throw Object.assign(new Error(`unknown model: ${base}`), { status: 400 });
  const clean = cleanName(preset);
  if (!clean) throw Object.assign(new Error('give the preset a name'), { status: 400 });
  if (clean.startsWith('+')) throw Object.assign(new Error('custom preset names cannot start with "+"'), { status: 400 });
  const ok = await hr.call(BLOCKS, 'createPreset', [name, sideIdx, clean, true]);
  if (ok === false) throw new Error(`the unit refused to save preset "${clean}"`);
  const [presets, block] = await Promise.all([hr.call(BLOCKS, 'blockPresets', [base]), blockView(name)]);
  return { ok: true, preset: clean, presets, block };
}

async function renameBlockPreset(name, oldPreset, newPreset) {
  if (!name || typeof name !== 'string') throw Object.assign(new Error('block name required'), { status: 400 });
  const base = name.replace(/ 2$/, '');
  const cat = await modelCatalog();
  if (!cat.byModel[base]) throw Object.assign(new Error(`unknown model: ${base}`), { status: 400 });
  if (!oldPreset || oldPreset.startsWith('+')) throw Object.assign(new Error('factory presets cannot be renamed'), { status: 400 });
  const clean = cleanName(newPreset);
  if (!clean) throw Object.assign(new Error('give the preset a new name'), { status: 400 });
  if (clean.startsWith('+')) throw Object.assign(new Error('custom preset names cannot start with "+"'), { status: 400 });
  const ok = await hr.call(BLOCKS, 'renamePreset', [base, oldPreset, clean]);
  if (ok === false) throw new Error(`the unit refused to rename preset "${oldPreset}"`);
  const [presets, block] = await Promise.all([hr.call(BLOCKS, 'blockPresets', [base]), blockView(name)]);
  return { ok: true, preset: clean, presets, block };
}

async function deleteBlockPreset(name, preset) {
  if (!name || typeof name !== 'string') throw Object.assign(new Error('block name required'), { status: 400 });
  const base = name.replace(/ 2$/, '');
  const cat = await modelCatalog();
  if (!cat.byModel[base]) throw Object.assign(new Error(`unknown model: ${base}`), { status: 400 });
  if (!preset || preset.startsWith('+')) throw Object.assign(new Error('factory presets cannot be deleted'), { status: 400 });
  const ok = await hr.call(BLOCKS, 'deletePreset', [name, preset]);
  if (ok === false) throw new Error(`the unit refused to delete preset "${preset}"`);
  const [presets, block] = await Promise.all([hr.call(BLOCKS, 'blockPresets', [base]), blockView(name)]);
  return { ok: true, presets, block };
}

// ---- Hardware Assignments (Footswitches, Scenes & Expression Pedals) --------------------
const PEDAL_PATHS = { 1: '/Evil/Engine/Pedal1', 2: '/Evil/Engine/Pedal2' };

async function footswitchAssignView(n, f) {
  const mod = f[`Module${n}`] ?? 'Unassigned';
  const modeName = MODES[f[`ModeNew${n}`]] ?? 'toggle';
  const [ops, enabled] = modeName !== 'scene' && mod && mod !== 'Unassigned'
    ? await Promise.all([
        hr.call(FS, 'operationList', [n - 1, mod]).catch(() => []),
        hr.call(FS, 'operationEnableList', [n - 1, mod]).catch(() => []),
      ])
    : [[], []];
  const readScene = (prefix) => ({
    colour: f[`${prefix}MacroColour${n}`] ?? 0,
    doubleSwitch: f[`${prefix}SceneDoubleSwitch${n}`] ?? 0,
    pathSwitch: f[`${prefix}ScenePathSwitch${n}`] ?? 0,
    extAmp: f[`${prefix}SceneExtAmp${n}`] ?? 0,
    midiOut: f[`${prefix}SceneMIDIOut${n}`] ?? '--',
    slots: Array.from({ length: 14 }, (_, i) => {
      const s = i + 1;
      const effect = f[`${prefix}Scene${n}_${s}_Effect`] ?? '';
      return {
        slot: s,
        effect,
        mode: f[`${prefix}Scene${n}_${s}_Mode`] ?? 0, // 0 No Change, 1 On, 2 Off
        preset: f[`${prefix}Scene${n}Slot${s}Preset`] ?? 'No Preset',
      };
    }).filter((x) => x.effect && x.effect !== 'Empty Slot'),
  });
  return {
    n,
    mode: f[`ModeNew${n}`] ?? 0, // 0 Toggle, 1 Hold, 2 Scene
    modeName: MODES[f[`ModeNew${n}`]] ?? 'toggle',
    text: f[`FootSwitchText${n}`] || mod || '',
    userText: f[`UserFootSwitchText${n}`] ?? '',
    module: mod,
    moduleList: f[`ModuleList${n}`] ?? ['Unassigned'],
    operation: f[`Operation${n}`] ?? '',
    operations: ops.map((label, i) => ({ label, disabled: enabled[i] === false })),
    on: !!f[`FootSwitchOn${n}`],
    active: !!f[`SceneActive${n}`],
    state: f[`SceneState${n}`] ?? 0,
    states: f[`SceneNumberOfStates${n}`] ?? 1,
    colour: f[`FootSwitchColour${n}`] ?? 0,
    colourName: PALETTE[f[`FootSwitchColour${n}`]] ?? 'Off',
    scene1: readScene(''),
    scene2: readScene('State2'),
  };
}

async function pedalAssignView(num) {
  const p = PEDAL_PATHS[num];
  const [m, v] = await Promise.all([hr.schema(p), hr.get(p)]);
  const slots = await Promise.all(Array.from({ length: 4 }, async (_, i) => {
    const idx = i + 1;
    const mod = v[`Module${idx}`] ?? 'Unassigned';
    const params = mod && mod !== 'Unassigned' ? await hr.call(p, 'paramList', [i, mod]).catch(() => []) : [];
    return {
      slot: idx,
      module: mod,
      moduleList: v[`ModuleList${idx}`] ?? ['Unassigned'],
      param: v[`Param${idx}`] ?? '',
      params,
      min: v[`Min${idx}`] ?? 0,
      max: v[`Max${idx}`] ?? 1,
      colour: PALETTE[v[`AssignmentColour${idx}`]] ?? 'Off',
    };
  }));
  return {
    pedal: num,
    mode: v.PedalMode ?? null,
    modes: m.properties?.PedalMode?.['x-options']?.strings ?? null,
    bank: v.PedalAssignmentEdit ?? null,
    banks: m.properties?.PedalAssignmentEdit?.['x-options']?.strings ?? null,
    activeBank: v.PedalAssignment ? 'B' : 'A',
    autoEngageMode: v.AutoEngageMode ?? 0,
    autoEngageModes: m.properties?.AutoEngageMode?.['x-options']?.strings ?? ['TOE UP', 'TOE DOWN', 'STOP'],
    autoEngageDelay: v.AutoEngageDelay ?? 0,
    slots,
  };
}

async function assignView() {
  const [f, count, pedal1, pedal2, caps, rigPatch, rigsObj, tempoObj] = await Promise.all([
    hr.get(FS), footswitchCount(), pedalAssignView(1), pedalAssignView(2), capabilitiesView(),
    hr.get(PATCH_RIG).catch(() => ({})),
    hr.get(RIGS).catch(() => ({})),
    hr.get('/Evil/Engine/Tempo').catch(() => ({})),
  ]);
  const switches = await Promise.all(Array.from({ length: count }, (_, i) => footswitchAssignView(i + 1, f)));
  const tempoFromMaster = rigPatch.TempoFromMaster !== false;
  const fixedTempoNorm = typeof rigPatch.Tempo === 'number' ? rigPatch.Tempo : (typeof tempoObj.Tempo === 'number' ? tempoObj.Tempo : 0.4285714);
  const liveTempoNorm = typeof tempoObj.Tempo === 'number' ? tempoObj.Tempo : fixedTempoNorm;
  return {
    palette: PALETTE,
    count,
    banks: count === 10 ? 2 : 1,
    capabilities: caps,
    rig: {
      tempoFromMaster,
      fixedBpm: Math.round((30 + 210 * fixedTempoNorm) * 100) / 100,
      liveBpm: Math.round((30 + 210 * liveTempoNorm) * 100) / 100,
      color: rigsObj.loadedColor ?? 0,
      progMidiCC: rigsObj.loadedProgMIDICC ?? -1,
      extAmp: rigPatch.ExtAmp ?? 0,
      midiOut: rigPatch.MIDIOut ?? '--',
    },
    switches,
    pedals: [pedal1, pedal2],
  };
}

async function footswitchOpsFor(n, mod) {
  const count = await footswitchCount();
  if (!Number.isInteger(n) || n < 1 || n > count) throw Object.assign(new Error(`footswitch must be 1–${count}`), { status: 400 });
  if (!mod || mod === 'Unassigned') return { operations: [] };
  const [ops, enabled] = await Promise.all([
    hr.call(FS, 'operationList', [n - 1, String(mod)]).catch(() => []),
    hr.call(FS, 'operationEnableList', [n - 1, String(mod)]).catch(() => []),
  ]);
  return { operations: (ops ?? []).map((label, i) => ({ label, disabled: enabled?.[i] === false })) };
}

async function pedalParamsFor(num, slot, mod) {
  const p = PEDAL_PATHS[num];
  if (!p) throw Object.assign(new Error('pedal must be 1 or 2'), { status: 400 });
  if (!Number.isInteger(slot) || slot < 1 || slot > 4) throw Object.assign(new Error('slot must be 1–4'), { status: 400 });
  if (!mod || mod === 'Unassigned') return { params: [] };
  const params = await hr.call(p, 'paramList', [slot - 1, String(mod)]).catch(() => []);
  return { params: params ?? [] };
}

async function updateRigAssign({ tempoFromMaster, fixedBpm, progMidiCC } = {}) {
  const patchProps = {};
  if (typeof tempoFromMaster === 'boolean') patchProps.TempoFromMaster = tempoFromMaster;
  if (typeof fixedBpm === 'number' && Number.isFinite(fixedBpm)) {
    const clamped = Math.max(30, Math.min(240, fixedBpm));
    patchProps.Tempo = (clamped - 30) / 210;
  }
  if (Object.keys(patchProps).length) {
    const prev = await hr.get(PATCH_RIG).catch(() => ({}));
    await hr.setParams(PATCH_RIG, patchProps);
    setEdited(true);
    const before = Object.fromEntries(Object.keys(patchProps).map((k) => [k, prev[k]]));
    recordHistory({
      kind: 'props',
      label: 'Rig Tempo settings',
      coalesceKey: 'rig:tempo',
      before: { path: PATCH_RIG, typed: before },
      after: { path: PATCH_RIG, typed: patchProps },
    });
  }
  if (typeof progMidiCC === 'number' && Number.isInteger(progMidiCC) && progMidiCC >= -1 && progMidiCC <= 127) {
    await hr.set(RIGS, { loadedProgMIDICC: progMidiCC });
    setEdited(true);
  }
  return assignView();
}

async function updateFootswitchAssign(n, props = {}, createState2 = false) {
  const count = await footswitchCount();
  if (!Number.isInteger(n) || n < 1 || n > count) throw Object.assign(new Error(`footswitch must be 1–${count}`), { status: 400 });
  const prevFs = await hr.get(FS).catch(() => ({}));
  if (createState2) {
    await hr.call(FS, 'createNewSceneState', [n - 1, 1]);
  }
  const typed = {};
  const strings = {};
  const strAllow = new RegExp(`^(UserFootSwitchText${n}|Module${n}|Operation${n}|(State2)?Scene${n}Slot([1-9]|1[0-4])Preset|(State2)?SceneMIDIOut${n})$`);
  const intAllow = new RegExp(`^(ModeNew${n}|(State2)?MacroColour${n}|SceneNumberOfStates${n}|(State2)?Scene${n}_([1-9]|1[0-4])_Mode|(State2)?SceneDoubleSwitch${n}|(State2)?ScenePathSwitch${n}|(State2)?SceneExtAmp${n})$`);
  for (const [k, v] of Object.entries(props)) {
    if (strAllow.test(k)) {
      if (typeof v !== 'string') throw Object.assign(new Error(`${k} must be a string`), { status: 400 });
      strings[k] = v.slice(0, 80);
    } else if (intAllow.test(k)) {
      typed[k] = v;
    } else {
      throw Object.assign(new Error(`footswitch property not writable: ${k}`), { status: 400 });
    }
  }
  if (Object.keys(typed).length) await hr.setParams(FS, typed);
  if (Object.keys(strings).length) await hr.set(FS, strings);
  setEdited(true);
  const changedKeys = [...Object.keys(typed), ...Object.keys(strings)];
  if (changedKeys.length) {
    const typedBefore = Object.fromEntries(Object.keys(typed).map((k) => [k, prevFs[k]]));
    const rawBefore = Object.fromEntries(Object.keys(strings).map((k) => [k, prevFs[k] ?? '']));
    const shortKey = changedKeys.length === 1 ? changedKeys[0].replace(new RegExp(`${n}$`), '') : `${changedKeys.length} fields`;
    recordHistory({
      kind: 'props',
      label: `FS ${n} · ${shortKey}`,
      coalesceKey: `fs:${n}:${changedKeys.sort().join(',')}`,
      before: { path: FS, typed: typedBefore, raw: rawBefore },
      after: { path: FS, typed, raw: strings },
    });
  }
  const f = await hr.get(FS);
  return footswitchAssignView(n, f);
}

async function moveFootswitchAssign(from, to) {
  const count = await footswitchCount();
  if (!Number.isInteger(from) || from < 1 || from > count || !Number.isInteger(to) || to < 1 || to > count) {
    throw Object.assign(new Error(`footswitch must be 1–${count}`), { status: 400 });
  }
  if (from === to) return assignView();
  const ok = await hr.call(FS, 'moveAssignment', [from - 1, to - 1]);
  if (ok === false) throw new Error(`the unit refused to swap FS ${from} and FS ${to}`);
  await new Promise((r) => setTimeout(r, 150));
  setEdited(true);
  recordHistory({
    kind: 'fsMove',
    label: `Swap FS ${from} ↔ FS ${to}`,
    before: { from, to },
    after: { from, to },
  });
  return assignView();
}

async function updatePedalAssign(num, props = {}) {
  const p = PEDAL_PATHS[num];
  if (!p) throw Object.assign(new Error('pedal must be 1 or 2'), { status: 400 });
  const prevP = await hr.get(p).catch(() => ({}));
  const typed = {};
  const strings = {};
  for (const [k, v] of Object.entries(props)) {
    if (/^(Module|Param)[1-4]$/.test(k)) {
      if (typeof v !== 'string') throw Object.assign(new Error(`${k} must be a string`), { status: 400 });
      strings[k] = v;
    } else if (/^(Min|Max)[1-4]$/.test(k) || ['PedalMode', 'PedalAssignmentEdit', 'AutoEngageMode', 'AutoEngageDelay'].includes(k)) {
      typed[k] = v;
    } else {
      throw Object.assign(new Error(`pedal property not writable: ${k}`), { status: 400 });
    }
  }
  if (Object.keys(typed).length) await hr.setParams(p, typed);
  if (Object.keys(strings).length) await hr.set(p, strings);
  setEdited(true);
  const changedKeys = [...Object.keys(typed), ...Object.keys(strings)];
  if (changedKeys.length) {
    const typedBefore = Object.fromEntries(Object.keys(typed).map((k) => [k, prevP[k]]));
    const rawBefore = Object.fromEntries(Object.keys(strings).map((k) => [k, prevP[k] ?? '']));
    recordHistory({
      kind: 'props',
      label: `Pedal ${num} · ${changedKeys.join(', ')}`,
      coalesceKey: `pedal:${num}:${changedKeys.sort().join(',')}`,
      before: { path: p, typed: typedBefore, raw: rawBefore },
      after: { path: p, typed, raw: strings },
    });
  }
  return pedalAssignView(num);
}

// ---- Setlist manager --------------------------------------------------------------------
async function setlistsOverview() {
  const [r, s] = await Promise.all([hr.get(RIGS), hr.get(SETLISTS)]);
  return {
    loadedId: s.loadedID,
    loadedName: s.loadedName,
    setlists: s.SetlistIds.map((id, i) => ({ id, name: s.SetlistNames[i], count: s.SetlistCounts[i] })),
    allRigs: r.AllRigIds.map((id, i) => ({ id, name: r.AllRigNames[i], color: r.AllRigColors[i] })),
  };
}

async function setlistDetail(id) {
  if (!id || typeof id !== 'string') throw Object.assign(new Error('setlist id required'), { status: 400 });
  const [raw, r, s] = await Promise.all([
    hr.call(SETLISTS, 'getSetlist', [id]),
    hr.get(RIGS),
    hr.get(SETLISTS),
  ]);
  if (!raw) throw Object.assign(new Error('setlist not found'), { status: 404 });
  const parsed = JSON.parse(raw);
  const idx = s.SetlistIds.indexOf(id);
  const nameById = new Map(r.AllRigIds.map((rid, i) => [rid, r.AllRigNames[i]]));
  const rigs = (parsed.rigs ?? []).map((rid, i) => ({
    id: rid,
    name: nameById.get(rid) ?? parsed.rig_names?.[i] ?? rid,
  }));
  return {
    id: parsed.id || id,
    name: idx >= 0 ? s.SetlistNames[idx] : (parsed.name ?? ''),
    readonly: !!parsed.readonly || s.SetlistNames[idx] === 'HeadRush Cloud',
    rigs,
  };
}

async function saveSetlist({ id, name, rigIds, saveAs = false }) {
  const clean = cleanName(name);
  if (!clean) throw Object.assign(new Error('give the setlist a name'), { status: 400 });
  if (!Array.isArray(rigIds)) throw Object.assign(new Error('rigIds must be an array'), { status: 400 });
  const isNew = !id || saveAs;
  if (!isNew) {
    const existing = await setlistDetail(id).catch(() => null);
    if (existing?.readonly) throw Object.assign(new Error('this setlist is read-only'), { status: 403 });
  }
  const r = await hr.get(RIGS);
  const nameById = new Map(r.AllRigIds.map((rid, i) => [rid, r.AllRigNames[i]]));
  const payload = r.hasSongView
    ? { id: isNew ? '' : id, name: clean, data: rigIds.map((rid, i) => ({ song_id: `s${i}`, song_name: nameById.get(rid) ?? '', rig_id: rid, rig_name: nameById.get(rid) ?? '', empty_song: false })) }
    : { id: isNew ? '' : id, name: clean, data: rigIds.map((rid, order) => ({ id: rid, order })) };
  const newId = await hr.call(SETLISTS, 'saveSetlist', [JSON.stringify(payload), isNew ? clean : '']);
  if (!newId && isNew) throw new Error('the unit refused to save the setlist');
  return { ok: true, id: newId || id, name: clean };
}

async function renameSetlist({ id, name }) {
  if (!id) throw Object.assign(new Error('setlist id required'), { status: 400 });
  const existing = await setlistDetail(id);
  if (existing.readonly) throw Object.assign(new Error('this setlist is read-only'), { status: 403 });
  const clean = cleanName(name);
  if (!clean) throw Object.assign(new Error('give the setlist a name'), { status: 400 });
  const ok = await hr.call(SETLISTS, 'renameSetlist', [id, clean]);
  if (ok === false) throw new Error('the unit refused to rename the setlist');
  return { ok: true, id, name: clean };
}

async function deleteSetlist({ id }) {
  if (!id) throw Object.assign(new Error('setlist id required'), { status: 400 });
  const existing = await setlistDetail(id);
  if (existing.readonly) throw Object.assign(new Error('this setlist is read-only'), { status: 403 });
  const ok = await hr.call(SETLISTS, 'deleteSetlist', [id]);
  if (ok === false) throw new Error('the unit refused to delete the setlist');
  return { ok: true };
}

// ---- Block file browser (NAM, Amp Clones, SuperClones, IRs, Reverbs) --------------------
const ALLOWED_FILE_ROOTS = new Set(['Amp Clones', 'Impulse Responses', 'Neural Amp Modeler', 'SuperClones', 'Reverbs']);
const ALLOWED_FILE_TYPES = new Set([2, 7, 8, 9, 12]);

function checkFileDir(dir) {
  const clean = String(dir ?? '').replace(/^\/+|\/+$/g, '');
  const parts = clean.split('/').filter(Boolean);
  if (!parts.length || parts.includes('..') || !ALLOWED_FILE_ROOTS.has(parts[0])) {
    throw Object.assign(new Error(`invalid directory: ${dir}`), { status: 400 });
  }
  return parts.join('/');
}

async function listUnitFiles(dir, fileType) {
  const cleanDir = checkFileDir(dir);
  const ft = Number(fileType);
  if (!ALLOWED_FILE_TYPES.has(ft)) throw Object.assign(new Error(`unsupported fileType: ${fileType}`), { status: 400 });
  const [folders, files] = await Promise.all([
    hr.call('/Evil/API/FileAccess', 'ls', [cleanDir, 0]),
    hr.call('/Evil/API/FileAccess', 'ls', [cleanDir, ft]),
  ]);
  return { dir: cleanDir, root: cleanDir.split('/')[0], folders: folders ?? [], files: files ?? [] };
}

async function setBlockFile({ path: p, key, filePath }) {
  if (!WRITABLE.some((re) => re.test(p))) throw Object.assign(new Error(`not writable: ${p}`), { status: 403 });
  const m = await hr.schema(p);
  const pm = m.properties?.[key];
  const o = pm?.['x-options'];
  if (!pm || pm.type !== 'string' || o?.fileType === undefined) {
    throw Object.assign(new Error(`${p}.${key} is not a file property`), { status: 400 });
  }
  const clean = String(filePath ?? '').replace(/^\/+/, '');
  if (clean) {
    const parts = clean.split('/');
    if (parts.includes('..') || (o.startPath && parts[0] !== o.startPath)) {
      throw Object.assign(new Error(`invalid file path for ${key}: ${filePath}`), { status: 400 });
    }
  }
  const prevFile = String((await hr.get(p).catch(() => ({})))[key] ?? '');
  await hr.set(p, { [key]: clean });
  setEdited(true);
  if (prevFile !== clean) {
    recordHistory({
      kind: 'props',
      label: `${prettyPathLabel(p)} · ${clean ? clean.split('/').pop() : 'Clear file'}`,
      before: { path: p, raw: { [key]: prevFile } },
      after: { path: p, raw: { [key]: clean } },
    });
  }
  return { ok: true, filePath: clean, value: clean ? clean.split('/').pop() : '' };
}

// ---- Global EQ (Main Out & Amp Out) -----------------------------------------------------
const EQ_PATHS = { main: '/Evil/Engine/GlobalEQMain', amp: '/Evil/Engine/GlobalEQAmp' };

async function eqOneView(target) {
  const p = EQ_PATHS[target];
  const [m, v] = await Promise.all([hr.schema(p), hr.get(p)]);
  const props = m.properties ?? {};
  const num = (k) => {
    const pm = props[k];
    const o = pm['x-options'] ?? {};
    return { key: k, value: v[k], min: pm.minimum, max: pm.maximum, format: o.format ?? '%.1f', algo: o.normalizeAlgo ?? 0, def: o.default };
  };
  return {
    target,
    path: p,
    on: !!v.On,
    masterGain: num('MasterGain'),
    curve: Array.isArray(v.Curve) ? v.Curve : [],
    bands: [1, 2, 3, 4].map((b) => ({
      n: b,
      label: ['Low', 'Low-Mid', 'High-Mid', 'High'][b - 1],
      freq: num(`Freq${b}`),
      gain: num(`Gain${b}`),
      q: num(`Q${b}`),
      type: props[`Type${b}`] ? { key: `Type${b}`, value: !!v[`Type${b}`], options: props[`Type${b}`]['x-options']?.strings ?? ['Shelf', 'Cut'] } : null,
    })),
  };
}

async function readEqPresets() {
  try {
    const raw = await fs.readFile(EQ_PRESETS_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch (e) {
    if (e.code === 'ENOENT') return [];
    return [];
  }
}

async function writeEqPresets(list) {
  await fs.mkdir(DATA_DIR, { recursive: true });
  await fs.writeFile(EQ_PRESETS_FILE, JSON.stringify(list, null, 2) + '\n', 'utf8');
}

async function captureEqRaw(target) {
  const p = EQ_PATHS[target];
  const [m, v] = await Promise.all([hr.schema(p), hr.get(p)]);
  const out = {};
  for (const [k, pm] of Object.entries(m.properties ?? {})) {
    if (k === 'Curve' || pm.readOnly) continue;
    if (v[k] !== undefined) out[k] = v[k];
  }
  return out;
}

async function globalEqView() {
  const [main, amp, presets] = await Promise.all([eqOneView('main'), eqOneView('amp'), readEqPresets()]);
  return { main, amp, presets: presets.map(({ id, name, updatedAt }) => ({ id, name, updatedAt })) };
}

async function saveGlobalEqPreset(name) {
  const clean = cleanName(name);
  if (!clean) throw Object.assign(new Error('give the Global EQ preset a name'), { status: 400 });
  const [main, amp, list] = await Promise.all([captureEqRaw('main'), captureEqRaw('amp'), readEqPresets()]);
  const existing = list.find((p) => p.name.toLowerCase() === clean.toLowerCase());
  const id = existing?.id || `eq-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 6)}`;
  const entry = { id, name: clean, main, amp, updatedAt: new Date().toISOString() };
  const next = existing ? list.map((p) => (p.id === id ? entry : p)) : [...list, entry];
  next.sort((a, b) => a.name.localeCompare(b.name));
  await writeEqPresets(next);
  return { ok: true, preset: { id, name: clean, updatedAt: entry.updatedAt }, presets: next.map(({ id: pid, name: pname, updatedAt }) => ({ id: pid, name: pname, updatedAt })) };
}

async function loadGlobalEqPreset(id, target = 'both') {
  if (!id || typeof id !== 'string') throw Object.assign(new Error('preset id required'), { status: 400 });
  const list = await readEqPresets();
  const preset = list.find((p) => p.id === id);
  if (!preset) throw Object.assign(new Error('Global EQ preset not found'), { status: 404 });
  const applyOne = async (t) => {
    const props = preset[t];
    if (props && typeof props === 'object' && Object.keys(props).length) {
      await hr.setParams(EQ_PATHS[t], props);
    }
  };
  if (target === 'main' || target === 'amp') await applyOne(target);
  else await Promise.all([applyOne('main'), applyOne('amp')]);
  return { ...(await globalEqView()), loadedPreset: preset.name };
}

async function deleteGlobalEqPreset(id) {
  if (!id || typeof id !== 'string') throw Object.assign(new Error('preset id required'), { status: 400 });
  const list = await readEqPresets();
  const next = list.filter((p) => p.id !== id);
  await writeEqPresets(next);
  return { ok: true, presets: next.map(({ id: pid, name: pname, updatedAt }) => ({ id: pid, name: pname, updatedAt })) };
}

async function updateGlobalEq({ target = 'main', props, reset }) {
  const p = EQ_PATHS[target];
  if (!p) throw Object.assign(new Error('target must be "main" or "amp"'), { status: 400 });
  if (reset) {
    if (target === 'main') {
      await hr.call(p, 'reset', []);
    } else {
      const m = await hr.schema(p);
      const defs = {};
      for (const [k, pm] of Object.entries(m.properties ?? {})) {
        if (k === 'Curve' || k === 'On') continue;
        if (pm['x-options']?.default !== undefined) defs[k] = pm['x-options'].default;
      }
      if (Object.keys(defs).length) await hr.setParams(p, defs);
    }
  } else if (props && typeof props === 'object') {
    await hr.setParams(p, props);
  }
  return globalEqView();
}

// ---- Drum machine -----------------------------------------------------------------------
const DRUMS = '/Evil/Engine/DrumsCtrl';
const DRUM_ACTIONS = new Set(['togglePlay', 'toggleMute', 'playFill', 'playBridge', 'playOutro', 'playAccent', 'restart']);

async function drumsView() {
  const [m, v] = await Promise.all([hr.schema(DRUMS), hr.get(DRUMS)]);
  const styles = m.properties?.StyleList?.['x-options']?.strings ?? [];
  return {
    playing: !!v.isPlaying,
    muted: !!v.isMuted,
    fillEngaged: !!v.isFillEngaged,
    bar: v.currentBar,
    beat: v.currentBeat,
    barCount: v.barCount,
    beatCount: v.beatCount,
    style: v.StyleList,
    styles,
    variation: v.StyleVari,
    variations: v.StyleVariList ?? [],
    kit: v.Kit,
    kits: v.KitList ?? [],
    vol: v.Vol,
    intensity: v.Intensity,
    autoTempo: !!v.AutoTempo,
    countIn: !!v.CountIn,
    autoFill: !!v.AutoFill,
  };
}

async function updateDrums({ action, props }) {
  if (action) {
    if (!DRUM_ACTIONS.has(action)) throw Object.assign(new Error(`unknown drum action: ${action}`), { status: 400 });
    await hr.call(DRUMS, action, []);
  }
  if (props && typeof props === 'object') {
    const typed = {};
    const strings = {};
    const cur = await hr.get(DRUMS);
    for (const [k, v] of Object.entries(props)) {
      if (k === 'Kit') {
        if (!cur.KitList?.includes(v)) throw Object.assign(new Error(`unknown kit: ${v}`), { status: 400 });
        strings.Kit = v;
      } else if (k === 'StyleVari') {
        if (!cur.StyleVariList?.includes(v)) throw Object.assign(new Error(`unknown variation: ${v}`), { status: 400 });
        strings.StyleVari = v;
      } else if (['StyleList', 'Vol', 'Intensity', 'AutoTempo', 'CountIn', 'AutoFill'].includes(k)) {
        typed[k] = v;
      } else {
        throw Object.assign(new Error(`drum property not writable: ${k}`), { status: 400 });
      }
    }
    if (Object.keys(typed).length) await hr.setParams(DRUMS, typed);
    if (Object.keys(strings).length) await hr.set(DRUMS, strings);
    // Changing StyleList asynchronously updates StyleVariList & StyleVari on the unit (~150–250ms);
    // wait briefly so drumsView() returns the new style's patterns instead of the old ones.
    if ('StyleList' in typed && typed.StyleList !== cur.StyleList) {
      const prevVari = cur.StyleVari;
      const deadline = Date.now() + 500;
      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 80));
        const now = await hr.get(DRUMS).catch(() => null);
        if (now && now.StyleVari !== prevVari) break;
      }
    }
  }
  return drumsView();
}

// ---- Global Settings (Audio I/O, General, Expression Pedal, MIDI, Storage) --------------
const SETTINGS_PATHS = {
  audio: '/Evil/Engine/Settings/Audio',
  general: '/Evil/Engine/Settings/General',
  pedal: '/Evil/Engine/Settings/ExpressionPedal',
  midi: '/Evil/Engine/Settings/Midi',
};

async function describeSettingsSection(id) {
  const p = SETTINGS_PATHS[id];
  const [m, v] = await Promise.all([hr.schema(p), hr.get(p)]);
  const props = m.properties ?? {};
  const order = Array.isArray(v.order) && v.order.length ? v.order : Object.keys(props);
  const hasLabels = Array.isArray(v.labels) && v.labels.length === order.length;
  const controls = [];
  for (let i = 0; i < order.length; i++) {
    const k = order[i];
    if (hasLabels && !v.labels[i]) continue;
    const pm = props[k];
    if (!pm) continue;
    const o = pm['x-options'] ?? {};
    const rawLabel = (hasLabels ? v.labels[i] : k) || k;
    const parts = rawLabel.split('|').map((s) => s.trim()).filter(Boolean);
    const group = parts.length >= 2 ? parts[0] : 'General';
    const row = parts.length === 3 ? parts[1] : null;
    const label = parts[parts.length - 1] ?? k;
    if (pm.type === 'boolean') {
      controls.push({
        key: k, group, row, label, kind: 'toggle', value: !!v[k],
        states: Array.isArray(o.strings) && o.strings.length === 2 ? o.strings : null,
      });
    } else if (pm.type === 'integer' && Array.isArray(o.strings)) {
      controls.push({
        key: k, group, row, label, kind: 'choice', value: v[k], min: pm.minimum ?? 0, options: o.strings,
      });
    } else if (pm.type === 'integer') {
      controls.push({
        key: k, group, row, label, kind: 'int', value: v[k], min: pm.minimum ?? 0, max: pm.maximum ?? 100,
      });
    } else if (pm.type === 'number' && pm.minimum !== undefined) {
      controls.push({
        key: k, group, row, label, kind: 'number', value: v[k], min: pm.minimum, max: pm.maximum,
        format: o.format ?? '%.1f', algo: o.normalizeAlgo ?? 0, def: o.default,
      });
    }
  }
  return { id, path: p, controls };
}

async function settingsView() {
  const [audio, general, pedal, midi, storage, caps] = await Promise.all([
    describeSettingsSection('audio'),
    describeSettingsSection('general'),
    describeSettingsSection('pedal'),
    describeSettingsSection('midi'),
    hr.get('/Evil/Engine/Settings/StorageInfo').catch(() => null),
    capabilitiesView().catch(() => null),
  ]);
  return {
    capabilities: caps,
    storage: storage ? { used: storage.UsedSpace ?? 0, text: storage.UsedSpaceString ?? '' } : null,
    sections: { audio, general, pedal, midi },
  };
}

async function updateSettings({ section, props }) {
  const p = SETTINGS_PATHS[section];
  if (!p) throw Object.assign(new Error(`unknown settings section: ${section}`), { status: 400 });
  if (!props || typeof props !== 'object' || !Object.keys(props).length) {
    throw Object.assign(new Error('props object required'), { status: 400 });
  }
  await hr.setParams(p, props);
  return settingsView();
}

// ---- External Amp Switching & MIDI Out --------------------------------------------------
const MIDI_OUT = '/Evil/Engine/MIDIOutCtrl';
const MIDI_SET = '/Evil/Engine/Settings/Midi';
const PATCH_RIG = '/Evil/Engine/Patch/Rig';

async function extAmpView() {
  const r = await hr.get(RIGS).catch(() => ({}));
  if (!r.hasExtAmp) return { available: false };
  const [f, rigMeta, rigVal] = await Promise.all([
    hr.get(FS),
    hr.schema(PATCH_RIG),
    hr.get(PATCH_RIG),
  ]);
  return {
    available: true,
    live: { tip: !!f.ExtAmpTip, ring: !!f.ExtAmpRing, both: !!f.ExtAmpBoth },
    rigDefault: rigVal.ExtAmp ?? 0,
    options: rigMeta.properties?.ExtAmp?.['x-options']?.strings ?? ['None', 'Tip', 'Ring', 'Both'],
  };
}

async function updateExtAmp({ live, rigDefault }) {
  const r = await hr.get(RIGS).catch(() => ({}));
  if (!r.hasExtAmp) throw Object.assign(new Error('this unit does not support External Amp switching'), { status: 400 });
  if (live && typeof live === 'object') {
    const out = {};
    for (const k of ['ExtAmpTip', 'ExtAmpRing', 'ExtAmpBoth']) {
      if (k in live) out[k] = !!live[k];
    }
    if (Object.keys(out).length) await hr.setParams(FS, out);
  }
  if (rigDefault !== undefined) {
    const prevVal = (await hr.get(PATCH_RIG).catch(() => ({}))).ExtAmp ?? 0;
    const nextVal = Number(rigDefault);
    await hr.setParams(PATCH_RIG, { ExtAmp: nextVal });
    setEdited(true);
    if (prevVal !== nextVal) {
      recordHistory({
        kind: 'props',
        label: 'Rig Ext Amp default',
        coalesceKey: 'rig:extamp',
        before: { path: PATCH_RIG, typed: { ExtAmp: prevVal } },
        after: { path: PATCH_RIG, typed: { ExtAmp: nextVal } },
      });
    }
  }
  return extAmpView();
}

async function midiView() {
  const [mMeta, mVal, presets, sMeta, sVal, rigVal, rigsVal] = await Promise.all([
    hr.schema(MIDI_OUT),
    hr.get(MIDI_OUT),
    hr.call(MIDI_OUT, 'presets', []).catch(() => []),
    hr.schema(MIDI_SET).catch(() => ({ properties: {} })),
    hr.get(MIDI_SET).catch(() => ({})),
    hr.get(PATCH_RIG).catch(() => ({})),
    hr.get(RIGS).catch(() => ({})),
  ]);
  const types = mMeta.properties?.Type1?.['x-options']?.strings ?? ['None', 'Program Change', 'Control Change', 'Note-On', 'Note-Off'];
  const messages = Array.from({ length: 5 }, (_, i) => {
    const n = i + 1;
    return {
      n,
      type: mVal[`Type${n}`] ?? 0,
      chan: mVal[`Chan${n}`] ?? 1,
      val1: mVal[`Val1${n}`] ?? 0,
      val2: mVal[`Val2${n}`] ?? 0,
      msb: mVal[`MSB${n}`] ?? -1,
      lsb: mVal[`LSB${n}`] ?? -1,
    };
  });
  return {
    types,
    preset: mVal.LoadedPreset ?? '',
    presets: presets ?? [],
    messages,
    rigMidiOut: rigVal.MIDIOut ?? '--',
    progMidiCC: rigsVal.loadedProgMIDICC ?? -1,
    settings: {
      channel: sVal.Channel ?? 0,
      channels: sMeta.properties?.Channel?.['x-options']?.strings ?? ['Omni', ...Array.from({ length: 16 }, (_, i) => String(i + 1))],
      midiThrough: !!sVal.MIDIThrough,
      receiveClock: !!sVal.MBCIn,
      sendPC: !!sVal.SendProgramChange,
      receivePC: !!sVal.ReceiveProgramChange,
    },
  };
}

async function updateMidi({ action, presetAction, preset, newName, messageProps, rigMidiOut, settings }) {
  if (action === 'test') {
    await hr.call(MIDI_OUT, 'test', []);
    return midiView();
  }
  if (presetAction === 'load') {
    if (!preset) throw Object.assign(new Error('preset name required'), { status: 400 });
    await hr.call(MIDI_OUT, 'loadPreset', [preset, false]);
  } else if (presetAction === 'create') {
    const clean = cleanName(preset);
    if (!clean) throw Object.assign(new Error('give the MIDI preset a name'), { status: 400 });
    const ok = await hr.call(MIDI_OUT, 'createPreset', [clean]);
    if (ok === false) throw new Error(`the unit refused to create MIDI preset "${clean}"`);
  } else if (presetAction === 'save') {
    const ok = await hr.call(MIDI_OUT, 'saveCurrentPreset', []);
    if (ok === false) throw new Error('the unit refused to save the current MIDI preset');
  } else if (presetAction === 'rename') {
    const clean = cleanName(newName);
    if (!preset || !clean) throw Object.assign(new Error('old and new preset names required'), { status: 400 });
    const ok = await hr.call(MIDI_OUT, 'renamePreset', [preset, clean]);
    if (ok === false) throw new Error(`the unit refused to rename MIDI preset "${preset}"`);
  } else if (presetAction === 'delete') {
    if (!preset) throw Object.assign(new Error('preset name required'), { status: 400 });
    const ok = await hr.call(MIDI_OUT, 'deletePreset', [preset]);
    if (ok === false) throw new Error(`the unit refused to delete MIDI preset "${preset}"`);
  }
  if (messageProps && typeof messageProps === 'object') {
    const allowed = {};
    for (const [k, v] of Object.entries(messageProps)) {
      if (/^(Type|Chan|Val1|Val2|MSB|LSB)[1-5]$/.test(k)) allowed[k] = v;
      else throw Object.assign(new Error(`MIDI property not writable: ${k}`), { status: 400 });
    }
    if (Object.keys(allowed).length) await hr.setParams(MIDI_OUT, allowed);
  }
  if (typeof rigMidiOut === 'string') {
    const prevMidi = String((await hr.get(PATCH_RIG).catch(() => ({}))).MIDIOut ?? '--');
    const nextMidi = rigMidiOut || '--';
    await hr.set(PATCH_RIG, { MIDIOut: nextMidi });
    setEdited(true);
    if (prevMidi !== nextMidi) {
      recordHistory({
        kind: 'props',
        label: `Rig MIDI Out → ${nextMidi}`,
        coalesceKey: 'rig:midiout',
        before: { path: PATCH_RIG, raw: { MIDIOut: prevMidi } },
        after: { path: PATCH_RIG, raw: { MIDIOut: nextMidi } },
      });
    }
  }
  if (settings && typeof settings === 'object') {
    const allowed = {};
    for (const [k, v] of Object.entries(settings)) {
      if (['Channel', 'MIDIThrough', 'MBCIn', 'SendProgramChange', 'ReceiveProgramChange'].includes(k)) allowed[k] = v;
      else throw Object.assign(new Error(`MIDI setting not writable: ${k}`), { status: 400 });
    }
    if (Object.keys(allowed).length) await hr.setParams(MIDI_SET, allowed);
  }
  return midiView();
}

// ---- Mic / Vocal Dry Out (HeadRush Core & Prime with hasVocals) -------------------------
const MIC_PATHS = { mic: '/Evil/Engine/Mic', dryOut: '/Evil/Engine/MicDryOut' };
const MIC_PARAMS = [
  ['Level', 'Volume'], ['GateThresh', 'Gate Thresh'], ['HP', 'High Pass'],
  ['CompThresh', 'Comp Thresh'], ['CompMakeUp', 'Comp Make-Up'],
  ['EQLow', 'EQ Low'], ['EQLowMid', 'EQ Low-Mid'], ['EQHighMid', 'EQ High-Mid'], ['EQHigh', 'EQ High'],
];

async function micOneView(target) {
  const p = MIC_PATHS[target];
  const [m, v] = await Promise.all([hr.schema(p), hr.get(p)]);
  const props = m.properties ?? {};
  const params = MIC_PARAMS.filter(([k]) => props[k]).map(([k, label]) => {
    const pm = props[k];
    const o = pm['x-options'] ?? {};
    return { key: k, label, value: v[k], min: pm.minimum, max: pm.maximum, format: o.format ?? '%.1f', algo: o.normalizeAlgo ?? 0, def: o.default };
  });
  const presets = target === 'dryOut' ? await hr.call(p, 'presets', []).catch(() => []) : [];
  return {
    target,
    path: p,
    on: !!v.On,
    eqOn: !!v.EQOn,
    preset: v.LoadedPreset ?? '',
    presets,
    params,
  };
}

async function micView() {
  const r = await hr.get(RIGS).catch(() => ({}));
  if (!r.hasVocals) return { available: false };
  try {
    const [mic, dryOut] = await Promise.all([micOneView('mic'), micOneView('dryOut')]);
    return { available: true, mic, dryOut };
  } catch {
    return { available: false };
  }
}

async function updateMic({ target = 'mic', props, preset }) {
  const p = MIC_PATHS[target];
  if (!p) throw Object.assign(new Error('target must be "mic" or "dryOut"'), { status: 400 });
  if (typeof preset === 'string' && preset) {
    if (target !== 'dryOut') throw Object.assign(new Error('presets only supported on dryOut'), { status: 400 });
    await hr.call(p, 'loadPreset', [preset]);
  }
  if (props && typeof props === 'object') {
    await hr.setParams(p, props);
  }
  return micView();
}

async function state() {
  const [rigsRaw, rigs, chain, tempo, c] = await Promise.all([
    hr.get(RIGS), hr.rigs(), hr.chain(), hr.readParams('/Evil/Engine/Tempo'), hr.get('/Evil/Engine/Patch/Chain'),
  ]);
  const [extra, capabilities] = await Promise.all([
    Promise.all(chain.map(async (s) => {
      if (!s.path) return {};
      const [v, category] = await Promise.all([hr.get(s.path).catch(() => ({})), categoryOf(s.name)]);
      const doubling = v.Doubling === true;
      return {
        on: v.On,
        doubling,
        doubleMode: doubling && v.DoubleMode === true,
        canDouble: c[`CanDouble${s.slot}`] === true,
        presetA: doubling ? (v.PresetName ?? '') : undefined,
        presetB: doubling ? (v.PresetName2 ?? '') : undefined,
        category,
      };
    })),
    capabilitiesView(rigsRaw),
  ]);
  return {
    rig: { ...rigs.loaded, dirty: unitDirtySuppressed ? false : rigs.loaded.dirty },
    capabilities,
    routing: c.Routing,
    doubleSwitch: c.DoubleSwitch === true,
    chain: chain.map((s, i) => ({ ...s, ...extra[i] })),
    tempo: tempo.Tempo,
  };
}

// ---- HTTP -------------------------------------------------------------------------------
const json = (res, code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
const readBody = async (req) => { let s = ''; for await (const c of req) s += c; return s ? JSON.parse(s) : {}; };
const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
};

export const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  try {
    if (url.pathname === '/events') {
      await hotspotReady;
      res.writeHead(200, { 'Content-Type': 'text/event-stream', 'Cache-Control': 'no-cache', Connection: 'keep-alive' });
      res.write(`event: device\ndata: ${JSON.stringify(hr.status())}\n\n`);
      res.write(`event: units\ndata: ${JSON.stringify(discoveredUnits)}\n\n`);
      res.write(`event: edited\ndata: ${JSON.stringify({ edited })}\n\n`);
      res.write(`event: history\ndata: ${JSON.stringify(history.summary())}\n\n`);
      res.write(`event: hotspot\ndata: ${JSON.stringify(hotspot.status())}\n\n`);
      clients.add(res);
      req.on('close', () => clients.delete(res));
      return;
    }
    if (url.pathname === '/api/history') return json(res, 200, history.summary());
    if (url.pathname === '/api/history/undo' && req.method === 'POST') {
      return json(res, 200, await jumpHistory(Math.max(0, history.cursor - 1)));
    }
    if (url.pathname === '/api/history/redo' && req.method === 'POST') {
      return json(res, 200, await jumpHistory(Math.min(history.entries.length, history.cursor + 1)));
    }
    if (url.pathname === '/api/history/jump' && req.method === 'POST') {
      const { index } = await readBody(req);
      return json(res, 200, await jumpHistory(Number(index)));
    }
    if (url.pathname === '/api/history/compare' && req.method === 'POST') {
      return json(res, 200, await toggleCompareHistory());
    }
    if (url.pathname === '/api/units/compare') {
      return json(res, 200, await compareUnitsView(url.searchParams.get('a'), url.searchParams.get('b')));
    }
    if (url.pathname === '/api/units/resources') {
      return json(res, 200, await compareUnitResourcesView(url.searchParams.get('a'), url.searchParams.get('b')));
    }
    if (url.pathname === '/api/units/setlists') {
      return json(res, 200, await compareUnitSetlistsView(url.searchParams.get('a'), url.searchParams.get('b')));
    }
    if (url.pathname === '/api/units/sync' && req.method === 'POST') {
      return json(res, 200, await syncRigsBetweenUnits(await readBody(req)));
    }
    if (url.pathname === '/api/units/sync-setlist' && req.method === 'POST') {
      return json(res, 200, await syncSetlistBetweenUnits(await readBody(req)));
    }
    if (url.pathname === '/api/ui-prefs') {
      if (req.method === 'POST') return json(res, 200, await writeUiPrefs(await readBody(req)));
      return json(res, 200, await readUiPrefs());
    }
    if (url.pathname === '/api/status') return json(res, 200, await statusView());
    if (url.pathname === '/api/system/host/reboot' && req.method === 'POST') {
      return json(res, 200, triggerHostPower('reboot'));
    }
    if (url.pathname === '/api/system/host/poweroff' && req.method === 'POST') {
      return json(res, 200, triggerHostPower('poweroff'));
    }
    if (url.pathname === '/api/network/hotspot') {
      await hotspotReady;
      return json(res, 200, { config: hotspot.config(), status: hotspot.status() });
    }
    if (url.pathname === '/api/network/hotspot/config' && req.method === 'POST') {
      await hotspotReady;
      return json(res, 200, await hotspot.saveConfig(await readBody(req)));
    }
    if (url.pathname === '/api/network/hotspot/stop' && req.method === 'POST') {
      await hotspotReady;
      return json(res, 200, { ok: true, status: await hotspot.requestStopAndRetryWifi() });
    }
    if (url.pathname === '/api/schema/diff') return json(res, 200, await schemaDiffView());
    if (url.pathname === '/api/schema/live') {
      const { live, slug } = await liveSchemaInfo();
      res.writeHead(200, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Disposition': `attachment; filename="api-${slug}.json"`,
      });
      return res.end(JSON.stringify(live, null, 2) + '\n');
    }
    if (url.pathname === '/api/discover' && req.method === 'POST') {
      const units = await refreshDiscoveredUnits();
      return json(res, 200, { units, candidates: hr.candidates });
    }
    if (url.pathname === '/api/host' && req.method === 'POST') {
      const { host } = await readBody(req);
      const clean = sanitizeHost(host);
      try { await hr.setTarget(clean); } catch {}
      return json(res, 200, await statusView());
    }
    if (url.pathname === '/api/state') return json(res, 200, await state());
    if (url.pathname === '/api/block') return json(res, 200, await blockView(url.searchParams.get('name')));
    if (url.pathname === '/api/block/preset' && req.method === 'POST') {
      const { name, preset, side } = await readBody(req);
      return json(res, 200, await loadBlockPresetInPlace(name, preset, side));
    }
    if (url.pathname === '/api/block/preset/save' && req.method === 'POST') {
      const { name, preset, side } = await readBody(req);
      return json(res, 200, await saveBlockPreset(name, preset, side));
    }
    if (url.pathname === '/api/chain/double-switch' && req.method === 'POST') {
      const { active } = await readBody(req);
      const next = !!active;
      const prev = await hr.get(CHAIN).catch(() => null);
      await hr.setParams(CHAIN, { DoubleSwitch: next });
      setEdited(true);
      if (prev && prev.DoubleSwitch !== next) {
        recordHistory({
          kind: 'props',
          label: `Dual A/B Switch → ${next ? 'B' : 'A'}`,
          coalesceKey: `props:${CHAIN}:DoubleSwitch`,
          before: { path: CHAIN, typed: { DoubleSwitch: !!prev.DoubleSwitch } },
          after: { path: CHAIN, typed: { DoubleSwitch: next } },
        });
      }
      return json(res, 200, { ok: true, activeSide: next ? 1 : 0 });
    }
    if (url.pathname === '/api/block/preset/rename' && req.method === 'POST') {
      const { name, oldPreset, newPreset } = await readBody(req);
      return json(res, 200, await renameBlockPreset(name, oldPreset, newPreset));
    }
    if (url.pathname === '/api/block/preset/delete' && req.method === 'POST') {
      const { name, preset } = await readBody(req);
      return json(res, 200, await deleteBlockPreset(name, preset));
    }
    if (url.pathname === '/api/block/clipboard') {
      return json(res, 200, { clipboard: clipboardSummary() });
    }
    if (url.pathname === '/api/block/copy' && req.method === 'POST') {
      const { slot } = await readBody(req);
      return json(res, 200, await copySlotBlock(Number(slot)));
    }
    if (url.pathname === '/api/block/paste' && req.method === 'POST') {
      const { slot, mode } = await readBody(req);
      return json(res, 200, await pasteSlotBlock(slot == null ? null : Number(slot), mode));
    }
    if (url.pathname === '/api/block/duplicate' && req.method === 'POST') {
      const { slot } = await readBody(req);
      return json(res, 200, await duplicateSlotBlock(Number(slot)));
    }
    if (url.pathname === '/api/files') {
      return json(res, 200, await listUnitFiles(url.searchParams.get('dir'), url.searchParams.get('fileType')));
    }
    if (url.pathname === '/api/block/file' && req.method === 'POST') {
      return json(res, 200, await setBlockFile(await readBody(req)));
    }
    if (url.pathname === '/api/setlists') return json(res, 200, await setlistsOverview());
    if (url.pathname === '/api/setlist') return json(res, 200, await setlistDetail(url.searchParams.get('id')));
    if (url.pathname === '/api/setlist/save' && req.method === 'POST') {
      return json(res, 200, await saveSetlist(await readBody(req)));
    }
    if (url.pathname === '/api/setlist/rename' && req.method === 'POST') {
      return json(res, 200, await renameSetlist(await readBody(req)));
    }
    if (url.pathname === '/api/setlist/delete' && req.method === 'POST') {
      return json(res, 200, await deleteSetlist(await readBody(req)));
    }
    if (url.pathname === '/api/assign') return json(res, 200, await assignView());
    if (url.pathname === '/api/assign/footswitch/ops') {
      return json(res, 200, await footswitchOpsFor(Number(url.searchParams.get('n')), url.searchParams.get('module') ?? ''));
    }
    if (url.pathname === '/api/assign/pedal/params') {
      return json(res, 200, await pedalParamsFor(Number(url.searchParams.get('pedal')), Number(url.searchParams.get('slot')), url.searchParams.get('module') ?? ''));
    }
    if (url.pathname === '/api/assign/rig' && req.method === 'POST') {
      return json(res, 200, await updateRigAssign(await readBody(req)));
    }
    if (url.pathname === '/api/assign/footswitch' && req.method === 'POST') {
      const { n, props, createState2 } = await readBody(req);
      return json(res, 200, await updateFootswitchAssign(Number(n), props, !!createState2));
    }
    if (url.pathname === '/api/assign/footswitch/move' && req.method === 'POST') {
      const { from, to } = await readBody(req);
      return json(res, 200, await moveFootswitchAssign(Number(from), Number(to)));
    }
    if (url.pathname === '/api/assign/pedal' && req.method === 'POST') {
      const { pedal, props } = await readBody(req);
      return json(res, 200, await updatePedalAssign(Number(pedal), props));
    }
    if (url.pathname === '/api/globaleq') {
      if (req.method === 'POST') return json(res, 200, await updateGlobalEq(await readBody(req)));
      return json(res, 200, await globalEqView());
    }
    if (url.pathname === '/api/globaleq/presets') {
      return json(res, 200, { presets: (await readEqPresets()).map(({ id, name, updatedAt }) => ({ id, name, updatedAt })) });
    }
    if (url.pathname === '/api/globaleq/presets/save' && req.method === 'POST') {
      const { name } = await readBody(req);
      return json(res, 200, await saveGlobalEqPreset(name));
    }
    if (url.pathname === '/api/globaleq/presets/load' && req.method === 'POST') {
      const { id, target } = await readBody(req);
      return json(res, 200, await loadGlobalEqPreset(id, target));
    }
    if (url.pathname === '/api/globaleq/presets/delete' && req.method === 'POST') {
      const { id } = await readBody(req);
      return json(res, 200, await deleteGlobalEqPreset(id));
    }
    if (url.pathname === '/api/mic') {
      if (req.method === 'POST') return json(res, 200, await updateMic(await readBody(req)));
      return json(res, 200, await micView());
    }
    if (url.pathname === '/api/extamp') {
      if (req.method === 'POST') return json(res, 200, await updateExtAmp(await readBody(req)));
      return json(res, 200, await extAmpView());
    }
    if (url.pathname === '/api/midi') {
      if (req.method === 'POST') return json(res, 200, await updateMidi(await readBody(req)));
      return json(res, 200, await midiView());
    }
    if (url.pathname === '/api/settings') {
      if (req.method === 'POST') return json(res, 200, await updateSettings(await readBody(req)));
      return json(res, 200, await settingsView());
    }
    if (url.pathname === '/api/drums') {
      if (req.method === 'POST') return json(res, 200, await updateDrums(await readBody(req)));
      return json(res, 200, await drumsView());
    }
    if (url.pathname === '/api/set' && req.method === 'POST') {
      const { path: p, props, real } = await readBody(req);
      if (!WRITABLE.some((re) => re.test(p))) return json(res, 403, { error: `not writable from the UI: ${p}` });
      const keys = Object.keys(props ?? {});
      const prevObj = keys.length ? await hr.get(p).catch(() => null) : null;
      await hr.setParams(p, props, { real: !!real });
      if (p !== '/Evil/Engine/Tempo') setEdited(true);
      if (prevObj && keys.length) {
        const afterObj = real ? await hr.get(p).catch(() => null) : null;
        const typedBefore = Object.fromEntries(keys.map((k) => [k, prevObj[k]]));
        const typedAfter = real && afterObj
          ? Object.fromEntries(keys.map((k) => [k, afterObj[k]]))
          : { ...props };
        const changed = keys.some((k) => typedBefore[k] !== typedAfter[k]);
        if (changed) {
          const kLabel = keys.length === 1
            ? (keys[0] === 'On' ? (typedAfter.On ? 'On' : 'Bypass')
              : keys[0] === 'Doubling' ? (typedAfter.Doubling ? 'Double' : 'Single')
              : keys[0] === 'DoubleMode' ? (typedAfter.DoubleMode ? 'Switch mode' : 'Stereo mode')
              : keys[0])
            : `${keys.length} params`;
          recordHistory({
            kind: 'props',
            label: `${prettyPathLabel(p)} · ${kLabel}`,
            coalesceKey: `props:${p}:${keys.sort().join(',')}`,
            before: { path: p, typed: typedBefore },
            after: { path: p, typed: typedAfter },
          });
        }
      }
      return json(res, 200, { ok: true });
    }
    if (url.pathname === '/api/routing' && req.method === 'POST') {
      // Chain.Routing: 0 Straight, 1 Split 3-4-3, 2 Split 5-3-3, 3 Split 7-2-3, 4 Immediate split.
      const { routing } = await readBody(req);
      const beforeSnap = await exportRigSnapshot().catch(() => null);
      await hr.setParams('/Evil/Engine/Patch/Chain', { Routing: routing });
      setEdited(true);
      if (beforeSnap && beforeSnap.rig?.routing !== routing) {
        const afterSnap = await exportRigSnapshot().catch(() => null);
        if (afterSnap) {
          recordHistory({ kind: 'snapshot', label: `Signal Path → #${routing}`, before: beforeSnap, after: afterSnap });
        }
      }
      return json(res, 200, { ok: true });
    }
    if (url.pathname === '/api/models') return json(res, 200, await modelsFor(Number(url.searchParams.get('slot'))));
    if (url.pathname === '/api/presets') {
      const name = url.searchParams.get('model');
      if (!(await modelCatalog()).byModel[name]) return json(res, 400, { error: `unknown model: ${name}` });
      return json(res, 200, { presets: await hr.call(BLOCKS, 'blockPresets', [name]) });
    }
    if (url.pathname === '/api/slot' && req.method === 'POST') {
      const { slot, model, preset } = await readBody(req);
      return json(res, 200, await placeBlock(Number(slot), model, preset));
    }
    if (url.pathname === '/api/move' && req.method === 'POST') {
      const { from, to } = await readBody(req);
      return json(res, 200, await moveBlock(Number(from), Number(to)));
    }
    if (url.pathname === '/api/rigs') return json(res, 200, await rigsView());
    if (url.pathname === '/api/footswitches') return json(res, 200, await footswitches());
    if (url.pathname === '/api/footswitch' && req.method === 'POST') {
      const { n } = await readBody(req);
      await pressFootswitch(n);
      return json(res, 200, { ok: true });
    }
    if (url.pathname === '/api/hc-switches' && req.method === 'GET') {
      return json(res, 200, await hcSwitchesView());
    }
    if (url.pathname === '/api/hc-switches/add' && req.method === 'POST') {
      const body = await readBody(req);
      const { rigName, chain } = await hcChainSnapshot();
      const added = await hcStore.add(rigName, body);
      const switches = await hcStore.listEnriched(rigName, chain);
      broadcast('hc_switches', { rig: rigName, switches, chain });
      return json(res, 200, { ok: true, rig: rigName, added, switches, chain });
    }
    if (url.pathname === '/api/hc-switches/update' && req.method === 'POST') {
      const { n, patch } = await readBody(req);
      const { rigName, chain } = await hcChainSnapshot();
      const updated = await hcStore.update(rigName, n, patch ?? {});
      const switches = await hcStore.listEnriched(rigName, chain);
      broadcast('hc_switches', { rig: rigName, switches, chain });
      return json(res, 200, { ok: true, rig: rigName, updated, switches, chain });
    }
    if (url.pathname === '/api/hc-switches/remove' && req.method === 'POST') {
      const { n } = await readBody(req);
      const { rigName, chain } = await hcChainSnapshot();
      await hcStore.remove(rigName, n);
      const switches = await hcStore.listEnriched(rigName, chain);
      broadcast('hc_switches', { rig: rigName, switches, chain });
      return json(res, 200, { ok: true, rig: rigName, switches, chain });
    }
    if (url.pathname === '/api/hc-switches/trigger' && req.method === 'POST') {
      return json(res, 200, await triggerHcSwitch(await readBody(req)));
    }
    if (url.pathname === '/api/tuner') {
      if (req.method === 'POST') {
        const { on } = await readBody(req);
        await hr.setParams('/Evil/Engine/AudioCtrl/Input', { TunerOn: !!on });
        return json(res, 200, { ok: true });
      }
      const [i, t] = await Promise.all([hr.get('/Evil/Engine/AudioCtrl/Input'), hr.get('/Evil/Engine/FFTCtrl')]);
      return json(res, 200, { on: i.TunerOn, ...t });
    }
    if (url.pathname === '/api/rig/load' && req.method === 'POST') {
      const { id, sr, force } = await readBody(req);
      return json(res, 200, await loadRig(id, sr, !!force));
    }
    if (url.pathname === '/api/rig/step' && req.method === 'POST') {
      const { delta, force } = await readBody(req);
      return json(res, 200, await stepRig(Math.sign(delta) || 1, !!force));
    }
    if (url.pathname === '/api/rig/save' && req.method === 'POST') {
      const { expectId } = await readBody(req);
      // Refuse if the loaded rig changed since the user pressed Save (e.g. a footswitch).
      const r = await hr.get(RIGS);
      if (expectId && r.loadedID !== expectId) return json(res, 409, { error: 'the loaded rig changed; nothing was saved' });
      return json(res, 200, await saveRig());
    }
    if (url.pathname === '/api/rig/saveas' && req.method === 'POST') {
      const { name } = await readBody(req);
      return json(res, 200, await saveRigAs(name));
    }
    if (url.pathname === '/api/rig/new' && req.method === 'POST') {
      const { force } = await readBody(req);
      return json(res, 200, await makeNewRig(!!force));
    }
    if (url.pathname === '/api/rig/rename' && req.method === 'POST') {
      return json(res, 200, await renameRig(await readBody(req)));
    }
    if (url.pathname === '/api/rig/delete' && req.method === 'POST') {
      const { id } = await readBody(req);
      return json(res, 200, await deleteRig(id));
    }
    if (url.pathname === '/api/rig/info') {
      const id = url.searchParams.get('id');
      if (!id) return json(res, 400, { error: 'id required' });
      const count = await hr.call(SETLISTS, 'numSetlistsContainingRig', [id]).catch(() => 0);
      return json(res, 200, { id, setlistCount: count });
    }
    if (url.pathname === '/api/rig/color' && req.method === 'POST') {
      const { color } = await readBody(req);
      return json(res, 200, await setRigColor(Number(color)));
    }
    if (url.pathname === '/api/rig/export') {
      const snap = await exportRigSnapshot();
      const fname = `${cleanName(snap.rig.name) || 'rig'}.hr-rig.json`;
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Content-Disposition': `attachment; filename="${fname}"`,
      });
      return res.end(JSON.stringify(snap, null, 2));
    }
    if (url.pathname === '/api/rig/import' && req.method === 'POST') {
      const { snapshot } = await readBody(req);
      return json(res, 200, await importRigSnapshot(snapshot));
    }
    if (url.pathname === '/api/rig/transfer' && req.method === 'POST') {
      const { targetHost, switchToTarget } = await readBody(req);
      return json(res, 200, await transferRigToUnit({ targetHost, switchToTarget: !!switchToTarget }));
    }
    if (url.pathname === '/api/backup') {
      const data = await fullUnitBackup();
      const day = new Date().toISOString().slice(0, 10);
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Content-Disposition': `attachment; filename="headrush-backup-${day}.json"`,
      });
      return res.end(JSON.stringify(data, null, 2));
    }
    if (url.pathname === '/api/rig/dialog' && req.method === 'POST') {
      // Only the two answers that never write a rig. Saving isn't wired up until it's tested.
      const { action } = await readBody(req);
      if (!['cancel', 'discard'].includes(action)) return json(res, 400, { error: 'action must be cancel or discard' });
      await hr.call(DIALOG, action, []);
      if (action === 'discard') {
        await new Promise((r) => setTimeout(r, 400));
        setEdited(false);
        clearHistory();
        broadcast('structure', { notification: 'rigLoaded' });
      }
      return json(res, 200, { ok: true });
    }
    if (url.pathname === '/api/setlist/load' && req.method === 'POST') {
      // Selecting a setlist loads its first rig; "" switches to the all-rigs view without loading.
      const { id, force } = await readBody(req);
      if (id && edited && !force) return json(res, 200, { needsConfirm: true });
      await hr.call(SETLISTS, 'loadSetlist', [id ?? '', true]);
      await new Promise((r) => setTimeout(r, 350));
      if (id) { setEdited(false); clearHistory(); }
      broadcast('structure', { notification: 'setlistLoaded', id: id ?? '' });
      return json(res, 200, { ok: true });
    }
    // Block artwork is served by the unit itself.
    if (url.pathname.startsWith('/img/')) {
      const host = await hr.resolveHost();
      const r = await fetch(`http://${host}/files/Evil/Web/Blocks/img/${url.pathname.slice(5)}`);
      res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') ?? 'image/webp', 'Cache-Control': 'max-age=86400' });
      return res.end(Buffer.from(await r.arrayBuffer()));
    }
    if (url.pathname === '/') {
      const { defaultView } = await readUiPrefs();
      if (defaultView === 'basic' || defaultView === 'classic' || defaultView === 'perform') {
        res.writeHead(302, { Location: `/${defaultView}`, 'Cache-Control': 'no-store' });
        return res.end();
      }
    }
    const page = {
      '/': 'index.html',
      '/advanced': 'index.html',
      '/basic': 'index.html',
      '/studio': 'index.html',
      '/perform': 'perform.html',
      '/classic': 'classic.html',
    }[url.pathname];
    const file = path.join(UI_DIR, page ?? path.normalize(url.pathname));
    if (!file.startsWith(UI_DIR)) return json(res, 404, { error: 'not found' });
    const data = await fs.readFile(file);
    res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] ?? 'application/octet-stream' });
    res.end(data);
  } catch (e) {
    if (e.code === 'ENOENT') return json(res, 404, { error: 'not found' });
    if (e.status) return json(res, e.status, { error: e.message });
    json(res, e.message.includes('must be') || e.message.includes('unknown property') ? 400 : 502, { error: e.message });
  }
});

export function startServer({ port = PORT, bind = BIND, quiet = false } = {}) {
  activeBind = bind;
  startUnitDiscovery();
  return new Promise((resolve, reject) => {
    const onError = (err) => reject(err);
    server.once('error', onError);
    server.listen(port, bind, () => {
      server.removeListener('error', onError);
      const addr = server.address();
      activePort = typeof addr === 'object' && addr ? addr.port : port;
      hotspot.start().catch((e) => console.error('hotspot:', e.message));
      const b = bridgeInfo();
      if (!quiet) {
        console.log(`HeadRush UI on http://localhost:${activePort}  (unit ${unitLabel() ?? `auto-discover: ${hr.candidates.join(', ')}`})`);
        if (b.lanEnabled && b.urls.length) {
          console.log(`LAN Editor:   ${b.urls.join(', ')}`);
          console.log(`LAN Perform:  ${b.performUrls.join(', ')}`);
          console.log(`\nScan to open Perform on a phone or iPad (${b.performUrls[0]}):\n${qrTerminal(b.performUrls[0])}\n`);
        } else if (!b.lanEnabled) {
          console.log(`Localhost only (BIND=${activeBind}). Use BIND=0.0.0.0 to allow phones/iPads on the LAN.`);
        }
      }
      resolve({
        server,
        hr,
        port: activePort,
        bind: activeBind,
        bridgeInfo,
        close: () => new Promise((done) => {
          if (discoveryTimer) { clearInterval(discoveryTimer); discoveryTimer = null; }
          hotspot.stop();
          hr.disconnect();
          for (const c of clients) { try { c.end(); } catch {} }
          clients.clear();
          server.close(() => done());
          server.closeAllConnections?.();
        }),
      });
    });
  });
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) startServer();
