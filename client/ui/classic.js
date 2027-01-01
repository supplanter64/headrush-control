// HeadRush Classic: Clean-room recreation of the HeadRush Remote Web Control UI,
// upgraded with 50-step Undo/Redo/A-B History and phone/tablet responsiveness.
import { ROUTINGS, routingIcon, catInfo, catIcon, escapeHtml } from './chain.js';
import { initConnectionPanel, initTempoPanel, initMicPanel } from './tools.js';
import { initGlobalEqModal } from './eq-modals.js';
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
} from './eq-graph.js';
import { createClassicAssignController } from './classic-assign.js';
import { createAssignController } from './assign.js';
import { createSettingsController } from './settings.js';
import { createSetlistManager } from './setlists.js';
import { clampMenuPosition } from './menu-pos.js';

const $ = (s) => document.querySelector(s);
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (k === 'style') n.style.cssText = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) n.setAttribute(k, v);
  }
  for (const k of kids) if (k !== null && k !== undefined && k !== false) n.append(k);
  return n;
};

const post = async (url, body) => {
  const r = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `${url} failed (${r.status})`);
  return j;
};

const IO_NAMES = ['Input', 'Output', 'Mix', 'Input Vocal', 'Output Vocal'];
const RIG_COLOURS = [
  ['Off', '#5b6068'], ['Green', '#10d69a'], ['Dark Green', '#2fa36e'], ['Yellow', '#f2d24b'],
  ['Orange', '#f29a3b'], ['Red', '#e5534b'], ['Pink', '#f06ab4'], ['Purple', '#a66cf2'],
  ['Blue', '#4b8bf2'], ['Light Blue', '#5cc8f2'], ['White', '#e8eaed'], ['Grey', '#8b9098'],
  ['Turquoise', '#33d1c4'], ['Black', '#32363c'],
];
const rigColorHex = (idx) => (RIG_COLOURS[idx] ?? RIG_COLOURS[0])[1];

const S = {
  state: null,
  rigs: null,
  history: null,
  edited: false,
  fsMap: {},
  fsTip: {},
  nav: 'rig', // 'rig' | 'setlist' | 'drums'
  selected: null,
  block: null,
  controls: new Map(),
  reorderMode: false,
  selectSlot: null,
  selectData: null,
  selectCat: null,
  selectModel: null,
  selectTab: 'all',
  selectQuery: '',
  selectMobStep: 'cats',
  slotEqRefresh: null,
  drumsData: null,
};

const presetCache = new Map();
const writers = new Map();
const recentlyEdited = new Map();

// ---- Formatting & Coalesced Parameter Writes --------------------------------------------
const toReal = (c, n) => {
  if (c.log || c.algo === 6) return c.min * Math.pow(c.max / c.min, n);
  if (c.algo === 5) return c.min + (c.max - c.min) * n * n;
  return c.min + (c.max - c.min) * n;
};
const fmt = (format, v) => (format ?? '%.2f')
  .replace(/%([ +]?)\.(\d)f/, (_, flag, d) => (v >= 0 && flag ? (flag === '+' ? '+' : '') : '') + v.toFixed(+d))
  .replace('%%', '%');
const imgFor = (name) => `/img/${encodeURIComponent(name.replace(/ 2$/, ''))}.webp`;

// Artwork on by default in Classic view so pedals match the hardware UI (loaded live from user's unit).
const showArt = () => localStorage.getItem('classicShowArt') !== '0';
if ($('#settingsShowArt')) {
  $('#settingsShowArt').checked = showArt();
  $('#settingsShowArt').addEventListener('change', (e) => {
    localStorage.setItem('classicShowArt', e.target.checked ? '1' : '0');
    if (S.state) renderBoard();
  });
}

const loadSet = (k) => { try { return new Set(JSON.parse(localStorage.getItem(k) || '[]')); } catch { return new Set(); } };
const saveSet = (k, s) => { try { localStorage.setItem(k, JSON.stringify([...s])); } catch {} };
const loadList = (k) => { try { const a = JSON.parse(localStorage.getItem(k) || '[]'); return Array.isArray(a) ? a : []; } catch { return []; } };
const pushRecent = (k, item, max = 20) => {
  const list = [item, ...loadList(k).filter((x) => x !== item)].slice(0, max);
  try { localStorage.setItem(k, JSON.stringify(list)); } catch {}
  return list;
};
const favModels = loadSet('hrFavModels');
const favFiles = loadSet('hrFavFiles');

let toastTimer;
function toast(msg, ok = false) {
  const t = $('#toast');
  t.classList.toggle('ok', ok);
  t.textContent = msg;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; t.classList.remove('ok'); }, 3500);
}

function write(path, key, value) {
  const id = `${path}.${key}`;
  recentlyEdited.set(id, performance.now());
  let w = writers.get(id);
  if (!w) writers.set(id, (w = { busy: false, next: undefined }));
  w.next = value;
  if (w.busy) return;
  (async function pump() {
    while (w.next !== undefined) {
      const v = w.next; w.next = undefined; w.busy = true;
      try {
        const r = await fetch('/api/set', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ path, props: { [key]: v } }),
        });
        if (!r.ok) toast((await r.json().catch(() => ({}))).error ?? `write failed (${r.status})`);
      } catch (e) { toast(`write failed: ${e.message}`); }
      w.busy = false;
    }
  })();
}
const editedRecently = (path, key) => performance.now() - (recentlyEdited.get(`${path}.${key}`) ?? -1e9) < 600;

function positionMenu(menu, anchor) {
  if (menu.hidden) return;
  const { left, top } = clampMenuPosition(
    anchor.getBoundingClientRect(),
    { width: menu.offsetWidth || 210, height: menu.offsetHeight || 180 },
    { width: window.innerWidth, height: window.innerHeight },
  );
  menu.style.position = 'fixed';
  menu.style.left = `${left}px`;
  menu.style.right = 'auto';
  menu.style.top = `${top}px`;
}

// ---- Confirm / Input Modal --------------------------------------------------------------
function modal(title, text, actions, opts = {}) {
  return new Promise((resolve) => {
    $('#modalTitle').textContent = title;
    $('#modalText').textContent = text;
    const inp = $('#modalInput');
    const err = $('#modalError');
    err.hidden = true;
    err.textContent = '';
    if (opts.input !== undefined) {
      inp.hidden = false;
      inp.value = opts.input ?? '';
      inp.placeholder = opts.placeholder ?? '';
      setTimeout(() => { inp.focus(); inp.select(); }, 30);
    } else {
      inp.hidden = true;
    }
    const closeM = (val) => { $('#modal').hidden = true; resolve(val); };
    const buttons = actions.map((a) => el('button', {
      type: 'button',
      class: a.danger ? 'danger' : a.primary ? 'primary' : '',
      onclick: async () => {
        if (a.run) {
          buttons.forEach((b) => { b.disabled = true; });
          try { await a.run(inp.value); }
          catch (e) {
            err.textContent = e.message;
            err.hidden = false;
            buttons.forEach((b) => { b.disabled = false; });
            return;
          }
        }
        closeM(a.value ?? a.label);
      },
    }, a.label));
    $('#modalActions').replaceChildren(...buttons);
    $('#modal').hidden = false;
    inp.onkeydown = (e) => {
      if (e.key === 'Enter') { e.preventDefault(); buttons.find((b) => b.classList.contains('primary'))?.click(); }
      else if (e.key === 'Escape') { e.preventDefault(); closeM('Cancel'); }
    };
  });
}

// ---- Default Landing View Pref (Global Settings) ----------------------------------------
const VIEW_LABELS = { advanced: 'Advanced', basic: 'Basic', classic: 'Classic', perform: 'Perform' };
function renderDefaultView(view) {
  const norm = view === 'studio' ? 'advanced' : view;
  $('#defaultViewSeg')?.querySelectorAll('button[data-view]').forEach((b) => {
    const active = b.dataset.view === norm;
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', String(active));
  });
}
fetch('/api/ui-prefs').then((r) => (r.ok ? r.json() : null)).then((p) => renderDefaultView(p?.defaultView ?? 'advanced')).catch(() => {});
$('#defaultViewSeg')?.addEventListener('click', async (e) => {
  const btn = e.target.closest('button[data-view]');
  if (!btn) return;
  const view = btn.dataset.view;
  renderDefaultView(view);
  try {
    await post('/api/ui-prefs', { defaultView: view });
    toast(`Default landing page: ${VIEW_LABELS[view] ?? view}`, true);
  } catch (err) { toast(err.message); }
});

// ---- Sidebar Navigation (Edit Rig | Setlist | Drums) & Dedicated Screens ----------------
function setNav(nav) {
  S.nav = nav;
  if (nav !== 'setlist' && setlistMgr.isOpen) setlistMgr.close();
  $('#hrWorkspace').hidden = nav !== 'rig';
  $('#pageSetlist').hidden = nav !== 'setlist';
  $('#pageDrums').hidden = nav !== 'drums';
  document.querySelectorAll('.hr-side-btn').forEach((b) => {
    b.classList.toggle('active', b.dataset.nav === nav);
  });
  if (nav === 'setlist') setlistMgr.open();
  if (nav === 'drums') loadDrumsPage();
}

$('#navRig').addEventListener('click', () => { closeAllModals(); setNav('rig'); });
$('#navSetlist').addEventListener('click', () => { closeAllModals(); setNav('setlist'); });
$('#navDrums').addEventListener('click', () => { closeAllModals(); setNav('drums'); });
$('#navAssignMob').addEventListener('click', () => openAssignModal());
$('#navSettingsMob').addEventListener('click', () => openSettingsModal());
document.querySelectorAll('[data-go-rig]').forEach((b) => b.addEventListener('click', () => setNav('rig')));

function closeAllModals() {
  $('#routingModal').hidden = true;
  $('#selectModal').hidden = true;
  $('#slotEqModal').hidden = true;
  S.slotEqRefresh = null;
  if (!$('#assignModal').hidden) { $('#assignModal').hidden = true; assignCtrl.close(); }
  if (!$('#settingsModal').hidden) { $('#settingsModal').hidden = true; settingsCtrl.close(); }
}

// ---- Header, CPU Meter & Undo / Redo / A/B / History ------------------------------------
function renderHeader() {
  if (!S.state) return;
  const { rig, tempo } = S.state;
  $('#rigName').textContent = rig.name;
  $('#dirty').hidden = !(rig.dirty || S.edited);
  $('#tempo').textContent = `${fmt(tempo.format ?? '%.1f', tempo.real)}`;
  const beatMs = `${(60000 / Math.max(30, Math.min(240, tempo.real || 120))).toFixed(1)}ms`;
  $('#tempoLed')?.style.setProperty('--beat-ms', beatMs);
  const hasVocals = !!S.state.capabilities?.hasVocals;
  if ($('#btnMicQuick')) $('#btnMicQuick').hidden = !hasVocals;
  if ($('#mobMicBtn')) $('#mobMicBtn').hidden = !hasVocals;
}

function updateCpu(pct) {
  const wrap = $('#cpuWrap');
  if (!wrap) return;
  if (typeof pct !== 'number' || !Number.isFinite(pct)) { wrap.hidden = true; return; }
  const clamped = Math.max(0, Math.min(100, Math.round(pct)));
  wrap.hidden = false;
  $('#cpuPct').textContent = `${clamped}%`;
  $('#cpuFill').style.height = `${clamped}%`;
  $('#cpuFill').style.background = clamped >= 85 ? '#ef5350' : clamped >= 70 ? '#f2b84b' : '#10d69a';
}
async function pollCpu() {
  try {
    const r = await fetch('/api/status');
    if (!r.ok) return;
    const j = await r.json();
    if (typeof j?.unit?.cpu === 'number') updateCpu(j.unit.cpu);
  } catch {}
}
setInterval(() => { if (document.visibilityState === 'visible') pollCpu(); }, 5000);

let historyBusy = false;
function renderHistoryControls() {
  const h = S.history;
  const undoBtn = $('#undoBtn'), redoBtn = $('#redoBtn'), cmpBtn = $('#compareBtn'), histBtn = $('#historyBtn');
  if (!undoBtn || !redoBtn || !histBtn) return;
  undoBtn.disabled = historyBusy || !h?.canUndo;
  redoBtn.disabled = historyBusy || !h?.canRedo;
  undoBtn.title = h?.undoLabel ? `Undo: ${h.undoLabel} (⌘Z)` : 'Nothing to undo (⌘Z)';
  redoBtn.title = h?.redoLabel ? `Redo: ${h.redoLabel} (⇧⌘Z)` : 'Nothing to redo (⇧⌘Z)';
  if (cmpBtn) {
    const canCompare = !historyBusy && !!h?.canCompare;
    const comparing = !!h?.comparing;
    cmpBtn.disabled = !canCompare;
    cmpBtn.classList.toggle('comparing', comparing);
    cmpBtn.textContent = comparing ? 'Orig' : 'A/B';
    cmpBtn.setAttribute('aria-pressed', String(comparing));
  }
  histBtn.classList.toggle('has-items', (h?.total ?? 0) > 0);
  histBtn.title = h?.total ? `Edit history (${h.cursor}/${h.total})` : 'Edit history (empty)';
  if (!$('#historyPop').hidden) renderHistoryPopover();
}

function renderHistoryPopover() {
  const pop = $('#historyPop');
  const h = S.history;
  if (!h || !h.total) {
    pop.replaceChildren(
      el('div', { class: 'pop-head' }, el('span', { class: 'label' }, 'Edit history'), el('span', { class: 'pill' }, '0 steps')),
      el('div', { class: 'pop-empty' }, 'No edits recorded yet for this rig. Tweak any block, EQ, routing, or hardware assignment to build Undo History.'));
    return;
  }
  const rows = [...h.items].reverse().map((item) => el('button', {
    type: 'button',
    class: `hist-row ${item.current ? 'current' : ''} ${item.undone ? 'undone' : ''}`,
    disabled: historyBusy || item.current ? '' : undefined,
    onclick: () => jumpHistoryTo(item.index, item.label),
  },
    el('span', { class: 'hist-dot' }, item.current ? '●' : item.undone ? '○' : '·'),
    el('span', { class: 'hist-label' }, item.label),
    item.saved ? el('span', { class: 'pill ok' }, 'Saved') : null));
  pop.replaceChildren(
    el('div', { class: 'pop-head' },
      el('span', { class: 'label' }, 'Edit history'),
      el('span', { class: 'pill' }, `${h.cursor} / ${h.total}`)),
    el('div', { class: 'hist-list' }, ...rows),
    el('div', { class: 'pop-hint' }, 'Click any step to jump straight there (⌘Z Undo · ⇧⌘Z Redo).'));
}

async function runHistoryAction(endpoint, body, fallbackMsg) {
  if (historyBusy) return;
  historyBusy = true;
  renderHistoryControls();
  try {
    const res = await post(endpoint, body ?? {});
    if (res.history) S.history = res.history;
    if (res.direction === 'undo') toast(`Undid: ${res.label || fallbackMsg}`, true);
    else if (res.direction === 'redo') toast(`Redid: ${res.label || fallbackMsg}`, true);
    await refresh();
  } catch (e) { toast(e.message); }
  finally { historyBusy = false; renderHistoryControls(); }
}

const doUndo = () => { if (S.history?.canUndo) runHistoryAction('/api/history/undo', {}, 'last edit'); };
const doRedo = () => { if (S.history?.canRedo) runHistoryAction('/api/history/redo', {}, 'edit'); };
const doCompare = async () => {
  if (historyBusy || !S.history?.canCompare) return;
  historyBusy = true;
  renderHistoryControls();
  try {
    const res = await post('/api/history/compare', {});
    if (res.history) S.history = res.history;
    toast(res.comparing ? 'A/B: Original saved rig' : 'A/B: Your edited rig', true);
    await refresh();
  } catch (e) { toast(e.message); }
  finally { historyBusy = false; renderHistoryControls(); }
};
const jumpHistoryTo = (index, label) => {
  $('#historyPop').hidden = true;
  runHistoryAction('/api/history/jump', { index }, label);
};

