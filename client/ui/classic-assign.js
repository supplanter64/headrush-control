// Clean-room recreation of the HeadRush Hardware Assign workflow & layered forms
// (Main Pedalboard Grid + Footswitch Assignment + Layered Scene Editor + MIDI Out Messages + Pedal Assignment).
import { catInfo } from './chain.js';
import { renderHcSwitchesSection } from './hc-editor.js';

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

// HeadRush hardware LED / tile color palette mapped cleanly for readable dark-mode cards
const TILE_COLORS = {
  Off: '#2b2d38',
  Green: '#2eb86f',
  'Dark Green': '#46a346',
  Yellow: '#d2aa2d',
  Orange: '#c96f32',
  Red: '#b83737',
  Pink: '#b84290',
  Purple: '#6432b8',
  Blue: '#2e55b8',
  'Light Blue': '#3c8db8',
  White: '#9ba1ad',
  Grey: '#5b606b',
  Turquoise: '#259d93',
  Black: '#2b2d38',
};

// 9 primary Rig / Scene palette indices matching the unit's 9-swatch strip
const SWATCH_INDICES = [
  [1, 'Green', '#2eb86f'],
  [2, 'Lime', '#68b82e'],
  [3, 'Yellow', '#d9b533'],
  [4, 'Orange', '#d97b33'],
  [5, 'Red', '#c93c3c'],
  [6, 'Magenta', '#cc49a8'],
  [7, 'Purple', '#6e3cd9'],
  [8, 'Blue', '#325cd9'],
  [12, 'Cyan', '#39a7bd'],
];

const MODE_LABELS = ['LATCH', 'HOLD', 'SCENE'];
const EXT_AMP_RIG = ['NONE', 'TIP', 'RING', 'BOTH'];
const EXT_AMP_SCENE = ['NO CHANGE', 'NONE', 'TIP', 'RING', 'BOTH'];
const SCENE_SLOT_MODES = ['NO CHANGE', 'ON', 'OFF'];

const PEDAL_SVG = `<svg viewBox="0 0 84 190" class="ha-pedal-svg" aria-hidden="true">
  <rect x="6" y="6" width="72" height="178" rx="10" fill="#14141b" stroke="#3c3d4d" stroke-width="2"/>
  <rect x="14" y="16" width="56" height="158" rx="6" fill="#232430" stroke="#4c4e60" stroke-width="1.5"/>
  <rect x="20" y="24" width="44" height="106" rx="4" fill="#171821" stroke="#313342" stroke-width="1"/>
  <path d="M26 36h32M26 48h32M26 60h32M26 72h32M26 84h32M26 96h32M26 108h32" stroke="#2d2f3e" stroke-width="2" stroke-linecap="round"/>
  <circle cx="42" cy="152" r="11" fill="#181922" stroke="#5c5e72" stroke-width="2"/>
  <circle cx="42" cy="152" r="4" fill="#10d69a" opacity="0.8"/>
</svg>`;

