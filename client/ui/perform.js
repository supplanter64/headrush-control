// Performance view: big rig name, prev/next, dynamic 6/8/10 footswitches (with Bank A/B on Core), and tuner.
import { initConnectionPanel, initTempoPanel, initDrumsPanel, initMicPanel, cycleTheme, onThemeChange } from './tools.js';
import { initGlobalEqModal } from './eq-modals.js';
import { initPerformControls } from './controls-modal.js';
const $ = (s) => document.querySelector(s);
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (k === 'style') n.style.cssText = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else n.setAttribute(k, v);
  }
  for (const k of kids) n.append(k);
  return n;
};
const post = async (url, body) => {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `${url} failed (${r.status})`);
  return j;
};

// Footswitch colour names (the unit's palette) -> screen colours.
const COLOURS = {
  Off: '#5b6068', Green: '#3ddc97', 'Dark Green': '#2fa36e', Yellow: '#f2d24b', Orange: '#f29a3b', Red: '#e5534b',
  Pink: '#f06ab4', Purple: '#a66cf2', Blue: '#4b8bf2', 'Light Blue': '#5cc8f2', White: '#e8eaed', Grey: '#8b9098',
  Turquoise: '#33d1c4', Black: '#5b6068',
};

const S = {
  rigs: null,
  switches: [],
  hcSwitches: [],
  bank: window.innerWidth <= 640 ? 'A' : 'all', // 'all' | 'A' | 'B' (used on 10-switch Core)
  edited: false,
  tuner: { on: false },
  tempo: null,
  dual: { block: null, activeSide: 0 }, // active Double+Switch block in current rig (if any)
};

let toastTimer;
function toast(msg, ok = false) {
  const t = $('#toast');
  t.classList.toggle('ok', ok);
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => { t.hidden = true; t.classList.remove('ok'); }, 3500);
}

function modal(title, text, actions) {
  return new Promise((resolve) => {
    $('#modalTitle').textContent = title;
    $('#modalText').textContent = text;
    const buttons = actions.map((a) => el('button', { class: a.danger ? 'danger' : a.primary ? 'primary' : '', onclick: async () => {
      if (a.run) { buttons.forEach((b) => (b.disabled = true)); try { await a.run(); } catch (e) { toast(e.message); } }
      $('#modal').hidden = true; resolve(a.label);
    } }, a.label));
    $('#modalActions').replaceChildren(...buttons);
    $('#modal').hidden = false;
  });
}

// ---- Rig --------------------------------------------------------------------------------
async function loadRigs() {
  const r = await fetch('/api/rigs');
  if (!r.ok) return;
  S.rigs = await r.json();
  S.edited = S.rigs.edited;
  renderRig();
}

function renderRig() {
  const v = S.rigs;
  if (!v) return;
  const i = v.rigs.findIndex((r) => r.id === v.loaded.id && r.sr === (v.loaded.sr ?? ''));
  $('#setlistName').textContent = v.setlist.name;
  $('#rigName').textContent = v.loaded.name;
  $('#rigName').classList.toggle('edited', S.edited || v.loaded.dirty);
  $('#rigPos').textContent = i >= 0 ? `${i + 1} / ${v.rigs.length}` : '';
  const next = v.rigs.length > 1 && i >= 0 ? v.rigs[(i + 1) % v.rigs.length].name : '';
  $('#rigNext').textContent = next ? `Next: ${next}` : '';
}

async function step(delta) {
  try {
    let res = await post('/api/rig/step', { delta });
    if (res.needsConfirm) {
      const c = await modal('Unsaved edits', 'This rig was changed in the edit view and not saved. Switching will throw those changes away.',
        [{ label: 'Stay' }, { label: 'Save and switch', primary: true, run: () => post('/api/rig/save', { expectId: S.rigs?.loaded.id }) }, { label: 'Discard and switch', danger: true }]);
      if (c === 'Stay') return;
      res = await post('/api/rig/step', { delta, force: true });
    }
    if (res.dialog) {
      const c = await modal('Unsaved changes on the unit', 'The unit is asking whether to keep changes to this rig. Save on the unit if you want to keep them.',
        [{ label: 'Cancel' }, { label: 'Discard and switch', danger: true }]);
      await post('/api/rig/dialog', { action: c === 'Cancel' ? 'cancel' : 'discard' });
      if (c !== 'Cancel') await Promise.all([loadRigs(), loadSwitches(), loadHcSwitches(), loadState()]);
    } else {
      await Promise.all([loadRigs(), loadSwitches(), loadHcSwitches(), loadState()]);
    }
  } catch (e) { toast(e.message); }
}