$('#undoBtn').addEventListener('click', doUndo);
$('#redoBtn').addEventListener('click', doRedo);
$('#compareBtn').addEventListener('click', doCompare);
$('#historyBtn').addEventListener('click', (e) => {
  e.stopPropagation();
  $('#rigMenu').hidden = true;
  const pop = $('#historyPop');
  if (pop.hidden) {
    renderHistoryPopover();
    pop.hidden = false;
    if (window.innerWidth > 680) requestAnimationFrame(() => positionMenu(pop, $('#historyBtn')));
    else { pop.style.position = ''; pop.style.left = ''; pop.style.right = ''; pop.style.top = ''; }
  } else pop.hidden = true;
});
$('#historyPop').addEventListener('click', (e) => e.stopPropagation());

// ---- Authentic 2-Row S-Curve Signal Chain Board -----------------------------------------
const GUITAR_ICO = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round"><path d="M16 3l5 5-2 2-1.5-1.5-4.5 4.5a4 4 0 11-5.6 5.6 4 4 0 015.6-5.6l4.5-4.5L16 3z"/></svg>';
const STEREO_ICO = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6"><circle cx="9.5" cy="12" r="4.5"/><circle cx="14.5" cy="12" r="4.5"/></svg>';
const MIC_ICO = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"><rect x="9" y="3" width="6" height="10" rx="3"/><path d="M6 11a6 6 0 0012 0M12 17v4"/></svg>';

let dragFromSlot = null;

function buildIoNode(name, label, iconSvg) {
  const b = el('button', {
    type: 'button',
    class: `hr-io-tile ${S.selected === name ? 'selected' : ''}`,
    'data-name': name,
    title: name,
    onclick: () => selectBlock(name),
  });
  b.innerHTML = `<span>${label}</span>${iconSvg}`;
  return b;
}

function buildPedalFallback(s) {
  const [, color] = catInfo(s.category);
  const d = el('div', { class: 'hr-pedal-fallback', style: `--cat:${color}` });
  d.innerHTML = `<span class="led"></span><span class="ico">${catIcon(s.category)}</span><span class="lbl">${escapeHtml(s.name)}</span>`;
  return d;
}

function buildPedalGraphic(s) {
  if (!showArt()) return buildPedalFallback(s);
  const img = el('img', { class: 'hr-pedal-img', src: imgFor(s.name), alt: s.name });
  img.addEventListener('error', () => { img.replaceWith(buildPedalFallback(s)); }, { once: true });
  return img;
}

function buildSlotNode(slotNum) {
  const s = S.state?.chain?.find((x) => x.slot === slotNum) ?? { slot: slotNum, path: null };
  if (!s.path) {
    const empty = el('button', {
      type: 'button',
      class: 'hr-slot empty',
      'data-slot': String(slotNum),
      title: `Slot ${slotNum} — click to add effect`,
      onclick: () => openSelectModal(slotNum),
    }, el('span', { class: 'hr-slot-plus' }, '+'));
    empty.addEventListener('dragover', (e) => { e.preventDefault(); empty.classList.add('drag-over'); });
    empty.addEventListener('dragleave', () => empty.classList.remove('drag-over'));
    empty.addEventListener('drop', (e) => {
      e.preventDefault();
      empty.classList.remove('drag-over');
      if (dragFromSlot && dragFromSlot !== slotNum) moveBlock(dragFromSlot, slotNum);
      dragFromSlot = null;
    });
    return empty;
  }

  const isSelected = S.selected === s.name;
  const fsTag = S.fsMap?.[s.name];
  const node = el('div', {
    class: `hr-slot ${s.on ? 'on' : 'bypassed'} ${isSelected ? 'selected' : ''} ${s.doubling ? 'doubled' : ''}`,
    'data-slot': String(slotNum),
    'data-name': s.name,
    role: 'button',
    tabindex: '0',
    draggable: 'true',
    title: `${s.name} (Slot ${slotNum}) — click to edit, double-click to bypass`,
    onclick: () => selectBlock(s.name),
    ondblclick: (e) => { e.stopPropagation(); setOn(s, !s.on); },
  });

  if (fsTag) node.append(el('span', { class: 'hr-fs-tag', title: S.fsTip?.[s.name] || fsTag }, fsTag));

  if (s.doubling) {
    const activeSide = S.state?.doubleSwitch ? 1 : 0;
    const mkHalf = (side) => {
      const box = el('div', { class: `hr-double-half ${(!s.doubleMode || activeSide === side) ? 'active-half' : ''}` });
      box.append(buildPedalGraphic(s));
      return box;
    };
    node.append(mkHalf(0), mkHalf(1));
  } else {
    node.append(buildPedalGraphic(s));
  }

  if (S.reorderMode) {
    node.append(el('div', { class: 'hr-slot-move' },
      el('button', {
        type: 'button',
        disabled: slotNum <= 1 ? '' : undefined,
        onclick: (e) => { e.stopPropagation(); moveBlock(slotNum, slotNum - 1); },
      }, '◀'),
      el('button', {
        type: 'button',
        disabled: slotNum >= 14 ? '' : undefined,
        onclick: (e) => { e.stopPropagation(); moveBlock(slotNum, slotNum + 1); },
      }, '▶')));
  }

  node.addEventListener('dragstart', () => { dragFromSlot = slotNum; });
  node.addEventListener('dragend', () => { dragFromSlot = null; });
  node.addEventListener('dragover', (e) => { e.preventDefault(); node.classList.add('drag-over'); });
  node.addEventListener('dragleave', () => node.classList.remove('drag-over'));
  node.addEventListener('drop', (e) => {
    e.preventDefault();
    node.classList.remove('drag-over');
    if (dragFromSlot && dragFromSlot !== slotNum) moveBlock(dragFromSlot, slotNum);
    dragFromSlot = null;
  });
  return node;
}

let chainZoomMode = localStorage.getItem('classicChainZoomMode') === 'manual' ? 'manual' : 'fit';
let chainZoom = (() => {
  const saved = parseFloat(localStorage.getItem('classicChainZoom') || '1');
  return Number.isFinite(saved) ? Math.max(0.45, Math.min(2.25, saved)) : 1;
})();
let lastBaseBoard = { width: 888, height: 392 };

function computeFitZoom(baseW, baseH) {
  const sc = $('#hrBoardScroll');
  if (!sc || !sc.clientWidth || !sc.clientHeight || !baseW || !baseH) return chainZoom;
  const availW = Math.max(220, sc.clientWidth - 48);
  const availH = Math.max(160, sc.clientHeight - 80);
  const fit = Math.min(availW / baseW, availH / baseH, 1.45);
  return Math.round(Math.max(0.45, Math.min(2.25, fit)) * 100) / 100;
}

function syncZoomControls() {
  const pct = `${Math.round(chainZoom * 100)}%`;
  if ($('#zoomResetBtn')) $('#zoomResetBtn').textContent = pct;
  if ($('#zoomOutBtn')) $('#zoomOutBtn').disabled = chainZoom <= 0.451;
  if ($('#zoomInBtn')) $('#zoomInBtn').disabled = chainZoom >= 2.249;
  if ($('#zoomFitBtn')) $('#zoomFitBtn').classList.toggle('active', chainZoomMode === 'fit');
}

function applyChainZoom(nextZoom, { persist = true, anchor = null, mode = 'manual' } = {}) {
  const clamped = Math.round(Math.max(0.45, Math.min(2.25, nextZoom)) * 100) / 100;
  const sc = $('#hrBoardScroll');
  const prevZoom = chainZoom;
  chainZoomMode = mode;
  chainZoom = clamped;
  if (persist) {
    try {
      localStorage.setItem('classicChainZoomMode', chainZoomMode);
      localStorage.setItem('classicChainZoom', String(chainZoom));
    } catch {}
  }

  let ratioX = 0.5, ratioY = 0.5;
  let px = 0, py = 0;
  const keepAnchor = sc && prevZoom !== clamped;
  if (keepAnchor) {
    const scRect = sc.getBoundingClientRect();
    px = anchor ? (anchor.x - scRect.left) : sc.clientWidth / 2;
    py = anchor ? (anchor.y - scRect.top) : sc.clientHeight / 2;
    ratioX = (sc.scrollLeft + px) / Math.max(1, sc.scrollWidth);
    ratioY = (sc.scrollTop + py) / Math.max(1, sc.scrollHeight);
  }

  if (S.state) renderBoardLayoutOnly();

  if (keepAnchor && sc) {
    requestAnimationFrame(() => {
      sc.scrollLeft = Math.max(0, ratioX * sc.scrollWidth - px);
      sc.scrollTop = Math.max(0, ratioY * sc.scrollHeight - py);
    });
  }

  syncZoomControls();
}

function fitChainToView() {
  const fit = computeFitZoom(lastBaseBoard.width, lastBaseBoard.height);
  applyChainZoom(fit, { mode: 'fit' });
}

$('#zoomInBtn')?.addEventListener('click', () => applyChainZoom(chainZoom + 0.15, { mode: 'manual' }));
$('#zoomOutBtn')?.addEventListener('click', () => applyChainZoom(chainZoom - 0.15, { mode: 'manual' }));
$('#zoomResetBtn')?.addEventListener('click', () => applyChainZoom(1, { mode: 'manual' }));
$('#zoomFitBtn')?.addEventListener('click', fitChainToView);

if (typeof ResizeObserver !== 'undefined' && $('#hrBoardScroll')) {
  new ResizeObserver(() => {
    if (S.state && chainZoomMode === 'fit') renderBoard();
  }).observe($('#hrBoardScroll'));
}

// Trackpad pinch-to-zoom / Ctrl+Wheel on the signal chain canvas
$('#hrBoardScroll')?.addEventListener('wheel', (e) => {
  if (!e.ctrlKey && !e.metaKey) return;
  e.preventDefault();
  const delta = e.deltaY < 0 ? 0.1 : -0.1;
  applyChainZoom(chainZoom + delta, { anchor: { x: e.clientX, y: e.clientY }, mode: 'manual' });
}, { passive: false });

// Compute exact clean-room layout coordinates (in 100% base pixels) for ALL 10 HeadRush routings!
function computeClassicBoardLayout(routing) {
  const r = ROUTINGS[routing] ?? ROUTINGS[0];
  const SW = 92, SH = 154, P = 106; // slot width, height, horizontal pitch
  const IOW = 54, IOH = 106, MIXW = 54, MIXH = 84;
  const PADX = 16, TOP = 42, ROWGAP = 220;
  const y1 = TOP + SH / 2;
  const y2 = y1 + ROWGAP;
  const slots = [];
  const ioNodes = [];
  const lines = [];
  const dots = [];
  const labels = [];

  if (r.dual === 'rows') {
    // Routing 6 (Dual Path 7-7 Guitar + Vocal) & Routing 9 (Dual Guitar A + B)
    const isVoxB = r.ioB === 'vox';
    const xIn = PADX + IOW / 2;
    const x0 = PADX + IOW + 26;
    const right = x0 + 7 * P;
    const xOut = right + 26 + IOW / 2;
    ioNodes.push({ kind: 'in', name: 'Input', label: isVoxB ? 'IN' : 'IN A', icon: GUITAR_ICO, cx: xIn, cy: y1, w: IOW, h: IOH });
    r.rowA.forEach((s, i) => slots.push({ slot: s, cx: x0 + (i + 0.5) * P, cy: y1, path: isVoxB ? 'Guitar' : 'A' }));
    ioNodes.push({ kind: 'out', name: 'Output', label: isVoxB ? 'OUT' : 'OUT A', icon: STEREO_ICO, cx: xOut, cy: y1, w: IOW, h: IOH });

    ioNodes.push({ kind: isVoxB ? 'voxIn' : 'in', name: isVoxB ? 'Input Vocal' : 'Input', label: isVoxB ? 'VOX' : 'IN B', icon: isVoxB ? MIC_ICO : GUITAR_ICO, cx: xIn, cy: y2, w: IOW, h: IOH });
    r.rowB.forEach((s, i) => slots.push({ slot: s, cx: x0 + (i + 0.5) * P, cy: y2, path: isVoxB ? 'Vocal' : 'B' }));
    ioNodes.push({ kind: isVoxB ? 'voxOut' : 'out', name: isVoxB ? 'Output Vocal' : 'Output', label: isVoxB ? 'VOX' : 'OUT B', icon: STEREO_ICO, cx: xOut, cy: y2, w: IOW, h: IOH });

    lines.push({ d: `M ${xIn} ${y1} H ${xOut}` });
    lines.push({ d: `M ${xIn} ${y2} H ${xOut}` });
    labels.push({ t: isVoxB ? 'GUITAR' : 'PATH A', x: x0, y: 14 });
    labels.push({ t: isVoxB ? 'VOCAL' : 'PATH B', x: x0, y: y2 - SH / 2 - 26 });
    return { slots, ioNodes, lines, dots, labels, width: xOut + IOW / 2 + PADX, height: y2 + SH / 2 + 26, slotW: SW, slotH: SH };
  }

  if (r.dual === 'side') {
    // Routing 7 (Dual Path 4-10: Vocal 2x2 left + Guitar 2x5 right)
    // Routing 8 (Dual Path 2-12: Vocal 2x1 left + Guitar 2x6 right)
    const mid = (y1 + y2) / 2;
    const rad = 14;
    const lxIn = PADX + IOW / 2;
    const lx0 = PADX + IOW + 24;
    const lRight = lx0 + r.leftTop.length * P;
    const lxOut = lRight + 24 + IOW / 2;

    ioNodes.push({ kind: 'voxIn', name: 'Input Vocal', label: 'VOX', icon: MIC_ICO, cx: lxIn, cy: y1, w: IOW, h: IOH });
    r.leftTop.forEach((s, i) => slots.push({ slot: s, cx: lx0 + (i + 0.5) * P, cy: y1, path: 'Vocal' }));
    r.leftBot.forEach((s, i) => slots.push({ slot: s, cx: lx0 + (i + 0.5) * P, cy: y2, path: 'Vocal' }));
    ioNodes.push({ kind: 'voxOut', name: 'Output Vocal', label: 'VOX', icon: STEREO_ICO, cx: lxOut, cy: y2, w: IOW, h: IOH });
    const lLoopR = lRight + 14, lLoopL = lx0 - 14;
    lines.push({ d: `M ${lxIn} ${y1} H ${lLoopR - rad} Q ${lLoopR} ${y1} ${lLoopR} ${y1 + rad} V ${mid - rad} Q ${lLoopR} ${mid} ${lLoopR - rad} ${mid} H ${lLoopL + rad} Q ${lLoopL} ${mid} ${lLoopL} ${mid + rad} V ${y2 - rad} Q ${lLoopL} ${y2} ${lLoopL + rad} ${y2} H ${lxOut}` });
    labels.push({ t: 'VOCAL', x: lx0, y: 14 });

    const sep = 46;
    const rxIn = lxOut + IOW / 2 + sep + IOW / 2;
    const rx0 = rxIn + IOW / 2 + 24;
    const rRight = rx0 + r.rightTop.length * P;
    const rxOut = rRight + 24 + IOW / 2;

    ioNodes.push({ kind: 'in', name: 'Input', label: 'IN', icon: GUITAR_ICO, cx: rxIn, cy: y1, w: IOW, h: IOH });
    r.rightTop.forEach((s, i) => slots.push({ slot: s, cx: rx0 + (i + 0.5) * P, cy: y1, path: 'Guitar' }));
    r.rightBot.forEach((s, i) => slots.push({ slot: s, cx: rx0 + (i + 0.5) * P, cy: y2, path: 'Guitar' }));
    ioNodes.push({ kind: 'out', name: 'Output', label: 'OUT', icon: STEREO_ICO, cx: rxOut, cy: y2, w: IOW, h: IOH });
    const rLoopR = rRight + 14, rLoopL = rx0 - 14;
    lines.push({ d: `M ${rxIn} ${y1} H ${rLoopR - rad} Q ${rLoopR} ${y1} ${rLoopR} ${y1 + rad} V ${mid - rad} Q ${rLoopR} ${mid} ${rLoopR - rad} ${mid} H ${rLoopL + rad} Q ${rLoopL} ${mid} ${rLoopL} ${mid + rad} V ${y2 - rad} Q ${rLoopL} ${y2} ${rLoopL + rad} ${y2} H ${rxOut}` });
    labels.push({ t: 'GUITAR', x: rx0, y: 14 });

    return { slots, ioNodes, lines, dots, labels, width: rxOut + IOW / 2 + PADX, height: y2 + SH / 2 + 26, slotW: SW, slotH: SH };
  }

  if (!r.a.length) {
    // Routing 0 (Straight Path) & Routing 5 (Vocal Straight): 2 rows of 7 with rounded S-curve return pipe
    const vox = r.ioKind === 'vox';
    const xIn = PADX + IOW / 2;
    const x0 = PADX + IOW + 26;
    const right = x0 + 7 * P;
    const xOut = right + 26 + IOW / 2;
    const mid = (y1 + y2) / 2;
    const rad = 14;
    const loopR = right + 16, loopL = x0 - 16;

    ioNodes.push({ kind: vox ? 'voxIn' : 'in', name: vox ? 'Input Vocal' : 'Input', label: vox ? 'VOX' : 'IN', icon: vox ? MIC_ICO : GUITAR_ICO, cx: xIn, cy: y1, w: IOW, h: IOH });
    r.pre.forEach((s, i) => slots.push({ slot: s, cx: x0 + ((i % 7) + 0.5) * P, cy: i < 7 ? y1 : y2 }));
    ioNodes.push({ kind: vox ? 'voxOut' : 'out', name: vox ? 'Output Vocal' : 'Output', label: vox ? 'VOX' : 'OUT', icon: STEREO_ICO, cx: xOut, cy: y2, w: IOW, h: IOH });
    lines.push({ d: `M ${xIn} ${y1} H ${loopR - rad} Q ${loopR} ${y1} ${loopR} ${y1 + rad} V ${mid - rad} Q ${loopR} ${mid} ${loopR - rad} ${mid} H ${loopL + rad} Q ${loopL} ${mid} ${loopL} ${mid + rad} V ${y2 - rad} Q ${loopL} ${y2} ${loopL + rad} ${y2} H ${xOut}` });
    return { slots, ioNodes, lines, dots, labels, width: xOut + IOW / 2 + PADX, height: y2 + SH / 2 + 26, slotW: SW, slotH: SH };
  }

  // Split paths (Routings 1, 2, 3, 4): IN -> pre -> Split junction -> Path A (top) & Path B (bottom) -> MIX -> post -> OUT
  const yA = y1, yB = y2;
  const rad = 16;
  const xIn = PADX + IOW / 2;
  let x = PADX + IOW + 22;
  ioNodes.push({ kind: 'in', name: 'Input', label: 'IN', icon: GUITAR_ICO, cx: xIn, cy: yA, w: IOW, h: IOH });

  r.pre.forEach((s) => { slots.push({ slot: s, cx: x + P / 2, cy: yA }); x += P; });
  const splitX = x + 12;
  x = splitX + 18;
  const parN = Math.max(r.a.length, r.b.length);
  r.a.forEach((s, i) => slots.push({ slot: s, cx: x + (i + 0.5) * P, cy: yA, path: 'A' }));
  r.b.forEach((s, i) => slots.push({ slot: s, cx: x + (i + 0.5) * P, cy: yB, path: 'B' }));
  labels.push({ t: 'PATH A', x: x + 4, y: 14 });
  labels.push({ t: 'PATH B', x: x + 4, y: yB - SH / 2 - 26 });
  x += parN * P + 18;

  const mergeX = x + MIXW / 2;
  ioNodes.push({ kind: 'mix', name: 'Mix', label: 'MIX', icon: STEREO_ICO, cx: mergeX, cy: yA, w: MIXW, h: MIXH });
  x = mergeX + MIXW / 2 + 22;

  r.post.forEach((s) => { slots.push({ slot: s, cx: x + P / 2, cy: yA }); x += P; });
  const xOut = x + 22 + IOW / 2;
  ioNodes.push({ kind: 'out', name: 'Output', label: 'OUT', icon: STEREO_ICO, cx: xOut, cy: yA, w: IOW, h: IOH });

  lines.push({ d: `M ${xIn} ${yA} H ${xOut}` });
  lines.push({ d: `M ${splitX} ${yA} V ${yB - rad} Q ${splitX} ${yB} ${splitX + rad} ${yB} H ${mergeX - rad} Q ${mergeX} ${yB} ${mergeX} ${yB - rad} V ${yA}`, pathB: true });
  dots.push({ cx: splitX, cy: yA, r: 6 });

  return { slots, ioNodes, lines, dots, labels, width: xOut + IOW / 2 + PADX, height: yB + SH / 2 + 26, slotW: SW, slotH: SH };
}