export function createClassicAssignController({ container, presetCache, getChain, modal, toast, onRigChanged }) {
  const st = {
    open: false,
    data: null,
    extAmp: null,
    midi: null,
    hc: { rig: '', switches: [] },
    hcSceneTabs: new Map(),
    pedalNum: 1,
    editingLabelN: null,
    labelDraft: '',
    // Active stacked layer: null | { kind: 'fsPick', n, activeMod } | { kind: 'scene', n, stateIdx: 1|2 } | { kind: 'pedalPick', pedalNum, slotIdx, activeMod } | { kind: 'midi', target: 'rig' | { kind: 'scene', n, stateIdx } }
    layer: null,
    opsCache: new Map(),
    paramsCache: new Map(),
    midiTab: 1,
    dragFrom: null,
  };

  let reloadTimer = null;
  let lastLocalSave = 0;
  let pendingRefresh = false;

  const isInteracting = () => {
    if (st.editingLabelN !== null) return true;
    if (st.layer && ['fsPick', 'pedalPick', 'midi'].includes(st.layer.kind)) return true;
    const a = document.activeElement;
    return !!(a && container.contains(a) && a.matches('input, select, textarea'));
  };

  async function load() {
    const [r, ea, md, hc] = await Promise.all([
      fetch('/api/assign'),
      fetch('/api/extamp').then((x) => (x.ok ? x.json() : { available: false })).catch(() => ({ available: false })),
      fetch('/api/midi').then((x) => (x.ok ? x.json() : null)).catch(() => null),
      fetch('/api/hc-switches').then((x) => (x.ok ? x.json() : { rig: '', switches: [] })).catch(() => ({ rig: '', switches: [] })),
    ]);
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? 'Could not load hardware assignments');
    st.data = await r.json();
    st.extAmp = ea;
    st.midi = md;
    st.hc = hc;
    if (st.open) render();
  }

  async function open() {
    st.open = true;
    st.layer = null;
    st.editingLabelN = null;
    container.replaceChildren(el('div', { class: 'hr-empty-state' }, 'Loading Hardware Assign…'));
    try { await load(); }
    catch (e) { toast(e.message); container.replaceChildren(el('div', { class: 'hr-empty-state' }, e.message)); }
  }

  function close() {
    st.open = false;
    st.layer = null;
    st.editingLabelN = null;
  }

  function closeLayer() {
    if (!st.layer) return false;
    // If MIDI layer was opened from Scene layer, return cleanly to Scene layer!
    if (st.layer.kind === 'midi' && st.layer.returnLayer) {
      st.layer = st.layer.returnLayer;
      render();
      return true;
    }
    st.layer = null;
    render();
    if (pendingRefresh) {
      pendingRefresh = false;
      refreshSoon();
    }
    return true;
  }

  async function saveFs(n, props, createState2 = false) {
    lastLocalSave = performance.now();
    try {
      const updated = await post('/api/assign/footswitch', { n, props, createState2 });
      if (st.data) st.data.switches[n - 1] = updated;
      if (st.open) render();
    } catch (e) { toast(e.message); }
  }

  async function moveFs(from, to) {
    if (!from || !to || from === to) return;
    lastLocalSave = performance.now();
    try {
      st.data = await post('/api/assign/footswitch/move', { from, to });
      toast(`Swapped FS ${from} ↔ FS ${to}`, true);
      if (st.open) render();
    } catch (e) { toast(e.message); }
  }

  async function savePedal(num, props) {
    lastLocalSave = performance.now();
    try {
      const updated = await post('/api/assign/pedal', { pedal: num, props });
      if (st.data) st.data.pedals[num - 1] = updated;
      if (st.open) render();
    } catch (e) { toast(e.message); }
  }

  async function saveRigAssign(body) {
    lastLocalSave = performance.now();
    try {
      st.data = await post('/api/assign/rig', body);
      onRigChanged?.();
      if (st.open) render();
    } catch (e) { toast(e.message); }
  }

  async function fetchFsOps(n, mod) {
    const key = `${n}:${mod}`;
    if (st.opsCache.has(key)) return st.opsCache.get(key);
    const r = await fetch(`/api/assign/footswitch/ops?n=${n}&module=${encodeURIComponent(mod)}`);
    const j = r.ok ? await r.json() : { operations: [] };
    st.opsCache.set(key, j.operations ?? []);
    return j.operations ?? [];
  }

  async function fetchPedalParams(pedalNum, slotIdx, mod) {
    const key = `${pedalNum}:${slotIdx}:${mod}`;
    if (st.paramsCache.has(key)) return st.paramsCache.get(key);
    const r = await fetch(`/api/assign/pedal/params?pedal=${pedalNum}&slot=${slotIdx}&module=${encodeURIComponent(mod)}`);
    const j = r.ok ? await r.json() : { params: [] };
    st.paramsCache.set(key, j.params ?? []);
    return j.params ?? [];
  }

  async function ensureBlockPresets(blockName) {
    const base = blockName.replace(/ 2$/, '');
    if (presetCache.has(base)) return presetCache.get(base);
    try {
      const r = await fetch(`/api/presets?model=${encodeURIComponent(base)}`);
      const list = r.ok ? (await r.json()).presets ?? [] : [];
      presetCache.set(base, list);
      return list;
    } catch { return []; }
  }

  // ---- Layer 1: Main Hardware Assign View -----------------------------------------------
  function renderTopStrip() {
    const rig = st.data?.rig ?? { tempoFromMaster: true, liveBpm: 120, fixedBpm: 120, progMidiCC: -1, extAmp: 0, midiOut: '--' };
    const isCurrent = rig.tempoFromMaster !== false;

    const bpmWidget = isCurrent
      ? el('span', { class: 'ha-bpm-readout' }, `${(rig.liveBpm ?? 120).toFixed(2)} BPM`)
      : (() => {
        const inp = el('input', {
          type: 'number',
          class: 'ha-bpm-input',
          min: '30',
          max: '240',
          step: '1',
          value: String(Math.round(rig.fixedBpm ?? 120)),
          onchange: () => {
            const v = parseFloat(inp.value);
            if (Number.isFinite(v)) saveRigAssign({ fixedBpm: Math.max(30, Math.min(240, v)) });
          },
        });
        return el('span', { class: 'ha-bpm-fixed' }, inp, el('span', { class: 'ha-bpm-unit' }, 'BPM'));
      })();

    const progSel = el('select', {
      class: 'ha-top-select',
      'aria-label': 'MIDI Program Change',
      onchange: () => saveRigAssign({ progMidiCC: Number(progSel.value) }),
    },
      el('option', { value: '-1' }, '-'),
      ...Array.from({ length: 128 }, (_, i) => el('option', { value: String(i) }, String(i + 1))));
    progSel.value = String(rig.progMidiCC ?? -1);

    const midiOutLabel = st.midi?.rigMidiOut || rig.midiOut || '--';
    const midiBtn = el('button', {
      type: 'button',
      class: 'ha-top-btn',
      title: 'Configure MIDI Out messages sent when loading this rig',
      onclick: () => { st.layer = { kind: 'midi', target: 'rig' }; render(); },
    }, midiOutLabel);

    const hasExtAmp = !!st.extAmp?.available;
    const curExt = st.extAmp?.rigDefault ?? rig.extAmp ?? 0;
    const extBtn = hasExtAmp ? el('button', {
      type: 'button',
      class: `ha-top-btn ${curExt ? 'lit' : ''}`,
      title: 'Click to cycle External Amp relay state on rig load (NONE → TIP → RING → BOTH)',
      onclick: async () => {
        const next = (curExt + 1) % 4;
        try {
          st.extAmp = await post('/api/extamp', { rigDefault: next });
          if (st.data?.rig) st.data.rig.extAmp = next;
          render();
        } catch (e) { toast(e.message); }
      },
    }, EXT_AMP_RIG[curExt] ?? 'NONE') : null;

    return el('div', { class: 'ha-top-strip' },
      el('div', { class: 'ha-top-item' },
        el('span', { class: 'ha-top-lbl' }, 'TEMPO'),
        el('div', { class: 'ha-tempo-row' },
          el('div', { class: 'ha-seg', role: 'radiogroup', 'aria-label': 'Tempo mode' },
            el('button', { type: 'button', class: isCurrent ? 'active' : '', onclick: () => !isCurrent && saveRigAssign({ tempoFromMaster: true }) }, 'Current'),
            el('button', { type: 'button', class: !isCurrent ? 'active' : '', onclick: () => isCurrent && saveRigAssign({ tempoFromMaster: false }) }, 'Fixed')),
          bpmWidget)),
      el('div', { class: 'ha-top-item' }, el('span', { class: 'ha-top-lbl' }, 'MIDI PROG'), progSel),
      el('div', { class: 'ha-top-item' }, el('span', { class: 'ha-top-lbl' }, 'MIDI SEND'), midiBtn),
      extBtn ? el('div', { class: 'ha-top-item' }, el('span', { class: 'ha-top-lbl' }, 'EXT AMP'), extBtn) : null);
  }

  function renderFsTile(sw) {
    const isScene = sw.mode === 2;
    const isAssigned = isScene || (sw.module && sw.module !== 'Unassigned');

    if (!isAssigned) {
      const empty = el('button', {
        type: 'button',
        class: 'ha-fs-tile empty',
        'data-fs': String(sw.n),
        title: `Footswitch ${sw.n} — click to assign`,
        onclick: () => openFsPicker(sw.n),
      },
        el('span', { class: 'ha-fs-idx' }, String(sw.n)),
        el('span', { class: 'ha-fs-plus' }, '+'));
      wireTileDrop(empty, sw.n);
      return empty;
    }

    const colorHex = TILE_COLORS[sw.colourName] ?? (isScene ? '#2eb86f' : '#3a3d4d');
    const isEditingLabel = st.editingLabelN === sw.n;
    const scribble = (sw.userText || sw.text || sw.module || `FS ${sw.n}`).toUpperCase();
    const canEditLabel = sw.module !== 'Tempo';

    const tile = el('div', {
      class: `ha-fs-tile assigned ${isScene ? 'is-scene' : ''}`,
      style: `--tile:${colorHex}`,
      'data-fs': String(sw.n),
      draggable: isEditingLabel ? 'false' : 'true',
    });

    tile.addEventListener('dragstart', (e) => {
      st.dragFrom = sw.n;
      e.dataTransfer?.setData('text/plain', String(sw.n));
      tile.classList.add('dragging');
    });
    tile.addEventListener('dragend', () => { st.dragFrom = null; tile.classList.remove('dragging'); });
    wireTileDrop(tile, sw.n);

    // 1. Top Button: EDIT (for Scene) or Uppercase Module Name (for Toggle/Hold)
    const topBtn = isScene
      ? el('button', {
        type: 'button',
        class: 'ha-fs-edit-pill',
        title: `Edit Scene on Footswitch ${sw.n}`,
        onclick: () => openSceneEditor(sw.n),
      }, 'EDIT')
      : el('button', {
        type: 'button',
        class: 'ha-fs-mod-btn',
        title: `${sw.module}${sw.operation ? ` (${sw.operation})` : ''} — click to reassign`,
        onclick: () => openFsPicker(sw.n),
      }, (sw.module || 'Assign').toUpperCase());

    // 2. Middle Scribble-Strip Pill (inline 10-char editor on click)
    let midEl;
    let botEl;
    if (isEditingLabel) {
      const inp = el('input', {
        type: 'text',
        class: 'ha-fs-label-inp',
        maxlength: '10',
        value: st.labelDraft,
        'aria-label': `Footswitch ${sw.n} label`,
      });
      const commitLabel = () => {
        const next = inp.value.trim();
        st.editingLabelN = null;
        saveFs(sw.n, { [`UserFootSwitchText${sw.n}`]: next });
      };
      const cancelLabel = () => { st.editingLabelN = null; render(); };
      inp.addEventListener('keydown', (ke) => {
        if (ke.key === 'Enter') { ke.preventDefault(); commitLabel(); }
        else if (ke.key === 'Escape') { ke.preventDefault(); cancelLabel(); }
      });
      setTimeout(() => { inp.focus(); inp.select(); }, 10);
      midEl = inp;
      botEl = el('div', { class: 'ha-fs-confirm-row' },
        el('button', { type: 'button', class: 'ha-fs-mini-btn', title: 'Cancel', onclick: cancelLabel }, '×'),
        el('button', { type: 'button', class: 'ha-fs-mini-btn ok', title: 'Apply label', onclick: commitLabel }, '✓'));
    } else {
      midEl = el('button', {
        type: 'button',
        class: 'ha-fs-scribble',
        disabled: canEditLabel ? undefined : '',
        title: canEditLabel ? 'Click to rename scribble strip (up to 10 chars)' : 'Fixed label',
        onclick: () => {
          st.editingLabelN = sw.n;
          st.labelDraft = sw.userText || sw.text || '';
          render();
        },
      }, scribble);

      botEl = el('button', {
        type: 'button',
        class: 'ha-fs-mode-pill',
        title: 'Click to cycle mode (LATCH → HOLD → SCENE)',
        onclick: () => {
          const nextMode = (sw.mode + 1) % 3;
          saveFs(sw.n, { [`ModeNew${sw.n}`]: nextMode });
        },
      }, MODE_LABELS[sw.mode] ?? 'LATCH');
    }

    tile.append(el('span', { class: 'ha-fs-idx' }, String(sw.n)), topBtn, midEl, botEl);
    return tile;
  }

  function wireTileDrop(node, targetN) {
    node.addEventListener('dragover', (e) => {
      if (st.dragFrom && st.dragFrom !== targetN) { e.preventDefault(); node.classList.add('drag-over'); }
    });
    node.addEventListener('dragleave', () => node.classList.remove('drag-over'));
    node.addEventListener('drop', (e) => {
      e.preventDefault();
      node.classList.remove('drag-over');
      if (st.dragFrom && st.dragFrom !== targetN) moveFs(st.dragFrom, targetN);
      st.dragFrom = null;
    });
  }

  function renderRigColorStrip() {
    const curColor = st.data?.rig?.color ?? 0;
    return el('div', { class: 'ha-color-strip', role: 'listbox', 'aria-label': 'Rig color' },
      ...SWATCH_INDICES.map(([idx, name, hex]) => el('button', {
        type: 'button',
        class: `ha-swatch ${curColor === idx ? 'active' : ''}`,
        style: `background:${hex}`,
        title: `Rig color: ${name}`,
        'aria-label': `Rig color ${name}`,
        onclick: async () => {
          try {
            await post('/api/rig/color', { color: idx });
            if (st.data?.rig) st.data.rig.color = idx;
            onRigChanged?.();
            render();
          } catch (e) { toast(e.message); }
        },
      })));
  }

  function renderPedalPanel() {
    const p = st.data?.pedals?.[st.pedalNum - 1];
    if (!p) return null;
    const isPedal1 = st.pedalNum === 1;
    const modeIdx = p.mode ?? 0; // 0 Classic, 1 Advanced, 2 Auto-Engage
    const modes = p.modes ?? ['Classic', 'Advanced', 'Auto-Engage'];
    const activeSlots = isPedal1 ? (modeIdx === 0 ? 1 : modeIdx === 2 ? 2 : 4) : 4;

    // Pedal graphic + A/B bank buttons (on Pedal 1)
    const graphicWrap = el('div', { class: 'ha-pedal-graphic-col' });
    const pedalHead = el('div', { class: 'ha-pedal-switcher' },
      el('button', { type: 'button', class: st.pedalNum === 1 ? 'active' : '', onclick: () => { st.pedalNum = 1; render(); } }, 'P1'),
      el('button', { type: 'button', class: st.pedalNum === 2 ? 'active' : '', onclick: () => { st.pedalNum = 2; render(); } }, 'P2'));
    const graphic = el('div', { class: 'ha-pedal-art' });
    graphic.innerHTML = PEDAL_SVG;
    const abRow = isPedal1 && p.banks ? el('div', { class: 'ha-ab-row' },
      el('button', {
        type: 'button',
        class: `ha-ab-btn ${p.bank === 0 ? 'active' : ''}`,
        onclick: () => savePedal(1, { PedalAssignmentEdit: 0 }),
      }, 'A'),
      el('button', {
        type: 'button',
        class: `ha-ab-btn ${p.bank === 1 ? 'active' : ''}`,
        onclick: () => savePedal(1, { PedalAssignmentEdit: 1 }),
      }, 'B')) : null;
    graphicWrap.append(pedalHead, graphic, abRow);

    // Mode dropdown + 4 slot cards
    const modeSel = isPedal1 && p.modes ? el('select', {
      class: 'ha-pedal-mode-sel',
      'aria-label': 'Expression pedal mode',
      onchange: () => savePedal(1, { PedalMode: Number(modeSel.value) }),
    }, ...modes.map((m, i) => el('option', { value: String(i) }, `Mode: ${m}`))) : null;
    if (modeSel) modeSel.value = String(modeIdx);

    const slotsCol = el('div', { class: 'ha-pedal-slots' });
    if (modeSel) slotsCol.append(modeSel);

    for (let i = 0; i < 4; i++) {
      const slot = p.slots[i];
      const idx = i + 1;

      if (isPedal1 && modeIdx === 2 && i === 2) {
        // Auto-Engage Off Position
        const aeSel = el('select', {
          class: 'ha-pedal-mode-sel',
          onchange: () => savePedal(1, { AutoEngageMode: Number(aeSel.value) }),
        }, ...(p.autoEngageModes ?? ['TOE UP', 'TOE DOWN', 'STOP']).map((m, j) => el('option', { value: String(j) }, m)));
        aeSel.value = String(p.autoEngageMode ?? 0);
        slotsCol.append(el('div', { class: 'ha-pedal-ae-card' }, el('span', { class: 'ha-ae-lbl' }, 'Off Position'), aeSel));
        continue;
      }
      if (isPedal1 && modeIdx === 2 && i === 3) {
        // Auto-Engage Off Delay
        const ms = Math.round((p.autoEngageDelay ?? 0) * 5000);
        const valSpan = el('span', { class: 'ha-ae-val' }, `${ms} ms`);
        const rng = el('input', {
          type: 'range',
          class: 'hr-slider',
          min: '0',
          max: '1',
          step: '0.01',
          value: String(p.autoEngageDelay ?? 0),
        });
        rng.style.setProperty('--fill', `${((p.autoEngageDelay ?? 0) * 100).toFixed(0)}%`);
        rng.addEventListener('input', () => {
          const v = parseFloat(rng.value);
          rng.style.setProperty('--fill', `${(v * 100).toFixed(0)}%`);
          valSpan.textContent = `${Math.round(v * 5000)} ms`;
        });
        rng.addEventListener('change', () => savePedal(1, { AutoEngageDelay: parseFloat(rng.value) }));
        slotsCol.append(el('div', { class: 'ha-pedal-ae-card' },
          el('div', { style: 'display:flex;justify-content:space-between;width:100%;' }, el('span', { class: 'ha-ae-lbl' }, 'Off Delay'), valSpan),
          rng));
        continue;
      }

      if (idx > activeSlots) {
        slotsCol.append(el('div', { class: 'ha-pedal-slot inactive' }));
        continue;
      }

      const assigned = slot.module && slot.module !== 'Unassigned';
      if (!assigned) {
        slotsCol.append(el('button', {
          type: 'button',
          class: 'ha-pedal-slot empty',
          title: `Pedal ${st.pedalNum} Slot ${idx} — click to assign parameter`,
          onclick: () => openPedalPicker(st.pedalNum, idx),
        }, '+'));
        continue;
      }

      const accent = TILE_COLORS[slot.colour] ?? '#c93c3c';
      const minPct = Math.round((slot.min ?? 0) * 100);
      const maxPct = Math.round((slot.max ?? 1) * 100);
      const minInp = el('input', {
        type: 'number', class: 'ha-minmax-inp', min: '0', max: '100', value: String(minPct), 'aria-label': `Slot ${idx} Min`,
        onchange: () => savePedal(st.pedalNum, { [`Min${idx}`]: Math.max(0, Math.min(100, +minInp.value || 0)) / 100 }),
      });
      const maxInp = el('input', {
        type: 'number', class: 'ha-minmax-inp', min: '0', max: '100', value: String(maxPct), 'aria-label': `Slot ${idx} Max`,
        onchange: () => savePedal(st.pedalNum, { [`Max${idx}`]: Math.max(0, Math.min(100, +maxInp.value || 0)) / 100 }),
      });

      slotsCol.append(el('div', { class: 'ha-pedal-slot assigned', style: `--pclr:${accent}` },
        el('button', {
          type: 'button',
          class: 'ha-pedal-slot-btn',
          onclick: () => openPedalPicker(st.pedalNum, idx),
        },
          el('strong', {}, slot.module),
          el('span', {}, slot.param || 'Parameter')),
        el('div', { class: 'ha-minmax-pair' }, minInp, el('span', {}, '-'), maxInp)));
    }

    return el('div', { class: 'ha-pedal-panel' }, graphicWrap, slotsCol);
  }

  // ---- Layer 2: Footswitch Assignment (Two-Pane Cascading Picker) -----------------------
  async function openFsPicker(n) {
    const sw = st.data?.switches?.[n - 1];
    if (!sw) return;
    const initMod = sw.module && sw.module !== 'Unassigned' ? sw.module : null;
    st.layer = { kind: 'fsPick', n, activeMod: initMod };
    render();
    if (initMod) {
      await fetchFsOps(n, initMod);
      if (st.open && st.layer?.kind === 'fsPick' && st.layer.n === n) render();
    }
  }

  function renderFsPickerLayer() {
    const { n, activeMod } = st.layer;
    const sw = st.data?.switches?.[n - 1];
    if (!sw) return null;
    const mods = (sw.moduleList ?? ['Unassigned']).filter((m) => m !== 'Unassigned');
    const ops = activeMod ? st.opsCache.get(`${n}:${activeMod}`) : null;

    const leftPane = el('div', { class: 'ha-cascade-left' },
      el('button', {
        type: 'button',
        class: 'ha-cascade-item unassign',
        onclick: async () => {
          st.layer = null;
          await saveFs(n, { [`ModeNew${n}`]: 0, [`Module${n}`]: 'Unassigned', [`Operation${n}`]: '' });
        },
      }, el('span', {}, 'Unassigned'), el('span', { class: 'ha-cascade-x' }, '×')),
      ...mods.map((m) => el('button', {
        type: 'button',
        class: `ha-cascade-item ${activeMod === m ? 'active' : ''}`,
        onclick: async () => {
          st.layer = { kind: 'fsPick', n, activeMod: m };
          render();
          await fetchFsOps(n, m);
          if (st.open && st.layer?.kind === 'fsPick' && st.layer.activeMod === m) render();
        },
      }, el('span', {}, m), el('span', { class: 'ha-cascade-chev' }, '›'))));

    const rightPane = el('div', { class: 'ha-cascade-right' });
    if (!activeMod) {
      rightPane.append(el('div', { class: 'hr-empty-state' }, 'Select a block or function'));
    } else if (!ops) {
      rightPane.append(el('div', { class: 'hr-empty-state' }, 'Loading…'));
    } else if (!ops.length) {
      rightPane.append(el('button', {
        type: 'button',
        class: 'ha-cascade-item',
        onclick: async () => {
          st.layer = null;
          await saveFs(n, { [`ModeNew${n}`]: sw.mode === 2 ? 0 : sw.mode, [`Module${n}`]: activeMod });
        },
      }, el('span', {}, activeMod)));
    } else {
      for (const op of ops) {
        rightPane.append(el('button', {
          type: 'button',
          class: `ha-cascade-item ${sw.module === activeMod && sw.operation === op.label ? 'active' : ''}`,
          disabled: op.disabled ? '' : undefined,
          onclick: async () => {
            if (activeMod === 'MIDI Out' && /edit|new/i.test(op.label)) {
              await saveFs(n, { [`ModeNew${n}`]: 0, [`Module${n}`]: activeMod, [`Operation${n}`]: op.label });
              st.layer = { kind: 'midi', target: 'rig' };
              render();
              return;
            }
            st.layer = null;
            await saveFs(n, { [`ModeNew${n}`]: sw.mode === 2 ? 0 : sw.mode, [`Module${n}`]: activeMod, [`Operation${n}`]: op.label });
          },
        }, el('span', {}, op.label)));
      }
    }

    return buildStackedLayer(`Footswitch Assignment · FS ${n}`, el('div', { class: 'ha-cascade' }, leftPane, rightPane), 'ha-layer-cascade');
  }

  // ---- Layer 3: Layered Scene Editor (Exact 2×7 Block Grid Match!) ----------------------
  async function openSceneEditor(n) {
    st.layer = { kind: 'scene', n, stateIdx: 1 };
    render();
    // Preload presets for all blocks in the scene so dropdowns populate cleanly
    const sw = st.data?.switches?.[n - 1];
    const slots = sw?.scene1?.slots ?? [];
    await Promise.all(slots.map((s) => ensureBlockPresets(s.effect)));
    if (st.open && st.layer?.kind === 'scene' && st.layer.n === n) render();
  }

  function renderSceneLayer() {
    const { n, stateIdx } = st.layer;
    const sw = st.data?.switches?.[n - 1];
    if (!sw) return null;
    const hasState2 = (sw.states ?? 1) >= 2;
    const activeState = hasState2 && stateIdx === 2 ? 2 : 1;
    const prefix = activeState === 2 ? 'State2' : '';
    const scene = activeState === 2 ? sw.scene2 : sw.scene1;
    const titleName = (sw.userText || sw.text || `FS ${n}`).trim();

    // Build slot lookup (1..14) using chain categories for exact color-coded block cards!
    const chain = getChain?.() ?? [];
    const catByName = new Map(chain.filter((c) => c.path).map((c) => [c.name, c.category]));
    const slotMap = new Map((scene?.slots ?? []).map((s) => [s.slot, s]));

    // Top bar: Switch State [1] [2 ×] / [+]  +  9-swatch Scene Color Picker
    const state1Btn = el('button', {
      type: 'button',
      class: `ha-state-btn ${activeState === 1 ? 'active' : ''}`,
      onclick: () => { st.layer = { kind: 'scene', n, stateIdx: 1 }; render(); },
    }, '1');

    const state2Control = hasState2
      ? el('div', { class: 'ha-state2-wrap' },
        el('button', {
          type: 'button',
          class: `ha-state-btn ${activeState === 2 ? 'active' : ''}`,
          onclick: () => { st.layer = { kind: 'scene', n, stateIdx: 2 }; render(); },
        }, '2'),
        el('button', {
          type: 'button',
          class: 'ha-state2-del',
          title: 'Remove State 2 (return to 1-state scene)',
          onclick: async () => {
            st.layer = { kind: 'scene', n, stateIdx: 1 };
            await saveFs(n, { [`SceneNumberOfStates${n}`]: 1 });
          },
        }, '×'))
      : el('button', {
        type: 'button',
        class: 'ha-state-btn add',
        title: 'Add Switch State 2 (2-state toggling scene)',
        onclick: async () => {
          st.layer = { kind: 'scene', n, stateIdx: 2 };
          await saveFs(n, { [`SceneNumberOfStates${n}`]: 2 }, true);
        },
      }, '+');

    const colorPicker = el('div', { class: 'ha-scene-colors', role: 'listbox', 'aria-label': 'Scene color' },
      ...SWATCH_INDICES.map(([idx, name, hex]) => el('button', {
        type: 'button',
        class: `ha-swatch ${scene?.colour === idx ? 'active' : ''}`,
        style: `background:${hex}`,
        title: `Scene color: ${name}`,
        onclick: () => saveFs(n, { [`${prefix}MacroColour${n}`]: idx }),
      })));

    const topBar = el('div', { class: 'ha-scene-top' },
      el('div', { class: 'ha-scene-states' },
        el('span', { class: 'ha-scene-lbl' }, 'Switch State:'),
        state1Btn,
        state2Control),
      colorPicker);

    // 2×7 Signal-Chain Block Grid (all 14 slots!)
    const grid = el('div', { class: 'ha-scene-grid' });
    for (let s = 1; s <= 14; s++) {
      const entry = slotMap.get(s);
      if (!entry) {
        grid.append(el('div', { class: 'ha-scene-card empty' }));
        continue;
      }
      const cat = catByName.get(entry.effect) ?? '';
      const [, catHex] = catInfo(cat);
      const modeVal = entry.mode ?? 0; // 0 NO CHANGE, 1 ON, 2 OFF
      const presets = presetCache.get(entry.effect.replace(/ 2$/, '')) ?? [];

      const modeBtn = el('button', {
        type: 'button',
        class: `ha-scene-mode-btn m-${modeVal}`,
        title: 'Click to cycle: NO CHANGE → ON → OFF',
        onclick: () => saveFs(n, { [`${prefix}Scene${n}_${s}_Mode`]: (modeVal + 1) % 3 }),
      }, SCENE_SLOT_MODES[modeVal] ?? 'NO CHANGE');

      const presetSel = el('select', {
        class: 'ha-scene-preset-sel',
        'aria-label': `${entry.effect} preset`,
        onchange: () => saveFs(n, { [`${prefix}Scene${n}Slot${s}Preset`]: presetSel.value }),
      },
        el('option', { value: 'No Preset' }, 'No Preset'),
        ...presets.map((p) => el('option', { value: p }, p)));
      if (entry.preset && entry.preset !== 'No Preset' && !presets.includes(entry.preset)) {
        presetSel.append(el('option', { value: entry.preset }, entry.preset));
      }
      presetSel.value = entry.preset || 'No Preset';

      grid.append(el('div', { class: 'ha-scene-card filled', style: `--scard:${catHex}` },
        el('div', { class: 'ha-scene-card-name', title: entry.effect }, entry.effect),
        modeBtn,
        presetSel));
    }

    // Bottom Row (Ext Amp + MIDI Out cyan cards matching stock layout!)
    const hasExtAmp = !!st.extAmp?.available;
    const extVal = scene?.extAmp ?? 0;
    const midiVal = scene?.midiOut || '--';
    const bottomRow = el('div', { class: 'ha-scene-bottom' },
      el('div', { class: 'ha-scene-bot-spacer' }),
      el('div', { class: 'ha-scene-bot-spacer' }),
      hasExtAmp ? el('div', { class: 'ha-scene-cyan-card' },
        el('span', {}, 'Ext Amp'),
        el('button', {
          type: 'button',
          class: 'ha-scene-cyan-btn',
          onclick: () => saveFs(n, { [`${prefix}SceneExtAmp${n}`]: (extVal + 1) % 5 }),
        }, EXT_AMP_SCENE[extVal] ?? 'NO CHANGE')) : el('div', { class: 'ha-scene-bot-spacer' }),
      el('div', { class: 'ha-scene-cyan-card' },
        el('span', {}, 'MIDI Out'),
        el('button', {
          type: 'button',
          class: 'ha-scene-cyan-btn',
          onclick: () => {
            const ret = st.layer;
            st.layer = { kind: 'midi', target: { kind: 'scene', n, stateIdx: activeState }, returnLayer: ret };
            render();
          },
        }, midiVal)));

    return buildStackedLayer(`Scene: ${titleName}`, el('div', { class: 'ha-scene-body' }, topBar, grid, bottomRow), 'ha-layer-scene');
  }

  // ---- Layer 4: MIDI Out Messages -------------------------------------------------------
  function renderMidiLayer() {
    const md = st.midi;
    if (!md) return buildStackedLayer('MIDI Out Messages', el('div', { class: 'hr-empty-state' }, 'MIDI Out unavailable on this unit.'), 'ha-layer-midi');
    const types = md.types ?? ['None', 'Program Change', 'Control Change', 'Note-On', 'Note-Off'];
    const msg = md.messages?.[st.midiTab - 1] ?? { n: st.midiTab, type: 0, chan: 1, val1: 0, val2: 0, msb: -1, lsb: -1 };
    const isCustomPreset = !!md.preset;

    const saveMidi = async (payload) => {
      try { st.midi = await post('/api/midi', payload); render(); }
      catch (e) { toast(e.message); }
    };

    const presetSel = el('select', {
      class: 'ha-top-select',
      style: 'min-width:210px;',
      onchange: () => presetSel.value && saveMidi({ presetAction: 'load', preset: presetSel.value }),
    },
      el('option', { value: '' }, md.preset ? md.preset : '*NEW* Message Preset'),
      ...(md.presets ?? []).map((p) => el('option', { value: p }, p)));
    if (md.preset) presetSel.value = md.preset;

    const presetBar = el('div', { class: 'ha-midi-preset-bar' },
      el('span', { class: 'ha-top-lbl' }, 'Preset'),
      presetSel,
      el('button', {
        type: 'button', class: 'hr-btn', title: 'Save MIDI preset',
        onclick: () => modal('Save MIDI preset', 'Name for this MIDI Out preset:', [
          { label: 'Cancel' },
          { label: 'Save', primary: true, run: async (val) => { const p = val.trim(); if (!p) throw new Error('Enter a name'); await saveMidi({ presetAction: 'save', preset: p }); toast(`Saved MIDI preset “${p}”`, true); } },
        ], { input: md.preset || '' }),
      }, 'Save'),
      el('button', {
        type: 'button', class: 'hr-btn', disabled: !isCustomPreset ? '' : undefined,
        onclick: () => modal('Rename MIDI preset', `Rename “${md.preset}”:`, [
          { label: 'Cancel' },
          { label: 'Rename', primary: true, run: async (val) => { const p = val.trim(); if (!p) throw new Error('Enter a name'); await saveMidi({ presetAction: 'rename', preset: md.preset, newName: p }); } },
        ], { input: md.preset }),
      }, 'Rename'),
      el('button', {
        type: 'button', class: 'hr-btn hr-btn-danger', disabled: !isCustomPreset ? '' : undefined,
        onclick: () => modal('Delete MIDI preset', `Delete “${md.preset}”?`, [
          { label: 'Cancel' },
          { label: 'Delete', danger: true, run: () => saveMidi({ presetAction: 'delete', preset: md.preset }) },
        ]),
      }, 'Delete'));

    const tabs = el('div', { class: 'ha-midi-tabs' },
      ...[1, 2, 3, 4, 5].map((i) => el('button', {
        type: 'button',
        class: `ha-state-btn ${st.midiTab === i ? 'active' : ''}`,
        onclick: () => { st.midiTab = i; render(); },
      }, String(i))),
      el('button', {
        type: 'button',
        class: 'hr-btn',
        style: 'margin-left:auto;',
        onclick: async () => { await saveMidi({ action: 'test' }); toast('Sent MIDI test messages', true); },
      }, 'Test'));

    const n = msg.n;
    const typeSel = el('select', { class: 'ha-top-select', onchange: () => saveMidi({ messageProps: { [`Type${n}`]: +typeSel.value } }) },
      ...types.map((t, i) => el('option', { value: String(i) }, t)));
    typeSel.value = String(msg.type ?? 0);

    const numSel = (label, prop, min, max, cur, offLabel = null) => {
      const s = el('select', { class: 'ha-top-select', onchange: () => saveMidi({ messageProps: { [prop]: +s.value } }) });
      if (offLabel !== null) s.append(el('option', { value: '-1' }, offLabel));
      for (let v = min; v <= max; v++) s.append(el('option', { value: String(v) }, String(v)));
      s.value = String(cur ?? min);
      return el('div', { class: 'ha-midi-field' }, el('span', { class: 'ha-top-lbl' }, label), s);
    };

    const grid = el('div', { class: 'ha-midi-grid' },
      el('div', { class: 'ha-midi-field' }, el('span', { class: 'ha-top-lbl' }, 'Type'), typeSel));
    if (msg.type === 1) {
      grid.append(
        numSel('Channel', `Chan${n}`, 1, 16, msg.chan),
        numSel('MSB', `MSB${n}`, 0, 127, msg.msb, 'Off'),
        numSel('LSB', `LSB${n}`, 0, 127, msg.lsb, 'Off'),
        numSel('Prog', `Val1${n}`, 0, 127, msg.val1));
    } else if (msg.type === 2) {
      grid.append(
        numSel('Channel', `Chan${n}`, 1, 16, msg.chan),
        numSel('CC', `Val1${n}`, 0, 127, msg.val1),
        numSel('Value', `Val2${n}`, 0, 127, msg.val2));
    } else if (msg.type === 3 || msg.type === 4) {
      grid.append(
        numSel('Channel', `Chan${n}`, 1, 16, msg.chan),
        numSel('Note', `Val1${n}`, 0, 127, msg.val1),
        numSel('Velocity', `Val2${n}`, 0, 127, msg.val2));
    }

    const applyTarget = async (presetName) => {
      const target = st.layer.target;
      if (target === 'rig') {
        await saveMidi({ rigMidiOut: presetName });
        if (st.data?.rig) st.data.rig.midiOut = presetName;
      } else if (target?.kind === 'scene') {
        const pref = target.stateIdx === 2 ? 'State2' : '';
        await saveFs(target.n, { [`${pref}SceneMIDIOut${target.n}`]: presetName });
      }
      closeLayer();
    };

    const foot = el('div', { class: 'ha-midi-foot' },
      el('button', { type: 'button', class: 'hr-btn', onclick: closeLayer }, 'Cancel'),
      el('button', { type: 'button', class: 'hr-btn hr-btn-danger', onclick: () => applyTarget('--') }, 'Unassign'),
      el('button', {
        type: 'button',
        class: 'hr-btn hr-btn-save',
        disabled: !md.preset ? '' : undefined,
        title: md.preset ? `Assign “${md.preset}”` : 'Save or pick a MIDI preset first',
        onclick: () => md.preset && applyTarget(md.preset),
      }, 'Apply'));

    return buildStackedLayer('MIDI Out Messages', el('div', { class: 'ha-midi-body' }, presetBar, tabs, grid, foot), 'ha-layer-midi');
  }

  // ---- Layer 5: Pedal Assignment (Two-Pane Cascading Picker) ----------------------------
  async function openPedalPicker(pedalNum, slotIdx) {
    const p = st.data?.pedals?.[pedalNum - 1];
    const slot = p?.slots?.[slotIdx - 1];
    if (!slot) return;
    const initMod = slot.module && slot.module !== 'Unassigned' ? slot.module : null;
    st.layer = { kind: 'pedalPick', pedalNum, slotIdx, activeMod: initMod };
    render();
    if (initMod) {
      await fetchPedalParams(pedalNum, slotIdx, initMod);
      if (st.open && st.layer?.kind === 'pedalPick') render();
    }
  }

  function renderPedalPickerLayer() {
    const { pedalNum, slotIdx, activeMod } = st.layer;
    const p = st.data?.pedals?.[pedalNum - 1];
    const slot = p?.slots?.[slotIdx - 1];
    if (!slot) return null;
    const mods = (slot.moduleList ?? ['Unassigned']).filter((m) => m !== 'Unassigned');
    const params = activeMod ? st.paramsCache.get(`${pedalNum}:${slotIdx}:${activeMod}`) : null;

    const leftPane = el('div', { class: 'ha-cascade-left' },
      el('button', {
        type: 'button',
        class: 'ha-cascade-item unassign',
        onclick: async () => {
          st.layer = null;
          await savePedal(pedalNum, { [`Module${slotIdx}`]: 'Unassigned', [`Param${slotIdx}`]: '' });
        },
      }, el('span', {}, 'Unassigned'), el('span', { class: 'ha-cascade-x' }, '×')),
      ...mods.map((m) => el('button', {
        type: 'button',
        class: `ha-cascade-item ${activeMod === m ? 'active' : ''}`,
        onclick: async () => {
          st.layer = { kind: 'pedalPick', pedalNum, slotIdx, activeMod: m };
          render();
          await fetchPedalParams(pedalNum, slotIdx, m);
          if (st.open && st.layer?.kind === 'pedalPick' && st.layer.activeMod === m) render();
        },
      }, el('span', {}, m), el('span', { class: 'ha-cascade-chev' }, '›'))));

    const rightPane = el('div', { class: 'ha-cascade-right' });
    if (!activeMod) rightPane.append(el('div', { class: 'hr-empty-state' }, 'Select a block'));
    else if (!params) rightPane.append(el('div', { class: 'hr-empty-state' }, 'Loading…'));
    else if (!params.length) rightPane.append(el('div', { class: 'hr-empty-state' }, 'No continuous parameters'));
    else {
      for (const pr of params) {
        rightPane.append(el('button', {
          type: 'button',
          class: `ha-cascade-item ${slot.module === activeMod && slot.param === pr ? 'active' : ''}`,
          onclick: async () => {
            st.layer = null;
            await savePedal(pedalNum, { [`Module${slotIdx}`]: activeMod, [`Param${slotIdx}`]: pr });
          },
        }, el('span', {}, pr)));
      }
    }

    return buildStackedLayer(`Pedal Assignment · Pedal ${pedalNum} Slot ${slotIdx}`, el('div', { class: 'ha-cascade' }, leftPane, rightPane), 'ha-layer-cascade');
  }

  function buildStackedLayer(title, bodyNode, extraCls = '') {
    return el('div', {
      class: 'ha-layer-backdrop',
      onclick: (e) => { if (e.target.classList.contains('ha-layer-backdrop')) closeLayer(); },
    },
      el('div', { class: `ha-layer-box ${extraCls}` },
        el('div', { class: 'ha-layer-head' },
          el('h4', {}, title),
          el('button', { type: 'button', class: 'hr-x-btn', 'aria-label': 'Close', onclick: closeLayer }, '×')),
        bodyNode));
  }

  function captureScrollState() {
    const inner = new Map();
    container.querySelectorAll('.hc-card[data-hc] .hc-scene-slots').forEach((el) => {
      const n = el.closest('.hc-card[data-hc]')?.dataset.hc;
      if (n) inner.set(`hc:${n}`, el.scrollTop);
    });
    return { inner, containerTop: container.scrollTop };
  }

  function restoreScrollState(snap) {
    if (!snap) return;
    container.querySelectorAll('.hc-card[data-hc] .hc-scene-slots').forEach((el) => {
      const n = el.closest('.hc-card[data-hc]')?.dataset.hc;
      if (n && snap.inner.has(`hc:${n}`)) el.scrollTop = snap.inner.get(`hc:${n}`);
    });
    if (snap.containerTop) container.scrollTop = snap.containerTop;
  }

  function render() {
    if (!st.data) return;
    const scrollSnap = captureScrollState();
    const count = st.data.switches.length;
    const cols = count === 10 ? 5 : count === 8 ? 4 : 3;

    // On 10-switch Core, stock Hardware Assign shows top row 1–5 and bottom row 6–10
    const fsGrid = el('div', { class: `ha-fs-grid cols-${cols}` }, ...st.data.switches.map(renderFsTile));
    const leftSide = el('div', { class: 'ha-left-col' },
      renderTopStrip(),
      el('div', { class: 'ha-board-with-colors' }, fsGrid, renderRigColorStrip()));

    const root = el('div', { class: 'ha-root' }, leftSide, renderPedalPanel());
    const hcSection = renderHcSwitchesSection({
      rigName: st.hc?.rig || '',
      switches: st.hc?.switches ?? [],
      chain: st.hc?.chain?.length ? st.hc.chain : (st.data.chain ?? getChain?.() ?? []),
      presetCache,
      sceneTabs: st.hcSceneTabs,
      onUpdated: (res) => {
        lastLocalSave = performance.now();
        st.hc = {
          rig: res.rig ?? st.hc.rig,
          switches: res.switches ?? [],
          chain: res.chain ?? st.hc.chain ?? [],
        };
        render();
      },
      toast,
    });
    const wrap = el('div', { class: 'ha-wrap-with-hc' }, root, hcSection);

    let layerEl = null;
    if (st.layer?.kind === 'fsPick') layerEl = renderFsPickerLayer();
    else if (st.layer?.kind === 'scene') layerEl = renderSceneLayer();
    else if (st.layer?.kind === 'midi') layerEl = renderMidiLayer();
    else if (st.layer?.kind === 'pedalPick') layerEl = renderPedalPickerLayer();

    if (layerEl) container.replaceChildren(wrap, layerEl);
    else container.replaceChildren(wrap);
    restoreScrollState(scrollSnap);
  }

  function refreshSoon() {
    if (!st.open) return;
    if (performance.now() - lastLocalSave < 1200) return;
    if (isInteracting()) { pendingRefresh = true; return; }
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => {
      if (!st.open) return;
      if (isInteracting()) { pendingRefresh = true; return; }
      pendingRefresh = false;
      load().catch(() => {});
    }, 250);
  }

  function onFootSwitchChange(prop, value) {
    if (!st.open) return;
    // Live LED / Tap Tempo beat flashes & hold states must NEVER rebuild the dialog DOM.
    const led = /^(FootSwitchOn|SceneActive|SceneState)(\d+)$/.exec(prop);
    if (led) {
      const n = Number(led[2]);
      const sw = st.data?.switches?.[n - 1];
      if (sw) {
        if (led[1] === 'FootSwitchOn') sw.on = !!value;
        else if (led[1] === 'SceneActive') sw.active = !!value;
        else if (led[1] === 'SceneState') sw.state = value;
      }
      return;
    }
    if (/^(FootswitchHeld\d+|ModuleList\d+|LastScene|LastSceneState|MetronomeColour|ExtAmp(Tip|Ring|Both))$/.test(prop)) return;
    refreshSoon();
  }

  return {
    open,
    close,
    closeLayer,
    get hasOpenLayer() { return !!st.layer; },
    get isOpen() { return st.open; },
    refreshSoon,
    onFootSwitchChange,
    onHcSwitchesChange(hc) {
      if (!hc) return;
      st.hc = hc;
      if (st.open && !isInteracting()) render();
    },
  };
}