// ---- Dual A/B Switch (shown when rig contains a Double + Switch block) -----------------
async function loadState() {
  try {
    const r = await fetch('/api/state');
    if (!r.ok) return;
    const s = await r.json();
    if (typeof s.tempo?.real === 'number') {
      S.tempo = s.tempo.real;
      $('#tempo').textContent = `${S.tempo.toFixed(1)} BPM`;
      $('#tempoLed')?.style.setProperty('--beat-ms', `${(60000 / Math.max(30, Math.min(240, S.tempo || 120))).toFixed(1)}ms`);
      tempoPanel.syncBpm(S.tempo);
    }
    const swBlock = (s.chain ?? []).find((b) => b.doubling && b.doubleMode) ?? null;
    S.dual.block = swBlock;
    S.dual.activeSide = s.doubleSwitch ? 1 : 0;
    renderDualBar();
  } catch {}
}

function renderDualBar() {
  const bar = $('#dualBar');
  if (!bar) return;
  const b = S.dual.block;
  bar.hidden = !b;
  if (!b) return;
  const active = S.dual.activeSide;
  const mkBtn = (side, letter, preset) => el('button', {
    type: 'button',
    class: `dual-btn ${active === side ? 'active' : ''}`,
    'aria-pressed': String(active === side),
    onclick: () => setDualSide(side),
  },
    el('span', { class: 'dual-letter' }, letter),
    preset ? el('span', { class: 'dual-preset' }, preset) : '');
  bar.replaceChildren(
    el('span', { class: 'dual-name' }, b.name),
    el('div', { class: 'dual-seg', role: 'group', 'aria-label': `${b.name} A/B switch` },
      mkBtn(0, 'A', b.presetA),
      mkBtn(1, 'B', b.presetB)));
}

async function setDualSide(side) {
  if (!S.dual.block || S.dual.activeSide === side) return;
  const prev = S.dual.activeSide;
  S.dual.activeSide = side;
  renderDualBar();
  try {
    await post('/api/chain/double-switch', { active: side === 1 });
  } catch (e) {
    S.dual.activeSide = prev;
    renderDualBar();
    toast(e.message);
  }
}

// ---- Footswitches -----------------------------------------------------------------------
async function loadSwitches() {
  const r = await fetch('/api/footswitches');
  if (!r.ok) return;
  S.switches = await r.json();
  renderSwitches();
}

function renderBankBar() {
  const bar = $('#bankBar');
  const isBanked = S.switches.length === 10;
  bar.hidden = !isBanked;
  if (!isBanked) return;
  const btn = (mode, label) => el('button', {
    class: `bank-btn ${S.bank === mode ? 'active' : ''}`,
    onclick: () => { S.bank = mode; renderSwitches(); },
  }, label);
  bar.replaceChildren(btn('A', 'Bank A (1–5)'), btn('B', 'Bank B (6–10)'), btn('all', 'All (10)'));
}

function renderSwitches() {
  renderBankBar();
  const isBanked = S.switches.length === 10;
  const visible = isBanked && S.bank === 'A' ? S.switches.slice(0, 5)
    : isBanked && S.bank === 'B' ? S.switches.slice(5, 10)
    : S.switches;
  const cols = visible.length === 10 || visible.length === 5 ? 'cols-5'
    : visible.length === 8 ? 'cols-4'
    : 'cols-3';
  const grid = $('#switches');
  grid.className = `switches ${cols} ${visible.length === 10 ? 'dense' : ''}`;
  grid.replaceChildren(...visible.map((f) => {
    const usable = f.mode === 'scene' || (f.mode === 'toggle' && f.module && f.module !== 'Unassigned');
    const lit = f.mode === 'scene' ? f.active : f.on;
    const sub = f.mode === 'scene' ? 'Scene' : f.mode === 'hold' ? 'Hold (unit only)' : (f.module && f.module !== f.text ? f.module : 'Toggle');
    const numLabel = f.bank ? `${f.bank}${f.n <= 5 ? f.n : f.n - 5} · ${f.n}` : String(f.n);
    return el('button', {
      class: `fs ${lit ? 'lit' : ''} ${usable ? '' : 'disabled'}`,
      style: `--c: ${COLOURS[f.colour] ?? COLOURS.Green}`,
      'data-n': String(f.n),
      onclick: () => usable && press(f),
      'aria-pressed': String(!!lit),
    },
      el('span', { class: 'fs-num' }, numLabel),
      f.mode === 'scene' && f.active && f.states > 1 ? el('span', { class: 'fs-state' }, `State ${(f.state ?? 0) + 1}`) : '',
      el('span', { class: 'fs-text' }, f.text || '—'),
      el('span', { class: 'fs-sub' }, sub));
  }));
}

