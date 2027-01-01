// HeadRush Control: browser side. Talks only to the local bridge (server.mjs).
import { renderChain as renderChainDiagram, routingIcon, ROUTINGS, catInfo, catIcon, escapeHtml } from './chain.js';
import { initConnectionPanel, initTempoPanel, initDrumsPanel, initMicPanel, cycleTheme, onThemeChange } from './tools.js';
import { initGlobalEqModal, openSlotEqModal } from './eq-modals.js';
import { createAssignController } from './assign.js';
import { createSetlistManager } from './setlists.js';
import { createSettingsController } from './settings.js';
import { createSyncController } from './sync.js';
import { clampMenuPosition } from './menu-pos.js';
const $ = (s) => document.querySelector(s);
const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null && v !== false) n.setAttribute(k, v);
  }
  for (const k of kids) if (k !== null && k !== undefined && k !== false) n.append(k);
  return n;
};

const S = { state: null, selected: null, block: null, controls: new Map(), edited: false, rigs: null, browse: null, history: null };
const post = async (url, body) => {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `${url} failed (${r.status})`);
  return j;
};

// ---- Formatting -------------------------------------------------------------------------
const toReal = (c, n) => {
  if (c.log || c.algo === 6) return c.min * Math.pow(c.max / c.min, n);
  if (c.algo === 5) return c.min + (c.max - c.min) * n * n;
  return c.min + (c.max - c.min) * n;
};
// printf subset used by the unit: "%.1f dB", "% .1f dB" (space flag), "%.0f %%".
const fmt = (format, v) => format
  .replace(/%([ +]?)\.(\d)f/, (_, flag, d) => (v >= 0 && flag ? (flag === '+' ? '+' : '') : '') + v.toFixed(+d))
  .replace('%%', '%');
const imgFor = (name) => `/img/${encodeURIComponent(name.replace(/ 2$/, ''))}.webp`;

let toastTimer;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), 4000);
}

// ---- Writes: one in flight per parameter, newest value wins -----------------------------
const writers = new Map();
const recentlyEdited = new Map(); // "path.key" -> time of last local edit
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
        const r = await fetch('/api/set', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ path, props: { [key]: v } }) });
        if (!r.ok) toast((await r.json()).error ?? `write failed (${r.status})`);
      } catch (e) { toast(`write failed: ${e.message}`); }
      w.busy = false;
    }
  })();
}
const editedRecently = (path, key) => performance.now() - (recentlyEdited.get(`${path}.${key}`) ?? -1e9) < 600;

// ---- Header & chain ---------------------------------------------------------------------
const RIG_COLOURS = [
  ['Off', '#5b6068'], ['Green', '#3ddc97'], ['Dark Green', '#2fa36e'], ['Yellow', '#f2d24b'],
  ['Orange', '#f29a3b'], ['Red', '#e5534b'], ['Pink', '#f06ab4'], ['Purple', '#a66cf2'],
  ['Blue', '#4b8bf2'], ['Light Blue', '#5cc8f2'], ['White', '#e8eaed'], ['Grey', '#8b9098'],
  ['Turquoise', '#33d1c4'], ['Black', '#32363c'],
];
const rigColorHex = (idx) => (RIG_COLOURS[idx] ?? RIG_COLOURS[0])[1];
const rigColorName = (idx) => (RIG_COLOURS[idx] ?? RIG_COLOURS[0])[0];

function renderHeader() {
  const { rig, tempo } = S.state;
  $('#rigName').textContent = rig.name;
  $('#dirty').hidden = !(rig.dirty || S.edited);
  if (S.rigs) $('#setlistName').textContent = S.rigs.setlist.name;
  $('#tempo').textContent = fmt(tempo.format ?? '%.1f', tempo.real);
  const beatMs = `${(60000 / Math.max(30, Math.min(240, tempo.real || 120))).toFixed(1)}ms`;
  $('#tempoLed')?.style.setProperty('--beat-ms', beatMs);
  const cIdx = rig.color ?? S.rigs?.loaded?.color ?? 0;
  $('#rigColorDot').style.background = rigColorHex(cIdx);
  $('#rigColorBtn').title = `Rig color: ${rigColorName(cIdx)} (click to change)`;
}

function openRigColorPop() {
  const cur = S.state?.rig?.color ?? S.rigs?.loaded?.color ?? 0;
  $('#rigColorPop').replaceChildren(
    el('div', { class: 'label' }, 'Rig colour'),
    el('div', { class: 'swatch-grid' }, ...RIG_COLOURS.slice(1).map(([name, hex], i) => {
      const idx = i + 1;
      return el('button', {
        class: `swatch ${idx === cur ? 'active' : ''}`,
        title: name,
        'aria-label': name,
        onclick: async () => {
          $('#rigColorPop').hidden = true;
          try {
            await post('/api/rig/color', { color: idx });
            if (S.state?.rig) S.state.rig.color = idx;
            if (S.rigs?.loaded) S.rigs.loaded.color = idx;
            renderHeader();
            loadRigsSoon();
          } catch (e) { toast(e.message); }
        },
      }, el('span', { class: 'sw-dot', style: `background:${hex}` }), el('span', {}, name));
    })));
  $('#rigColorPop').hidden = false;
}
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

// ---- Undo / Redo & History Popover ------------------------------------------------------
let historyBusy = false;

function renderHistoryControls() {
  const h = S.history;
  const undoBtn = $('#undoBtn'), redoBtn = $('#redoBtn'), cmpBtn = $('#compareBtn'), histBtn = $('#historyBtn');
  if (!undoBtn || !redoBtn || !histBtn) return;
  const canUndo = !historyBusy && !!h?.canUndo;
  const canRedo = !historyBusy && !!h?.canRedo;
  const canCompare = !historyBusy && !!h?.canCompare;
  const comparing = !!h?.comparing;
  undoBtn.disabled = !canUndo;
  redoBtn.disabled = !canRedo;
  undoBtn.title = h?.undoLabel ? `Undo: ${h.undoLabel} (⌘Z)` : 'Nothing to undo (⌘Z)';
  redoBtn.title = h?.redoLabel ? `Redo: ${h.redoLabel} (⇧⌘Z)` : 'Nothing to redo (⇧⌘Z)';
  if (cmpBtn) {
    cmpBtn.disabled = !canCompare;
    cmpBtn.classList.toggle('comparing', comparing);
    cmpBtn.textContent = comparing ? 'Orig' : 'A/B';
    cmpBtn.setAttribute('aria-pressed', comparing ? 'true' : 'false');
    cmpBtn.title = comparing
      ? 'Auditioning original saved rig — click to return to your edited tone'
      : canCompare
        ? 'A/B Compare: audition original saved rig vs. your current edits'
        : 'Make an edit to A/B compare against the saved rig';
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
      el('div', { class: 'pop-empty' }, 'No edits recorded yet for this rig. Tweak any parameter, block, routing, or hardware assignment to build undo history.'));
    return;
  }
  const rows = [...h.items].reverse().map((item) => el('button', {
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
    el('div', { class: 'pop-hint' }, 'Click any step to jump straight to that state (⌘Z Undo · ⇧⌘Z Redo).'));
}

async function runHistoryAction(endpoint, body, fallbackMsg) {
  if (historyBusy) return;
  historyBusy = true;
  renderHistoryControls();
  try {
    const res = await post(endpoint, body ?? {});
    if (res.history) S.history = res.history;
    if (res.direction === 'undo') toast2(`Undid: ${res.label || fallbackMsg}`);
    else if (res.direction === 'redo') toast2(`Redid: ${res.label || fallbackMsg}`);
    await refresh();
  } catch (e) {
    toast(e.message);
  } finally {
    historyBusy = false;
    renderHistoryControls();
  }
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
    toast2(res.comparing ? 'A/B Compare: listening to original saved rig' : 'A/B Compare: back to your edited rig');
    await refresh();
  } catch (e) {
    toast(e.message);
  } finally {
    historyBusy = false;
    renderHistoryControls();
  }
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
  $('#rigColorPop').hidden = true;
  document.querySelectorAll('.preset-menu').forEach((m) => { m.hidden = true; });
  const pop = $('#historyPop');
  const opening = pop.hidden;
  if (opening) {
    renderHistoryPopover();
    pop.hidden = false;
    if (window.innerWidth > 680) requestAnimationFrame(() => positionMenu(pop, $('#historyBtn')));
    else { pop.style.position = ''; pop.style.left = ''; pop.style.right = ''; pop.style.top = ''; }
  } else {
    pop.hidden = true;
  }
});
$('#historyPop').addEventListener('click', (e) => e.stopPropagation());

$('#rigColorBtn').addEventListener('click', (e) => {
  e.stopPropagation();
  $('#rigMenu').hidden = true;
  if ($('#rigColorPop').hidden) openRigColorPop(); else $('#rigColorPop').hidden = true;
});
$('#rigMenuBtn').addEventListener('click', (e) => {
  e.stopPropagation();
  $('#rigColorPop').hidden = true;
  const menu = $('#rigMenu');
  const opening = menu.hidden;
  document.querySelectorAll('.preset-menu').forEach((m) => { m.hidden = true; });
  if (opening) {
    menu.hidden = false;
    requestAnimationFrame(() => positionMenu(menu, $('#rigMenuBtn')));
  }
});

// Unit artwork is off by default: it belongs to HeadRush, is served by the unit itself, and
// can't ship with this app. The setting is per browser.
const showArt = () => localStorage.getItem('showArt') === '1';
$('#showArt').checked = showArt();
$('#showArt').addEventListener('change', (e) => {
  localStorage.setItem('showArt', e.target.checked ? '1' : '0');
  renderChain();
  if (S.block) renderEditor();
});

// Control layout preference: 'auto' (knobs on desktop/tablet, sliders on narrow/phone),
// 'knobs', or 'sliders'. Switching flips CSS instantaneously with zero re-fetch.
function setControlMode(mode) {
  const valid = ['auto', 'knobs', 'sliders'].includes(mode) ? mode : 'auto';
  document.documentElement.dataset.controls = valid;
  localStorage.setItem('ctrlMode', valid);
  $('#ctrlMode')?.querySelectorAll('button').forEach((b) => {
    const active = b.dataset.mode === valid;
    b.classList.toggle('active', active);
    b.setAttribute('aria-pressed', active ? 'true' : 'false');
  });
}
$('#ctrlMode')?.addEventListener('click', (e) => {
  const btn = e.target.closest('button[data-mode]');
  if (btn) setControlMode(btn.dataset.mode);
});
setControlMode(localStorage.getItem('ctrlMode') || 'auto');

const THEME_BTN_LABELS = { dark: '◐ Dark', contrast: '◑ Contrast', sunlight: '☀ Sunlight' };
onThemeChange((t) => {
  const b = $('#themeBtn');
  if (b) b.textContent = THEME_BTN_LABELS[t] ?? '◐ Dark';
});
$('#themeBtn')?.addEventListener('click', () => {
  const next = cycleTheme();
  toast2(`Theme: ${THEME_BTN_LABELS[next]?.slice(2) ?? next}`);
});

// ---- Basic / Advanced UI Mode & Customizable Visibility Profiles ------------------------
const UI_MODE_KEY = 'hrUiMode';
const UI_PROFILES_KEY = 'hrUiProfiles';
const DEFAULT_UI_PROFILES = {
  advanced: { showSlotEq: true, showBadges: true, showToolbarExtras: true, showUndoHistory: true, showUnitArtwork: true },
  basic: { showSlotEq: false, showBadges: false, showToolbarExtras: false, showUndoHistory: false, showUnitArtwork: false },
};
const UI_VIS_ITEMS = [
  ['showSlotEq', 'Slot EQ… button', 'Show the Slot EQ… dialog button (interactive EQ graph, Block Mix & Phase) in the block editor'],
  ['showBadges', 'Footswitch & A|B badges', 'Show FS#, S#, and A|B indicators above blocks in the signal chain'],
  ['showToolbarExtras', 'Extra toolbar buttons', 'Show EQ, Drums, Mic, and Tuner buttons in the top bar'],
  ['showUndoHistory', 'Undo / Redo / A/B bar', 'Show Undo, Redo, A/B Compare, and Edit History in the header'],
  ['showUnitArtwork', 'Unit artwork toggle', 'Show the optional Unit artwork checkbox in the chain bar'],
];
function loadUiProfiles() {
  try {
    const raw = JSON.parse(localStorage.getItem(UI_PROFILES_KEY) || '{}');
    return {
      advanced: { ...DEFAULT_UI_PROFILES.advanced, ...(raw.advanced || {}) },
      basic: { ...DEFAULT_UI_PROFILES.basic, ...(raw.basic || {}) },
    };
  } catch {
    return { advanced: { ...DEFAULT_UI_PROFILES.advanced }, basic: { ...DEFAULT_UI_PROFILES.basic } };
  }
}
const uiMode = window.location.pathname === '/basic' ? 'basic' : 'advanced';
let editingProfile = uiMode;
let uiProfiles = loadUiProfiles();
function applyUiProfile() {
  const v = uiProfiles[uiMode] ?? DEFAULT_UI_PROFILES.advanced;
  const d = document.documentElement.dataset;
  d.uiMode = uiMode;
  d.uiSlotEq = v.showSlotEq ? '1' : '0';
  d.uiBadges = v.showBadges ? '1' : '0';
  d.uiExtras = v.showToolbarExtras ? '1' : '0';
  d.uiUndo = v.showUndoHistory ? '1' : '0';
  d.uiArt = v.showUnitArtwork ? '1' : '0';
  document.title = uiMode === 'basic' ? 'HeadRush Control — Basic' : 'HeadRush Control — Advanced';
  const navAdv = $('#navAdvanced');
  const navBas = $('#navBasic');
  if (navAdv) {
    navAdv.classList.toggle('active', uiMode === 'advanced');
    if (uiMode === 'advanced') navAdv.setAttribute('aria-current', 'page');
    else navAdv.removeAttribute('aria-current');
  }
  if (navBas) {
    navBas.classList.toggle('active', uiMode === 'basic');
    if (uiMode === 'basic') navBas.setAttribute('aria-current', 'page');
    else navBas.removeAttribute('aria-current');
  }
}
function saveUiProfiles() {
  localStorage.setItem(UI_MODE_KEY, uiMode);
  localStorage.setItem(UI_PROFILES_KEY, JSON.stringify(uiProfiles));
  applyUiProfile();
}
let defaultLandingView = 'advanced';
fetch('/api/ui-prefs').then((r) => (r.ok ? r.json() : null)).then((p) => { if (p?.defaultView) defaultLandingView = p.defaultView; }).catch(() => {});