function renderBoardLayoutOnly() {
  if (!S.state) return;
  const board = $('#hrBoard');
  const routingId = S.state.routing ?? 0;
  const L = computeClassicBoardLayout(routingId);
  lastBaseBoard = { width: L.width, height: L.height };

  const z = chainZoom;
  const W = L.width * z;
  const H = L.height * z;
  board.style.setProperty('--z', String(z));
  board.style.width = `${W.toFixed(1)}px`;
  board.style.height = `${H.toFixed(1)}px`;

  // Update Signal Path button tooltip so active routing is always clear
  const rInfo = ROUTINGS[routingId] ?? ROUTINGS[0];
  if ($('#routingBtn')) $('#routingBtn').title = `Signal Path: ${rInfo.name}`;

  const pipeSvg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  pipeSvg.setAttribute('class', 'hr-pipe-svg');
  pipeSvg.setAttribute('viewBox', `0 0 ${L.width.toFixed(1)} ${L.height.toFixed(1)}`);

  const pathHtml = L.lines.map((l) => `
    <path d="${l.d}" fill="none" stroke="${l.pathB ? '#324841' : '#2d2d37'}" stroke-width="10" stroke-linecap="round" stroke-linejoin="round"/>
    <path d="${l.d}" fill="none" stroke="#0d0d11" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/>`).join('');
  const dotHtml = L.dots.map((d) => `<circle cx="${d.cx}" cy="${d.cy}" r="${d.r}" fill="#10d69a" stroke="#0d0d11" stroke-width="2"/>`).join('');
  const lblHtml = L.labels.map((lb) => `<text class="hr-path-tag" x="${lb.x}" y="${lb.y}" font-size="11">${lb.t}</text>`).join('');
  pipeSvg.innerHTML = `${pathHtml}${dotHtml}${lblHtml}`;

  const nodes = [pipeSvg];
  for (const io of L.ioNodes) {
    const node = buildIoNode(io.name, io.label, io.icon);
    if (io.kind === 'mix') node.classList.add('mix');
    node.style.left = `${((io.cx - io.w / 2) * z).toFixed(1)}px`;
    node.style.top = `${((io.cy - io.h / 2) * z).toFixed(1)}px`;
    node.style.width = `${(io.w * z).toFixed(1)}px`;
    node.style.height = `${(io.h * z).toFixed(1)}px`;
    nodes.push(node);
  }
  for (const s of L.slots) {
    const node = buildSlotNode(s.slot);
    node.style.left = `${((s.cx - L.slotW / 2) * z).toFixed(1)}px`;
    node.style.top = `${((s.cy - L.slotH / 2) * z).toFixed(1)}px`;
    node.style.width = `${(L.slotW * z).toFixed(1)}px`;
    node.style.height = `${(L.slotH * z).toFixed(1)}px`;
    nodes.push(node);
  }

  board.replaceChildren(...nodes);
}

function renderBoard() {
  if (!S.state) return;
  if (chainZoomMode === 'fit') {
    const L = computeClassicBoardLayout(S.state.routing ?? 0);
    lastBaseBoard = { width: L.width, height: L.height };
    chainZoom = computeFitZoom(L.width, L.height);
  }
  renderBoardLayoutOnly();
  syncZoomControls();
}
window.addEventListener('resize', () => {
  if (S.state) renderBoard();
});

$('#btnReorder').addEventListener('click', () => {
  S.reorderMode = !S.reorderMode;
  $('#btnReorder').classList.toggle('active', S.reorderMode);
  $('#btnReorder').setAttribute('aria-pressed', String(S.reorderMode));
  renderBoard();
});

// Signal Path Modal
function openRoutingModal() {
  const hasVocals = !!S.state?.capabilities?.hasVocals;
  const list = hasVocals ? ROUTINGS : ROUTINGS.filter((r) => !r.vocal);
  $('#routingGrid').replaceChildren(...list.map((r) => el('button', {
    type: 'button',
    class: `hr-routing-card ${r.id === S.state?.routing ? 'active' : ''}`,
    onclick: async () => {
      $('#routingModal').hidden = true;
      const prev = S.state.routing;
      S.state.routing = r.id;
      renderBoard();
      toast(`Signal Path: ${r.name}`, true);
      try {
        await post('/api/routing', { routing: r.id });
        await refresh();
      } catch (e) { S.state.routing = prev; renderBoard(); toast(e.message); }
    },
  }, routingIcon(r.id, 1.8), el('span', {}, r.name))));
  $('#routingModal').hidden = false;
}
$('#routingBtn').addEventListener('click', openRoutingModal);
$('#routingClose').addEventListener('click', () => { $('#routingModal').hidden = true; });
$('#routingModal').addEventListener('click', (e) => { if (e.target === $('#routingModal')) $('#routingModal').hidden = true; });

function syncBoardSelection() {
  const board = $('#hrBoard');
  if (!board) return;
  board.querySelectorAll('.hr-slot[data-name], .hr-io-tile[data-name]').forEach((node) => {
    node.classList.toggle('selected', node.dataset.name === S.selected);
  });
}

function syncBoardSlotOn(slot) {
  const node = $(`#hrBoard .hr-slot[data-slot="${slot.slot}"]`);
  if (!node) { renderBoard(); return; }
  node.classList.toggle('on', !!slot.on);
  node.classList.toggle('bypassed', !slot.on);
}

function syncInspectorBypass(on) {
  const sw = $('#edBypassSwitch');
  if (!sw) return;
  sw.classList.toggle('on', !!on);
  sw.setAttribute('aria-checked', String(!!on));
  sw.title = on ? 'Bypass block' : 'Enable block';
}

function setOn(slot, on) {
  slot.on = !!on;
  write(slot.path, 'On', slot.on);
  syncBoardSlotOn(slot);
  if (S.block?.path === slot.path) {
    S.block.on = slot.on;
    syncInspectorBypass(slot.on);
  }
}

async function moveBlock(fromSlot, toSlot) {
  if (!fromSlot || !toSlot || fromSlot === toSlot) return;
  try { await post('/api/move', { from: fromSlot, to: toSlot }); await refresh(); }
  catch (e) { toast(e.message); }
}

async function removeBlock(slot) {
  try {
    await post('/api/slot', { slot: slot.slot, model: null });
    toast(`Removed ${slot.name}`, true);
    if (S.selected === slot.name) {
      S.selected = null;
      S.block = null;
      $('#hrWorkspace').classList.remove('mob-editing');
      $('#inspectorBody').replaceChildren(el('div', { class: 'hr-empty-state' }, 'Choose a block'));
    }
    $('#selectModal').hidden = true;
    await refresh();
  } catch (e) { toast(e.message); }
}

// ---- Right Split Block Inspector (Exact Stock Horizontal Parameter Rows) ----------------
function renderMobSlotStrip() {
  const strip = $('#mobSlotStrip');
  if (!strip || !S.state) return;
  const items = [
    { name: 'Input', lbl: 'IN' },
    ...S.state.chain.filter((s) => s.path).map((s) => ({ name: s.name, lbl: `${s.slot} · ${s.name}` })),
    { name: 'Output', lbl: 'OUT' },
  ];
  strip.replaceChildren(...items.map((it) => el('button', {
    type: 'button',
    class: S.selected === it.name ? 'active' : '',
    onclick: () => selectBlock(it.name),
  }, it.lbl)));
}

$('#inspectorBackBtn').addEventListener('click', () => {
  $('#hrWorkspace').classList.remove('mob-editing');
});

let selectSeq = 0;
let pendingSelectName = null;

async function selectBlock(name, { force = false } = {}) {
  if (!force && S.selected === name && (S.block?.name === name || pendingSelectName === name)) {
    $('#rigDrawer').hidden = true;
    $('#hrWorkspace').classList.add('mob-editing');
    return;
  }
  const seq = ++selectSeq;
  S.selected = name;
  pendingSelectName = name;
  $('#rigDrawer').hidden = true;
  syncBoardSelection();
  renderMobSlotStrip();
  $('#hrWorkspace').classList.add('mob-editing');
  if (!force || S.block?.name !== name) {
    $('#inspectorBody').replaceChildren(el('div', { class: 'hr-empty-state' }, `Loading ${name}…`));
  }
  try {
    const r = await fetch(`/api/block?name=${encodeURIComponent(name)}`);
    if (!r.ok) throw new Error(`Could not read ${name}`);
    const block = await r.json();
    if (seq !== selectSeq || S.selected !== name) return;
    // Preserve optimistic local bypass state if the user double-clicked while /api/block was in flight.
    const slot = S.state?.chain?.find((x) => x.path === block.path);
    if (slot && typeof block.on === 'boolean' && editedRecently(block.path, 'On')) {
      block.on = !!slot.on;
    }
    S.block = block;
    pendingSelectName = null;
    renderInspector();
  } catch (e) {
    if (seq !== selectSeq) return;
    pendingSelectName = null;
    toast(e.message);
    $('#inspectorBody').replaceChildren(el('div', { class: 'hr-empty-state' }, 'Choose a block'));
  }
}

function isSlotEqActive(ctrls) {
  if (!ctrls?.length) return false;
  const byKey = new Map(ctrls.map((c) => [c.key, c]));
  if (byKey.get('SltEQOn')?.value === true) return true;
  const mix = byKey.get('SltMix');
  if (mix && typeof mix.value === 'number' && mix.value < 0.995) return true;
  if (byKey.get('SltPhase')?.value === true) return true;
  if (byKey.get('SltPhaseR')?.value === true) return true;
  return false;
}

function buildPresetRow(b, side = 0, curPreset = b.preset) {
  const base = b.name.replace(/ 2$/, '');
  const sel = el('select', { 'aria-label': 'Preset' });
  const isCustom = !!curPreset && !curPreset.startsWith('+');
  const fill = (presets) => {
    const cur = curPreset || '';
    const opts = [el('option', { value: '' }, cur || 'Default')];
    for (const p of presets) {
      const opt = el('option', { value: p }, p);
      if (p === cur) opt.selected = true;
      opts.push(opt);
    }
    sel.replaceChildren(...opts);
    sel.disabled = !presets.length;
  };
  sel.addEventListener('change', async () => {
    if (!sel.value) return;
    sel.disabled = true;
    try {
      S.block = await post('/api/block/preset', { name: b.name, preset: sel.value, side });
      toast(`Loaded preset “${sel.value}”`, true);
      renderInspector();
    } catch (e) { toast(e.message); sel.disabled = false; }
  });
  const cached = presetCache.get(base);
  if (cached) fill(cached);
  else {
    sel.replaceChildren(el('option', { value: '' }, curPreset || 'Presets…'));
    fetch(`/api/presets?model=${encodeURIComponent(base)}`)
      .then((r) => (r.ok ? r.json() : { presets: [] }))
      .then(({ presets = [] }) => { presetCache.set(base, presets); if (S.block?.path === b.path) fill(presets); })
      .catch(() => {});
  }

  const iconBtn = (title, svgPath, disabled, onclick) => {
    const btn = el('button', { type: 'button', class: 'hr-ed-icon-btn', title, disabled: disabled ? '' : undefined, onclick });
    btn.innerHTML = `<svg viewBox="0 0 20 20" width="16" height="16" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${svgPath}</svg>`;
    return btn;
  };

  return el('div', { class: 'hr-preset-row' },
    el('span', { class: 'hr-preset-lbl' }, side === 1 ? 'PRESET B' : 'PRESET'),
    sel,
    iconBtn('Save preset…', '<path d="M4 3h9l3 3v11H4V3z"/><path d="M7 3v5h6V3M7 17v-5h6v5"/>', false, () => saveBlockPreset(b, side, curPreset)),
    iconBtn('Rename preset…', '<path d="M13.5 3.5l3 3L7 16H4v-3l9.5-9.5z"/>', !isCustom, () => renameBlockPreset(b, side, curPreset)),
    iconBtn('Delete preset…', '<path d="M4 6h12M7 6V4h6v2M6 6l1 11h6l1-11"/>', !isCustom, () => deleteBlockPreset(b, side, curPreset)));
}

