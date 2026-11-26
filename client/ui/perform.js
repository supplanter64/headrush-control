// Performance view: big rig name, prev/next, the unit's six footswitches, and the tuner.
import { initConnectionPanel, initTempoPanel, initDrumsPanel, initGlobalEqPanel } from './tools.js';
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

const S = { rigs: null, switches: [], edited: false, tuner: { on: false }, tempo: null };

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
    }
  } catch (e) { toast(e.message); }
}

// ---- Footswitches -----------------------------------------------------------------------
async function loadSwitches() {
  const r = await fetch('/api/footswitches');
  if (!r.ok) return;
  S.switches = await r.json();
  renderSwitches();
}

function renderSwitches() {
  $('#switches').replaceChildren(...S.switches.map((f) => {
    const usable = f.mode === 'scene' || (f.mode === 'toggle' && f.module && f.module !== 'Unassigned');
    const lit = f.mode === 'scene' ? f.active : f.on;
    const sub = f.mode === 'scene' ? 'Scene' : f.mode === 'hold' ? 'Hold (unit only)' : (f.module && f.module !== f.text ? f.module : 'Toggle');
    return el('button', {
      class: `fs ${lit ? 'lit' : ''} ${usable ? '' : 'disabled'}`,
      style: `--c: ${COLOURS[f.colour] ?? COLOURS.Green}`,
      onclick: () => usable && press(f),
      'aria-pressed': String(!!lit),
    },
      el('span', { class: 'fs-num' }, String(f.n)),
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
let rigT, fsT;
const soon = (fn, t) => { clearTimeout(t); return setTimeout(fn, 200); };

function onChange({ path, prop, value }) {
  if (path === '/Evil/API/Rigs' && ['loadedID', 'loadedSrID', 'loadedName', 'RigIds', 'dirty'].includes(prop)) {
    rigT = soon(loadRigs, rigT); fsT = soon(loadSwitches, fsT); return;
  }
  if (path === '/Evil/API/Setlists') { rigT = soon(loadRigs, rigT); return; }
  if (path === '/Evil/Engine/FootSwitch') {
    const m = /^(FootSwitchOn|SceneActive|SceneState|FootSwitchText|FootSwitchColour|ModeNew|Module)(\d)$/.exec(prop);
    if (!m) return;
    if (['FootSwitchOn', 'SceneActive', 'SceneState'].includes(m[1])) {
      const f = S.switches[+m[2] - 1];
      if (f) { f[{ FootSwitchOn: 'on', SceneActive: 'active', SceneState: 'state' }[m[1]]] = m[1] === 'SceneState' ? value : !!value; renderSwitches(); }
    } else fsT = soon(loadSwitches, fsT);
    return;
  }
  if (path === '/Evil/Engine/AudioCtrl/Input' && prop === 'TunerOn') { S.tuner.on = !!value; if (value) fetch('/api/tuner').then((r) => r.json()).then((t) => { S.tuner = t; renderTuner(); }); renderTuner(); return; }
  if (path === '/Evil/Engine/FFTCtrl') { S.tuner[prop] = value; renderTuner(); return; }
  if (path === '/Evil/Engine/Tempo' && prop === 'Tempo') {
    S.tempo = 30 + 210 * value;
    $('#tempo').textContent = `${S.tempo.toFixed(1)} BPM`;
    tempoPanel.syncBpm(S.tempo);
    return;
  }
  if (path === '/Evil/Engine/DrumsCtrl') { drumsPanel.onChange(prop, value); return; }
  if (path === '/Evil/Engine/GlobalEQMain' || path === '/Evil/Engine/GlobalEQAmp') { eqPanel.onChange(path, prop, value); return; }
}

const connPanel = initConnectionPanel({ button: $('#conn'), toast, defaultQr: 'perform' });
const tempoPanel = initTempoPanel({ button: $('#tempoBtn'), getBpm: () => S.tempo, toast });
const drumsPanel = initDrumsPanel({ button: $('#drumsBtn'), toast });
const eqPanel = initGlobalEqPanel({ button: $('#eqBtn'), toast });

function connect() {
  const es = new EventSource('/events');
  es.addEventListener('change', (e) => onChange(JSON.parse(e.data)));
  es.addEventListener('edited', (e) => { S.edited = JSON.parse(e.data).edited; renderRig(); });
  es.addEventListener('device', (e) => {
    const d = JSON.parse(e.data);
    connPanel.onDeviceEvent(d);
    if (d.connected) { loadRigs(); loadSwitches(); drumsPanel.reload(); eqPanel.reload(); }
  });
  es.onerror = () => { $('#conn').className = 'conn off'; $('#connText').textContent = 'Bridge offline'; };
}

$('#prevRig').addEventListener('click', () => step(-1));
$('#nextRig').addEventListener('click', () => step(1));
$('#tunerBtn').addEventListener('click', () => setTuner(true));
$('#tunerClose').addEventListener('click', () => setTuner(false));
document.addEventListener('keydown', (e) => {
  if (!$('#modal').hidden) return;
  if (e.key === 'ArrowLeft') step(-1);
  else if (e.key === 'ArrowRight') step(1);
  else if (e.key === 't') setTuner(!S.tuner.on);
  else if (/^[1-6]$/.test(e.key)) { const f = S.switches[+e.key - 1]; if (f) $('#switches').children[+e.key - 1]?.click(); }
});

// Keep the screen awake on stage (works on localhost/https; silently skipped elsewhere).
async function wake() { try { await navigator.wakeLock?.request('screen'); } catch {} }
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') wake(); });
wake();

fetch('/api/tuner').then((r) => r.json()).then((t) => { S.tuner = t; renderTuner(); }).catch(() => {});
fetch('/api/state').then((r) => r.json()).then((s) => { S.tempo = s.tempo.real; $('#tempo').textContent = `${S.tempo.toFixed(1)} BPM`; }).catch(() => {});
loadRigs();
loadSwitches();
connect();