function renderUiLayoutModal() {
  const viewSeg = el('div', { class: 'seg', role: 'group', 'aria-label': 'Default landing page' },
    ...[['advanced', 'Advanced'], ['basic', 'Basic'], ['classic', 'Classic'], ['perform', 'Perform']].map(([id, lbl]) => el('button', {
      type: 'button',
      class: defaultLandingView === id ? 'active' : '',
      onclick: async () => {
        defaultLandingView = id;
        renderUiLayoutModal();
        try {
          await post('/api/ui-prefs', { defaultView: id });
          toast2(`Default landing page: ${lbl}`);
        } catch (e) { toast(e.message); }
      },
    }, lbl)));
  const modeSeg = el('div', { class: 'seg', role: 'group', 'aria-label': 'Customize page profile' },
    el('button', { type: 'button', class: editingProfile === 'advanced' ? 'active' : '', onclick: () => { editingProfile = 'advanced'; renderUiLayoutModal(); } }, 'Advanced'),
    el('button', { type: 'button', class: editingProfile === 'basic' ? 'active' : '', onclick: () => { editingProfile = 'basic'; renderUiLayoutModal(); } }, 'Basic'));
  const cur = uiProfiles[editingProfile];
  const rows = UI_VIS_ITEMS.map(([key, title, desc]) => {
    const chk = el('input', { type: 'checkbox' });
    chk.checked = !!cur[key];
    chk.addEventListener('change', () => {
      uiProfiles[editingProfile][key] = chk.checked;
      saveUiProfiles();
    });
    return el('label', { class: 'ui-vis-row' },
      chk,
      el('div', {}, el('div', { class: 'ui-vis-title' }, title), el('div', { class: 'ui-vis-desc' }, desc)));
  });
  $('#uiLayoutBody').replaceChildren(
    el('div', { class: 'ui-vis-head' }, el('span', { class: 'label' }, 'Default landing page'), viewSeg),
    el('div', { class: 'ui-vis-head' }, el('span', { class: 'label' }, 'Customize page'), modeSeg),
    el('div', { class: 'ui-vis-list' }, ...rows));
}
function closeUiLayoutModal() { $('#uiLayoutModal').hidden = true; }
$('#uiLayoutBtn')?.addEventListener('click', () => { editingProfile = uiMode; renderUiLayoutModal(); $('#uiLayoutModal').hidden = false; });
$('#uiLayoutClose')?.addEventListener('click', closeUiLayoutModal);
$('#uiLayoutDone')?.addEventListener('click', closeUiLayoutModal);
$('#uiLayoutModal')?.addEventListener('click', (e) => { if (e.target === $('#uiLayoutModal')) closeUiLayoutModal(); });
$('#uiLayoutReset')?.addEventListener('click', () => {
  uiProfiles = { advanced: { ...DEFAULT_UI_PROFILES.advanced }, basic: { ...DEFAULT_UI_PROFILES.basic } };
  saveUiProfiles();
  renderUiLayoutModal();
  toast2('Reset Basic & Advanced UI defaults');
});
applyUiProfile();

// ---- Full-Screen Chromatic Tuner (Editor) -----------------------------------------------
const tunerState = { on: false };
function renderTuner() {
  const t = tunerState;
  const overlay = $('#tuner');
  if (!overlay) return;
  overlay.hidden = !t.on;
  $('#tunerBtn')?.classList.toggle('playing', !!t.on);
  if (!t.on) return;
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
  tunerState.on = !!on;
  renderTuner();
  try { await post('/api/tuner', { on: !!on }); } catch (e) { toast(e.message); }
}
$('#tunerBtn')?.addEventListener('click', () => setTuner(!tunerState.on));
$('#tunerClose')?.addEventListener('click', () => setTuner(false));

// ---- Cross-Rig Block Clipboard (Copy / Paste / Duplicate + Context Menu) ---------------
async function copySlotBlock(slotNum) {
  try {
    const res = await post('/api/block/copy', { slot: slotNum });
    S.clipboard = res.clipboard;
    toast2(`Copied ${res.clipboard?.name || 'block'} — press ⌘V to paste (works across rigs)`);
    if (S.block) renderEditor();
  } catch (e) { toast(e.message); }
}
async function pasteSlotBlock(slotNum, mode = 'replace') {
  if (!S.clipboard) return toast('Copy a block first (⌘C)');
  try {
    const res = await post('/api/block/paste', { slot: slotNum, mode });
    if (res.clipboard !== undefined) S.clipboard = res.clipboard;
    S.browse = null;
    S.selected = res.name;
    toast2(`Pasted ${res.name} into slot ${res.slot}`);
    await refresh();
  } catch (e) { toast(e.message); }
}
async function duplicateSlotBlock(slotNum) {
  try {
    const res = await post('/api/block/duplicate', { slot: slotNum });
    S.browse = null;
    S.selected = res.name;
    toast2(`Duplicated ${res.name} into slot ${res.slot}`);
    await refresh();
  } catch (e) { toast(e.message); }
}
function closeSlotCtxMenu() { const m = $('#slotCtxMenu'); if (m) m.hidden = true; }
function openSlotCtxMenu(e, info) {
  const menu = $('#slotCtxMenu');
  if (!menu) return;
  document.querySelectorAll('.preset-menu').forEach((m) => { m.hidden = true; });
  $('#rigColorPop').hidden = true;
  $('#historyPop').hidden = true;
  const clip = S.clipboard;
  const items = [];
  if (info.empty) {
    items.push(el('button', { onclick: () => { closeSlotCtxMenu(); openBrowser(info.slot); } }, `Add block to slot ${info.slot}…`));
    if (clip) {
      items.push(el('button', { onclick: () => { closeSlotCtxMenu(); pasteSlotBlock(info.slot, 'replace'); } }, `Paste “${clip.base}” here`));
    }
  } else {
    items.push(
      el('button', { onclick: () => { closeSlotCtxMenu(); setOn(info, !info.on); } }, info.on ? 'Bypass block' : 'Turn block on'),
      el('div', { class: 'menu-sep' }),
      el('button', { onclick: () => { closeSlotCtxMenu(); copySlotBlock(info.slot); } }, 'Copy block (⌘C)'),
      el('button', { onclick: () => { closeSlotCtxMenu(); duplicateSlotBlock(info.slot); } }, 'Duplicate to next slot (⌘D)'),
      clip ? el('button', { onclick: () => { closeSlotCtxMenu(); pasteSlotBlock(info.slot, 'replace'); } }, `Paste “${clip.base}” here`) : null,
      clip ? el('button', { onclick: () => { closeSlotCtxMenu(); pasteSlotBlock(info.slot, 'after'); } }, `Paste “${clip.base}” after`) : null,
      el('div', { class: 'menu-sep' }),
      el('button', { onclick: () => { closeSlotCtxMenu(); openBrowser(info.slot); } }, 'Change model…'),
      el('button', { class: 'danger', onclick: () => { closeSlotCtxMenu(); removeBlock(info); } }, 'Remove block'),
    );
  }
  menu.replaceChildren(...items.filter(Boolean));
  menu.hidden = false;
  requestAnimationFrame(() => {
    const mw = menu.offsetWidth || 210, mh = menu.offsetHeight || 180;
    const left = Math.max(8, Math.min(e.clientX, window.innerWidth - mw - 8));
    const top = Math.max(8, Math.min(e.clientY, window.innerHeight - mh - 8));
    menu.style.position = 'fixed';
    menu.style.left = `${left}px`;
    menu.style.right = 'auto';
    menu.style.top = `${top}px`;
  });
}

function syncChainScrollHints() {
  const sc = $('#chainScroll'), wrap = $('#chainScrollWrap'), hint = $('#chainHint');
  if (!sc || !wrap) return;
  const max = sc.scrollWidth - sc.clientWidth;
  const overflow = max > 4;
  wrap.classList.toggle('is-overflow', overflow);
  wrap.classList.toggle('can-left', overflow && sc.scrollLeft > 4);
  wrap.classList.toggle('can-right', overflow && sc.scrollLeft < max - 4);
  if (hint) hint.classList.toggle('visible', overflow);
}
$('#chainScroll')?.addEventListener('scroll', syncChainScrollHints, { passive: true });
if (typeof ResizeObserver !== 'undefined' && $('#chainScroll')) {
  new ResizeObserver(syncChainScrollHints).observe($('#chainScroll'));
}

function renderChain() {
  renderChainDiagram($('#chain'), {
    chain: S.state.chain, routing: S.state.routing ?? 0, selected: S.selected, showArt: showArt(), imgFor,
    target: S.browse && !S.browse.current ? S.browse.slot : null,
    footswitch: S.fsMap,
    footswitchTip: S.fsTip,
    onSelect: select, onToggle: (s) => setOn(s, !s.on), onEmpty: (n) => openBrowser(n), onMove: moveBlock,
    onContextMenu: openSlotCtxMenu,
  });
  renderRoutingButton();
  requestAnimationFrame(syncChainScrollHints);
}

// ---- Signal path ------------------------------------------------------------------------
function renderRoutingButton() {
  const r = ROUTINGS[S.state.routing ?? 0] ?? ROUTINGS[0];
  $('#routingBtn').replaceChildren(routingIcon(r.id), el('span', {}, r.name));
}
function openRoutingMenu() {
  const menu = $('#routingMenu');
  const hasVocals = !!S.state?.capabilities?.hasVocals;
  const list = hasVocals ? ROUTINGS : ROUTINGS.filter((r) => !r.vocal);
  menu.replaceChildren(...list.map((r) => el('button', {
    class: r.id === S.state.routing ? 'current' : '',
    onclick: () => { menu.hidden = true; setRouting(r.id); },
  }, routingIcon(r.id, 1.3), el('span', {}, r.name))));
  menu.hidden = false;
}
async function setRouting(id) {
  if (id === S.state.routing) return;
  const prev = S.state.routing;
  S.state.routing = id; renderChain();
  try { await post('/api/routing', { routing: id }); }
  catch (e) { S.state.routing = prev; renderChain(); toast(e.message); }
}
$('#routingBtn').addEventListener('click', (e) => {
  e.stopPropagation();
  if ($('#routingMenu').hidden) openRoutingMenu(); else $('#routingMenu').hidden = true;
});
document.addEventListener('click', (e) => {
  if (!e.target.closest('.routing-wrap')) $('#routingMenu').hidden = true;
  if (!e.target.closest('.preset-wrap')) document.querySelectorAll('.preset-menu:not(#slotCtxMenu)').forEach((m) => { m.hidden = true; });
  if (!e.target.closest('#slotCtxMenu')) closeSlotCtxMenu();
  if (!e.target.closest('#rigColorBtn') && !e.target.closest('#rigColorPop')) $('#rigColorPop').hidden = true;
  if (!e.target.closest('#rigMenuBtn') && !e.target.closest('#rigMenu')) $('#rigMenu').hidden = true;
  if (!e.target.closest('#historyBtn') && !e.target.closest('#historyPop')) $('#historyPop').hidden = true;
});
window.addEventListener('resize', () => {
  document.querySelectorAll('.preset-menu').forEach((m) => { m.hidden = true; });
  $('#historyPop').hidden = true;
});

function syncChainSelection() {
  const root = $('#chain');
  if (!root) return;
  root.querySelectorAll('.node[data-name]').forEach((node) => {
    node.classList.toggle('selected', node.dataset.name === S.selected);
  });
  root.querySelectorAll('.node.empty.selected').forEach((node) => {
    node.classList.remove('selected');
  });
}