async function saveBlockPreset(b, side, curPreset) {
  const base = b.name.replace(/ 2$/, '');
  const def = curPreset && !curPreset.startsWith('+') ? curPreset : '';
  await modal('Save preset', `Save ${b.name} settings as a custom user preset:`, [
    { label: 'Cancel' },
    {
      label: 'Save', primary: true,
      run: async (val) => {
        const preset = val.trim();
        if (!preset) throw new Error('Enter a preset name');
        S.block = await post('/api/block/preset/save', { name: b.name, preset, side });
        presetCache.delete(base);
        toast(`Saved preset “${preset}”`, true);
        renderInspector();
      },
    },
  ], { input: def, placeholder: 'My Custom Preset' });
}

async function renameBlockPreset(b, side, curPreset) {
  const base = b.name.replace(/ 2$/, '');
  await modal('Rename preset', `Rename “${curPreset}”:`, [
    { label: 'Cancel' },
    {
      label: 'Rename', primary: true,
      run: async (val) => {
        const next = val.trim();
        if (!next) throw new Error('Enter a new name');
        S.block = await post('/api/block/preset/rename', { name: b.name, oldName: curPreset, newName: next, side });
        presetCache.delete(base);
        toast(`Renamed to “${next}”`, true);
        renderInspector();
      },
    },
  ], { input: curPreset });
}

async function deleteBlockPreset(b, side, curPreset) {
  const base = b.name.replace(/ 2$/, '');
  await modal('Delete preset', `Delete custom preset “${curPreset}”?`, [
    { label: 'Cancel' },
    {
      label: 'Delete', danger: true,
      run: async () => {
        S.block = await post('/api/block/preset/delete', { name: b.name, preset: curPreset, side });
        presetCache.delete(base);
        toast(`Deleted preset “${curPreset}”`, true);
        renderInspector();
      },
    },
  ]);
}

function buildParamRow(c) {
  const path = S.block.path;
  if (c.kind === 'number') {
    const valEl = el('span', { class: 'hr-param-val' });
    const inp = el('input', { type: 'range', class: 'hr-slider', min: '0', max: '1', step: '0.002', 'aria-label': c.label });
    const sync = (n) => {
      const clamped = Math.max(0, Math.min(1, Number(n) || 0));
      c.value = clamped;
      valEl.textContent = fmt(c.format, toReal(c, clamped));
      inp.style.setProperty('--fill', `${(clamped * 100).toFixed(1)}%`);
      if (document.activeElement !== inp) inp.value = String(clamped);
    };
    sync(c.value);
    S.controls.set(c.key, sync);
    inp.addEventListener('input', () => {
      const v = parseFloat(inp.value);
      sync(v);
      write(path, c.key, v);
    });
    inp.addEventListener('dblclick', () => {
      if (typeof c.def === 'number') { sync(c.def); write(path, c.key, c.def); }
    });
    return el('div', { class: 'hr-param-row' }, el('span', { class: 'hr-param-lbl', title: c.label }, c.label), inp, valEl);
  }

  if (c.kind === 'toggle') {
    const sw = el('button', { type: 'button', class: `hr-switch ${c.value ? 'on' : ''}`, role: 'switch', 'aria-checked': String(!!c.value), 'aria-label': c.label });
    const sync = (v) => { c.value = !!v; sw.classList.toggle('on', !!v); sw.setAttribute('aria-checked', String(!!v)); };
    sw.addEventListener('click', () => { const next = !c.value; sync(next); write(path, c.key, next); });
    S.controls.set(c.key, sync);
    return el('div', { class: 'hr-param-row wide' }, el('span', { class: 'hr-param-lbl', title: c.label }, c.label), sw);
  }

  if (c.kind === 'choice') {
    if (c.options.length === 2 && c.options.every((o) => String(o).length <= 10)) {
      const min = c.min ?? 0;
      const btns = c.options.map((opt, i) => {
        const val = min + i;
        return el('button', {
          type: 'button',
          class: c.value === val ? 'active' : '',
          onclick: () => {
            c.value = val;
            btns.forEach((b, j) => b.classList.toggle('active', min + j === val));
            write(path, c.key, val);
          },
        }, opt);
      });
      S.controls.set(c.key, (v) => { c.value = v; btns.forEach((b, j) => b.classList.toggle('active', min + j === v)); });
      return el('div', { class: 'hr-param-row wide' }, el('span', { class: 'hr-param-lbl', title: c.label }, c.label), el('div', { class: 'hr-seg-pair' }, ...btns));
    }
    const sel = el('select', { class: 'hr-param-select', 'aria-label': c.label },
      ...c.options.map((opt, i) => el('option', { value: String((c.min ?? 0) + i) }, opt)));
    sel.value = String(c.value);
    sel.addEventListener('change', () => { c.value = +sel.value; write(path, c.key, +sel.value); });
    S.controls.set(c.key, (v) => { c.value = v; sel.value = String(v); });
    return el('div', { class: 'hr-param-row wide' }, el('span', { class: 'hr-param-lbl', title: c.label }, c.label), sel);
  }

  if (c.kind === 'file') {
    const shortName = (p) => (p ? p.split('/').pop() : 'None');
    const lbl = el('span', {}, shortName(c.value));
    const folderIco = el('span', { style: 'opacity:.7;flex:none;' });
    folderIco.innerHTML = '<svg viewBox="0 0 20 20" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.6"><path d="M2.5 5.5A1.5 1.5 0 014 4h4l1.5 2H16a1.5 1.5 0 011.5 1.5v7A1.5 1.5 0 0116 16H4a1.5 1.5 0 01-1.5-1.5v-9z"/></svg>';
    const btn = el('button', {
      type: 'button',
      class: 'hr-file-picker',
      title: c.value || 'Choose file from unit',
      onclick: () => openFileBrowser(c, (val) => { c.value = val; lbl.textContent = shortName(val); btn.title = val || 'None'; }),
    }, lbl, folderIco);
    S.controls.set(c.key, (v) => { c.value = v; lbl.textContent = shortName(v); btn.title = v || 'None'; });
    return el('div', { class: 'hr-param-row wide' }, el('span', { class: 'hr-param-lbl', title: c.label }, c.label), btn);
  }
  return null;
}

function renderInspector() {
  const b = S.block;
  if (!b) return;
  S.controls.clear();
  const io = IO_NAMES.includes(b.name);
  const slot = S.state?.chain?.find((s) => s.path === b.path);
  const [, catColor] = io ? ['io', '#8b9098'] : catInfo(b.category);
  const isDouble = !!b.dual?.enabled;

  const swapBtn = slot ? el('button', {
    type: 'button',
    class: 'hr-ed-icon-btn',
    title: 'Swap / change effect model',
    onclick: () => openSelectModal(slot.slot),
  }) : null;
  if (swapBtn) swapBtn.innerHTML = '<svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><path d="M3 7h13m-3-3l3 3-3 3M17 13H4m3-3l-3 3 3 3"/></svg>';

  const bypassSw = typeof b.on === 'boolean' ? el('button', {
    type: 'button',
    id: 'edBypassSwitch',
    class: `hr-switch ${b.on ? 'on' : ''}`,
    role: 'switch',
    'aria-checked': String(!!b.on),
    title: b.on ? 'Bypass block' : 'Enable block',
    onclick: () => {
      if (slot) setOn(slot, !b.on);
      else {
        b.on = !b.on;
        write(b.path, 'On', b.on);
        bypassSw.classList.toggle('on', b.on);
      }
    },
  }) : null;

  const topRow = el('div', { class: 'hr-ed-top' },
    el('div', { class: 'hr-ed-swatch', style: `--cat:${catColor}` }, el('span', { class: 'hr-ed-swatch-inner' })),
    el('h2', { class: 'hr-ed-title', title: b.name }, b.name),
    swapBtn,
    bypassSw);

  const slotEqGroup = b.groups.find((g) => g.title === 'Slot EQ & mix');
  let eqIconBtn = null;
  if (slotEqGroup && slotEqGroup.controls.length) {
    const syncEqBtn = () => {
      if (!eqIconBtn) return;
      eqIconBtn.classList.toggle('active', isSlotEqActive(slotEqGroup.controls));
    };
    eqIconBtn = el('button', {
      type: 'button',
      class: 'hr-ed-icon-btn',
      title: 'Effect EQ & Mix',
      'aria-label': 'Effect EQ and Mix',
      onclick: () => openSlotEqModal(b, slotEqGroup.controls, syncEqBtn),
    });
    eqIconBtn.innerHTML = '<svg viewBox="0 0 20 20" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round"><path d="M3 5h14M3 10h14M3 15h14"/><circle cx="7" cy="5" r="1.8" fill="currentColor"/><circle cx="13" cy="10" r="1.8" fill="currentColor"/><circle cx="8" cy="15" r="1.8" fill="currentColor"/></svg>';
    syncEqBtn();
    for (const c of slotEqGroup.controls) {
      S.controls.set(c.key, (v) => {
        c.value = v;
        syncEqBtn();
        if (S.slotEqRefresh) S.slotEqRefresh();
      });
    }
  }

  const nodes = [topRow];
  if (slot && !isDouble) nodes.push(buildPresetRow(b, 0, b.preset));

  if (slot || eqIconBtn) {
    const subTxt = slot ? [`Slot ${slot.slot}`, b.category, S.fsMap?.[b.name]].filter(Boolean).join(' · ') : b.name;
    nodes.push(el('div', { class: 'hr-eq-trigger-row' },
      el('span', { class: 'hr-slot-sub' }, subTxt),
      eqIconBtn));
  }

  // Dual Single / Double controls (when supported)
  if (b.dual) {
    const d = b.dual;
    const [sLbl, dLbl] = d.doublingStates ?? ['Single', 'Double'];
    const [stLbl, swLbl] = d.modeStates ?? ['Stereo', 'Switch'];
    const setDoubling = async (next) => {
      if (d.enabled === next) return;
      recentlyEdited.set(`${b.path}.Doubling`, performance.now());
      try {
        await post('/api/set', { path: b.path, props: { Doubling: next } });
        if (slot) { slot.doubling = next; renderBoard(); }
        const r = await fetch(`/api/block?name=${encodeURIComponent(b.name)}`);
        if (r.ok && S.block?.path === b.path) { S.block = await r.json(); renderInspector(); }
      } catch (e) { toast(e.message); }
    };
    const setDoubleMode = async (next) => {
      if (d.mode === next) return;
      recentlyEdited.set(`${b.path}.DoubleMode`, performance.now());
      try { await post('/api/set', { path: b.path, props: { DoubleMode: next } }); d.mode = next; renderInspector(); }
      catch (e) { toast(e.message); }
    };
    const setActiveSide = async (side) => {
      if (d.activeSide === side) return;
      try {
        await post('/api/chain/double-switch', { active: side === 1 });
        d.activeSide = side;
        if (S.state) S.state.doubleSwitch = side === 1;
        renderBoard();
        renderInspector();
      } catch (e) { toast(e.message); }
    };

    const dualList = el('div', { class: 'hr-param-list' },
      el('div', { class: 'hr-param-row wide' },
        el('span', { class: 'hr-param-lbl' }, 'Instances'),
        el('div', { class: 'hr-seg-pair' },
          el('button', { type: 'button', class: !d.enabled ? 'active' : '', onclick: () => setDoubling(false) }, sLbl),
          el('button', { type: 'button', class: d.enabled ? 'active' : '', disabled: (d.enabled || d.canDouble) ? undefined : '', onclick: () => setDoubling(true) }, dLbl))));
    if (d.enabled) {
      dualList.append(el('div', { class: 'hr-param-row wide' },
        el('span', { class: 'hr-param-lbl' }, 'Double Mode'),
        el('div', { class: 'hr-seg-pair' },
          el('button', { type: 'button', class: !d.mode ? 'active' : '', onclick: () => setDoubleMode(false) }, stLbl),
          el('button', { type: 'button', class: d.mode ? 'active' : '', onclick: () => setDoubleMode(true) }, swLbl))));
      if (d.mode) {
        dualList.append(el('div', { class: 'hr-param-row wide' },
          el('span', { class: 'hr-param-lbl' }, 'Active Side'),
          el('div', { class: 'hr-seg-pair' },
            el('button', { type: 'button', class: d.activeSide === 0 ? 'active' : '', onclick: () => setActiveSide(0) }, 'A'),
            el('button', { type: 'button', class: d.activeSide === 1 ? 'active' : '', onclick: () => setActiveSide(1) }, 'B'))));
      } else {
        if (d.width) dualList.append(buildParamRow(d.width));
        if (d.balance) dualList.append(buildParamRow(d.balance));
      }
    }
    nodes.push(dualList);
  }

  const paramList = el('div', { class: 'hr-param-list' });
  for (const g of b.groups) {
    if (g.title === 'Slot EQ & mix') continue;
    if (isDouble && (g.side === 0 || g.side === 1)) {
      paramList.append(el('div', { class: 'hr-param-section' }, el('span', {}, `Side ${g.title}`)));
      if (slot) paramList.append(buildPresetRow(b, g.side, g.preset));
    } else if (g.title !== 'Parameters') {
      paramList.append(el('div', { class: 'hr-param-section' }, el('span', {}, g.title)));
    }
    for (const c of g.controls) {
      const row = buildParamRow(c);
      if (row) paramList.append(row);
    }
  }
  nodes.push(paramList);

  $('#inspectorBody').replaceChildren(...nodes);
}

// ---- Dedicated Screen: Model Selector (#selectModal) ------------------------------------
async function openSelectModal(slotNum) {
  S.selectSlot = Number(slotNum);
  S.selectQuery = '';
  S.selectModel = null;
  S.selectMobStep = 'cats';
  const curSlot = S.state?.chain?.find((s) => s.slot === S.selectSlot && s.path) ?? null;
  $('#selectModalTitle').textContent = 'Model selector';
  $('#selectModalSub').textContent = curSlot ? `Slot ${S.selectSlot} · Replacing ${curSlot.name}` : `Slot ${S.selectSlot} · Empty`;
  $('#selectSearch').value = '';
  $('#selectRemoveBtn').hidden = !curSlot;
  $('#selectRemoveBtn').onclick = () => curSlot && removeBlock(curSlot);
  $('#selectCats').replaceChildren(el('div', { class: 'hr-empty-state' }, 'Loading…'));
  $('#selectModels').replaceChildren();
  $('#selectPresets').replaceChildren(el('div', { class: 'hr-empty-state' }, 'Choose Model'));
  $('#selectModal').hidden = false;

  try {
    const r = await fetch(`/api/models?slot=${S.selectSlot}`);
    if (!r.ok) throw new Error('Could not load models');
    S.selectData = await r.json();
    const cats = Array.isArray(S.selectData.categories) ? S.selectData.categories : [];
    const match = cats.find((c) => c.name === curSlot?.category || c.display === curSlot?.category);
    S.selectCat = match?.name ?? cats[0]?.name ?? null;
    renderSelectModal();
  } catch (e) {
    toast(e.message);
    $('#selectModal').hidden = true;
  }
}

async function pickModel(modelName, preset = '') {
  const slotNum = S.selectSlot;
  if (!slotNum) return;
  try {
    await post('/api/slot', { slot: slotNum, model: modelName, preset });
    pushRecent('hrRecentModels', modelName, 20);
    $('#selectModal').hidden = true;
    toast(`Loaded ${modelName} in slot ${slotNum}`, true);
    await refresh();
    const placed = S.state?.chain?.find((s) => s.slot === slotNum && s.path);
    selectBlock(placed?.name || modelName);
  } catch (e) { toast(e.message); }
}