async function press(f) {
  // Show the result straight away; the unit's notifications confirm or correct it.
  if (f.mode === 'scene') S.switches.forEach((s) => { if (s.mode === 'scene') s.active = s.n === f.n; });
  else f.on = !f.on;
  renderSwitches();
  try { await post('/api/footswitch', { n: f.n }); } catch (e) { toast(e.message); loadSwitches(); }
}

// ---- HeadRush Control (HC) Virtual Switches ---------------------------------------------
async function loadHcSwitches() {
  try {
    const r = await fetch('/api/hc-switches');
    if (!r.ok) return;
    const d = await r.json();
    S.hcSwitches = Array.isArray(d.switches) ? d.switches : [];
    renderHcSwitches();
  } catch {}
}

function renderHcSwitches() {
  const sec = $('#hcSection');
  const grid = $('#hcSwitches');
  if (!sec || !grid) return;
  const list = S.hcSwitches;
  sec.hidden = !list.length;
  if (!list.length) return;
  const cols = list.length >= 5 ? 'cols-5' : list.length === 4 ? 'cols-4' : 'cols-3';
  grid.className = `switches hc-switches ${cols}`;
  grid.replaceChildren(...list.map((h) => {
    const lit = h.mode === 'scene' ? h.active : h.on;
    const sub = h.mode === 'scene' ? 'HC Scene' : h.mode === 'hold' ? 'HC Hold' : (h.module && h.module !== h.displayLabel ? h.module : 'HC Toggle');
    const btn = el('button', {
      type: 'button',
      class: `fs hc-fs ${lit ? 'lit' : ''}`,
      style: `--c: ${h.colorHex || COLOURS.Green}`,
      'data-hc': String(h.n),
      'aria-pressed': String(!!lit),
    },
      el('span', { class: 'fs-num' }, `HC ${h.n}`),
      h.mode === 'scene' && h.active && h.sceneStates > 1 ? el('span', { class: 'fs-state' }, `State ${(h.state ?? 0) + 1}`) : '',
      el('span', { class: 'fs-text' }, h.displayLabel || `HC ${h.n}`),
      el('span', { class: 'fs-sub' }, sub));

    if (h.mode === 'hold') {
      let holding = false;
      const release = () => {
        if (!holding) return;
        holding = false;
        triggerHc(h.n, false);
      };
      btn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        holding = true;
        triggerHc(h.n, true);
      });
      btn.addEventListener('pointerup', release);
      btn.addEventListener('pointercancel', release);
      btn.addEventListener('pointerleave', release);
    } else {
      btn.addEventListener('click', () => triggerHc(h.n));
    }
    return btn;
  }));
}

async function triggerHc(n, pressState) {
  const sw = S.hcSwitches.find((x) => x.n === n);
  if (!sw) return;
  if (sw.mode !== 'hold' && pressState === false) return;
  try {
    const body = sw.mode === 'hold' && typeof pressState === 'boolean' ? { n, press: pressState } : { n };
    const res = await post('/api/hc-switches/trigger', body);
    if (Array.isArray(res.switches)) {
      S.hcSwitches = res.switches;
      renderHcSwitches();
    }
  } catch (e) { toast(e.message); loadHcSwitches(); }
}

// ---- Tuner ------------------------------------------------------------------------------
function renderTuner() {
  const t = S.tuner;
  $('#tuner').hidden = !t.on;
  if (!t.on) return;
  // TunerCents is 0..1 with 0.5 = in tune (read as 0.5 with no signal); shown as -50..+50.
  const cents = typeof t.TunerCents === 'number' ? Math.round((t.TunerCents - 0.5) * 100) : null;
  const playing = !!t.TunerString;
  const inTune = playing && cents !== null && Math.abs(cents) <= 2;
  $('#tunerNote').textContent = playing ? t.TunerString : '—';
  $('#tunerNote').classList.toggle('in-tune', inTune);
  $('#tunerNote').classList.toggle('idle', !playing);
  $('#tunerNeedle').style.left = playing && cents !== null ? `${50 + cents}%` : '50%';
  $('#tunerNeedle').classList.toggle('in-tune', inTune);
  $('#tunerCents').textContent = playing ? `${cents > 0 ? '+' : ''}${cents} cents` : 'play a string';
  $('#tunerRef').textContent = t.TunerRef ? `A = ${t.TunerRef} Hz` : '';
}
async function setTuner(on) {
  S.tuner.on = on; renderTuner();
  try { await post('/api/tuner', { on }); } catch (e) { toast(e.message); }
}