function syncChainSlotOn(slot) {
  const node = $(`#chain .node.block[data-slot="${slot.slot}"]`);
  if (!node) { renderChain(); return; }
  node.classList.toggle('bypassed', !slot.on);
  const pwr = node.querySelector('.pwr');
  if (pwr) pwr.title = slot.on ? 'On: click to bypass' : 'Bypassed: click to turn on';
}

function setOn(slot, on) {
  slot.on = !!on;
  write(slot.path, 'On', slot.on);
  syncChainSlotOn(slot);
  if (S.block?.path === slot.path) { S.block.on = slot.on; renderBypass(); }
}

// ---- Editor -----------------------------------------------------------------------------
let activeSlotEqModal = null;
function closeSlotEqModal() {
  if (activeSlotEqModal) {
    try { activeSlotEqModal.close(); } catch {}
    activeSlotEqModal = null;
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

let selectSeq = 0;
let pendingSelectName = null;

async function select(name, { force = false } = {}) {
  const otherViewOpen = !!(S.browse || assignCtrl.isOpen || setlistMgr.isOpen || settingsCtrl.isOpen || syncCtrl.isOpen);
  if (!force && !otherViewOpen && S.selected === name && (S.block?.name === name || pendingSelectName === name)) {
    return;
  }
  const seq = ++selectSeq;
  closeSlotEqModal();
  S.browse = null;
  assignCtrl.close();
  setlistMgr.close();
  settingsCtrl.close();
  syncCtrl.close();
  $('#assignBtn').classList.remove('playing');
  $('#settingsBtn').classList.remove('playing');
  S.selected = name;
  pendingSelectName = name;
  if ($('#chain .node[data-name]')) syncChainSelection();
  else renderChain();
  requestAnimationFrame(() => {
    const sc = $('#chainScroll');
    const selEl = $('#chain .node.selected');
    if (sc && selEl && sc.scrollWidth > sc.clientWidth + 4) {
      selEl.scrollIntoView({ behavior: 'smooth', inline: 'nearest', block: 'nearest' });
    }
  });
  const r = await fetch(`/api/block?name=${encodeURIComponent(name)}`);
  if (!r.ok) {
    if (seq === selectSeq) pendingSelectName = null;
    return toast(`could not read ${name}`);
  }
  const block = await r.json();
  if (seq !== selectSeq || S.selected !== name) return;
  const slot = S.state?.chain?.find((x) => x.path === block.path);
  if (slot && typeof block.on === 'boolean' && editedRecently(block.path, 'On')) {
    block.on = !!slot.on;
  }
  S.block = block;
  pendingSelectName = null;
  renderEditor();
}

function renderBypass() {
  const b = $('#bypassBtn');
  if (!b) return;
  b.hidden = typeof S.block.on !== 'boolean'; // In, Out and Mix have no bypass
  b.classList.toggle('on', !!S.block.on);
  b.textContent = S.block.on ? 'On' : 'Bypassed';
}

const IO_NAMES = ['Input', 'Output', 'Mix', 'Input Vocal', 'Output Vocal'];

function renderEditor() {
  const b = S.block;
  S.controls.clear();
  const io = IO_NAMES.includes(b.name);
  const badge = el('div', { class: 'cat-badge' });
  if (io) badge.textContent = { Input: 'IN', Output: 'OUT', Mix: 'MIX', 'Input Vocal': 'VOX', 'Output Vocal': 'VOX' }[b.name];
  else { badge.innerHTML = catIcon(b.category); badge.style.setProperty('--cat', catInfo(b.category)[1]); }
  const slot = S.state.chain.find((s) => s.path === b.path);
  const r = ROUTINGS[S.state.routing ?? 0] ?? ROUTINGS[0];
  const pathOf = (n) => (r.a?.includes(n) ? 'Path A' : r.b?.includes(n) ? 'Path B' : '');
  const isDouble = !!b.dual?.enabled;
  const sub = io
    ? { Input: 'Signal input', Output: 'Signal output', Mix: 'Merge of paths A and B', 'Input Vocal': 'Vocal input', 'Output Vocal': 'Vocal output' }[b.name]
    : [
      slot && `Slot ${slot.slot}`,
      slot && pathOf(slot.slot),
      b.category,
      isDouble ? `Double (${b.dual.mode ? (b.dual.modeStates?.[1] ?? 'Switch') : (b.dual.modeStates?.[0] ?? 'Stereo')})` : null,
      S.fsMap?.[b.name],
      !isDouble && b.preset ? `Preset: ${b.preset}` : null,
    ].filter(Boolean).join(' · ');
  const presetSel = slot && !isDouble ? buildPresetPicker(b, 0, b.preset) : null;
  const slotEqGroup = b.groups.find((g) => g.title === 'Slot EQ & mix');
  let slotEqBtn = null;
  if (slotEqGroup && slotEqGroup.controls.length) {
    const syncSlotEqBtn = () => {
      if (!slotEqBtn) return;
      const active = isSlotEqActive(slotEqGroup.controls);
      slotEqBtn.classList.toggle('active', active);
      slotEqBtn.title = active
        ? 'Open Slot EQ & Mix dialog (active on this slot)'
        : 'Open interactive Slot EQ, Block Mix & Phase dialog';
    };
    slotEqBtn = el('button', {
      type: 'button',
      class: 'ghost slot-eq-btn',
      onclick: () => {
        closeSlotEqModal();
        activeSlotEqModal = {
          path: b.path,
          ...openSlotEqModal({ block: b, slotControls: slotEqGroup.controls, write, onUpdate: syncSlotEqBtn }),
        };
      },
    }, 'Slot EQ…');
    syncSlotEqBtn();
    for (const c of slotEqGroup.controls) {
      S.controls.set(c.key, (v) => {
        c.value = v;
        syncSlotEqBtn();
        if (activeSlotEqModal?.path === b.path) activeSlotEqModal.refresh();
      });
    }
  }
  const head = el('div', { class: 'ed-head' },
    showArt() && !io ? el('img', { src: imgFor(b.name), alt: '' }) : badge,
    el('div', {}, el('h2', {}, b.name), el('div', { class: 'sub preset' }, sub)),
    el('div', { class: 'spacer' }),
    slot ? el('div', { class: 'ed-actions' },
      presetSel,
      slotEqBtn,
      el('button', { class: 'ghost', title: 'Copy this block and its settings (⌘C — paste into any rig)', onclick: () => copySlotBlock(slot.slot) }, 'Copy'),
      el('button', { class: 'ghost', title: 'Duplicate this block into the next empty slot (⌘D)', onclick: () => duplicateSlotBlock(slot.slot) }, 'Duplicate'),
      el('button', { class: 'ghost', title: 'Put a different model in this slot', onclick: () => openBrowser(slot.slot) }, 'Change model'),
      el('button', { class: 'ghost danger', title: 'Empty this slot', onclick: () => removeBlock(slot) }, 'Remove')) : (slotEqBtn ? el('div', { class: 'ed-actions' }, slotEqBtn) : ''),
    el('button', { id: 'bypassBtn', class: 'bypass', onclick: () => {
      const slot = S.state.chain.find((s) => s.path === b.path);
      if (slot) setOn(slot, !b.on); else { b.on = !b.on; write(b.path, 'On', b.on); renderBypass(); }
    } }));

  const body = [];
  if (b.dual) {
    body.push(buildDualBar(b, slot));
    if (b.dual.enabled && !b.dual.mode) {
      const stereoCtrls = [b.dual.width, b.dual.balance].filter(Boolean);
      if (stereoCtrls.length) {
        body.push(
          el('div', { class: 'label group-title' }, 'Dual · Stereo'),
          el('div', { class: 'controls' }, ...stereoCtrls.map(control)),
        );
      }
    }
  }
  for (const g of b.groups) {
    if (g.title === 'Slot EQ & mix') continue;
    if (isDouble && (g.side === 0 || g.side === 1)) {
      const activeInSwitch = b.dual.mode && b.dual.activeSide === g.side;
      body.push(
        el('div', { class: `group-head ${activeInSwitch ? 'is-active' : ''}`, 'data-dual-side': String(g.side) },
          el('div', { class: 'group-head-left' },
            el('div', { class: 'label group-title' }, g.title),
            b.dual.mode ? el('span', { class: `pill dual-active-pill ${activeInSwitch ? 'ok' : ''}` }, activeInSwitch ? 'Active' : 'Standby') : null),
          slot ? buildPresetPicker(b, g.side, g.preset) : null),
        el('div', { class: 'controls' }, ...g.controls.map(control)),
      );
    } else {
      body.push(
        el('div', { class: 'label group-title' }, g.title),
        el('div', { class: 'controls' }, ...g.controls.map(control)),
      );
    }
  }
  $('#editor').replaceChildren(head, ...body);
  renderBypass();
}

function buildDualBar(b, slot) {
  const d = b.dual;
  const [singleLbl, doubleLbl] = d.doublingStates ?? ['Single', 'Double'];
  const [stereoLbl, switchLbl] = d.modeStates ?? ['Stereo', 'Switch'];
  const setDoubling = async (next) => {
    if (d.enabled === next) return;
    recentlyEdited.set(`${b.path}.Doubling`, performance.now());
    try {
      await post('/api/set', { path: b.path, props: { Doubling: next } });
      if (slot) { slot.doubling = next; renderChain(); }
      const r = await fetch(`/api/block?name=${encodeURIComponent(b.name)}`);
      if (r.ok && S.block?.path === b.path) {
        S.block = await r.json();
        renderEditor();
      }
      toast2(`${b.name}: ${next ? doubleLbl : singleLbl}`);
    } catch (e) {
      toast(e.message);
    }
  };
  const setDoubleMode = async (next) => {
    if (d.mode === next) return;
    recentlyEdited.set(`${b.path}.DoubleMode`, performance.now());
    try {
      await post('/api/set', { path: b.path, props: { DoubleMode: next } });
      d.mode = next;
      renderEditor();
      toast2(`${b.name}: ${next ? switchLbl : stereoLbl} mode`);
    } catch (e) {
      toast(e.message);
    }
  };
  const setActiveSide = async (side) => {
    if (d.activeSide === side) return;
    try {
      await post('/api/chain/double-switch', { active: side === 1 });
      d.activeSide = side;
      S.state.doubleSwitch = side === 1;
      renderEditor();
    } catch (e) {
      toast(e.message);
    }
  };

  const canEnableDouble = d.enabled || d.canDouble;
  const doublingSeg = el('div', { class: 'seg', role: 'group', 'aria-label': 'Single or Double mode' },
    el('button', {
      type: 'button',
      class: !d.enabled ? 'active' : '',
      'aria-pressed': !d.enabled ? 'true' : 'false',
      title: `Switch ${b.name} to a single instance`,
      onclick: () => setDoubling(false),
    }, singleLbl),
    el('button', {
      type: 'button',
      class: d.enabled ? 'active' : '',
      'aria-pressed': d.enabled ? 'true' : 'false',
      disabled: canEnableDouble ? undefined : '',
      title: canEnableDouble ? `Run two ${b.name} instances (A & B) in this slot` : 'Cannot double this slot (not enough DSP or another block is already doubled)',
      onclick: () => setDoubling(true),
    }, doubleLbl));

  const items = [
    el('div', { class: 'dual-item' }, el('span', { class: 'label' }, 'Instances'), doublingSeg),
  ];

  if (d.enabled) {
    const modeSeg = el('div', { class: 'seg', role: 'group', 'aria-label': 'Double mode' },
      el('button', {
        type: 'button',
        class: !d.mode ? 'active' : '',
        'aria-pressed': !d.mode ? 'true' : 'false',
        title: 'Run A and B simultaneously in stereo with Width & Balance',
        onclick: () => setDoubleMode(false),
      }, stereoLbl),
      el('button', {
        type: 'button',
        class: d.mode ? 'active' : '',
        'aria-pressed': d.mode ? 'true' : 'false',
        title: 'Switch between A and B (via footswitch or Active A/B button)',
        onclick: () => setDoubleMode(true),
      }, switchLbl));
    items.push(el('div', { class: 'dual-item' }, el('span', { class: 'label' }, 'Routing'), modeSeg));

    if (d.mode) {
      const abSeg = el('div', { class: 'seg dual-active-seg', role: 'group', 'aria-label': 'Active dual side' },
        el('button', {
          type: 'button',
          class: d.activeSide === 0 ? 'active' : '',
          'aria-pressed': d.activeSide === 0 ? 'true' : 'false',
          onclick: () => setActiveSide(0),
        }, 'A'),
        el('button', {
          type: 'button',
          class: d.activeSide === 1 ? 'active' : '',
          'aria-pressed': d.activeSide === 1 ? 'true' : 'false',
          onclick: () => setActiveSide(1),
        }, 'B'));
      items.push(el('div', { class: 'dual-item' }, el('span', { class: 'label' }, 'Active'), abSeg));
    }
  }

  return el('div', { class: 'dual-bar' }, ...items);
}

function buildPresetPicker(b, side = 0, curPreset = b.preset) {
  const base = b.name.replace(/ 2$/, '');
  const sideLabel = b.dual?.enabled ? (side === 1 ? ' (B)' : ' (A)') : '';
  const sel = el('select', { class: 'preset-select', title: `Load a preset for ${b.name}${sideLabel}`, 'aria-label': `Block preset${sideLabel}` });
  const isCustom = !!curPreset && !curPreset.startsWith('+');
  const fill = (presets) => {
    const cur = curPreset || '';
    const opts = [el('option', { value: '' }, cur ? `Preset: ${cur}` : 'Load preset…')];
    for (const p of presets) {
      const opt = el('option', { value: p }, p);
      if (p === cur) opt.selected = true;
      opts.push(opt);
    }
    sel.replaceChildren(...opts);
    sel.disabled = !presets.length;
    if (!presets.length) sel.replaceChildren(el('option', { value: '' }, 'No presets'));
  };
  sel.addEventListener('change', async () => {
    const preset = sel.value;
    if (!preset) return;
    sel.disabled = true;
    try {
      S.block = await post('/api/block/preset', { name: b.name, preset, side });
      toast2(`Loaded preset “${preset}”${sideLabel}`);
      renderEditor();
    } catch (e) {
      toast(e.message);
      sel.disabled = false;
    }
  });
  const cached = presetCache.get(base);
  if (cached) fill(cached);
  else {
    sel.replaceChildren(el('option', { value: '' }, curPreset ? `Preset: ${curPreset}` : 'Presets…'));
    fetch(`/api/presets?model=${encodeURIComponent(base)}`)
      .then((r) => (r.ok ? r.json() : { presets: [] }))
      .then(({ presets = [] }) => {
        presetCache.set(base, presets);
        if (S.block?.path === b.path) fill(presets);
      })
      .catch(() => {});
  }

  // Save / Rename / Delete custom block presets
  const menu = el('div', { class: 'preset-menu', hidden: '' },
    el('button', { onclick: () => { menu.hidden = true; saveBlockPreset(b, side, curPreset); } }, 'Save preset…'),
    el('button', {
      disabled: isCustom ? undefined : '',
      title: isCustom ? `Rename “${curPreset}”` : 'Select a custom preset (non-"+") to rename',
      onclick: () => { menu.hidden = true; renameBlockPreset(b, curPreset); },
    }, 'Rename preset…'),
    el('button', {
      class: 'danger',
      disabled: isCustom ? undefined : '',
      title: isCustom ? `Delete “${curPreset}”` : 'Factory presets cannot be deleted',
      onclick: () => { menu.hidden = true; deleteBlockPreset(b, curPreset); },
    }, 'Delete preset…'));
  const menuBtn = el('button', {
    class: 'ghost icon-btn',
    title: 'Save, rename, or delete block presets',
    'aria-label': `Preset actions${sideLabel}`,
    onclick: (e) => {
      e.stopPropagation();
      const opening = menu.hidden;
      document.querySelectorAll('.preset-menu').forEach((m) => { m.hidden = true; });
      if (opening) {
        menu.hidden = false;
        requestAnimationFrame(() => positionMenu(menu, menuBtn));
      }
    },
  }, '⋯');
  const wrap = el('div', { class: 'preset-wrap' }, sel, menuBtn, menu);
  return wrap;
}

async function saveBlockPreset(b, side = 0, curPreset = b.preset) {
  const base = b.name.replace(/ 2$/, '');
  const sideLabel = b.dual?.enabled ? (side === 1 ? ' (B)' : ' (A)') : '';
  let res;
  const c = await modal(`Save ${b.name}${sideLabel} preset`,
    'Saves this block’s current settings as a reusable user preset on the unit.',
    [{ label: 'Cancel' }, {
      label: 'Save preset', primary: true,
      run: async (val) => { res = await post('/api/block/preset/save', { name: b.name, preset: val, side }); },
    }],
    { input: curPreset && !curPreset.startsWith('+') ? curPreset : '' });
  if (c === 'Save preset' && res) {
    presetCache.set(base, res.presets);
    S.block = res.block;
    renderEditor();
    toast2(`Saved preset “${res.preset}”`);
  }
}

async function renameBlockPreset(b, oldPreset = b.preset) {
  const base = b.name.replace(/ 2$/, '');
  let res;
  const c = await modal(`Rename preset “${oldPreset}”`,
    'Enter a new name for this user preset.',
    [{ label: 'Cancel' }, {
      label: 'Rename', primary: true,
      run: async (val) => { res = await post('/api/block/preset/rename', { name: b.name, oldPreset, newPreset: val }); },
    }],
    { input: oldPreset });
  if (c === 'Rename' && res) {
    presetCache.set(base, res.presets);
    S.block = res.block;
    renderEditor();
    toast2(`Renamed preset to “${res.preset}”`);
  }
}

async function deleteBlockPreset(b, preset = b.preset) {
  const base = b.name.replace(/ 2$/, '');
  let res;
  const c = await modal(`Delete preset “${preset}”?`,
    `Permanently removes the user preset “${preset}” for ${base} from the unit.`,
    [{ label: 'Cancel' }, {
      label: 'Delete', danger: true,
      run: async () => { res = await post('/api/block/preset/delete', { name: b.name, preset }); },
    }]);
  if (c === 'Delete' && res) {
    presetCache.set(base, res.presets);
    S.block = res.block;
    renderEditor();
    toast2(`Deleted preset “${preset}”`);
  }
}

function control(c) {
  if (c.kind === 'number') return knob(c);
  if (c.kind === 'choice') {
    const sel = el('select', { onchange: () => { c.value = +sel.value; write(S.block.path, c.key, c.value); } },
      ...c.options.map((o, i) => { const opt = el('option', { value: String(c.min + i) }, o); return opt; }));
    sel.value = String(c.value);
    S.controls.set(c.key, (v) => { c.value = v; sel.value = String(v); });
    return el('label', { class: 'choice' }, el('span', { class: 'label' }, c.label), sel);
  }
  if (c.kind === 'file') {
    const nameEl = el('span', { class: 'file-label' }, c.value || 'Choose file…');
    const btn = el('button', {
      class: `file-btn ${c.value ? '' : 'empty'}`,
      title: c.fullPath || `Browse ${c.startPath || 'files'}`,
      onclick: () => openFileBrowser(S.block.path, c),
    }, nameEl, el('span', { class: 'file-tag' }, 'Browse'));
    S.controls.set(c.key, (v) => {
      c.fullPath = String(v ?? '');
      c.value = c.fullPath ? c.fullPath.split('/').pop() : '';
      nameEl.textContent = c.value || 'Choose file…';
      btn.title = c.fullPath || `Browse ${c.startPath || 'files'}`;
      btn.classList.toggle('empty', !c.value);
    });
    return el('div', { class: 'file' }, el('span', { class: 'label' }, c.label), btn);
  }
  const [offText, onText] = c.states ?? ['Off', 'On'];
  const isSimpleOnOff = !c.states || (offText === 'Off' && onText === 'On');
  if (isSimpleOnOff) {
    const sw = el('button', {
      type: 'button',
      class: 'seq-switch',
      role: 'switch',
      'aria-label': c.label,
      onclick: () => { c.value = !c.value; paint(); write(S.block.path, c.key, c.value); },
    });
    const paint = () => {
      sw.classList.toggle('on', !!c.value);
      sw.setAttribute('aria-checked', String(!!c.value));
    };
    paint();
    S.controls.set(c.key, (v) => { c.value = v; paint(); });
    return el('div', { class: 'toggle toggle-switch' }, el('span', { class: 'label' }, c.label), sw);
  }
  const btn = el('button', { onclick: () => { c.value = !c.value; paint(); write(S.block.path, c.key, c.value); } });
  const paint = () => { btn.classList.toggle('on', !!c.value && !c.states); btn.textContent = c.value ? onText : offText; };
  paint();
  S.controls.set(c.key, (v) => { c.value = v; paint(); });
  return el('div', { class: 'toggle' }, el('span', { class: 'label' }, c.label), btn);
}

// Reactive numeric control: renders both a rotary SVG knob (drag, Shift-drag, wheel, double-click
// reset) and a touch-friendly horizontal slider (range input + double-tap value to reset), kept in
// lockstep so resizing across breakpoints or toggling Auto/Knobs/Sliders switches instantaneously.
function knob(c) {
  const NS = 'http://www.w3.org/2000/svg';
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', '0 0 64 64');
  const R = 26, CX = 32, CY = 32, START = 135, SWEEP = 270;
  const pt = (deg, r = R) => [CX + r * Math.cos((deg * Math.PI) / 180), CY + r * Math.sin((deg * Math.PI) / 180)];
  const arcPath = (a0, a1) => { const [x0, y0] = pt(a0), [x1, y1] = pt(a1); return `M${x0},${y0} A${R},${R} 0 ${a1 - a0 > 180 ? 1 : 0} 1 ${x1},${y1}`; };
  const mk = (tag, attrs) => { const n = document.createElementNS(NS, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); svg.append(n); return n; };
  mk('path', { d: arcPath(START, START + SWEEP), class: 'track', fill: 'none', 'stroke-width': 5, 'stroke-linecap': 'round' });
  const arc = mk('path', { class: 'arc', fill: 'none', 'stroke-width': 5, 'stroke-linecap': 'round' });
  mk('circle', { cx: CX, cy: CY, r: 18, class: 'cap', 'stroke-width': 1 });
  const needle = mk('line', { class: 'needle', 'stroke-width': 2.5, 'stroke-linecap': 'round' });
  const val = el('span', { class: 'val' });
  const knobUi = el('div', { class: 'knob', title: `${c.label}: drag, scroll, or double-click to reset` }, svg, val, el('span', { class: 'lbl' }, c.label));

  const slVal = el('button', {
    type: 'button',
    class: 'ps-val',
    title: typeof c.def === 'number' ? `Double-tap to reset ${c.label}` : c.label,
  });
  const slInput = el('input', {
    type: 'range',
    class: 'ps-range',
    min: '0',
    max: '1',
    step: '0.001',
    'aria-label': c.label,
  });
  const sliderUi = el('div', { class: 'param-slider' },
    el('div', { class: 'ps-head' }, el('span', { class: 'lbl' }, c.label), slVal),
    slInput);

  const wrap = el('div', { class: 'param-num' }, knobUi, sliderUi);

  const paint = () => {
    const a = START + SWEEP * c.value;
    arc.setAttribute('d', c.value > 0.002 ? arcPath(START, a) : '');
    const [x0, y0] = pt(a, 6), [x1, y1] = pt(a, 16);
    needle.setAttribute('x1', x0); needle.setAttribute('y1', y0); needle.setAttribute('x2', x1); needle.setAttribute('y2', y1);
    const text = fmt(c.format, toReal(c, c.value));
    val.textContent = text;
    slVal.textContent = text;
    if (!slActive) slInput.value = String(c.value);
    slInput.style.setProperty('--pct', `${(c.value * 100).toFixed(2)}%`);
  };
  const setValue = (n) => {
    n = Math.min(1, Math.max(0, n));
    if (Math.abs(n - c.value) < 1e-6) return;
    c.value = n; paint(); write(S.block.path, c.key, n);
  };

  let drag = null;
  let slActive = false;
  svg.addEventListener('pointerdown', (e) => { drag = { y: e.clientY, v: c.value }; svg.setPointerCapture(e.pointerId); knobUi.classList.add('busy'); });
  svg.addEventListener('pointermove', (e) => { if (drag) setValue(drag.v + (drag.y - e.clientY) * (e.shiftKey ? 0.001 : 0.005)); });
  const end = () => { drag = null; knobUi.classList.remove('busy'); };
  svg.addEventListener('pointerup', end);
  svg.addEventListener('pointercancel', end);
  svg.addEventListener('wheel', (e) => { e.preventDefault(); setValue(c.value - Math.sign(e.deltaY) * (e.shiftKey ? 0.002 : 0.01)); }, { passive: false });
  svg.addEventListener('dblclick', () => { if (typeof c.def === 'number') setValue(c.def); });

  slInput.addEventListener('pointerdown', () => { slActive = true; sliderUi.classList.add('busy'); });
  const slEnd = () => { slActive = false; sliderUi.classList.remove('busy'); slInput.value = String(c.value); };
  slInput.addEventListener('pointerup', slEnd);
  slInput.addEventListener('pointercancel', slEnd);
  slInput.addEventListener('blur', slEnd);
  slInput.addEventListener('input', () => {
    const n = Number(slInput.value);
    if (!Number.isNaN(n)) setValue(n);
  });
  slVal.addEventListener('dblclick', () => { if (typeof c.def === 'number') setValue(c.def); });

  S.controls.set(c.key, (v) => { if (!drag && !slActive) { c.value = v; paint(); } });
  paint();
  return wrap;
}

// ---- Favorites & Recent storage helpers (Model Browser & Unit File Browser) -------------
function readLsJson(key, fallback) {
  try { const v = JSON.parse(localStorage.getItem(key) || 'null'); return v ?? fallback; }
  catch { return fallback; }
}
const writeLsJson = (key, val) => { try { localStorage.setItem(key, JSON.stringify(val)); } catch {} };

const getFavModels = () => new Set(readLsJson('hrFavModels', []));
const toggleFavModel = (name) => {
  const s = getFavModels();
  if (s.has(name)) s.delete(name); else s.add(name);
  writeLsJson('hrFavModels', [...s]);
  return s.has(name);
};
const getRecentModels = () => readLsJson('hrRecentModels', []);
const recordRecentModel = (name) => {
  const next = [name, ...getRecentModels().filter((x) => x !== name)].slice(0, 16);
  writeLsJson('hrRecentModels', next);
};

const getFavFiles = (ft) => readLsJson('hrFavFiles', {})[String(ft)] ?? [];
const isFavFile = (ft, fullPath) => getFavFiles(ft).some((x) => x.path === fullPath);
const toggleFavFile = (ft, fullPath) => {
  const all = readLsJson('hrFavFiles', {});
  const key = String(ft);
  const list = all[key] ?? [];
  const exists = list.some((x) => x.path === fullPath);
  all[key] = exists ? list.filter((x) => x.path !== fullPath) : [{ path: fullPath, name: fullPath.split('/').pop() || fullPath }, ...list];
  writeLsJson('hrFavFiles', all);
  return !exists;
};
const getRecentFiles = (ft) => readLsJson('hrRecentFiles', {})[String(ft)] ?? [];
const recordRecentFile = (ft, fullPath) => {
  if (!fullPath) return;
  const all = readLsJson('hrRecentFiles', {});
  const key = String(ft);
  const list = all[key] ?? [];
  const entry = { path: fullPath, name: fullPath.split('/').pop() || fullPath };
  all[key] = [entry, ...list.filter((x) => x.path !== fullPath)].slice(0, 20);
  writeLsJson('hrRecentFiles', all);
};

// ---- Block File Browser (NAM, Amp Clones, SuperClones, IRs, Reverbs) --------------------
const fileBrowser = { blockPath: null, ctrl: null, dir: '', listing: null, tab: 'browse' };

function closeFileBrowser() { $('#fileModal').hidden = true; }
$('#fileModalClose').addEventListener('click', closeFileBrowser);
$('#fileCancelBtn').addEventListener('click', closeFileBrowser);
$('#fileModal').addEventListener('click', (e) => { if (e.target === $('#fileModal')) closeFileBrowser(); });
$('#fileFilter').addEventListener('input', () => renderFileBrowser());
$('#fileClearBtn').addEventListener('click', () => pickBlockFile(''));

async function openFileBrowser(blockPath, ctrl) {
  fileBrowser.blockPath = blockPath;
  fileBrowser.ctrl = ctrl;
  fileBrowser.tab = 'browse';
  const startDir = ctrl.fullPath && ctrl.fullPath.includes('/')
    ? ctrl.fullPath.slice(0, ctrl.fullPath.lastIndexOf('/'))
    : (ctrl.startPath || '');
  $('#fileModalTitle').textContent = `${ctrl.label} · ${ctrl.startPath || 'Files'}`;
  $('#fileFilter').value = '';
  $('#fileModal').hidden = false;
  await loadFileDir(startDir);
  $('#fileFilter').focus();
}

async function loadFileDir(dir) {
  fileBrowser.dir = dir;
  fileBrowser.listing = null;
  renderFileBrowser();
  try {
    const r = await fetch(`/api/files?dir=${encodeURIComponent(dir)}&fileType=${encodeURIComponent(fileBrowser.ctrl.fileType)}`);
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error ?? 'could not list files');
    if (fileBrowser.dir !== dir) return;
    fileBrowser.listing = j;
    renderFileBrowser();
  } catch (e) {
    toast(e.message);
    $('#fileList').replaceChildren(el('div', { class: 'placeholder' }, e.message));
  }
}

async function pickBlockFile(filePath) {
  const { blockPath, ctrl } = fileBrowser;
  try {
    const res = await post('/api/block/file', { path: blockPath, key: ctrl.key, filePath });
    if (res.filePath) recordRecentFile(ctrl.fileType, res.filePath);
    S.controls.get(ctrl.key)?.(res.filePath);
    closeFileBrowser();
    toast2(res.value ? `Loaded ${res.value}` : `Cleared ${ctrl.label}`);
  } catch (e) {
    toast(e.message);
  }
}

function renderFileBrowser() {
  const ft = fileBrowser.ctrl?.fileType ?? 0;
  const favs = getFavFiles(ft);
  const recents = getRecentFiles(ft);
  const tab = fileBrowser.tab;
  $('#fileTabs')?.replaceChildren(
    el('button', { type: 'button', class: tab === 'browse' ? 'active' : '', onclick: () => { fileBrowser.tab = 'browse'; renderFileBrowser(); } }, 'Browse'),
    el('button', { type: 'button', class: tab === 'favorites' ? 'active' : '', onclick: () => { fileBrowser.tab = 'favorites'; renderFileBrowser(); } }, `★ Favorites (${favs.length})`),
    el('button', { type: 'button', class: tab === 'recent' ? 'active' : '', onclick: () => { fileBrowser.tab = 'recent'; renderFileBrowser(); } }, `Recent (${recents.length})`),
  );

  const crumbsEl = $('#fileBreadcrumbs');
  crumbsEl.hidden = tab !== 'browse';
  if (tab === 'browse') {
    const parts = fileBrowser.dir.split('/').filter(Boolean);
    crumbsEl.replaceChildren(...parts.flatMap((part, i) => {
      const target = parts.slice(0, i + 1).join('/');
      const btn = el('button', {
        class: `crumb ${i === parts.length - 1 ? 'current' : ''}`,
        onclick: () => loadFileDir(target),
      }, part);
      return i === 0 ? [btn] : [el('span', { class: 'crumb-sep' }, '/'), btn];
    }));
  }

  const q = $('#fileFilter').value.trim().toLowerCase();
  const curFull = fileBrowser.ctrl?.fullPath ?? '';
  const mkFileRow = (full, displayName, showSubdir = false) => {
    const active = full === curFull;
    const starred = isFavFile(ft, full);
    const subDir = showSubdir && full.includes('/') ? full.slice(0, full.lastIndexOf('/')) : '';
    const starBtn = el('button', {
      type: 'button',
      class: `fav-star ${starred ? 'on' : ''}`,
      title: starred ? 'Remove from Favorites' : 'Add to Favorites',
      'aria-label': starred ? 'Remove from Favorites' : 'Add to Favorites',
      onclick: (e) => { e.stopPropagation(); toggleFavFile(ft, full); renderFileBrowser(); },
    }, starred ? '★' : '☆');
    return el('div', { class: `file-row-wrap ${active ? 'current' : ''}` },
      el('button', {
        type: 'button',
        class: `file-row ${active ? 'current' : ''}`,
        title: full,
        onclick: () => pickBlockFile(full),
      },
        el('span', { class: 'f-ic' }, active ? '●' : '·'),
        el('span', { class: 'file-row-main' },
          el('span', { class: 'file-row-title' }, displayName),
          subDir ? el('span', { class: 'file-row-sub' }, subDir) : null),
        active ? el('span', { class: 'in-slot' }, 'loaded') : null),
      starBtn);
  };

  if (tab === 'favorites') {
    const list = favs.filter((f) => !q || f.name.toLowerCase().includes(q) || f.path.toLowerCase().includes(q));
    $('#fileList').replaceChildren(...(list.length
      ? list.map((f) => mkFileRow(f.path, f.name, true))
      : [el('div', { class: 'placeholder' }, q ? 'No matching favorites.' : 'No favorite files yet — click ☆ on any file in Browse to star it.')]));
    return;
  }
  if (tab === 'recent') {
    const list = recents.filter((f) => !q || f.name.toLowerCase().includes(q) || f.path.toLowerCase().includes(q));
    $('#fileList').replaceChildren(...(list.length
      ? list.map((f) => mkFileRow(f.path, f.name, true))
      : [el('div', { class: 'placeholder' }, q ? 'No matching recent files.' : 'No recently loaded files yet.')]));
    return;
  }

  if (!fileBrowser.listing) {
    $('#fileList').replaceChildren(el('div', { class: 'placeholder' }, 'Loading…'));
    return;
  }
  const { folders, files } = fileBrowser.listing;
  const fFolders = folders.filter((f) => !q || f.toLowerCase().includes(q));
  const fFiles = files.filter((f) => !q || f.toLowerCase().includes(q));

  const rows = [
    ...fFolders.map((name) => el('button', {
      class: 'file-row folder',
      onclick: () => { $('#fileFilter').value = ''; loadFileDir(`${fileBrowser.dir}/${name}`); },
    }, el('span', { class: 'f-ic' }, '▸'), el('span', {}, name), el('span', { class: 'hint' }, 'Folder'))),
    ...fFiles.map((name) => mkFileRow(`${fileBrowser.dir}/${name}`, name, false)),
  ];
  $('#fileList').replaceChildren(...(rows.length ? rows : [el('div', { class: 'placeholder' }, q ? 'No matching files or folders.' : 'Empty folder.')]));
}

// ---- Model browser ----------------------------------------------------------------------
// Pick a category, then a model, then a preset to start from; the block lands in the slot
// switched on. The unit marks models it can't add to this slot (already used twice, or not
// enough DSP), and those are shown greyed out.
const BLANK_START = { IR: 'Load IR', 'IR (1024)': 'Load IR', 'C-Verb': 'Load Reverb', 'Neural Amp Modeler': 'Load NAM',
  'Amp Clone': 'Load Amp Clone', 'Pedal Clone': 'Load Pedal Clone', SuperClone: 'Load SuperClone' };
const presetCache = new Map();

async function openBrowser(slot) {
  assignCtrl.close();
  setlistMgr.close();
  settingsCtrl.close();
  syncCtrl.close();
  $('#assignBtn').classList.remove('playing');
  $('#settingsBtn').classList.remove('playing');
  const current = S.state.chain.find((s) => s.slot === slot && s.path) ?? null;
  S.browse = { slot, current, models: null, category: null, model: null, presets: null, q: '', filter: 'all' };
  S.selected = current?.name ?? null;
  renderChain();
  renderBrowser();
  try {
    const r = await fetch(`/api/models?slot=${slot}`);
    if (r.status === 404) throw new Error('The bridge is running older code without the model browser. Restart server.mjs.');
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? 'could not read the model list');
    if (S.browse?.slot !== slot) return;
    S.browse.models = await r.json();
    const cats = S.browse.models.categories;
    const base = current?.name.replace(/ 2$/, '');
    S.browse.category = (base && cats.find((c) => c.blocks.some((m) => m.name === base))?.name) ?? cats[0]?.name;
    renderBrowser();
    if (base) pickModel(base);
  } catch (e) {
    toast(e.message);
    if (S.browse?.slot === slot) { S.browse.error = e.message; renderBrowser(); }
  }
}