function renderSelectModal() {
  const cats = Array.isArray(S.selectData?.categories) ? S.selectData.categories : [];
  const curSlot = S.state?.chain?.find((s) => s.slot === S.selectSlot && s.path) ?? null;
  const recentModels = loadList('hrRecentModels');
  const q = S.selectQuery.trim().toLowerCase();
  const bodyEl = $('#selectBody');
  bodyEl.dataset.mobStep = S.selectMobStep;

  // Categories column (solid mint active pill + black text)
  $('#selectCats').replaceChildren(...cats.map((c) => el('button', {
    type: 'button',
    class: `hr-cat-pill ${S.selectCat === c.name && !q && S.selectTab === 'all' ? 'active' : ''}`,
    onclick: () => {
      S.selectCat = c.name;
      S.selectTab = 'all';
      S.selectQuery = '';
      $('#selectSearch').value = '';
      S.selectMobStep = 'models';
      syncSelectFilterBtns();
      renderSelectModal();
    },
  }, el('span', {}, c.display || c.name))));

  // Gather filtered models
  let models = [];
  if (q) {
    for (const c of cats) {
      const catDisp = c.display || c.name;
      for (const m of c.blocks ?? []) {
        const disp = m.display || m.name;
        if (disp.toLowerCase().includes(q) || m.name.toLowerCase().includes(q) || catDisp.toLowerCase().includes(q)) {
          models.push({ ...m, cat: catDisp });
        }
      }
    }
  } else if (S.selectTab === 'fav') {
    for (const c of cats) for (const m of c.blocks ?? []) if (favModels.has(m.name)) models.push({ ...m, cat: c.display || c.name });
  } else if (S.selectTab === 'recent') {
    const map = new Map();
    for (const c of cats) for (const m of c.blocks ?? []) map.set(m.name, { ...m, cat: c.display || c.name });
    for (const name of recentModels) if (map.has(name)) models.push(map.get(name));
  } else {
    const activeCat = cats.find((c) => c.name === S.selectCat) ?? cats[0];
    if (activeCat) models = (activeCat.blocks ?? []).map((m) => ({ ...m, cat: activeCat.display || activeCat.name }));
  }

  // Models 3-column artwork grid
  const mobBack = el('div', { class: 'hr-mob-back-bar' },
    el('button', { type: 'button', class: 'hr-btn', onclick: () => { S.selectMobStep = 'cats'; bodyEl.dataset.mobStep = 'cats'; } }, '← Categories'),
    el('span', { class: 'hr-modal-sub' }, `${models.length} models`));

  const grid = el('div', { class: 'hr-model-grid' }, ...models.map((m) => {
    const disp = m.display || m.name;
    const canAdd = m.enabled !== false || curSlot?.name === m.name || curSlot?.name?.replace(/ 2$/, '') === m.name;
    const isFav = favModels.has(m.name);
    const [, color] = catInfo(m.cat);
    const card = el('button', {
      type: 'button',
      class: `hr-model-card ${S.selectModel?.name === m.name ? 'active' : ''}`,
      style: `--cat:${color}`,
      disabled: canAdd ? undefined : '',
      onclick: () => {
        S.selectModel = m;
        S.selectMobStep = 'presets';
        renderSelectModal();
        renderSelectPresets();
      },
      ondblclick: () => { if (canAdd) pickModel(m.name, ''); },
    });

    const mkFallbackIco = () => { const d = el('span', { class: 'm-ico' }); d.innerHTML = catIcon(m.cat); return d; };
    if (showArt()) {
      const img = el('img', { src: imgFor(m.name), alt: disp });
      img.addEventListener('error', () => img.replaceWith(mkFallbackIco()), { once: true });
      card.append(img);
    } else {
      card.append(mkFallbackIco());
    }
    card.append(
      el('span', { class: 'm-name' }, disp),
      el('span', {
        class: `hr-card-star ${isFav ? 'on' : ''}`,
        role: 'button',
        title: isFav ? 'Remove favorite' : 'Favorite',
        onclick: (e) => {
          e.stopPropagation();
          if (favModels.has(m.name)) favModels.delete(m.name); else favModels.add(m.name);
          saveSet('hrFavModels', favModels);
          renderSelectModal();
        },
      }, isFav ? '★' : '☆'));
    return card;
  }));

  $('#selectModels').replaceChildren(mobBack, models.length ? grid : el('div', { class: 'hr-empty-state' }, 'No matching models'));
}

async function renderSelectPresets() {
  const box = $('#selectPresets');
  const m = S.selectModel;
  if (!m) { box.replaceChildren(el('div', { class: 'hr-empty-state' }, 'Choose Model')); return; }
  const disp = m.display || m.name;
  const mobBack = el('div', { class: 'hr-mob-back-bar' },
    el('button', { type: 'button', class: 'hr-btn', onclick: () => { S.selectMobStep = 'models'; $('#selectBody').dataset.mobStep = 'models'; } }, '← Models'),
    el('span', { class: 'hr-modal-sub' }, disp));
  box.replaceChildren(
    mobBack,
    el('button', { type: 'button', class: 'hr-preset-choice primary', onclick: () => pickModel(m.name, '') }, `Load ${disp}`),
    el('div', { class: 'hr-modal-sub', style: 'padding:4px 2px;' }, 'Or pick a preset:'));

  let presets = presetCache.get(m.name);
  if (!presets) {
    try {
      const r = await fetch(`/api/presets?model=${encodeURIComponent(m.name)}`);
      presets = r.ok ? (await r.json()).presets ?? [] : [];
      presetCache.set(m.name, presets);
    } catch { presets = []; }
  }
  if (S.selectModel?.name !== m.name) return;
  for (const p of presets) {
    box.append(el('button', { type: 'button', class: 'hr-preset-choice', onclick: () => pickModel(m.name, p) }, p));
  }
}

function syncSelectFilterBtns() {
  $('#selectFilterSeg').querySelectorAll('button').forEach((b) => b.classList.toggle('active', b.dataset.tab === S.selectTab));
}
$('#selectFilterSeg').addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-tab]');
  if (!btn) return;
  S.selectTab = btn.dataset.tab;
  if (S.selectTab !== 'all') S.selectMobStep = 'models';
  syncSelectFilterBtns();
  renderSelectModal();
});
$('#selectSearch').addEventListener('input', (e) => {
  S.selectQuery = e.target.value;
  if (S.selectQuery.trim()) S.selectMobStep = 'models';
  renderSelectModal();
});
$('#selectClose').addEventListener('click', () => { $('#selectModal').hidden = true; });
$('#selectModal').addEventListener('click', (e) => { if (e.target === $('#selectModal')) $('#selectModal').hidden = true; });

// ---- Dedicated Screen: Effect EQ & Mix (#slotEqModal — Stock Visual Style) --------------
function wireInlineEdit(targetEl, getEditText, applyRaw) {
  targetEl.addEventListener('click', (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    if (targetEl.dataset.editing === '1') return;
    targetEl.dataset.editing = '1';
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.className = 'eq-inline-input';
    inp.value = getEditText();
    targetEl.textContent = '';
    targetEl.appendChild(inp);
    inp.focus();
    inp.select();
    let done = false;
    const finish = (commit) => {
      if (done) return;
      done = true;
      const raw = inp.value;
      delete targetEl.dataset.editing;
      applyRaw(commit ? raw : null);
    };
    inp.addEventListener('keydown', (ke) => {
      if (ke.key === 'Enter') { ke.preventDefault(); finish(true); }
      else if (ke.key === 'Escape') { ke.preventDefault(); finish(false); }
    });
    inp.addEventListener('click', (ce) => ce.stopPropagation());
    inp.addEventListener('blur', () => finish(true));
  });
}