// ---- Live -------------------------------------------------------------------------------
let rigT, fsT, hcT, stateT;
const soon = (fn, t) => { clearTimeout(t); return setTimeout(fn, 200); };

function onChange({ path, prop, value }) {
  if (path === '/Evil/API/Rigs' && ['loadedID', 'loadedSrID', 'loadedName', 'RigIds', 'dirty'].includes(prop)) {
    rigT = soon(loadRigs, rigT); fsT = soon(loadSwitches, fsT); hcT = soon(loadHcSwitches, hcT); stateT = soon(loadState, stateT); return;
  }
  if (prop === 'On' && S.hcSwitches.length) {
    hcT = soon(loadHcSwitches, hcT);
  }
  if (path === '/Evil/API/Setlists') { rigT = soon(loadRigs, rigT); return; }
  if (path === '/Evil/Engine/Patch/Chain' && prop === 'DoubleSwitch') {
    S.dual.activeSide = value ? 1 : 0;
    renderDualBar();
    return;
  }
  if (['Doubling', 'DoubleMode', 'PresetName', 'PresetName2'].includes(prop)) {
    stateT = soon(loadState, stateT);
  }
  if (path === '/Evil/Engine/FootSwitch') {
    const m = /^(FootSwitchOn|SceneActive|SceneState|FootSwitchText|FootSwitchColour|ModeNew|Module)(\d+)$/.exec(prop);
    if (!m) return;
    if (['FootSwitchOn', 'SceneActive', 'SceneState'].includes(m[1])) {
      const n = +m[2];
      const f = S.switches[n - 1];
      if (!f) return;
      f[{ FootSwitchOn: 'on', SceneActive: 'active', SceneState: 'state' }[m[1]]] = m[1] === 'SceneState' ? value : !!value;
      // Patch the existing button in place so Tap Tempo LED flashes never replace DOM nodes mid-tap.
      const btn = $(`#switches .fs[data-n="${n}"]`);
      if (!btn) return;
      const lit = f.mode === 'scene' ? f.active : f.on;
      btn.classList.toggle('lit', !!lit);
      btn.setAttribute('aria-pressed', String(!!lit));
      let stEl = btn.querySelector('.fs-state');
      if (f.mode === 'scene' && f.active && f.states > 1) {
        if (!stEl) { stEl = el('span', { class: 'fs-state' }); btn.insertBefore(stEl, btn.querySelector('.fs-text')); }
        stEl.textContent = `State ${(f.state ?? 0) + 1}`;
      } else if (stEl) {
        stEl.remove();
      }
    } else fsT = soon(loadSwitches, fsT);
    return;
  }
  if (path === '/Evil/Engine/AudioCtrl/Input' && prop === 'TunerOn') { S.tuner.on = !!value; if (value) fetch('/api/tuner').then((r) => r.json()).then((t) => { S.tuner = t; renderTuner(); }); renderTuner(); return; }
  if (path === '/Evil/Engine/FFTCtrl') { S.tuner[prop] = value; renderTuner(); return; }
  if (path === '/Evil/Engine/Tempo' && prop === 'Tempo') {
    S.tempo = 30 + 210 * value;
    $('#tempo').textContent = `${S.tempo.toFixed(1)} BPM`;
    $('#tempoLed')?.style.setProperty('--beat-ms', `${(60000 / Math.max(30, Math.min(240, S.tempo || 120))).toFixed(1)}ms`);
    tempoPanel.syncBpm(S.tempo);
    return;
  }
  if (path === '/Evil/Engine/DrumsCtrl') { drumsPanel.onChange(prop, value); return; }
  if (path === '/Evil/Engine/GlobalEQMain' || path === '/Evil/Engine/GlobalEQAmp') { eqPanel.onChange(path, prop, value); return; }
  if (path === '/Evil/Engine/Mic' || path === '/Evil/Engine/MicDryOut') { micPanel.onChange(path, prop, value); return; }
}