// Drag and drop in the chain. The block keeps its settings; see moveBlock in server.mjs for
// how blocks already in the way shift along.
async function moveBlock(from, to) {
  const moving = S.state.chain.find((s) => s.slot === from);
  try {
    const r = await fetch('/api/move', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ from, to }) });
    if (r.status === 404) throw new Error('The bridge is running older code without drag and drop. Restart server.mjs.');
    const j = await r.json().catch(() => ({}));
    if (!r.ok) throw new Error(j.error ?? `move failed (${r.status})`);
    S.browse = null;
    if (moving?.name) S.selected = moving.name;
    await refresh();
  } catch (e) { toast(e.message); }
}

function closeBrowser() {
  const b = S.browse;
  S.browse = null;
  if (b?.current) return select(b.current.name);
  S.selected = null;
  renderChain();
  $('#editor').replaceChildren(el('div', { class: 'empty' }, 'Select a block in the chain to edit it.'));
}

async function pickModel(name) {
  const b = S.browse;
  b.model = name; b.presets = presetCache.get(name) ?? null;
  renderBrowser();
  if (b.presets) return;
  try {
    const r = await fetch(`/api/presets?model=${encodeURIComponent(name)}`);
    const { presets = [] } = await r.json();
    presetCache.set(name, presets);
    if (S.browse === b && b.model === name) { b.presets = presets; renderBrowser(); }
  } catch (e) { toast(e.message); }
}