function openSlotEqModal(block, slotControls, onUpdate) {
  const byKey = new Map(slotControls.map((c) => [c.key, c]));
  const cOn = byKey.get('SltEQOn');
  const cHP = byKey.get('SltEQHP');
  const cLP = byKey.get('SltEQLP');
  const cF = byKey.get('SltEQF');
  const cG = byKey.get('SltEQG');
  const cQ = byKey.get('SltEQQ');
  const cMix = byKey.get('SltMix');
  const cPhL = byKey.get('SltPhase');
  const cPhR = byKey.get('SltPhaseR');

  const SR = 48000;
  const W = 620, H = 260, padL = 40, padR = 14, padT = 16, padB = 28;
  const plotW = W - padL - padR, plotH = H - padT - padB;
  const logMin = Math.log10(20), logMax = Math.log10(20000);
  const toX = (f) => padL + ((Math.log10(Math.max(20, Math.min(20000, f))) - logMin) / (logMax - logMin)) * plotW;
  const xToFreq = (x) => Math.pow(10, logMin + (Math.max(0, Math.min(plotW, x - padL)) / plotW) * (logMax - logMin));
  let dbRange = 18;
  const toY = (db) => padT + ((dbRange - Math.max(-dbRange, Math.min(dbRange, db))) / (2 * dbRange)) * plotH;
  const yToDb = (y) => dbRange - (Math.max(0, Math.min(plotH, y - padT)) / plotH) * (2 * dbRange);

  const CURVE_N = 165;
  const curveFreqs = Array.from({ length: CURVE_N }, (_, i) => Math.pow(10, logMin + (i / (CURVE_N - 1)) * (logMax - logMin)));
  const curveXs = curveFreqs.map((f) => toX(f));
  const majorFreqs = [[20, '20'], [50, '50'], [100, '100'], [200, '200'], [500, '500'], [1000, '1k'], [2000, '2k'], [5000, '5k'], [10000, '10k'], [20000, '20k']];
  const minorFreqs = [30, 40, 60, 80, 150, 300, 400, 700, 1500, 3000, 4000, 7000, 15000];

  // Stock color coding: Purple Low Cut, Magenta Mid, Red High Cut, crisp white response curve
  const CLR_LC = '#a66cf2';
  const CLR_MID = '#ec4899';
  const CLR_HC = '#ef5350';
  let selectedBand = 'mid';

  const setCtrl = (c, v) => {
    if (!c) return;
    c.value = v;
    write(block.path, c.key, v);
    onUpdate?.();
  };

  const box = $('#slotEqBox');
  box.innerHTML = `
    <div class="hr-modal-head">
      <h3>${escapeHtml(block.name)}</h3>
      <button type="button" class="hr-x-btn" id="hrSeqClose" aria-label="Close">×</button>
    </div>
    <div class="hr-seq-layout">
      <div class="hr-seq-pedal-col" id="hrSeqPedalCol"></div>
      <div class="hr-seq-right">
        <div class="hr-seq-plot-row">
          <svg class="hr-seq-svg" id="hrSeqSvg" viewBox="0 0 ${W} ${H}">
            <defs>
              <clipPath id="hrSeqClip"><rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" /></clipPath>
            </defs>
            <rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="#0c0c12" stroke="#262632" stroke-width="1" rx="3" />
            ${minorFreqs.map((f) => `<line x1="${toX(f).toFixed(1)}" y1="${padT}" x2="${toX(f).toFixed(1)}" y2="${padT + plotH}" stroke="#171720" stroke-width="0.75" />`).join('')}
            ${majorFreqs.map(([f, lbl]) => `
              <line x1="${toX(f).toFixed(1)}" y1="${padT}" x2="${toX(f).toFixed(1)}" y2="${padT + plotH}" stroke="#23232f" stroke-width="1" />
              <text x="${toX(f).toFixed(1)}" y="${H - 8}" fill="#7c7e8e" font-size="9.5" text-anchor="middle">${lbl}</text>`).join('')}
            <g data-db-grid></g>
            <g clip-path="url(#hrSeqClip)">
              <path data-total-fill fill="rgba(255,255,255,0.06)" />
              <path data-total-curve fill="none" stroke="#ffffff" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round" />
              <line data-sel-stem y1="${padT}" y2="${padT + plotH}" stroke-width="1" stroke-opacity="0.35" stroke-dasharray="3 3" style="pointer-events:none" />
              <line data-q-span stroke="${CLR_MID}" stroke-width="1.25" stroke-opacity="0.6" stroke-dasharray="3 2" style="pointer-events:none" />
            </g>
            <text data-hud x="${padL + plotW - 6}" y="${padT + 13}" fill="#8a8c9c" font-size="9.5" text-anchor="end"></text>
            <g data-q-handles>
              <g class="eq-q-handle" data-q-side="left" style="cursor:ew-resize">
                <circle r="14" fill="transparent" />
                <rect x="-4" y="-4" width="8" height="8" transform="rotate(45)" fill="#121218" stroke="${CLR_MID}" stroke-width="1.8" />
              </g>
              <g class="eq-q-handle" data-q-side="right" style="cursor:ew-resize">
                <circle r="14" fill="transparent" />
                <rect x="-4" y="-4" width="8" height="8" transform="rotate(45)" fill="#121218" stroke="${CLR_MID}" stroke-width="1.8" />
              </g>
            </g>
            <g>
              <g class="eq-node" data-node="lc" style="cursor:ew-resize">
                <circle class="eq-node-halo" r="16" fill="${CLR_LC}" fill-opacity="0.18" />
                <circle class="eq-node-dot" r="8.5" fill="#14141c" stroke="${CLR_LC}" stroke-width="2.4" />
                <text y="3.2" fill="#fff" font-size="8.5" font-weight="700" text-anchor="middle" style="pointer-events:none">LC</text>
              </g>
              <g class="eq-node" data-node="mid" style="cursor:grab">
                <circle class="eq-node-halo" r="17" fill="${CLR_MID}" fill-opacity="0.2" />
                <circle class="eq-node-dot" r="9" fill="#14141c" stroke="${CLR_MID}" stroke-width="2.4" />
                <text y="3.3" fill="#fff" font-size="9.5" font-weight="700" text-anchor="middle" style="pointer-events:none">M</text>
              </g>
              <g class="eq-node" data-node="hc" style="cursor:ew-resize">
                <circle class="eq-node-halo" r="16" fill="${CLR_HC}" fill-opacity="0.18" />
                <circle class="eq-node-dot" r="8.5" fill="#14141c" stroke="${CLR_HC}" stroke-width="2.4" />
                <text y="3.2" fill="#fff" font-size="8.5" font-weight="700" text-anchor="middle" style="pointer-events:none">HC</text>
              </g>
            </g>
          </svg>

          <div class="hr-seq-side">
            <div style="display:flex;align-items:center;justify-content:space-between;">
              <span style="font-size:13px;font-weight:700;">EQ</span>
              <button type="button" class="hr-switch" id="hrSeqOn" role="switch" aria-label="Toggle Slot EQ"></button>
            </div>
            <div class="hr-seq-band-pills">
              <button type="button" data-band="lc" style="--bclr:${CLR_LC}">Low Cut</button>
              <button type="button" data-band="mid" style="--bclr:${CLR_MID}">Mid</button>
              <button type="button" data-band="hc" style="--bclr:${CLR_HC}">High Cut</button>
            </div>
            <div class="seq-field-group">
              <span class="seq-field-lbl">Frequency</span>
              <div class="seq-num-box" id="hrSeqFreqBox"></div>
            </div>
            <div class="seq-field-group" id="hrSeqGainGroup">
              <span class="seq-field-lbl">Gain</span>
              <div class="seq-num-box" id="hrSeqGainBox"></div>
            </div>
            <div class="seq-field-group" id="hrSeqQGroup">
              <span class="seq-field-lbl">Quality</span>
              <div class="seq-num-box" id="hrSeqQBox"></div>
            </div>
            <div style="flex:1"></div>
            <button type="button" class="hr-btn" id="hrSeqReset" style="width:100%;">Reset</button>
            <button type="button" class="hr-btn" id="hrSeqScale" style="width:100%;">±18 dB</button>
          </div>
        </div>

        <div class="hr-seq-bottom">
          ${cMix ? `
            <div class="hr-seq-mix">
              <span style="font-size:13px;font-weight:600;white-space:nowrap;">Block Mix</span>
              <input type="range" class="hr-slider" id="hrSeqMix" min="0" max="100" step="1" />
              <span class="hr-param-val" id="hrSeqMixVal" style="min-width:46px;">100 %</span>
            </div>` : ''}
          ${(cPhL || cPhR) ? `
            <div style="display:flex;align-items:center;gap:10px;">
              <span style="font-size:13px;font-weight:600;">Phase Φ</span>
              <button type="button" class="hr-switch" id="hrSeqPhase" role="switch" aria-label="Invert stereo phase"></button>
              ${cPhL ? '<button type="button" class="chip seq-lr-btn" id="hrSeqPhL">L</button>' : ''}
              ${cPhR ? '<button type="button" class="chip seq-lr-btn" id="hrSeqPhR">R</button>' : ''}
            </div>` : ''}
        </div>
      </div>
    </div>`;

  // Pedal artwork on left column (exact stock presentation)
  const pedalCol = box.querySelector('#hrSeqPedalCol');
  const mkFallback = () => {
    const [, color] = catInfo(block.category);
    const d = el('div', { style: `color:${color};text-align:center;` });
    d.innerHTML = `<div style="width:56px;height:56px;margin:0 auto 8px;">${catIcon(block.category)}</div><div style="font-size:13px;font-weight:700;color:#fff;">${escapeHtml(block.name)}</div>`;
    return d;
  };
  if (showArt()) {
    const img = el('img', { src: imgFor(block.name), alt: block.name });
    img.addEventListener('error', () => img.replaceWith(mkFallback()), { once: true });
    pedalCol.append(img);
  } else pedalCol.append(mkFallback());

  const close = () => { $('#slotEqModal').hidden = true; S.slotEqRefresh = null; };
  box.querySelector('#hrSeqClose').addEventListener('click', close);

  const svg = box.querySelector('#hrSeqSvg');
  const dbGridG = svg.querySelector('[data-db-grid]');
  const totalCurveEl = svg.querySelector('[data-total-curve]');
  const totalFillEl = svg.querySelector('[data-total-fill]');
  const selStemEl = svg.querySelector('[data-sel-stem]');
  const qSpanEl = svg.querySelector('[data-q-span]');
  const qHandlesG = svg.querySelector('[data-q-handles]');
  const qLeftEl = svg.querySelector('[data-q-side="left"]');
  const qRightEl = svg.querySelector('[data-q-side="right"]');
  const lcNode = svg.querySelector('[data-node="lc"]');
  const midNode = svg.querySelector('[data-node="mid"]');
  const hcNode = svg.querySelector('[data-node="hc"]');
  const hudEl = svg.querySelector('[data-hud]');
  const onSw = box.querySelector('#hrSeqOn');
  const freqBox = box.querySelector('#hrSeqFreqBox');
  const gainBox = box.querySelector('#hrSeqGainBox');
  const qBox = box.querySelector('#hrSeqQBox');
  const gainGroup = box.querySelector('#hrSeqGainGroup');
  const qGroup = box.querySelector('#hrSeqQGroup');
  const scaleBtn = box.querySelector('#hrSeqScale');
  const mixInp = box.querySelector('#hrSeqMix');
  const mixVal = box.querySelector('#hrSeqMixVal');
  const phSw = box.querySelector('#hrSeqPhase');
  const phL = box.querySelector('#hrSeqPhL');
  const phR = box.querySelector('#hrSeqPhR');

  const renderDbGrid = () => {
    const step = dbRange === 24 ? 8 : dbRange === 18 ? 6 : 4;
    const lines = [];
    for (let db = -dbRange; db <= dbRange; db += step) {
      const y = toY(db);
      lines.push(`<line x1="${padL}" y1="${y.toFixed(1)}" x2="${padL + plotW}" y2="${y.toFixed(1)}" stroke="${db === 0 ? '#3a3a4a' : '#181822'}" stroke-width="${db === 0 ? '1.2' : '0.8'}" />
        <text x="${padL - 6}" y="${(y + 3.2).toFixed(1)}" fill="${db === 0 ? '#a8aab8' : '#6c6e7e'}" font-size="9.5" text-anchor="end">${db > 0 ? '+' : ''}${db}</text>`);
    }
    dbGridG.innerHTML = lines.join('');
    scaleBtn.textContent = `±${dbRange} dB`;
  };

  const updateVisuals = () => {
    const eqOn = !!cOn?.value;
    const lcHz = cHP ? paramToReal(cHP, cHP.value) : 25;
    const hcHz = cLP ? paramToReal(cLP, cLP.value) : 16000;
    const midHz = cF ? paramToReal(cF, cF.value) : 566;
    const midDb = cG ? paramToReal(cG, cG.value) : 0;
    const midQ = cQ ? paramToReal(cQ, cQ.value) : 0.7;

    onSw.classList.toggle('on', eqOn);
    onSw.setAttribute('aria-checked', String(eqOn));

    const cLc = cHP && lcHz > cHP.min + 1 ? computeBiquadCoeffs('low_cut', SR, lcHz, 0.707, 0) : null;
    const cHc = cLP && hcHz < cLP.max - 50 ? computeBiquadCoeffs('high_cut', SR, hcHz, 0.707, 0) : null;
    const cMid = computeBiquadCoeffs('peaking', SR, midHz, Math.max(0.25, midQ), midDb);

    const zY = toY(0);
    const pts = [];
    for (let p = 0; p < CURVE_N; p++) {
      const f = curveFreqs[p];
      const d = (cLc ? biquadMagDb(cLc, SR, f) : 0) + (cHc ? biquadMagDb(cHc, SR, f) : 0) + biquadMagDb(cMid, SR, f);
      pts.push(`${p === 0 ? 'M' : 'L'} ${curveXs[p].toFixed(1)} ${toY(d).toFixed(1)}`);
    }
    const totD = pts.join(' ');
    totalCurveEl.setAttribute('d', totD);
    totalCurveEl.setAttribute('stroke', eqOn ? '#ffffff' : '#6d6f7e');
    totalFillEl.setAttribute('d', `${totD} L ${curveXs[CURVE_N - 1].toFixed(1)} ${zY.toFixed(1)} L ${curveXs[0].toFixed(1)} ${zY.toFixed(1)} Z`);

    const lcX = toX(lcHz), midX = toX(midHz), midY = toY(midDb), hcX = toX(hcHz);
    lcNode.setAttribute('transform', `translate(${lcX.toFixed(1)}, ${zY.toFixed(1)})`);
    midNode.setAttribute('transform', `translate(${midX.toFixed(1)}, ${midY.toFixed(1)})`);
    hcNode.setAttribute('transform', `translate(${hcX.toFixed(1)}, ${zY.toFixed(1)})`);
    lcNode.classList.toggle('active', selectedBand === 'lc');
    midNode.classList.toggle('active', selectedBand === 'mid');
    hcNode.classList.toggle('active', selectedBand === 'hc');

    const stemX = selectedBand === 'lc' ? lcX : selectedBand === 'hc' ? hcX : midX;
    const stemClr = selectedBand === 'lc' ? CLR_LC : selectedBand === 'hc' ? CLR_HC : CLR_MID;
    selStemEl.setAttribute('x1', stemX.toFixed(1));
    selStemEl.setAttribute('x2', stemX.toFixed(1));
    selStemEl.setAttribute('stroke', stemClr);

    if (cF && cQ && selectedBand === 'mid') {
      const [fL, fR] = bandwidthFreqs(midHz, midQ);
      const xL = Math.max(padL + 6, Math.min(padL + plotW - 6, toX(fL)));
      const xR = Math.max(padL + 6, Math.min(padL + plotW - 6, toX(fR)));
      qSpanEl.setAttribute('x1', xL.toFixed(1));
      qSpanEl.setAttribute('x2', xR.toFixed(1));
      qSpanEl.setAttribute('y1', midY.toFixed(1));
      qSpanEl.setAttribute('y2', midY.toFixed(1));
      qSpanEl.style.display = '';
      qLeftEl.setAttribute('transform', `translate(${xL.toFixed(1)}, ${midY.toFixed(1)})`);
      qRightEl.setAttribute('transform', `translate(${xR.toFixed(1)}, ${midY.toFixed(1)})`);
      qHandlesG.style.display = '';
    } else {
      qSpanEl.style.display = 'none';
      qHandlesG.style.display = 'none';
    }

    box.querySelectorAll('.hr-seq-band-pills button').forEach((b) => b.classList.toggle('active', b.dataset.band === selectedBand));
    const curFreq = selectedBand === 'lc' ? lcHz : selectedBand === 'hc' ? hcHz : midHz;
    if (freqBox.dataset.editing !== '1') freqBox.textContent = fmtEqFreq(curFreq);
    freqBox.style.borderColor = stemClr;
    gainGroup.style.display = selectedBand === 'mid' ? '' : 'none';
    qGroup.style.display = selectedBand === 'mid' ? '' : 'none';
    if (gainBox.dataset.editing !== '1') gainBox.textContent = fmtEqDb(midDb);
    if (qBox.dataset.editing !== '1') qBox.textContent = midQ.toFixed(2);

    if (cMix && mixInp && mixVal) {
      const pct = Math.round(paramToReal(cMix, cMix.value));
      mixVal.textContent = `${pct} %`;
      mixInp.style.setProperty('--fill', `${pct}%`);
      if (document.activeElement !== mixInp) mixInp.value = String(pct);
    }
    if (phSw) {
      const pL = !!cPhL?.value, pR = !!cPhR?.value;
      phSw.classList.toggle('on', pL || pR);
      phL?.classList.toggle('active', pL);
      phR?.classList.toggle('active', pR);
    }
  };
  S.slotEqRefresh = updateVisuals;

  box.querySelectorAll('.hr-seq-band-pills button').forEach((b) => {
    b.addEventListener('click', () => { selectedBand = b.dataset.band; updateVisuals(); });
  });
  onSw.addEventListener('click', () => { if (cOn) { setCtrl(cOn, !cOn.value); updateVisuals(); } });
  scaleBtn.addEventListener('click', () => { dbRange = dbRange === 18 ? 24 : dbRange === 24 ? 12 : 18; renderDbGrid(); updateVisuals(); });
  box.querySelector('#hrSeqReset').addEventListener('click', () => {
    if (cHP) setCtrl(cHP, cHP.def ?? 0);
    if (cLP) setCtrl(cLP, cLP.def ?? 1);
    if (cF) setCtrl(cF, cF.def ?? 0.5);
    if (cG) setCtrl(cG, cG.def ?? 0.5);
    if (cQ) setCtrl(cQ, cQ.def ?? 0.23);
    if (cMix) setCtrl(cMix, cMix.def ?? 1);
    if (cPhL) setCtrl(cPhL, false);
    if (cPhR) setCtrl(cPhR, false);
    updateVisuals();
  });

  wireInlineEdit(freqBox, () => {
    const c = selectedBand === 'lc' ? cHP : selectedBand === 'hc' ? cLP : cF;
    return c ? String(Math.round(paramToReal(c, c.value))) : '';
  }, (raw) => {
    const c = selectedBand === 'lc' ? cHP : selectedBand === 'hc' ? cLP : cF;
    const hz = parseFreqInput(raw);
    if (c && hz !== null) setCtrl(c, realToParam(c, hz));
    updateVisuals();
  });
  wireInlineEdit(gainBox, () => (cG ? paramToReal(cG, cG.value).toFixed(1) : '0'), (raw) => {
    const v = parseFloat(String(raw ?? ''));
    if (cG && Number.isFinite(v)) setCtrl(cG, realToParam(cG, v));
    updateVisuals();
  });
  wireInlineEdit(qBox, () => (cQ ? paramToReal(cQ, cQ.value).toFixed(2) : '0.70'), (raw) => {
    const v = parseFloat(String(raw ?? ''));
    if (cQ && Number.isFinite(v)) setCtrl(cQ, realToParam(cQ, v));
    updateVisuals();
  });

  mixInp?.addEventListener('input', () => { setCtrl(cMix, parseFloat(mixInp.value) / 100); updateVisuals(); });
  mixInp?.addEventListener('dblclick', () => { setCtrl(cMix, 1); updateVisuals(); });
  phSw?.addEventListener('click', () => {
    const next = !(cPhL?.value || cPhR?.value);
    if (cPhL) setCtrl(cPhL, next);
    if (cPhR) setCtrl(cPhR, next);
    updateVisuals();
  });
  phL?.addEventListener('click', () => { setCtrl(cPhL, !cPhL.value); updateVisuals(); });
  phR?.addEventListener('click', () => { setCtrl(cPhR, !cPhR.value); updateVisuals(); });

  const svgPt = (ev) => {
    const rect = svg.getBoundingClientRect();
    return { x: ((ev.clientX - rect.left) / Math.max(1, rect.width)) * W, y: ((ev.clientY - rect.top) / Math.max(1, rect.height)) * H };
  };
  svg.addEventListener('pointermove', (ev) => {
    const pt = svgPt(ev);
    if (pt.x >= padL && pt.x <= padL + plotW && pt.y >= padT && pt.y <= padT + plotH) {
      const f = xToFreq(pt.x);
      const note = freqToNoteName(f);
      hudEl.textContent = `${fmtEqFreq(f)}${note ? ` (${note})` : ''} · ${fmtEqDb(yToDb(pt.y))}`;
    }
  });

  const wireHNode = (nodeEl, id, ctrl) => {
    if (!ctrl) { nodeEl.style.display = 'none'; return; }
    nodeEl.addEventListener('dblclick', () => { setCtrl(ctrl, ctrl.def ?? (id === 'lc' ? 0 : 1)); updateVisuals(); });
    nodeEl.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault(); ev.stopPropagation();
      selectedBand = id;
      nodeEl.setPointerCapture(ev.pointerId);
      const startPt = svgPt(ev), startHz = paramToReal(ctrl, ctrl.value);
      const onMove = (me) => {
        const hz = snapEqFreq(xToFreq(toX(startHz) + (svgPt(me).x - startPt.x) * (me.altKey ? 0.25 : 1)), ctrl.min, ctrl.max);
        setCtrl(ctrl, realToParam(ctrl, hz));
        updateVisuals();
      };
      const onUp = () => { nodeEl.removeEventListener('pointermove', onMove); nodeEl.removeEventListener('pointerup', onUp); nodeEl.removeEventListener('pointercancel', onUp); };
      nodeEl.addEventListener('pointermove', onMove); nodeEl.addEventListener('pointerup', onUp); nodeEl.addEventListener('pointercancel', onUp);
      updateVisuals();
    });
  };
  wireHNode(lcNode, 'lc', cHP);
  wireHNode(hcNode, 'hc', cLP);

  if (cF && cG) {
    midNode.addEventListener('dblclick', () => { setCtrl(cG, cG.def ?? 0.5); if (cQ) setCtrl(cQ, cQ.def ?? 0.23); updateVisuals(); });
    midNode.addEventListener('wheel', (e) => {
      if (!cQ) return;
      e.preventDefault();
      setCtrl(cQ, realToParam(cQ, paramToReal(cQ, cQ.value) * (e.deltaY < 0 ? 1.12 : 1 / 1.12)));
      updateVisuals();
    }, { passive: false });
    midNode.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault(); ev.stopPropagation();
      selectedBand = 'mid';
      midNode.setPointerCapture(ev.pointerId);
      const startPt = svgPt(ev), startHz = paramToReal(cF, cF.value), startDb = paramToReal(cG, cG.value), startQ = cQ ? paramToReal(cQ, cQ.value) : 0.7;
      const onMove = (me) => {
        const pt = svgPt(me);
        if (me.shiftKey && cQ) { setCtrl(cQ, realToParam(cQ, startQ * Math.pow(1.015, startPt.y - pt.y))); updateVisuals(); return; }
        const sc = me.altKey ? 0.25 : 1;
        setCtrl(cF, realToParam(cF, snapEqFreq(xToFreq(toX(startHz) + (pt.x - startPt.x) * sc), cF.min, cF.max)));
        setCtrl(cG, realToParam(cG, Math.max(cG.min, Math.min(cG.max, Math.round(yToDb(toY(startDb) + (pt.y - startPt.y) * sc) * 10) / 10))));
        updateVisuals();
      };
      const onUp = () => { midNode.removeEventListener('pointermove', onMove); midNode.removeEventListener('pointerup', onUp); midNode.removeEventListener('pointercancel', onUp); };
      midNode.addEventListener('pointermove', onMove); midNode.addEventListener('pointerup', onUp); midNode.addEventListener('pointercancel', onUp);
      updateVisuals();
    });
  }
  for (const hEl of [qLeftEl, qRightEl]) {
    const side = hEl.dataset.qSide;
    hEl.addEventListener('pointerdown', (ev) => {
      if (!cF || !cQ) return;
      ev.preventDefault(); ev.stopPropagation();
      selectedBand = 'mid';
      hEl.setPointerCapture(ev.pointerId);
      const onMove = (me) => { setCtrl(cQ, realToParam(cQ, qFromBandwidthHandle(paramToReal(cF, cF.value), xToFreq(svgPt(me).x), side, cQ.min, cQ.max))); updateVisuals(); };
      const onUp = () => { hEl.removeEventListener('pointermove', onMove); hEl.removeEventListener('pointerup', onUp); hEl.removeEventListener('pointercancel', onUp); };
      hEl.addEventListener('pointermove', onMove); hEl.addEventListener('pointerup', onUp); hEl.addEventListener('pointercancel', onUp);
    });
  }

  renderDbGrid();
  updateVisuals();
  $('#slotEqModal').hidden = false;
}
$('#slotEqModal').addEventListener('click', (e) => { if (e.target === $('#slotEqModal')) { $('#slotEqModal').hidden = true; S.slotEqRefresh = null; } });