const connPanel = initConnectionPanel({ button: $('#conn'), toast, defaultQr: 'perform' });
const tempoPanel = initTempoPanel({ button: $('#tempoBtn'), getBpm: () => S.tempo, toast });
const drumsPanel = initDrumsPanel({ button: $('#drumsBtn'), toast });
const eqPanel = initGlobalEqModal({ button: $('#eqBtn'), toast });
const micPanel = initMicPanel({ button: $('#micBtn'), toast });

function connect() {
  const es = new EventSource('/events');
  es.addEventListener('change', (e) => onChange(JSON.parse(e.data)));
  es.addEventListener('structure', () => { rigT = soon(loadRigs, rigT); fsT = soon(loadSwitches, fsT); hcT = soon(loadHcSwitches, hcT); stateT = soon(loadState, stateT); });
  es.addEventListener('edited', (e) => { S.edited = JSON.parse(e.data).edited; renderRig(); });
  es.addEventListener('units', (e) => connPanel.onUnitsEvent(JSON.parse(e.data)));
  es.addEventListener('hotspot', (e) => connPanel.onHotspotEvent(JSON.parse(e.data)));
  es.addEventListener('hc_switches', (e) => {
    const d = JSON.parse(e.data);
    if (Array.isArray(d?.switches)) { S.hcSwitches = d.switches; renderHcSwitches(); }
  });
  es.addEventListener('device', (e) => {
    const d = JSON.parse(e.data);
    connPanel.onDeviceEvent(d);
    if (d.connected) { loadRigs(); loadSwitches(); loadHcSwitches(); loadState(); drumsPanel.reload(); eqPanel.reload(); micPanel.reload(); }
  });
  es.onerror = () => { $('#conn').className = 'conn off'; $('#connText').textContent = 'Bridge offline'; };
}

$('#prevRig').addEventListener('click', () => step(-1));
$('#nextRig').addEventListener('click', () => step(1));
$('#tunerBtn').addEventListener('click', () => setTuner(true));
$('#tunerClose').addEventListener('click', () => setTuner(false));
const THEME_ICONS = { dark: '◐', contrast: '◑', sunlight: '☀' };
const THEME_NAMES = { dark: 'Dark', contrast: 'High Contrast', sunlight: 'Sunlight' };
onThemeChange((t) => {
  const b = $('#themeBtn');
  if (b) { b.textContent = THEME_ICONS[t] ?? '◐'; b.title = `Theme: ${THEME_NAMES[t] ?? t} (click to switch)`; }
});
$('#themeBtn')?.addEventListener('click', () => {
  const next = cycleTheme();
  toast(`Theme: ${THEME_NAMES[next] ?? next}`, true);
});

initPerformControls({
  button: $('#ctrlBtn'),
  getSwitchCount: () => S.switches.length || 6,
  getHcSwitches: () => S.hcSwitches,
  toast,
  onAction: (id, opts = {}) => {
    if (opts.press === false && !id.startsWith('hc')) return;
    if (id === 'prevRig') step(-1);
    else if (id === 'nextRig') step(1);
    else if (id === 'tuner') setTuner(!S.tuner.on);
    else if (id === 'tapTempo') tempoPanel.tap();
    else if (id === 'toggleDual' && S.dual.block) {
      const next = S.dual.activeSide === 1 ? 0 : 1;
      setDualSide(next);
      toast(`${S.dual.block.name} → ${next === 1 ? 'B' : 'A'}`, true);
    }
    else if (id === 'cycleBank' && S.switches.length === 10) {
      S.bank = S.bank === 'A' ? 'B' : S.bank === 'B' ? 'all' : 'A';
      renderSwitches();
    } else if (id.startsWith('fs')) {
      const n = Number(id.slice(2));
      const f = S.switches[n - 1];
      if (!f) return;
      const usable = f.mode === 'scene' || (f.mode === 'toggle' && f.module && f.module !== 'Unassigned');
      if (usable) press(f);
    } else if (id.startsWith('hc')) {
      const n = Number(id.slice(2));
      triggerHc(n, opts.press);
    }
  },
});

// Keep the screen awake on stage (works on localhost/https; silently skipped elsewhere).
async function wake() { try { await navigator.wakeLock?.request('screen'); } catch {} }
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { wake(); loadRigs(); loadSwitches(); loadHcSwitches(); loadState(); }
});
wake();

fetch('/api/tuner').then((r) => r.json()).then((t) => { S.tuner = t; renderTuner(); }).catch(() => {});
loadState();
loadRigs();
loadSwitches();
loadHcSwitches();
connect();