async function place(model, preset) {
  const b = S.browse;
  try {
    const res = await post('/api/slot', { slot: b.slot, model, preset });
    recordRecentModel(model);
    S.browse = null;
    S.selected = res.name;
    toast2(`${res.name} added to slot ${b.slot}`);
    await refresh();
  } catch (e) { toast(e.message); }
}

async function removeBlock(slot) {
  try {
    await post('/api/slot', { slot: slot.slot, model: null });
    S.browse = null; S.selected = null; S.block = null;
    $('#editor').replaceChildren(el('div', { class: 'empty' }, `Removed ${slot.name} from slot ${slot.slot}. Click the empty slot to add a block.`));
    await refresh();
  } catch (e) { toast(e.message); }
}

function renderBrowser() {
  const b = S.browse;
  const route = ROUTINGS[S.state.routing ?? 0];
  const pathOf = route.a.includes(b.slot) ? ' · Path A' : route.b.includes(b.slot) ? ' · Path B' : '';
  const search = el('input', { type: 'search', placeholder: 'Search all models', autocomplete: 'off' });
  search.value = b.q;
  search.addEventListener('input', () => { b.q = search.value; renderLists(); });

  const filterSeg = el('div', { class: 'seg browser-filter', role: 'tablist', 'aria-label': 'Filter models' });
  const paintFilterTabs = () => {
    const favCount = getFavModels().size;
    const recCount = getRecentModels().length;
    filterSeg.replaceChildren(
      el('button', { type: 'button', class: b.filter === 'all' ? 'active' : '', onclick: () => { b.filter = 'all'; paintFilterTabs(); renderLists(); } }, 'All'),
      el('button', { type: 'button', class: b.filter === 'favorites' ? 'active' : '', onclick: () => { b.filter = 'favorites'; paintFilterTabs(); renderLists(); } }, `★ Favorites${favCount ? ` (${favCount})` : ''}`),
      el('button', { type: 'button', class: b.filter === 'recent' ? 'active' : '', onclick: () => { b.filter = 'recent'; paintFilterTabs(); renderLists(); } }, `Recent${recCount ? ` (${recCount})` : ''}`),
    );
  };
  paintFilterTabs();

  const pasteBtn = S.clipboard
    ? el('button', {
        class: 'ghost',
        title: `Paste copied ${S.clipboard.name} into slot ${b.slot} (⌘V)`,
        onclick: () => pasteSlotBlock(b.slot, 'replace'),
      }, `Paste ${S.clipboard.base}`)
    : null;

  const head = el('div', { class: 'browser-head' },
    el('div', {}, el('h2', {}, b.current ? `Replace ${b.current.name}` : 'Add a block'),
      el('div', { class: 'sub' }, `Slot ${b.slot}${pathOf} · choose a model, then a preset to start from`)),
    el('div', { class: 'spacer' }),
    filterSeg,
    search,
    pasteBtn,
    el('button', { class: 'ghost', onclick: closeBrowser }, 'Cancel'));
  const cols = el('div', { class: 'browser' });
  $('#editor').replaceChildren(head, cols);
  renderLists();
  if (!b.q) search.focus({ preventScroll: true });

  function renderLists() {
    if (!b.models) return cols.replaceChildren(el('div', { class: 'col' }, el('div', { class: 'placeholder' }, b.error ?? 'Loading models…')));
    const cats = b.models.categories;
    const inSlot = b.current?.name.replace(/ 2$/, '');
    const favSet = getFavModels();
    const recList = getRecentModels();
    const allModels = cats.flatMap((c) => c.blocks.map((m) => ({ m, cat: c.name })));

    const item = (cls, iconCat, label, extra, onclick, disabled) => {
      const btn = el('button', { class: `item ${cls}`, onclick });
      btn.style.setProperty('--cat', catInfo(iconCat)[1]);
      btn.innerHTML = `${iconCat !== null ? `<span class="ic">${catIcon(iconCat)}</span>` : ''}<span>${escapeHtml(label)}</span>${extra}`;
      if (disabled) { btn.disabled = true; btn.title = 'The unit can’t add this model to this slot: it’s already in the rig twice, or there isn’t enough DSP'; }
      return btn;
    };
    const modelRow = (m, cat) => {
      const starred = favSet.has(m.name);
      const disabled = !m.enabled && m.name !== inSlot;
      const btn = item(m.name === b.model ? 'current' : '', cat, m.display,
        m.name === inSlot ? '<span class="in-slot">in this slot</span>' : !m.enabled ? '<span class="hint">unavailable</span>' : '',
        () => pickModel(m.name), disabled);
      const star = el('button', {
        type: 'button',
        class: `fav-star ${starred ? 'on' : ''}`,
        title: starred ? `Remove ${m.display} from Favorites` : `Add ${m.display} to Favorites`,
        'aria-label': starred ? 'Remove from Favorites' : 'Add to Favorites',
        onclick: (e) => { e.stopPropagation(); toggleFavModel(m.name); paintFilterTabs(); renderLists(); },
      }, starred ? '★' : '☆');
      return el('div', { class: `model-row-wrap ${m.name === b.model ? 'current' : ''}` }, btn, star);
    };

    const catCol = el('div', { class: 'col' }, el('div', { class: 'col-title' }, 'Category'),
      ...cats.map((c) => item(c.name === b.category && !b.q && b.filter === 'all' ? 'current' : '', c.name, c.display, '',
        () => { b.category = c.name; b.filter = 'all'; b.q = ''; paintFilterTabs(); renderBrowser(); })));

    const q = b.q.trim().toLowerCase();
    let entries;
    if (b.filter === 'favorites') {
      entries = allModels.filter(({ m }) => favSet.has(m.name) && (!q || m.display.toLowerCase().includes(q) || m.name.toLowerCase().includes(q)));
    } else if (b.filter === 'recent') {
      const byName = new Map(allModels.map((x) => [x.m.name, x]));
      entries = recList.map((n) => byName.get(n)).filter(Boolean)
        .filter(({ m }) => !q || m.display.toLowerCase().includes(q) || m.name.toLowerCase().includes(q));
    } else if (q) {
      entries = allModels.filter(({ m }) => m.display.toLowerCase().includes(q) || m.name.toLowerCase().includes(q));
    } else {
      entries = (cats.find((c) => c.name === b.category)?.blocks ?? []).map((m) => ({ m, cat: b.category }));
    }
    const list = entries.map(({ m, cat }) => modelRow(m, cat));
    const colHeading = b.filter === 'favorites' ? `★ Favorites (${list.length})`
      : b.filter === 'recent' ? `Recent (${list.length})`
      : q ? `Results (${list.length})` : 'Model';
    const emptyMsg = b.filter === 'favorites' ? 'No favorite models yet — click ☆ on any model to star it.'
      : b.filter === 'recent' ? 'No recently added models yet.' : 'No models match.';
    const modelCol = el('div', { class: 'col' }, el('div', { class: 'col-title' }, colHeading),
      ...(list.length ? list : [el('div', { class: 'placeholder' }, emptyMsg)]));

    const presetCol = el('div', { class: 'col' }, el('div', { class: 'col-title' }, b.model ? `Start from · ${b.model}` : 'Preset'));
    if (!b.model) presetCol.append(el('div', { class: 'placeholder' }, 'Choose a model.'));
    else if (!b.presets) presetCol.append(el('div', { class: 'placeholder' }, 'Loading presets…'));
    else {
      const enabled = cats.some((c) => c.blocks.some((m) => m.name === b.model && (m.enabled || m.name === inSlot)));
      if (!b.presets.length || BLANK_START[b.model]) {
        presetCol.append(item('blank', null, BLANK_START[b.model] ?? 'Default settings', '', () => place(b.model, ''), !enabled));
      }
      presetCol.append(...b.presets.map((p) => item('', null, p, '', () => place(b.model, p), !enabled)));
    }
    cols.replaceChildren(catCol, modelCol, presetCol);
  }
}