// ---- Dedicated Screens: Hardware Assign & Global Settings -------------------------------
function openAssignModal() {
  closeAllModals();
  $('#assignModal').hidden = false;
  assignCtrl.open();
}
function openSettingsModal() {
  closeAllModals();
  $('#settingsModal').hidden = false;
  settingsCtrl.open();
}
$('#btnAssign').addEventListener('click', openAssignModal);
$('#assignClose').addEventListener('click', () => { $('#assignModal').hidden = true; assignCtrl.close(); });
$('#assignModal').addEventListener('click', (e) => { if (e.target === $('#assignModal')) { $('#assignModal').hidden = true; assignCtrl.close(); } });
$('#settingsBtn').addEventListener('click', openSettingsModal);
$('#settingsClose').addEventListener('click', () => { $('#settingsModal').hidden = true; settingsCtrl.close(); });
$('#settingsModal').addEventListener('click', (e) => { if (e.target === $('#settingsModal')) { $('#settingsModal').hidden = true; settingsCtrl.close(); } });

// ---- Dedicated Drums Sidebar Page -------------------------------------------------------
async function loadDrumsPage() {
  const host = $('#drumsHost');
  host.replaceChildren(el('div', { class: 'hr-empty-state' }, 'Loading Drum Machine…'));
  try {
    const r = await fetch('/api/drums');
    if (!r.ok) throw new Error('Drum machine unavailable');
    S.drumsData = await r.json();
    renderDrumsPage();
  } catch (e) { host.replaceChildren(el('div', { class: 'hr-empty-state' }, e.message)); }
}

function renderDrumsPage() {
  const d = S.drumsData;
  if (!d) return;
  const setD = async (props) => {
    try { S.drumsData = await post('/api/drums', props); renderDrumsPage(); }
    catch (e) { toast(e.message); }
  };
  const playBtn = el('button', {
    type: 'button',
    class: `hr-btn ${d.play ? 'hr-btn-save' : ''}`,
    style: 'height:42px;padding:0 22px;font-size:14px;',
    onclick: () => setD({ Play: !d.play }),
  }, d.play ? '■ Stop Drums' : '▶ Play Drums');

  const card = el('div', { class: 'hr-modal-box', style: 'max-width:680px;margin:0 auto;padding:20px;gap:16px;' },
    el('div', { style: 'display:flex;align-items:center;gap:10px;flex-wrap:wrap;' },
      playBtn,
      ...(d.triggers ?? []).map((t) => el('button', { type: 'button', class: `hr-btn ${t.value ? 'hr-btn-save' : ''}`, onclick: () => setD({ [t.key]: !t.value }) }, t.label))),
    el('div', { class: 'hr-param-list' },
      ...(d.choices ?? []).map((c) => {
        const sel = el('select', { class: 'hr-param-select', onchange: () => setD({ [c.key]: +sel.value }) },
          ...c.options.map((opt, i) => el('option', { value: String((c.min ?? 0) + i) }, opt)));
        sel.value = String(c.value);
        return el('div', { class: 'hr-param-row wide' }, el('span', { class: 'hr-param-lbl' }, c.label), sel);
      }),
      ...(d.sliders ?? []).map((s) => {
        const valEl = el('span', { class: 'hr-param-val' }, fmt(s.format, toReal(s, s.value)));
        const inp = el('input', { type: 'range', class: 'hr-slider', min: '0', max: '1', step: '0.01', value: String(s.value) });
        inp.style.setProperty('--fill', `${(s.value * 100).toFixed(1)}%`);
        inp.addEventListener('input', () => {
          const v = parseFloat(inp.value);
          inp.style.setProperty('--fill', `${(v * 100).toFixed(1)}%`);
          valEl.textContent = fmt(s.format, toReal(s, v));
          write('/Evil/Engine/DrumsCtrl', s.key, v);
        });
        return el('div', { class: 'hr-param-row' }, el('span', { class: 'hr-param-lbl' }, s.label), inp, valEl);
      }),
      ...(d.toggles ?? []).map((t) => {
        const sw = el('button', { type: 'button', class: `hr-switch ${t.value ? 'on' : ''}`, onclick: () => setD({ [t.key]: !t.value }) });
        return el('div', { class: 'hr-param-row wide' }, el('span', { class: 'hr-param-lbl' }, t.label), sw);
      })));
  $('#drumsHost').replaceChildren(card);
}

// ---- Slide-over Rig List Drawer & Rig Actions -------------------------------------------
function toggleRigDrawer(open) {
  const drawer = $('#rigDrawer');
  const next = open !== undefined ? open : drawer.hidden;
  drawer.hidden = !next;
  if (next) renderRigDrawer();
}
$('#openRigs').addEventListener('click', () => toggleRigDrawer());
$('#rigTitleBtn').addEventListener('click', () => toggleRigDrawer());
$('#closeRigs').addEventListener('click', () => toggleRigDrawer(false));

async function loadRigs() {
  const r = await fetch('/api/rigs');
  if (!r.ok) return;
  S.rigs = await r.json();
  S.edited = !!S.rigs.edited;
  renderHeader();
  if (!$('#rigDrawer').hidden) renderRigDrawer();
}

function renderRigDrawer() {
  const v = S.rigs;
  if (!v) return;
  const sel = $('#setlistSelect');
  sel.replaceChildren(
    el('option', { value: '' }, 'All Rigs'),
    ...v.setlists.map((sl) => el('option', { value: sl.id }, sl.name)));
  sel.value = v.setlist.id ?? '';
  const q = $('#rigSearch').value.trim().toLowerCase();
  const list = v.rigs.filter((r) => !q || r.name.toLowerCase().includes(q));
  $('#rigList').replaceChildren(...list.map((r) => {
    const active = r.id === v.loaded.id && (r.sr ?? '') === (v.loaded.sr ?? '');
    return el('li', {}, el('button', {
      type: 'button',
      class: `hr-rig-item ${active ? 'active' : ''}`,
      onclick: () => { toggleRigDrawer(false); switchRig((force) => post('/api/rig/load', { id: r.id, sr: r.sr, force: !!force })); },
    },
      el('span', { class: 'sw-dot', style: `background:${rigColorHex(r.color ?? 0)}` }),
      el('span', { style: 'overflow:hidden;text-overflow:ellipsis;white-space:nowrap;' }, r.name)));
  }));
}
$('#rigSearch').addEventListener('input', renderRigDrawer);
$('#setlistSelect').addEventListener('change', (e) => {
  const id = e.target.value;
  switchRig((force) => post('/api/setlist/load', { id, force: !!force })).then(loadRigs);
});

async function switchRig(action) {
  try {
    let res = await action(false);
    if (res?.needsConfirm) {
      const c = await modal('Unsaved edits', 'This rig has unsaved edits. Save before switching?', [
        { label: 'Stay' },
        { label: 'Save & switch', primary: true, run: () => post('/api/rig/save', { expectId: S.rigs?.loaded?.id }) },
        { label: 'Discard & switch', danger: true },
      ]);
      if (c === 'Stay') return;
      res = await action(true);
    }
    if (res?.dialog) {
      const c = await modal('Unsaved changes on unit', 'Discard unsaved changes on the HeadRush unit?', [
        { label: 'Cancel' },
        { label: 'Discard & switch', danger: true },
      ]);
      await post('/api/rig/dialog', { action: c === 'Cancel' ? 'cancel' : 'discard' });
    }
    await Promise.all([refresh(), loadRigs()]);
  } catch (e) { toast(e.message); }
}

const step = (delta) => switchRig((force) => post('/api/rig/step', { delta, force: !!force }));
$('#prevRig').addEventListener('click', () => step(-1));
$('#nextRig').addEventListener('click', () => step(1));
$('#btnNewRig').addEventListener('click', () => switchRig((force) => post('/api/rig/new', { force: !!force })));
$('#saveRig').addEventListener('click', async () => {
  try {
    await post('/api/rig/save', { expectId: S.rigs?.loaded?.id });
    if (S.state?.rig) S.state.rig.dirty = false;
    S.edited = false;
    renderHeader();
    toast('Rig saved', true);
  } catch (e) { toast(e.message); }
});

$('#rigMenuBtn').addEventListener('click', (e) => {
  e.stopPropagation();
  $('#historyPop').hidden = true;
  const menu = $('#rigMenu');
  if (menu.hidden) { menu.hidden = false; requestAnimationFrame(() => positionMenu(menu, $('#rigMenuBtn'))); }
  else menu.hidden = true;
});
$('#actSaveAs').addEventListener('click', () => {
  $('#rigMenu').hidden = true;
  modal('Save rig as', 'Save a copy under a new name:', [
    { label: 'Cancel' },
    {
      label: 'Save as', primary: true,
      run: async (val) => {
        const name = val.trim();
        if (!name) throw new Error('Enter a rig name');
        const res = await post('/api/rig/saveas', { name });
        toast(`Saved “${res.name || name}”`, true);
        await Promise.all([refresh(), loadRigs()]);
      },
    },
  ], { input: `${S.state?.rig?.name || 'New Rig'} Copy` });
});
$('#actRenameRig').addEventListener('click', () => {
  $('#rigMenu').hidden = true;
  modal('Rename rig', `Rename “${S.state?.rig?.name}”:`, [
    { label: 'Cancel' },
    {
      label: 'Rename', primary: true,
      run: async (val) => {
        const name = val.trim();
        if (!name) throw new Error('Enter a rig name');
        await post('/api/rig/rename', { id: S.rigs?.loaded?.id, name });
        toast(`Renamed to “${name}”`, true);
        await Promise.all([refresh(), loadRigs()]);
      },
    },
  ], { input: S.state?.rig?.name || '' });
});
$('#actExportRig').addEventListener('click', () => { $('#rigMenu').hidden = true; window.location.href = '/api/rig/export'; });
$('#actImportRig').addEventListener('click', () => { $('#rigMenu').hidden = true; $('#importRigInput').click(); });
$('#actDeleteRig').addEventListener('click', () => {
  $('#rigMenu').hidden = true;
  modal('Delete rig', `Permanently delete “${S.state?.rig?.name}”?`, [
    { label: 'Cancel' },
    { label: 'Delete', danger: true, run: async () => { await post('/api/rig/delete', { id: S.rigs?.loaded?.id }); toast('Rig deleted', true); await Promise.all([refresh(), loadRigs()]); } },
  ]);
});
$('#importRigInput').addEventListener('change', async (e) => {
  const file = e.target.files?.[0];
  e.target.value = '';
  if (!file) return;
  try {
    const snapshot = JSON.parse(await file.text());
    await post('/api/rig/import', { snapshot });
    toast(`Imported ${snapshot?.rig?.name || 'rig'}`, true);
    await Promise.all([refresh(), loadRigs()]);
  } catch (err) { toast(err.message); }
});

// ---- Unit File Browser Modal ------------------------------------------------------------
let fileBrowseState = null;
const closeFileBrowser = () => { $('#fileModal').hidden = true; fileBrowseState = null; };
$('#fileModalClose').addEventListener('click', closeFileBrowser);
$('#fileCancelBtn').addEventListener('click', closeFileBrowser);
$('#fileModal').addEventListener('click', (e) => { if (e.target === $('#fileModal')) closeFileBrowser(); });

async function openFileBrowser(ctrl, onPicked) {
  fileBrowseState = { ctrl, onPicked, dir: ctrl.startPath || '', tab: 'browse', filter: '', entries: { dirs: [], files: [] } };
  $('#fileModalTitle').textContent = `Choose ${ctrl.label}`;
  $('#fileFilter').value = '';
  $('#fileModal').hidden = false;
  $('#fileClearBtn').onclick = async () => {
    try { await post('/api/block/file', { path: S.block.path, prop: ctrl.key, file: '' }); onPicked(''); closeFileBrowser(); }
    catch (e) { toast(e.message); }
  };
  await loadFileDir(fileBrowseState.dir);
}

async function loadFileDir(dir) {
  if (!fileBrowseState) return;
  fileBrowseState.dir = dir;
  renderFileChrome();
  $('#fileList').replaceChildren(el('div', { class: 'empty' }, 'Loading…'));
  try {
    const r = await fetch(`/api/files?path=${encodeURIComponent(dir)}&fileType=${fileBrowseState.ctrl.fileType ?? 0}`);
    if (!r.ok) throw new Error('Could not list files');
    fileBrowseState.entries = await r.json();
    renderFileList();
  } catch (e) { $('#fileList').replaceChildren(el('div', { class: 'empty' }, e.message)); }
}

function renderFileChrome() {
  const st = fileBrowseState;
  $('#fileTabs').replaceChildren(...[['browse', 'Browse'], ['fav', '★ Favorites'], ['recent', 'Recent']].map(([id, lbl]) => el('button', {
    type: 'button', class: st.tab === id ? 'active' : '',
    onclick: () => { st.tab = id; renderFileChrome(); renderFileList(); },
  }, lbl)));
  const crumbs = st.dir ? st.dir.split('/').filter(Boolean) : [];
  $('#fileBreadcrumbs').replaceChildren(...crumbs.map((seg, i) => el('button', {
    type: 'button', class: 'chip', onclick: () => { st.tab = 'browse'; loadFileDir(crumbs.slice(0, i + 1).join('/')); },
  }, seg)));
}

function renderFileList() {
  const st = fileBrowseState;
  const q = st.filter.trim().toLowerCase();
  const pickFile = async (fullPath) => {
    try {
      await post('/api/block/file', { path: S.block.path, prop: st.ctrl.key, file: fullPath });
      pushRecent('hrRecentFiles', fullPath, 25);
      st.onPicked(fullPath);
      toast(`Loaded ${fullPath.split('/').pop()}`, true);
      closeFileBrowser();
    } catch (e) { toast(e.message); }
  };
  if (st.tab !== 'browse') {
    const items = (st.tab === 'fav' ? [...favFiles] : loadList('hrRecentFiles')).filter((p) => !q || p.toLowerCase().includes(q));
    $('#fileList').replaceChildren(...(items.length ? items.map((full) => {
      const isFav = favFiles.has(full);
      return el('div', { class: 'file-row-wrap' },
        el('button', { type: 'button', class: 'file-row', onclick: () => pickFile(full) },
          el('div', { class: 'file-row-main' }, el('span', { class: 'file-row-title' }, full.split('/').pop()), el('span', { class: 'file-row-sub' }, full))),
        el('button', { type: 'button', class: `fav-star ${isFav ? 'on' : ''}`, onclick: (e) => { e.stopPropagation(); if (favFiles.has(full)) favFiles.delete(full); else favFiles.add(full); saveSet('hrFavFiles', favFiles); renderFileList(); } }, isFav ? '★' : '☆'));
    }) : [el('div', { class: 'empty' }, 'No files yet.')]));
    return;
  }
  const rows = [];
  for (const d of (st.entries.dirs ?? []).filter((x) => !q || x.toLowerCase().includes(q))) {
    rows.push(el('button', { type: 'button', class: 'file-row folder', onclick: () => loadFileDir(st.dir ? `${st.dir}/${d}` : d) }, `📁 ${d}`));
  }
  for (const f of (st.entries.files ?? []).filter((x) => !q || x.toLowerCase().includes(q))) {
    const full = st.dir ? `${st.dir}/${f}` : f;
    const isFav = favFiles.has(full);
    rows.push(el('div', { class: 'file-row-wrap' },
      el('button', { type: 'button', class: `file-row ${st.ctrl.value === full ? 'current' : ''}`, onclick: () => pickFile(full) }, f),
      el('button', { type: 'button', class: `fav-star ${isFav ? 'on' : ''}`, onclick: (e) => { e.stopPropagation(); if (favFiles.has(full)) favFiles.delete(full); else favFiles.add(full); saveSet('hrFavFiles', favFiles); renderFileList(); } }, isFav ? '★' : '☆')));
  }
  $('#fileList').replaceChildren(...(rows.length ? rows : [el('div', { class: 'empty' }, 'No files here.')]));
}
$('#fileFilter').addEventListener('input', (e) => { if (fileBrowseState) { fileBrowseState.filter = e.target.value; renderFileList(); } });