// ---- Modal ------------------------------------------------------------------------------
// actions: [{label, danger?, primary?, run?(inputValue)}]. If run throws, its message is shown
// and the modal stays open. Resolves with the chosen label. opts.input = initial text field value.
function modal(title, text, actions, opts = {}) {
  return new Promise((resolve) => {
    const input = $('#modalInput'), err = $('#modalError');
    $('#modalTitle').textContent = title;
    $('#modalText').textContent = text;
    err.hidden = true;
    input.hidden = opts.input === undefined;
    input.value = opts.input ?? '';
    const buttons = actions.map((a) => el('button', {
      class: a.danger ? 'danger' : a.primary ? 'primary' : '',
      onclick: async () => {
        if (a.run) {
          buttons.forEach((b) => (b.disabled = true));
          try { await a.run(input.value); }
          catch (e) { err.textContent = e.message; err.hidden = false; buttons.forEach((b) => (b.disabled = false)); return; }
        }
        closeModal(); resolve(a.label);
      },
    }, a.label));
    $('#modalActions').replaceChildren(...buttons);
    input.onkeydown = (e) => { if (e.key === 'Enter') buttons.find((b) => b.className === 'primary')?.click(); };
    $('#modal').hidden = false;
    if (!input.hidden) { input.focus(); input.select(); }
  });
}
const closeModal = () => { $('#modal').hidden = true; };

// ---- Rigs -------------------------------------------------------------------------------
async function loadRigs() {
  const r = await fetch('/api/rigs');
  if (!r.ok) return;
  S.rigs = await r.json();
  S.edited = S.rigs.edited;
  renderRigs();
  if (S.state) renderHeader();
}

function renderRigs() {
  const v = S.rigs;
  const sel = $('#setlistSelect');
  sel.replaceChildren(el('option', { value: '' }, 'All rigs'),
    ...v.setlists.map((s) => el('option', { value: s.id }, `${s.name} (${s.count})`)));
  sel.value = v.setlist.id;
  const q = $('#rigSearch').value.trim().toLowerCase();
  $('#rigList').replaceChildren(...v.rigs
    .map((r, i) => ({ ...r, i }))
    .filter((r) => !q || r.name.toLowerCase().includes(q))
    .map((r) => el('li', {
      class: r.id === v.loaded.id && r.sr === (v.loaded.sr ?? '') ? 'loaded' : '',
      onclick: () => { closeDrawer(); switchRig(() => post('/api/rig/load', { id: r.id, sr: r.sr, force: S.force })); },
    },
      el('span', { class: 'n' }, String(r.i + 1)),
      el('span', { class: 'rig-dot', style: `background:${rigColorHex(r.color)}`, title: rigColorName(r.color) }),
      el('span', { class: 'rig-row-name' }, r.name),
      el('span', { class: 'rig-row-acts' },
        el('button', {
          class: 'mini-btn', title: `Rename “${r.name}”`, 'aria-label': 'Rename rig',
          onclick: (e) => { e.stopPropagation(); renameRigModal(r); },
        }, '✎'),
        el('button', {
          class: 'mini-btn danger', title: `Delete “${r.name}”`, 'aria-label': 'Delete rig',
          onclick: (e) => { e.stopPropagation(); deleteRigModal(r); },
        }, '×')))));
}

// Every way of changing rig goes through here so unsaved edits are never lost silently.
async function switchRig(request) {
  try {
    S.force = false;
    let res = await request();
    if (res.needsConfirm) {
      const name = S.state?.rig.name ?? 'this rig';
      const c = await modal('Save your edits first?',
        `You changed parameters on “${name}” from here. The unit doesn’t count those as unsaved, so switching rigs would throw them away without asking.`,
        [{ label: 'Keep editing' },
         { label: 'Discard and switch', danger: true },
         { label: 'Save and switch', primary: true, run: () => post('/api/rig/save', { expectId: S.rigs?.loaded.id }) }]);
      if (c === 'Keep editing') return;
      S.force = true;
      res = await request();
      S.force = false;
    }
    if (res.dialog) {
      await unitSaveDialog();
    } else {
      await Promise.all([refresh(), loadRigs()]);
    }
  } catch (e) { toast(e.message); }
}

let dialogOpen = false;
async function unitSaveDialog() {
  if (dialogOpen) return;
  dialogOpen = true;
  const c = await modal('The rig has unsaved changes',
    'The unit is asking whether to keep the changes to this rig before switching. Saving from here isn’t supported yet, so save on the unit itself if you want to keep them.',
    [{ label: 'Cancel' }, { label: 'Discard and switch', danger: true }]);
  dialogOpen = false;
  try {
    await post('/api/rig/dialog', { action: c === 'Cancel' ? 'cancel' : 'discard' });
    if (c !== 'Cancel') await Promise.all([refresh(), loadRigs()]);
  } catch (e) { toast(e.message); }
}

const step = (delta) => switchRig(() => post('/api/rig/step', { delta, force: S.force }));

async function saveCurrent() {
  const name = S.state?.rig.name;
  if (!name) return;
  try {
    await post('/api/rig/save', { expectId: S.rigs?.loaded.id });
    toast2(`Saved “${name}”`);
  } catch (e) {
    toast(e.message);
  }
}

async function saveAs() {
  const where = S.rigs?.setlist.id ? ` It will also be added to the “${S.rigs.setlist.name}” setlist.` : '';
  let saved;
  const c = await modal('Save as a new rig',
    `Saves the current settings as a new rig and loads it. The original rig is left as it was.${where}`,
    [{ label: 'Cancel' }, { label: 'Save', primary: true, run: async (v) => { saved = (await post('/api/rig/saveas', { name: v })).name; } }],
    { input: `${S.state?.rig.name ?? 'Rig'} copy` });
  if (c === 'Save') toast2(`Saved new rig “${saved}”`);
}

function toast2(msg) { const t = $('#toast'); t.classList.add('ok'); toast(msg); setTimeout(() => t.classList.remove('ok'), 4000); }

$('#saveRig').addEventListener('click', saveCurrent);
$('#saveRigAs').addEventListener('click', saveAs);

const newRig = () => switchRig(() => post('/api/rig/new', { force: S.force }));