// ---- Chromatic Tuner & Shared Controllers -----------------------------------------------
const tunerState = { on: false };
function renderTuner() {
  const overlay = $('#tuner');
  overlay.hidden = !tunerState.on;
  $('#tunerBtn')?.classList.toggle('playing', !!tunerState.on);
  if (!tunerState.on) return;
  const cents = typeof tunerState.TunerCents === 'number' ? Math.round((tunerState.TunerCents - 0.5) * 100) : null;
  const playing = !!tunerState.TunerString;
  const inTune = playing && cents !== null && Math.abs(cents) <= 2;
  $('#tunerNote').textContent = playing ? tunerState.TunerString : '—';
  $('#tunerNote').classList.toggle('in-tune', inTune);
  $('#tunerNote').classList.toggle('idle', !playing);
  $('#tunerNeedle').style.left = playing && cents !== null ? `${50 + cents}%` : '50%';
  $('#tunerNeedle').classList.toggle('in-tune', inTune);
  $('#tunerCents').textContent = playing ? `${cents > 0 ? '+' : ''}${cents} cents` : 'play a string';
  $('#tunerRef').textContent = tunerState.TunerRef ? `A = ${tunerState.TunerRef} Hz` : '';
}
async function setTuner(on) {
  tunerState.on = !!on;
  renderTuner();
  try { await post('/api/tuner', { on: !!on }); } catch (e) { toast(e.message); }
}
$('#tunerBtn').addEventListener('click', () => setTuner(!tunerState.on));
$('#mobTunerBtn').addEventListener('click', () => setTuner(true));
$('#tunerClose').addEventListener('click', () => setTuner(false));

const connPanel = initConnectionPanel({ button: $('#conn'), toast, defaultQr: 'classic' });
const tempoPanel = initTempoPanel({ button: $('#tempoBtn'), getBpm: () => S.state?.tempo?.real, toast });
const eqPanel = initGlobalEqModal({ button: $('#eqBtn'), toast });
const micPanel = initMicPanel({ button: $('#micBtn'), toast });
$('#mobEqBtn').addEventListener('click', () => $('#eqBtn').click());
$('#btnMicQuick').addEventListener('click', () => $('#micBtn').click());
$('#mobMicBtn').addEventListener('click', () => $('#micBtn').click());

const classicAssignCtrl = createClassicAssignController({
  container: $('#assignHost'),
  presetCache,
  getChain: () => S.state?.chain ?? [],
  modal,
  toast,
  onRigChanged: () => { refreshSoon(); loadRigsSoon(); },
});
const studioAssignCtrl = createAssignController({
  container: $('#assignHost'),
  presetCache,
  modal,
  toast,
  onClose: () => { $('#assignModal').hidden = true; },
});
let assignLayout = localStorage.getItem('classicAssignStyle') === 'studio' ? 'studio' : 'classic';
const activeAssignCtrl = () => (assignLayout === 'studio' ? studioAssignCtrl : classicAssignCtrl);
function syncAssignLayoutUi() {
  $('#assignModal')?.classList.toggle('studio-layout', assignLayout === 'studio');
  $('#assignLayoutSeg')?.querySelectorAll('button[data-layout]').forEach((b) => {
    const active = b.dataset.layout === assignLayout;
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', String(active));
  });
}
syncAssignLayoutUi();
$('#assignLayoutSeg')?.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-layout]');
  if (!btn || btn.dataset.layout === assignLayout) return;
  const wasOpen = activeAssignCtrl().isOpen;
  activeAssignCtrl().close();
  assignLayout = btn.dataset.layout === 'studio' ? 'studio' : 'classic';
  try { localStorage.setItem('classicAssignStyle', assignLayout); } catch {}
  syncAssignLayoutUi();
  if (wasOpen) activeAssignCtrl().open();
});
const assignCtrl = {
  get isOpen() { return classicAssignCtrl.isOpen || studioAssignCtrl.isOpen; },
  get hasOpenLayer() { return assignLayout === 'classic' && classicAssignCtrl.hasOpenLayer; },
  open: () => { syncAssignLayoutUi(); return activeAssignCtrl().open(); },
  close: () => { classicAssignCtrl.close(); studioAssignCtrl.close(); },
  closeLayer: () => { if (assignLayout === 'classic') classicAssignCtrl.closeLayer(); },
  refreshSoon: () => activeAssignCtrl().refreshSoon(),
  onFootSwitchChange: (prop, value) => activeAssignCtrl().onFootSwitchChange(prop, value),
  onHcSwitchesChange: (hc) => activeAssignCtrl().onHcSwitchesChange(hc),
};
const settingsAppPrefsNode = $('#settingsAppPrefs');
if (settingsAppPrefsNode) {
  settingsAppPrefsNode.hidden = false;
  settingsAppPrefsNode.remove();
}
const settingsCtrl = createSettingsController({
  container: $('#settingsHost'),
  toast,
  layout: 'classic',
  footerNode: settingsAppPrefsNode,
  onClose: () => { $('#settingsModal').hidden = true; },
});
const setlistMgr = createSetlistManager({
  container: $('#setlistHost'),
  modal,
  toast,
  onSwitchSetlist: (id) => switchRig((force) => post('/api/setlist/load', { id, force: !!force })).then(loadRigs),
  onRigsChanged: () => loadRigs(),
  onClose: () => setNav('rig'),
});

// ---- Global Click & Keyboard Handlers ---------------------------------------------------
document.addEventListener('click', (e) => {
  if (!e.target.closest('#rigMenuBtn') && !e.target.closest('#rigMenu')) $('#rigMenu').hidden = true;
  if (!e.target.closest('#historyBtn') && !e.target.closest('#historyPop')) $('#historyPop').hidden = true;
});
document.addEventListener('keydown', (e) => {
  if ($('#globalEqModal') && !$('#globalEqModal').hidden) return;
  if (!$('#fileModal').hidden) { if (e.key === 'Escape') closeFileBrowser(); return; }
  if (!$('#modal').hidden) return;
  if (e.key === 'Escape') {
    if (tunerState.on) return setTuner(false);
    if (!$('#slotEqModal').hidden) { $('#slotEqModal').hidden = true; S.slotEqRefresh = null; return; }
    if (!$('#selectModal').hidden) { $('#selectModal').hidden = true; return; }
    if (!$('#routingModal').hidden) { $('#routingModal').hidden = true; return; }
    if (!$('#assignModal').hidden) {
      if (assignCtrl.hasOpenLayer) { assignCtrl.closeLayer(); return; }
      $('#assignModal').hidden = true;
      assignCtrl.close();
      return;
    }
    if (!$('#settingsModal').hidden) { $('#settingsModal').hidden = true; settingsCtrl.close(); return; }
    if (!$('#rigDrawer').hidden) { toggleRigDrawer(false); return; }
    if ($('#hrWorkspace').classList.contains('mob-editing')) { $('#hrWorkspace').classList.remove('mob-editing'); return; }
    return;
  }
  if (e.target.matches('input, select, textarea')) return;
  if ((e.metaKey || e.ctrlKey) && !e.altKey) {
    const k = e.key.toLowerCase();
    if (k === 'z') { e.preventDefault(); if (e.shiftKey) doRedo(); else doUndo(); return; }
    if (k === 'y' && !e.shiftKey) { e.preventDefault(); doRedo(); return; }
    return;
  }
  if (e.altKey) return;
  if (e.key === 't' || e.key === 'T') { e.preventDefault(); setTuner(!tunerState.on); return; }
  if (e.key === '=' || e.key === '+') { e.preventDefault(); applyChainZoom(chainZoom + 0.15); return; }
  if (e.key === '-' || e.key === '_') { e.preventDefault(); applyChainZoom(chainZoom - 0.15); return; }
  if (e.key === '0') { e.preventDefault(); applyChainZoom(1); return; }
  if (e.key === 'ArrowLeft') step(-1);
  if (e.key === 'ArrowRight') step(1);
});

// ---- Live State Refresh & SSE -----------------------------------------------------------
let refreshTimer, reselectTimer, rigsTimer;
const refreshSoon = () => { clearTimeout(refreshTimer); refreshTimer = setTimeout(refresh, 220); };
const reselectSoon = () => { clearTimeout(reselectTimer); reselectTimer = setTimeout(() => { if (S.selected) selectBlock(S.selected, { force: true }); }, 150); };
const loadRigsSoon = () => { clearTimeout(rigsTimer); rigsTimer = setTimeout(loadRigs, 250); };

async function refresh() {
  const prevRigId = S.state?.rig?.id ?? null;
  const r = await fetch('/api/state');
  if (!r.ok) { toast('Could not read unit state'); return; }
  S.state = await r.json();
  const rigChanged = prevRigId && S.state.rig?.id && S.state.rig.id !== prevRigId;

  const [fs, hc] = await Promise.all([
    fetch('/api/footswitches').then((x) => (x.ok ? x.json() : [])).catch(() => []),
    fetch('/api/hc-switches').then((x) => (x.ok ? x.json() : { switches: [] })).catch(() => ({ switches: [] })),
  ]);
  S.fsMap = {};
  S.fsTip = {};
  const addBadge = (mod, tag, tip) => {
    if (!mod || mod === 'Unassigned') return;
    S.fsMap[mod] = S.fsMap[mod] ? `${S.fsMap[mod]} ${tag}` : tag;
    S.fsTip[mod] = S.fsTip[mod] ? `${S.fsTip[mod]}, ${tip}` : tip;
  };
  for (const f of fs) {
    if (f.mode === 'toggle' || f.mode === 'hold') addBadge(f.module, `FS${f.n}`, `FS${f.n}`);
    else if (f.mode === 'scene' && Array.isArray(f.sceneModules)) {
      for (const mod of f.sceneModules) addBadge(mod, `S${f.n}`, `FS${f.n} Scene`);
    }
  }
  for (const h of hc?.switches ?? []) {
    if (h.mode === 'toggle' || h.mode === 'hold') addBadge(h.module, `HC${h.n}`, `HC ${h.n}`);
    else if (h.mode === 'scene' && Array.isArray(h.sceneModules)) {
      for (const mod of h.sceneModules) addBadge(mod, `HCS${h.n}`, `HC ${h.n} Scene`);
    }
  }

  renderHeader();
  if (rigChanged || (S.selected && !IO_NAMES.includes(S.selected) && !S.state.chain.some((s) => s.name === S.selected))) {
    S.selected = null;
    S.block = null;
    $('#hrWorkspace').classList.remove('mob-editing');
    $('#inspectorBody').replaceChildren(el('div', { class: 'hr-empty-state' }, 'Choose a block'));
  }
  renderBoard();
  renderMobSlotStrip();
  if (S.selected) selectBlock(S.selected, { force: true });
  if (assignCtrl.isOpen) assignCtrl.refreshSoon();
  if (settingsCtrl.isOpen) settingsCtrl.refreshSoon();
}

function onChange({ path, prop, value }) {
  if (!S.state) return;
  if (path === '/Evil/Engine/CPUMeter' && prop === 'CPUTimeSmoothed') {
    updateCpu(value * 200);
    return;
  }
  if (path === '/Evil/API/Rigs') {
    if (prop === 'dirty') { S.state.rig.dirty = value; renderHeader(); }
    if (prop === 'loadedID' || prop === 'loadedName') refreshSoon();
    if (['loadedID', 'loadedSrID', 'RigIds', 'RigColors', 'AllRigNames'].includes(prop)) loadRigsSoon();
    return;
  }
  if (path === '/Evil/API/Setlists') return loadRigsSoon();
  if (path === '/Evil/Engine/Patch/Chain' && (prop.startsWith('ModuleType') || prop === 'Routing')) return refreshSoon();
  if (path === '/Evil/Engine/FootSwitch') {
    assignCtrl.onFootSwitchChange(prop, value);
    if (/^(Module|ModeNew|SceneNumberOfStates)\d+$/.test(prop)) return refreshSoon();
    return;
  }
  if (path.startsWith('/Evil/Engine/Settings/')) { settingsCtrl.refreshSoon(); return; }
  if (path === '/Evil/Engine/Pedal1' || path === '/Evil/Engine/Pedal2') {
    if (!/^ModuleList\d+$/.test(prop)) assignCtrl.refreshSoon();
    return;
  }
  if (path === '/Evil/Engine/MIDIOutCtrl') { assignCtrl.refreshSoon(); return; }
  if (path === '/Evil/Engine/GlobalEQMain' || path === '/Evil/Engine/GlobalEQAmp') { eqPanel.onChange(path, prop, value); return; }
  if (path === '/Evil/Engine/Mic' || path === '/Evil/Engine/MicDryOut') { micPanel.onChange(path, prop, value); return; }
  if (path === '/Evil/Engine/DrumsCtrl' && S.nav === 'drums') { loadDrumsPage(); return; }
  if (path === '/Evil/Engine/AudioCtrl/Input' && prop === 'TunerOn') {
    tunerState.on = !!value;
    if (value) fetch('/api/tuner').then((r) => r.json()).then((t) => { Object.assign(tunerState, t); renderTuner(); }).catch(() => {});
    renderTuner();
    return;
  }
  if (path === '/Evil/Engine/FFTCtrl') { tunerState[prop] = value; renderTuner(); return; }
  if (path === '/Evil/Engine/Tempo' && prop === 'Tempo') {
    S.state.tempo.real = 30 + 210 * value;
    tempoPanel.syncBpm(S.state.tempo.real);
    return renderHeader();
  }
  if (prop === 'On') {
    const slot = S.state.chain.find((s) => s.path === path);
    if (slot && !editedRecently(path, 'On')) { slot.on = !!value; syncBoardSlotOn(slot); }
  }
  if (S.block?.path === path && (prop === 'labels' || prop === 'order' || prop === 'Doubling' || prop === 'DoubleMode')) {
    if (!editedRecently(path, prop)) return reselectSoon();
  }
  if (S.block?.path === path && !editedRecently(path, prop)) {
    if (prop === 'On') {
      S.block.on = !!value;
      syncInspectorBypass(value);
    } else S.controls.get(prop)?.(value);
  }
}

function connect() {
  const es = new EventSource('/events');
  es.addEventListener('change', (e) => onChange(JSON.parse(e.data)));
  es.addEventListener('structure', refreshSoon);
  es.addEventListener('edited', (e) => { S.edited = JSON.parse(e.data).edited; renderHeader(); });
  es.addEventListener('history', (e) => { S.history = JSON.parse(e.data); renderHistoryControls(); });
  es.addEventListener('units', (e) => connPanel.onUnitsEvent(JSON.parse(e.data)));
  es.addEventListener('hotspot', (e) => connPanel.onHotspotEvent(JSON.parse(e.data)));
  es.addEventListener('hc_switches', (e) => { assignCtrl.onHcSwitchesChange(JSON.parse(e.data)); refreshSoon(); });
  es.addEventListener('device', (e) => {
    const d = JSON.parse(e.data);
    connPanel.onDeviceEvent(d);
    if (typeof d.cpu === 'number') updateCpu(d.cpu);
    if (d.connected) { refresh(); loadRigs(); eqPanel.reload(); micPanel.reload(); pollCpu(); }
  });
  es.onerror = () => { $('#conn').className = 'hr-unit-pill conn off'; $('#connText').textContent = 'Bridge offline'; };
}

// ---- Boot -------------------------------------------------------------------------------
fetch('/api/history').then((r) => r.json()).then((h) => { S.history = h; renderHistoryControls(); }).catch(() => {});
fetch('/api/tuner').then((r) => r.json()).then((t) => { Object.assign(tunerState, t); renderTuner(); }).catch(() => {});
refresh();
loadRigs();
pollCpu();
connect();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { refresh(); loadRigs(); pollCpu(); }
});