async function renameRigModal(target) {
  const id = target?.id ?? S.state?.rig?.id;
  const curName = target?.name ?? S.state?.rig?.name ?? '';
  if (!id) return;
  let renamed;
  const c = await modal(`Rename “${curName}”`,
    'Enter a new name for this rig on the unit.',
    [{ label: 'Cancel' }, {
      label: 'Rename', primary: true,
      run: async (val) => { renamed = await post('/api/rig/rename', { id, name: val }); },
    }],
    { input: curName });
  if (c === 'Rename' && renamed) {
    toast2(`Renamed rig to “${renamed.name}”`);
    loadRigs();
    refresh();
  }
}

async function deleteRigModal(target) {
  const id = target?.id ?? S.state?.rig?.id;
  const name = target?.name ?? S.state?.rig?.name ?? '';
  if (!id) return;
  let info = { setlistCount: 0 };
  try { info = await (await fetch(`/api/rig/info?id=${encodeURIComponent(id)}`)).json(); } catch {}
  const warn = info.setlistCount > 0 ? ` It is currently in ${info.setlistCount} setlist${info.setlistCount === 1 ? '' : 's'}.` : '';
  const c = await modal(`Delete “${name}”?`,
    `This permanently deletes “${name}” from the unit and can’t be undone.${warn}`,
    [{ label: 'Cancel' }, {
      label: 'Delete', danger: true,
      run: () => post('/api/rig/delete', { id }),
    }]);
  if (c === 'Delete') {
    toast2(`Deleted “${name}”`);
    loadRigs();
    refresh();
  }
}

function downloadFile(url) {
  const a = document.createElement('a');
  a.href = url;
  a.download = '';
  document.body.append(a);
  a.click();
  a.remove();
}

async function showMissingResourcesModal(rigName, targetLabel, missing) {
  if (!missing?.length) return;
  const listText = missing.map((m) => `${m.block}: ${m.filePath}`).join('\n');
  const pathsOnly = [...new Set(missing.map((m) => m.filePath))].join('\n');
  const c = await modal(
    `Missing files on ${targetLabel}`,
    `“${rigName}” references ${missing.length} resource file${missing.length === 1 ? '' : 's'} not found on ${targetLabel}. HeadRush’s web API cannot upload binary files, so transfer these via USB Transfer Mode, Dropbox, or TONE3000:\n\n${listText}`,
    [
      { label: 'Copy file paths', run: async () => { await navigator.clipboard?.writeText(pathsOnly); } },
      { label: 'OK', primary: true },
    ],
  );
  if (c === 'Copy file paths') toast2('Copied missing resource paths to clipboard');
}

async function handleImportRigFile(file) {
  if (!file) return;
  let snapshot;
  try { snapshot = JSON.parse(await file.text()); }
  catch { return toast('Could not parse JSON file'); }
  if (snapshot?.format !== 'headrush-rig-snapshot/v1') {
    return toast('Unsupported file format (expected a .hr-rig.json snapshot exported by HeadRush Control)');
  }
  let res = null;
  const c = await modal(`Import “${snapshot.rig?.name ?? file.name}”?`,
    'Loads the snapshot’s routing, blocks, parameters, and tempo into the current live edit buffer. Nothing is saved until you click Save or Save as….',
    [{ label: 'Cancel' }, {
      label: 'Import into buffer', primary: true,
      run: async () => { res = await post('/api/rig/import', { snapshot }); },
    }]);
  if (c === 'Import into buffer') {
    toast2(`Imported “${snapshot.rig?.name ?? file.name}” — click Save or Save as… to keep it`);
    refresh();
    if (res?.missingResources?.length) {
      await showMissingResourcesModal(snapshot.rig?.name ?? file.name, S.state?.capabilities?.modelName || 'this unit', res.missingResources);
    }
  }
}

let discoveredUnits = [];
let currentDeviceInfo = null;

function otherOnlineUnits() {
  return discoveredUnits.filter((u) => {
    if (!currentDeviceInfo?.host) return true;
    return u.host !== currentDeviceInfo.host && u.hostName !== currentDeviceInfo.hostName;
  });
}

function syncTransferMenuButton() {
  const btn = $('#actTransferRig');
  const syncBtn = $('#actSyncUnits');
  const others = otherOnlineUnits();
  if (btn) {
    btn.hidden = others.length === 0;
    if (others.length === 1) {
      btn.textContent = `Send rig to ${others[0].shortName || others[0].hostName}…`;
    } else if (others.length > 1) {
      btn.textContent = 'Send rig to other unit…';
    }
  }
  if (syncBtn) syncBtn.hidden = discoveredUnits.length < 2;
}

async function transferRigModal() {
  const others = otherOnlineUnits();
  if (!others.length) return toast('No other HeadRush unit is online on your Wi-Fi');
  const dest = others[0];
  const targetHost = dest.hostName || dest.host;
  const rigName = S.state?.rig?.name ?? 'current rig';
  let result = null;
  const runTransfer = async (switchToTarget) => {
    result = await post('/api/rig/transfer', { targetHost, switchToTarget });
  };
  const c = await modal(
    `Send “${rigName}” to ${dest.modelName || targetHost}?`,
    `Copies routing, blocks, parameters, color, and tempo into ${dest.shortName || targetHost}’s live edit buffer. Nothing is saved on disk until you click Save or Save as….`,
    [
      { label: 'Cancel' },
      { label: 'Copy only', run: () => runTransfer(false) },
      { label: `Copy & switch to ${dest.shortName || 'unit'}`, primary: true, run: () => runTransfer(true) },
    ],
  );
  if (c !== 'Cancel' && result) {
    const extra = result.skipped?.length ? ` (skipped unsupported: ${result.skipped.join(', ')})` : '';
    toast2(`Copied “${result.name}” (${result.blocks} blocks) to ${result.targetModel}${extra}`);
    if (result.missingResources?.length) {
      await showMissingResourcesModal(result.name, result.targetModel, result.missingResources);
    }
  }
}

$('#actNewRig').addEventListener('click', () => { $('#rigMenu').hidden = true; newRig(); });
$('#drawerNewRig').addEventListener('click', () => { closeDrawer(); newRig(); });
$('#actRenameRig').addEventListener('click', () => { $('#rigMenu').hidden = true; renameRigModal(); });
$('#actDeleteRig').addEventListener('click', () => { $('#rigMenu').hidden = true; deleteRigModal(); });
$('#actExportRig').addEventListener('click', () => { $('#rigMenu').hidden = true; downloadFile('/api/rig/export'); toast2('Exporting current rig snapshot…'); });
$('#actTransferRig').addEventListener('click', () => { $('#rigMenu').hidden = true; transferRigModal(); });
$('#actSyncUnits').addEventListener('click', () => {
  $('#rigMenu').hidden = true;
  S.browse = null;
  S.selected = null;
  assignCtrl.close();
  setlistMgr.close();
  settingsCtrl.close();
  $('#assignBtn').classList.remove('playing');
  $('#settingsBtn').classList.remove('playing');
  renderChain();
  syncCtrl.open();
});
$('#actBackupUnit').addEventListener('click', () => { $('#rigMenu').hidden = true; downloadFile('/api/backup'); toast2('Downloading full unit backup…'); });
$('#actImportRig').addEventListener('click', () => { $('#rigMenu').hidden = true; $('#importRigInput').value = ''; $('#importRigInput').click(); });
$('#importRigInput').addEventListener('change', (e) => handleImportRigFile(e.target.files?.[0]));

function openDrawer() { $('#drawer').hidden = false; $('#scrim').hidden = false; loadRigs(); $('#rigSearch').focus(); }
function closeDrawer() { $('#drawer').hidden = true; $('#scrim').hidden = true; }

$('#openRigs').addEventListener('click', openDrawer);
$('#closeRigs').addEventListener('click', closeDrawer);
$('#scrim').addEventListener('click', closeDrawer);
$('#prevRig').addEventListener('click', () => step(-1));
$('#nextRig').addEventListener('click', () => step(1));
$('#rigSearch').addEventListener('input', renderRigs);
$('#setlistSelect').addEventListener('change', (e) => {
  const id = e.target.value;
  switchRig(() => post('/api/setlist/load', { id, force: S.force })).then(loadRigs);
});
document.addEventListener('keydown', (e) => {
  if (document.getElementById('slotEqModal') || ($('#globalEqModal') && !$('#globalEqModal').hidden)) return;
  if (!$('#fileModal').hidden) { if (e.key === 'Escape') closeFileBrowser(); return; }
  if (!$('#uiLayoutModal').hidden) { if (e.key === 'Escape') closeUiLayoutModal(); return; }
  if (!$('#modal').hidden) return;
  if (e.key === 'Escape') {
    if (tunerState.on) { setTuner(false); return; }
    if (!$('#slotCtxMenu').hidden) { closeSlotCtxMenu(); return; }
    if (settingsCtrl.isOpen && $('#drawer').hidden) {
      settingsCtrl.close(); $('#settingsBtn').classList.remove('playing');
      $('#editor').replaceChildren(el('div', { class: 'empty' }, 'Select a block in the chain to edit it.'));
      return;
    }
    if (syncCtrl.isOpen && $('#drawer').hidden) {
      syncCtrl.close();
      $('#editor').replaceChildren(el('div', { class: 'empty' }, 'Select a block in the chain to edit it.'));
      return;
    }
    if (setlistMgr.isOpen && $('#drawer').hidden) {
      setlistMgr.close();
      $('#editor').replaceChildren(el('div', { class: 'empty' }, 'Select a block in the chain to edit it.'));
      return;
    }
    if (assignCtrl.isOpen && $('#drawer').hidden) {
      assignCtrl.close(); $('#assignBtn').classList.remove('playing');
      $('#editor').replaceChildren(el('div', { class: 'empty' }, 'Select a block in the chain to edit it.'));
      return;
    }
    if (S.browse && $('#drawer').hidden) return closeBrowser();
    return closeDrawer();
  }
  if (e.target.matches('input, select, textarea')) return;
  const selSlot = S.block ? S.state?.chain?.find((s) => s.path === S.block.path) : null;
  if ((e.metaKey || e.ctrlKey) && !e.altKey) {
    const k = e.key.toLowerCase();
    if (k === 'z') { e.preventDefault(); if (e.shiftKey) doRedo(); else doUndo(); return; }
    if (k === 'y' && !e.shiftKey) { e.preventDefault(); doRedo(); return; }
    if (k === 'c' && !e.shiftKey && selSlot && (window.getSelection()?.isCollapsed !== false)) {
      e.preventDefault(); copySlotBlock(selSlot.slot); return;
    }
    if (k === 'v' && S.clipboard) {
      e.preventDefault();
      if (S.browse && !e.shiftKey) pasteSlotBlock(S.browse.slot, 'replace');
      else pasteSlotBlock(selSlot?.slot ?? null, 'after');
      return;
    }
    if (k === 'd' && !e.shiftKey && selSlot) {
      e.preventDefault(); duplicateSlotBlock(selSlot.slot); return;
    }
    return;
  }
  if (e.altKey) return;
  if (e.key === 't' || e.key === 'T') { e.preventDefault(); setTuner(!tunerState.on); return; }
  if (e.key === '[' || e.key === ']') {
    const filled = (S.state?.chain ?? []).filter((s) => s.path);
    if (!filled.length) return;
    e.preventDefault();
    const idx = filled.findIndex((s) => s.name === S.selected);
    const next = idx < 0 ? (e.key === ']' ? 0 : filled.length - 1) : (idx + (e.key === ']' ? 1 : -1) + filled.length) % filled.length;
    select(filled[next].name);
    return;
  }
  if (e.key === ' ' && selSlot && !e.target.closest('button, a')) {
    e.preventDefault(); setOn(selSlot, !selSlot.on); return;
  }
  if (e.key === 'ArrowLeft') step(-1);
  if (e.key === 'ArrowRight') step(1);
});

// ---- Live updates -----------------------------------------------------------------------
let refreshTimer;
async function refresh() {
  const prevRigId = S.state?.rig?.id ?? null;
  const r = await fetch('/api/state');
  if (!r.ok) { toast('could not read the unit'); return; }
  S.state = await r.json();
  const rigChanged = prevRigId && S.state.rig?.id && S.state.rig.id !== prevRigId;
  // Footswitch badges: Toggle (FS#), Hold (FS#), Scene (S#), and HeadRush Control (HC# / HCS#) assignments per block.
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
    if (f.mode === 'toggle' || f.mode === 'hold') {
      const kind = f.mode === 'hold' ? 'Hold' : 'Toggle';
      addBadge(f.module, `FS${f.n}`, `FS${f.n} (${kind})`);
    } else if (f.mode === 'scene' && Array.isArray(f.sceneModules)) {
      const label = f.text ? `FS${f.n} (Scene: ${f.text})` : `FS${f.n} (Scene)`;
      for (const mod of f.sceneModules) addBadge(mod, `S${f.n}`, label);
    }
  }
  for (const h of hc?.switches ?? []) {
    if (h.mode === 'toggle' || h.mode === 'hold') {
      addBadge(h.module, `HC${h.n}`, `HC ${h.n} (${h.mode === 'hold' ? 'Hold' : 'Toggle'})`);
    } else if (h.mode === 'scene' && Array.isArray(h.sceneModules)) {
      const label = h.displayLabel ? `HC ${h.n} (Scene: ${h.displayLabel})` : `HC ${h.n} (Scene)`;
      for (const mod of h.sceneModules) addBadge(mod, `HCS${h.n}`, label);
    }
  }
  renderHeader();
  if (rigChanged || (S.selected && !IO_NAMES.includes(S.selected) && !S.state.chain.some((s) => s.name === S.selected))) {
    closeSlotEqModal();
    S.selected = null;
    S.block = null;
    if (!assignCtrl.isOpen && !settingsCtrl.isOpen && !setlistMgr.isOpen && !syncCtrl.isOpen && !S.browse) {
      $('#editor').replaceChildren(el('div', { class: 'empty' }, 'Select a block in the chain to edit it.'));
    }
  }
  if (S.browse) {
    // Keep the browser open unless its slot changed underneath it.
    const now = S.state.chain.find((s) => s.slot === S.browse.slot && s.path) ?? null;
    if ((now?.name ?? null) !== (S.browse.current?.name ?? null)) {
      S.browse = null;
      if (!S.selected) $('#editor').replaceChildren(el('div', { class: 'empty' }, 'Select a block in the chain to edit it.'));
    }
  }
  renderChain();
  if (assignCtrl.isOpen) assignCtrl.refreshSoon();
  else if (settingsCtrl.isOpen) settingsCtrl.refreshSoon();
  else if (!setlistMgr.isOpen && !syncCtrl.isOpen && !S.browse && S.selected) select(S.selected, { force: true });
}
let reselectTimer;
const reselectSoon = () => { clearTimeout(reselectTimer); reselectTimer = setTimeout(() => { if (S.selected && !S.browse) select(S.selected, { force: true }); }, 150); };
const refreshSoon = () => { clearTimeout(refreshTimer); refreshTimer = setTimeout(refresh, 250); };
let rigsTimer;
const loadRigsSoon = () => { clearTimeout(rigsTimer); rigsTimer = setTimeout(loadRigs, 250); };

function onChange({ path, prop, value }) {
  if (!S.state) return;
  if (path === '/Evil/API/Rigs') {
    if (prop === 'dirty') { S.state.rig.dirty = value; renderHeader(); }
    if (prop === 'loadedColor') { S.state.rig.color = value; renderHeader(); loadRigsSoon(); }
    if (prop === 'loadedID' || prop === 'loadedName') refreshSoon();
    if (['loadedID', 'loadedSrID', 'RigIds', 'RigColors', 'AllRigNames'].includes(prop)) loadRigsSoon();
    return;
  }
  if (path === '/Evil/API/Setlists') return loadRigsSoon();
  if (path === '/Evil/API/RigSaveDialog' && prop === 'displayDialog') {
    if (value) unitSaveDialog(); else if (dialogOpen) { closeModal(); dialogOpen = false; }
    return;
  }
  if (path === '/Evil/Engine/Patch/Chain' && (prop.startsWith('ModuleType') || prop === 'Routing')) return refreshSoon();
  if (path === '/Evil/Engine/FootSwitch') {
    assignCtrl.onFootSwitchChange(prop, value);
    if (/^(Module|ModeNew|SceneNumberOfStates)\d+$/.test(prop) || /^(State2)?Scene\d+(_\d+_Mode|Slot\d+Preset)$/.test(prop)) {
      return refreshSoon();
    }
    return;
  }
  if (path.startsWith('/Evil/Engine/Settings/')) {
    settingsCtrl.refreshSoon();
    if (path === '/Evil/Engine/Settings/Midi') assignCtrl.refreshSoon();
    return;
  }
  if (path === '/Evil/Engine/Pedal1' || path === '/Evil/Engine/Pedal2') {
    if (!/^ModuleList\d+$/.test(prop)) assignCtrl.refreshSoon();
    return;
  }
  if (path === '/Evil/Engine/MIDIOutCtrl' || (path === '/Evil/Engine/Patch/Rig' && (prop === 'ExtAmp' || prop === 'MIDIOut'))) {
    assignCtrl.refreshSoon();
    return;
  }
  if (path === '/Evil/Engine/GlobalEQMain' || path === '/Evil/Engine/GlobalEQAmp') { eqPanel.onChange(path, prop, value); return; }
  if (path === '/Evil/Engine/Mic' || path === '/Evil/Engine/MicDryOut') { micPanel.onChange(path, prop, value); return; }
  if (path === '/Evil/Engine/Patch/Chain' && prop === 'DoubleSwitch') {
    S.state.doubleSwitch = value === true;
    if (S.block?.dual) {
      const side = value === true ? 1 : 0;
      if (S.block.dual.activeSide !== side) {
        S.block.dual.activeSide = side;
        if (S.block.dual.enabled && S.block.dual.mode) renderEditor();
      }
    }
    return;
  }
  if (prop === 'Doubling') {
    const slot = S.state.chain.find((s) => s.path === path);
    if (slot) { slot.doubling = value === true; renderChain(); }
    if (S.block?.path === path && !editedRecently(path, 'Doubling')) return reselectSoon();
  }
  if (prop === 'DoubleMode' && S.block?.path === path && !editedRecently(path, 'DoubleMode')) {
    return reselectSoon();
  }
  if (path === '/Evil/Engine/AudioCtrl/Input' && prop === 'TunerOn') {
    tunerState.on = !!value;
    if (value) fetch('/api/tuner').then((r) => r.json()).then((t) => { Object.assign(tunerState, t); renderTuner(); }).catch(() => {});
    renderTuner();
    return;
  }
  if (path === '/Evil/Engine/FFTCtrl') { tunerState[prop] = value; renderTuner(); return; }
  if (path === '/Evil/Engine/Tempo' && prop === 'Tempo') {
    S.state.tempo.real = 30 + 210 * value; // Tempo range is 30-240 BPM, linear
    tempoPanel.syncBpm(S.state.tempo.real);
    return renderHeader();
  }
  if (path === '/Evil/Engine/DrumsCtrl') { drumsPanel.onChange(prop, value); return; }
  if (prop === 'On') {
    const slot = S.state.chain.find((s) => s.path === path);
    if (slot && !editedRecently(path, 'On')) { slot.on = !!value; syncChainSlotOn(slot); }
  }
  // The unit hides and shows controls by rewriting the block's labels (e.g. flipping Sync
  // swaps the ms knob for a note value), so rebuild the editor when they change.
  if (S.block?.path === path && (prop === 'labels' || prop === 'order')) return reselectSoon();
  if (S.block?.path === path && !editedRecently(path, prop)) {
    if (prop === 'On') { S.block.on = !!value; renderBypass(); }
    else if (prop === 'PresetName') {
      S.block.preset = value;
      const gA = S.block.groups?.find((g) => g.side === 0);
      if (gA) gA.preset = value;
      renderEditor();
    } else if (prop === 'PresetName2' && S.block.dual) {
      S.block.dual.preset2 = value;
      const gB = S.block.groups?.find((g) => g.side === 1);
      if (gB) gB.preset = value;
      renderEditor();
    }
    else S.controls.get(prop)?.(value);
  }
}

const notify = (msg, ok) => (ok ? toast2(msg) : toast(msg));
const connPanel = initConnectionPanel({ button: $('#conn'), toast: notify, defaultQr: 'perform' });
const tempoPanel = initTempoPanel({ button: $('#tempoBtn'), getBpm: () => S.state?.tempo?.real, toast: notify });
const drumsPanel = initDrumsPanel({ button: $('#drumsBtn'), toast: notify });
const eqPanel = initGlobalEqModal({ button: $('#eqBtn'), toast: notify });
const micPanel = initMicPanel({ button: $('#micBtn'), toast: notify });
const assignCtrl = createAssignController({
  container: $('#editor'),
  presetCache,
  modal,
  toast: notify,
  onClose: () => {
    $('#assignBtn').classList.remove('playing');
    if (S.selected) select(S.selected, { force: true });
    else $('#editor').replaceChildren(el('div', { class: 'empty' }, 'Select a block in the chain to edit it.'));
  },
});
const setlistMgr = createSetlistManager({
  container: $('#editor'),
  modal,
  toast: notify,
  onSwitchSetlist: (id) => switchRig(() => post('/api/setlist/load', { id, force: S.force })).then(loadRigs),
  onRigsChanged: () => loadRigs(),
  onClose: () => {
    if (S.selected) select(S.selected, { force: true });
    else $('#editor').replaceChildren(el('div', { class: 'empty' }, 'Select a block in the chain to edit it.'));
  },
});
const settingsCtrl = createSettingsController({
  container: $('#editor'),
  toast: notify,
  onClose: () => {
    $('#settingsBtn').classList.remove('playing');
    if (S.selected) select(S.selected, { force: true });
    else $('#editor').replaceChildren(el('div', { class: 'empty' }, 'Select a block in the chain to edit it.'));
  },
});
const syncCtrl = createSyncController({
  container: $('#editor'),
  modal,
  toast: notify,
  onDone: () => loadRigs(),
  onClose: () => {
    if (S.selected) select(S.selected, { force: true });
    else $('#editor').replaceChildren(el('div', { class: 'empty' }, 'Select a block in the chain to edit it.'));
  },
});
$('#settingsBtn').addEventListener('click', () => {
  if (settingsCtrl.isOpen) {
    settingsCtrl.close();
    $('#settingsBtn').classList.remove('playing');
    if (S.selected) select(S.selected, { force: true });
    else $('#editor').replaceChildren(el('div', { class: 'empty' }, 'Select a block in the chain to edit it.'));
  } else {
    S.browse = null;
    S.selected = null;
    assignCtrl.close();
    setlistMgr.close();
    syncCtrl.close();
    $('#assignBtn').classList.remove('playing');
    renderChain();
    $('#settingsBtn').classList.add('playing');
    settingsCtrl.open();
  }
});
$('#manageSetlists').addEventListener('click', () => {
  closeDrawer();
  S.browse = null;
  S.selected = null;
  assignCtrl.close();
  settingsCtrl.close();
  syncCtrl.close();
  $('#assignBtn').classList.remove('playing');
  $('#settingsBtn').classList.remove('playing');
  renderChain();
  setlistMgr.open();
});
$('#assignBtn').addEventListener('click', () => {
  if (assignCtrl.isOpen) {
    assignCtrl.close();
    $('#assignBtn').classList.remove('playing');
    if (S.selected) select(S.selected, { force: true });
    else $('#editor').replaceChildren(el('div', { class: 'empty' }, 'Select a block in the chain to edit it.'));
  } else {
    S.browse = null;
    S.selected = null;
    setlistMgr.close();
    settingsCtrl.close();
    syncCtrl.close();
    $('#settingsBtn').classList.remove('playing');
    renderChain();
    $('#assignBtn').classList.add('playing');
    assignCtrl.open();
  }
});

let lastDeviceHost = null;
function connect() {
  const es = new EventSource('/events');
  es.addEventListener('change', (e) => onChange(JSON.parse(e.data)));
  es.addEventListener('structure', refreshSoon);
  es.addEventListener('edited', (e) => { S.edited = JSON.parse(e.data).edited; if (S.state) renderHeader(); });
  es.addEventListener('history', (e) => { S.history = JSON.parse(e.data); renderHistoryControls(); });
  es.addEventListener('units', (e) => {
    discoveredUnits = JSON.parse(e.data);
    connPanel.onUnitsEvent(discoveredUnits);
    syncTransferMenuButton();
  });
  es.addEventListener('hotspot', (e) => connPanel.onHotspotEvent(JSON.parse(e.data)));
  es.addEventListener('hc_switches', (e) => { assignCtrl.onHcSwitchesChange(JSON.parse(e.data)); refreshSoon(); });
  es.addEventListener('device', (e) => {
    const d = JSON.parse(e.data);
    currentDeviceInfo = d;
    connPanel.onDeviceEvent(d);
    syncTransferMenuButton();
    if (d.connected) {
      const switched = lastDeviceHost && d.host && d.host !== lastDeviceHost;
      lastDeviceHost = d.host || lastDeviceHost;
      if (switched) {
        S.selected = null;
        S.block = null;
        S.browse = null;
        presetCache.clear();
        if (!assignCtrl.isOpen && !settingsCtrl.isOpen && !setlistMgr.isOpen) {
          $('#editor').replaceChildren(el('div', { class: 'empty' }, 'Select a block in the chain to edit it.'));
        }
      }
      refresh(); loadRigs(); drumsPanel.reload(); eqPanel.reload(); micPanel.reload();
    }
  });
  es.onerror = () => { $('#conn').className = 'conn off'; $('#connText').textContent = 'Bridge offline'; };
}

fetch('/api/tuner').then((r) => r.json()).then((t) => { Object.assign(tunerState, t); renderTuner(); }).catch(() => {});
fetch('/api/block/clipboard').then((r) => r.json()).then((d) => { S.clipboard = d.clipboard ?? null; }).catch(() => {});
refresh();
loadRigs();
connect();
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') { refresh(); loadRigs(); }
});
