// Interactive Studio EQ Modals ported from RigFoundry for HeadRush Control:
//  1. initGlobalEqModal({ button, toast }) — Full interactive 4-band parametric Global EQ
//     (Main Out & Amp Out) with draggable SVG nodes, Q diamond handles, crosshair HUD,
//     A/B compare, scale switcher, click-to-type values, and persistent Venue Presets.
//  2. openSlotEqModal({ block, write, toast }) — Dedicated Per-Slot EQ & Mix studio dialog
//     with interactive Low Cut, Mid Peak (+ Q handles), High Cut graph, sidebar numeric
//     editor, Block Mix slider, and Phase L/R switches.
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

const BAND_COLORS = ['#38bdf8', '#3ddc97', '#f59e0b', '#ec4899'];
const SR = 48000;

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

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

function wireInlineEdit(el, getEditText, applyRaw, canEdit = () => true) {
  el.classList.add('eq-val-editable');
  el.addEventListener('click', (ev) => {
    ev.preventDefault();
    ev.stopPropagation();
    if (el.dataset.editing === '1' || !canEdit()) return;
    el.dataset.editing = '1';
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.className = 'eq-inline-input';
    inp.value = getEditText();
    el.textContent = '';
    el.appendChild(inp);
    inp.focus();
    inp.select();

    let done = false;
    const finish = (commit) => {
      if (done) return;
      done = true;
      const raw = inp.value;
      delete el.dataset.editing;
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

function makeCoalescedPusher(fn, intervalMs = 55) {
  let timer = null;
  let pending = null;
  let busy = false;
  const flush = async () => {
    if (busy || !pending) return;
    const payload = pending;
    pending = null;
    busy = true;
    try { await fn(payload); } finally {
      busy = false;
      if (pending) {
        clearTimeout(timer);
        timer = setTimeout(flush, intervalMs);
      }
    }
  };
  return {
    push(props, immediate = false) {
      pending = { ...(pending || {}), ...props };
      clearTimeout(timer);
      if (immediate) flush();
      else timer = setTimeout(flush, intervalMs);
    },
    clear() { clearTimeout(timer); pending = null; },
  };
}

// =========================================================================================
// 1. Interactive Global EQ Modal (Main Out & Amp Out + Venue Presets)
// =========================================================================================
export function initGlobalEqModal({ button, toast }) {
  let data = null;
  let target = 'main'; // 'main' | 'amp'
  let isOpen = false;
  let reloadTimer = null;
  let modalEl = null;
  let dragging = false;
  let selectedBand = 1;
  let hoveredBand = null;
  let draggingBand = null;
  let draggingQ = false;
  let dbRange = 18; // 12 | 18 | 24
  let selectedPresetId = '';
  let savingPreset = false;
  let presetDraft = '';
  let initialSnap = null;
  let compareOriginal = false;
  let editedBeforeCompare = null;

  const updateBtn = () => {
    const anyOn = !!(data?.main?.on || data?.amp?.on);
    button.classList.toggle('playing', anyOn);
    button.title = anyOn
      ? `Global EQ active (${[data.main.on && 'Main', data.amp.on && 'Amp'].filter(Boolean).join(' + ')})`
      : 'Global EQ (Main & Amp Out)';
  };

  const captureSnapshot = (eq) => ({
    on: eq.on,
    masterGain: eq.masterGain.value,
    bands: eq.bands.map((b) => ({
      freq: b.freq.value,
      gain: b.gain.value,
      q: b.q.value,
      type: b.type ? b.type.value : null,
    })),
  });

  const snapshotToProps = (eq, snap) => {
    const out = { On: !!snap.on, MasterGain: snap.masterGain };
    eq.bands.forEach((b, i) => {
      out[b.freq.key] = snap.bands[i].freq;
      out[b.gain.key] = snap.bands[i].gain;
      out[b.q.key] = snap.bands[i].q;
      if (b.type && snap.bands[i].type !== null) out[b.type.key] = !!snap.bands[i].type;
    });
    return out;
  };

  const applySnapshotLocal = (eq, snap) => {
    eq.on = !!snap.on;
    eq.masterGain.value = snap.masterGain;
    eq.bands.forEach((b, i) => {
      b.freq.value = snap.bands[i].freq;
      b.gain.value = snap.bands[i].gain;
      b.q.value = snap.bands[i].q;
      if (b.type && snap.bands[i].type !== null) b.type.value = !!snap.bands[i].type;
    });
  };

  const pusher = makeCoalescedPusher(async (props) => {
    try {
      const res = await post('/api/globaleq', { target, props });
      data = res;
      updateBtn();
      if (isOpen && !dragging) syncVisuals?.();
    } catch (e) { toast?.(e.message); }
  }, 55);

  let syncVisuals = null;

  async function load(forceRebuild = false) {
    try {
      const r = await fetch('/api/globaleq');
      if (!r.ok) return;
      data = await r.json();
      updateBtn();
      if (isOpen && !dragging) {
        if (forceRebuild || !syncVisuals) buildModalBody();
        else syncVisuals();
      }
    } catch {}
  }

  function close() {
    isOpen = false;
    dragging = false;
    draggingBand = null;
    draggingQ = false;
    savingPreset = false;
    if (modalEl) modalEl.hidden = true;
    syncVisuals = null;
  }

  function ensureModal() {
    if (modalEl) return modalEl;
    modalEl = document.createElement('div');
    modalEl.id = 'globalEqModal';
    modalEl.className = 'modal';
    modalEl.hidden = true;
    modalEl.innerHTML = `
      <div class="modal-box geq-modal-box">
        <div class="file-modal-head">
          <div class="geq-title-wrap">
            <h3>Global EQ</h3>
            <span class="sub geq-sub">Interactive 4-band parametric EQ · drag nodes, diamond Q handles, or type values</span>
          </div>
          <button type="button" class="close" id="geqCloseBtn" aria-label="Close">×</button>
        </div>
        <div id="geqBody" class="geq-body"></div>
      </div>`;
    modalEl.addEventListener('click', (e) => { if (e.target === modalEl) close(); });
    modalEl.querySelector('#geqCloseBtn').addEventListener('click', close);
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && isOpen && !savingPreset) close();
    });
    document.body.append(modalEl);
    return modalEl;
  }

  function bandModeOf(eq, i) {
    const b = eq.bands[i];
    if (i === 0) return b.type?.value ? 'low_cut' : 'low_shelf';
    if (i === 3) return b.type?.value ? 'high_cut' : 'high_shelf';
    return 'peaking';
  }

  function buildModalBody() {
    const body = ensureModal().querySelector('#geqBody');
    const eq = data?.[target];
    if (!eq) {
      syncVisuals = null;
      body.innerHTML = '<div class="pop-empty">Global EQ unavailable (unit offline).</div>';
      return;
    }
    if (!initialSnap || initialSnap._target !== target) {
      initialSnap = { _target: target, ...captureSnapshot(eq) };
      compareOriginal = false;
      editedBeforeCompare = null;
    }

    const W = 760, H = 264, padL = 42, padR = 14, padT = 16, padB = 28;
    const plotW = W - padL - padR;
    const plotH = H - padT - padB;
    const logMin = Math.log10(20), logMax = Math.log10(20000);
    const toX = (f) => padL + ((Math.log10(Math.max(20, Math.min(20000, f))) - logMin) / (logMax - logMin)) * plotW;
    const xToFreq = (x) => Math.pow(10, logMin + (Math.max(0, Math.min(plotW, x - padL)) / plotW) * (logMax - logMin));
    const toY = (db) => padT + ((dbRange - Math.max(-dbRange, Math.min(dbRange, db))) / (2 * dbRange)) * plotH;
    const yToDb = (y) => dbRange - (Math.max(0, Math.min(plotH, y - padT)) / plotH) * (2 * dbRange);
    const zeroY = () => toY(0);

    const CURVE_N = 180;
    const curveFreqs = Array.from({ length: CURVE_N }, (_, i) => Math.pow(10, logMin + (i / (CURVE_N - 1)) * (logMax - logMin)));
    const curveXs = curveFreqs.map((f) => toX(f));
    const majorFreqs = [[20, '20'], [50, '50'], [100, '100'], [200, '200'], [500, '500'], [1000, '1k'], [2000, '2k'], [5000, '5k'], [10000, '10k'], [20000, '20k']];
    const minorFreqs = [30, 40, 60, 80, 150, 300, 400, 700, 1500, 3000, 4000, 7000, 15000];
    const defaultHint = 'Drag node: Freq/Gain · Wheel or ◇: Q · Alt: fine · Right-click 1/4: Shelf/Cut · Double-click: reset band';

    body.innerHTML = `
      <div class="geq-top-bar">
        <div class="seg" role="group" aria-label="Global EQ output">
          <button type="button" id="geqTabMain" class="${target === 'main' ? 'active' : ''}">Main Out${data.main.on ? ' ●' : ''}</button>
          <button type="button" id="geqTabAmp" class="${target === 'amp' ? 'active' : ''}">Amp Out${data.amp.on ? ' ●' : ''}</button>
        </div>
        <label class="geq-switch-wrap" title="Toggle Global EQ On/Off">
          <span class="seq-lbl">EQ</span>
          <button type="button" class="seq-switch" id="geqToggleBtn" role="switch" aria-checked="false" aria-label="Toggle Global EQ"></button>
        </label>
        <button type="button" class="chip" id="geqCompareBtn" title="A/B compare tweaks against opening state">A/B</button>
        <button type="button" class="chip" id="geqResetBtn" title="Reset this output EQ to flat">Reset</button>
        <span class="spacer"></span>
        <label class="eq-master-ctrl" title="Master Global EQ Output Gain">
          <span class="label">Master</span>
          <input type="range" id="geqMasterInp" class="seq-range" min="${eq.masterGain.min}" max="${eq.masterGain.max}" step="0.1" style="width:110px">
          <strong class="seq-val" id="geqMasterVal"></strong>
        </label>
      </div>

      <div class="eq-preset-bar" id="geqPresetBar"></div>

      <div class="eq-graph-toolbar">
        <div class="eq-scale-group">
          <span class="label" style="margin-right:4px">Scale</span>
          ${[12, 18, 24].map((r) => `<button type="button" class="chip eq-scale-btn ${dbRange === r ? 'active' : ''}" data-scale="${r}">±${r} dB</button>`).join('')}
        </div>
        <span class="eq-cursor-hud" id="geqHud">${defaultHint}</span>
      </div>

      <svg class="eq-svg eq-svg-tall" id="geqSvg" viewBox="0 0 ${W} ${H}">
        <defs>
          <clipPath id="geqPlotClip"><rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" /></clipPath>
          <linearGradient id="geqFillOn" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#3ddc97" stop-opacity="0.25" />
            <stop offset="100%" stop-color="#3ddc97" stop-opacity="0.02" />
          </linearGradient>
          <linearGradient id="geqFillOff" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="#9aa3b2" stop-opacity="0.12" />
            <stop offset="100%" stop-color="#9aa3b2" stop-opacity="0.01" />
          </linearGradient>
        </defs>
        <rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="#0c0e13" stroke="#262b36" stroke-width="1" rx="3" />
        ${minorFreqs.map((f) => `<line x1="${toX(f).toFixed(1)}" y1="${padT}" x2="${toX(f).toFixed(1)}" y2="${padT + plotH}" stroke="#151922" stroke-width="0.75" />`).join('')}
        ${majorFreqs.map(([f, lbl]) => `
          <line x1="${toX(f).toFixed(1)}" y1="${padT}" x2="${toX(f).toFixed(1)}" y2="${padT + plotH}" stroke="#202531" stroke-width="1" />
          <text x="${toX(f).toFixed(1)}" y="${H - 8}" fill="#7c8697" font-size="9.5" text-anchor="middle">${lbl}</text>`).join('')}
        <g data-db-grid></g>
        <g clip-path="url(#geqPlotClip)">
          ${[0, 1, 2, 3].map((i) => `<path data-band-fill="${i}" fill="${BAND_COLORS[i]}" fill-opacity="0.1" style="display:none" />`).join('')}
          ${[0, 1, 2, 3].map((i) => `<path data-band-curve="${i}" fill="none" stroke="${BAND_COLORS[i]}" stroke-width="1.25" stroke-opacity="0.52" />`).join('')}
          <path data-total-fill fill="url(#geqFillOn)" />
          <path data-total-curve fill="none" stroke="#3ddc97" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" />
          <line data-sel-stem y1="${padT}" y2="${padT + plotH}" stroke-width="1" stroke-opacity="0.32" stroke-dasharray="3 3" style="pointer-events:none" />
          <line data-q-span stroke-width="1.25" stroke-opacity="0.62" stroke-dasharray="3 2" style="pointer-events:none" />
          <line data-cross-x y1="${padT}" y2="${padT + plotH}" stroke="#94a3b8" stroke-width="0.8" stroke-opacity="0.28" stroke-dasharray="2 3" style="display:none;pointer-events:none" />
          <line data-cross-y x1="${padL}" x2="${padL + plotW}" stroke="#94a3b8" stroke-width="0.8" stroke-opacity="0.28" stroke-dasharray="2 3" style="display:none;pointer-events:none" />
        </g>
        <text data-bypass-badge x="${padL + 10}" y="${padT + 16}" fill="#f59e0b" font-size="10.5" font-weight="700" style="display:none">GLOBAL EQ BYPASSED</text>
        <g data-q-handles style="display:none">
          <g class="eq-q-handle" data-q-side="left" style="cursor:ew-resize">
            <circle r="10" fill="transparent" />
            <rect x="-3.8" y="-3.8" width="7.6" height="7.6" transform="rotate(45)" fill="#0f1217" stroke="#f59e0b" stroke-width="1.7" />
          </g>
          <g class="eq-q-handle" data-q-side="right" style="cursor:ew-resize">
            <circle r="10" fill="transparent" />
            <rect x="-3.8" y="-3.8" width="7.6" height="7.6" transform="rotate(45)" fill="#0f1217" stroke="#f59e0b" stroke-width="1.7" />
          </g>
        </g>
        <g data-nodes>
          ${[0, 1, 2, 3].map((i) => `
            <g class="eq-node" data-band="${i}" style="cursor:grab">
              <circle class="eq-node-halo" r="14" fill="${BAND_COLORS[i]}" fill-opacity="0.16" />
              <circle class="eq-node-dot" r="8.5" fill="#12161e" stroke="${BAND_COLORS[i]}" stroke-width="2.2" />
              <text y="3.3" fill="#f3f5f8" font-size="9.5" font-weight="800" text-anchor="middle" style="pointer-events:none">${i + 1}</text>
            </g>`).join('')}
        </g>
        <g data-callout style="display:none;pointer-events:none">
          <rect data-callout-bg rx="5" fill="#10141c" fill-opacity="0.95" stroke="#384354" stroke-width="1" />
          <text data-callout-txt fill="#eef3fa" font-size="10" font-weight="600"></text>
        </g>
      </svg>

      <div class="eq-bands-grid" id="geqBandsGrid">
        ${eq.bands.map((b, i) => `
          <div class="eq-band-card" data-card="${i}">
            <div class="eq-band-head">
              <div style="display:flex;align-items:center;gap:7px">
                <span class="eq-band-dot" style="background:${BAND_COLORS[i]}">${i + 1}</span>
                <strong>${esc(b.label)}</strong>
              </div>
              ${(i === 0 || i === 3) && b.type
                ? `<button type="button" class="chip eq-mode-pill" data-type-btn="${i}"></button>`
                : `<span class="label" style="font-size:10px">Peak</span>`}
            </div>
            <label class="eq-slider-row">
              <div class="eq-slider-hdr"><span>Freq</span><strong data-val-freq="${i}"></strong></div>
              <input type="range" class="seq-range" data-inp-freq="${i}" min="0" max="1" step="0.002" />
            </label>
            <label class="eq-slider-row" data-gain-row="${i}">
              <div class="eq-slider-hdr"><span>Gain</span><strong data-val-gain="${i}"></strong></div>
              <input type="range" class="seq-range" data-inp-gain="${i}" min="0" max="1" step="0.002" />
            </label>
            <label class="eq-slider-row">
              <div class="eq-slider-hdr"><span>Q</span><strong data-val-q="${i}"></strong></div>
              <input type="range" class="seq-range" data-inp-q="${i}" min="0" max="1" step="0.002" />
            </label>
          </div>`).join('')}
      </div>`;

    const svg = body.querySelector('#geqSvg');
    const dbGridG = svg.querySelector('[data-db-grid]');
    const bandCurveEls = [0, 1, 2, 3].map((i) => svg.querySelector(`[data-band-curve="${i}"]`));
    const bandFillEls = [0, 1, 2, 3].map((i) => svg.querySelector(`[data-band-fill="${i}"]`));
    const totalCurveEl = svg.querySelector('[data-total-curve]');
    const totalFillEl = svg.querySelector('[data-total-fill]');
    const selStemEl = svg.querySelector('[data-sel-stem]');
    const qSpanEl = svg.querySelector('[data-q-span]');
    const qHandlesG = svg.querySelector('[data-q-handles]');
    const qLeftEl = svg.querySelector('[data-q-side="left"]');
    const qRightEl = svg.querySelector('[data-q-side="right"]');
    const crossX = svg.querySelector('[data-cross-x]');
    const crossY = svg.querySelector('[data-cross-y]');
    const bypassBadgeEl = svg.querySelector('[data-bypass-badge]');
    const nodeEls = [0, 1, 2, 3].map((i) => svg.querySelector(`[data-band="${i}"]`));
    const calloutG = svg.querySelector('[data-callout]');
    const calloutBg = calloutG.querySelector('[data-callout-bg]');
    const calloutTxt = calloutG.querySelector('[data-callout-txt]');
    const hudEl = body.querySelector('#geqHud');
    const toggleBtn = body.querySelector('#geqToggleBtn');
    const compareBtn = body.querySelector('#geqCompareBtn');
    const resetBtn = body.querySelector('#geqResetBtn');
    const masterInp = body.querySelector('#geqMasterInp');
    const masterVal = body.querySelector('#geqMasterVal');
    const presetBar = body.querySelector('#geqPresetBar');

    const renderDbGrid = () => {
      const step = dbRange === 24 ? 8 : dbRange === 18 ? 6 : 4;
      const lines = [];
      for (let db = -dbRange; db <= dbRange; db += step) {
        const y = toY(db);
        const isZero = db === 0;
        lines.push(`
          <line x1="${padL}" y1="${y.toFixed(1)}" x2="${padL + plotW}" y2="${y.toFixed(1)}"
                stroke="${isZero ? '#343c4c' : '#181c24'}" stroke-width="${isZero ? '1.2' : '0.8'}" />
          <text x="${padL - 6}" y="${(y + 3.2).toFixed(1)}" fill="${isZero ? '#9aa4b4' : '#6c7585'}"
                font-size="9.5" text-anchor="end">${db > 0 ? '+' : ''}${db}</text>`);
      }
      dbGridG.innerHTML = lines.join('');
    };

    const renderPresetBar = () => {
      const presets = data?.presets ?? [];
      if (selectedPresetId && !presets.some((p) => p.id === selectedPresetId)) selectedPresetId = '';
      if (savingPreset) {
        presetBar.innerHTML = `
          <input type="text" class="eq-preset-inp" id="geqPresetInp" placeholder="Venue name (e.g. Church FOH, FRFR, Studio)…" maxlength="64" autocomplete="off" value="${esc(presetDraft)}">
          <button type="button" class="chip active" id="geqPresetCommit">Save</button>
          <button type="button" class="chip" id="geqPresetCancel">Cancel</button>`;
        const inp = presetBar.querySelector('#geqPresetInp');
        inp.addEventListener('input', () => { presetDraft = inp.value; });
        const commitSave = async () => {
          const name = inp.value.trim();
          if (!name) return;
          try {
            const res = await post('/api/globaleq/presets/save', { name });
            data.presets = res.presets;
            selectedPresetId = res.preset.id;
            savingPreset = false;
            presetDraft = '';
            toast?.(`Saved Global EQ preset “${res.preset.name}”`, true);
            renderPresetBar();
          } catch (e) { toast?.(e.message); }
        };
        inp.addEventListener('keydown', (ke) => {
          if (ke.key === 'Enter') commitSave();
          else if (ke.key === 'Escape') { ke.stopPropagation(); savingPreset = false; renderPresetBar(); }
        });
        presetBar.querySelector('#geqPresetCommit').addEventListener('click', commitSave);
        presetBar.querySelector('#geqPresetCancel').addEventListener('click', () => { savingPreset = false; renderPresetBar(); });
        setTimeout(() => inp.focus(), 0);
        return;
      }

      presetBar.innerHTML = `
        <span class="label" style="margin-right:2px">Venue</span>
        <select class="eq-preset-sel" id="geqPresetSel" aria-label="Global EQ venue preset">
          <option value="">${presets.length ? 'Venue presets…' : 'No saved venue presets'}</option>
          ${presets.map((p) => `<option value="${esc(p.id)}" ${p.id === selectedPresetId ? 'selected' : ''}>${esc(p.name)}</option>`).join('')}
        </select>
        <button type="button" class="chip" id="geqPresetSave" title="Save current Main & Amp Global EQ as a reusable venue preset">Save…</button>
        <button type="button" class="chip danger" id="geqPresetDel" ${selectedPresetId ? '' : 'disabled'} title="Delete selected venue preset">Delete</button>`;

      presetBar.querySelector('#geqPresetSel').addEventListener('change', async (e) => {
        const id = e.target.value;
        selectedPresetId = id;
        if (!id) { renderPresetBar(); return; }
        try {
          const res = await post('/api/globaleq/presets/load', { id });
          data = res;
          compareOriginal = false;
          updateBtn();
          toast?.(`Loaded Global EQ preset “${res.loadedPreset}”`, true);
          renderPresetBar();
          updateVisuals();
        } catch (err) { toast?.(err.message); }
      });
      presetBar.querySelector('#geqPresetSave').addEventListener('click', () => {
        const cur = presets.find((p) => p.id === selectedPresetId);
        presetDraft = cur?.name ?? '';
        savingPreset = true;
        renderPresetBar();
      });
      presetBar.querySelector('#geqPresetDel').addEventListener('click', async () => {
        if (!selectedPresetId) return;
        try {
          const res = await post('/api/globaleq/presets/delete', { id: selectedPresetId });
          data.presets = res.presets;
          selectedPresetId = '';
          toast?.('Deleted Global EQ preset', true);
          renderPresetBar();
        } catch (err) { toast?.(err.message); }
      });
    };

    const showCallout = (ax, ay, text, color) => {
      calloutTxt.textContent = text;
      const w = Math.max(110, text.length * 6.3 + 16);
      const h = 22;
      let bx = ax + 14;
      if (bx + w > padL + plotW - 4) bx = ax - w - 14;
      bx = Math.max(padL + 4, bx);
      let by = ay - h - 10;
      if (by < padT + 4) by = ay + 14;
      by = Math.min(padT + plotH - h - 4, by);
      calloutBg.setAttribute('x', bx.toFixed(1));
      calloutBg.setAttribute('y', by.toFixed(1));
      calloutBg.setAttribute('width', w.toFixed(1));
      calloutBg.setAttribute('height', String(h));
      calloutBg.setAttribute('stroke', color);
      calloutTxt.setAttribute('x', (bx + 8).toFixed(1));
      calloutTxt.setAttribute('y', (by + 14.8).toFixed(1));
      calloutG.style.display = '';
    };

    const updateVisuals = () => {
      const curEq = data?.[target];
      if (!curEq) return;
      body.querySelector('#geqTabMain').textContent = `Main Out${data.main.on ? ' ●' : ''}`;
      body.querySelector('#geqTabAmp').textContent = `Amp Out${data.amp.on ? ' ●' : ''}`;
      toggleBtn.classList.toggle('on', !!curEq.on);
      toggleBtn.setAttribute('aria-checked', String(!!curEq.on));
      compareBtn.className = `chip ${compareOriginal ? 'active' : ''}`;
      compareBtn.textContent = compareOriginal ? 'A/B: Orig' : 'A/B';

      const masterDb = paramToReal(curEq.masterGain, curEq.masterGain.value);
      masterInp.value = masterDb.toFixed(1);
      const mPct = ((masterDb - curEq.masterGain.min) / (curEq.masterGain.max - curEq.masterGain.min)) * 100;
      masterInp.style.setProperty('--fill-pct', `${mPct.toFixed(1)}%`);
      if (masterVal.dataset.editing !== '1') masterVal.textContent = fmtEqDb(masterDb);

      const bandReal = curEq.bands.map((b, i) => ({
        freq: paramToReal(b.freq, b.freq.value),
        gain: paramToReal(b.gain, b.gain.value),
        q: paramToReal(b.q, b.q.value),
        mode: bandModeOf(curEq, i),
      }));

      const coeffs = bandReal.map((br) => computeBiquadCoeffs(br.mode, SR, br.freq, br.q, br.gain));
      const bandPaths = [[], [], [], []];
      const totalPath = [];
      const zY = zeroY();

      for (let p = 0; p < CURVE_N; p++) {
        const f = curveFreqs[p];
        const xStr = curveXs[p].toFixed(1);
        let sumDb = masterDb;
        for (let i = 0; i < 4; i++) {
          const db = biquadMagDb(coeffs[i], SR, f);
          sumDb += db;
          bandPaths[i].push(`${p === 0 ? 'M' : 'L'} ${xStr} ${toY(db + masterDb).toFixed(1)}`);
        }
        totalPath.push(`${p === 0 ? 'M' : 'L'} ${xStr} ${toY(sumDb).toFixed(1)}`);
      }

      const totalD = totalPath.join(' ');
      totalCurveEl.setAttribute('d', totalD);
      totalCurveEl.setAttribute('stroke', curEq.on ? '#3ddc97' : '#7c8594');
      totalFillEl.setAttribute('d', `${totalD} L ${curveXs[CURVE_N - 1].toFixed(1)} ${zY.toFixed(1)} L ${curveXs[0].toFixed(1)} ${zY.toFixed(1)} Z`);
      totalFillEl.setAttribute('fill', curEq.on ? 'url(#geqFillOn)' : 'url(#geqFillOff)');
      bypassBadgeEl.style.display = curEq.on ? 'none' : '';

      const masterY = toY(masterDb);
      for (let i = 0; i < 4; i++) {
        const b = curEq.bands[i];
        const br = bandReal[i];
        const cut = br.mode === 'low_cut' || br.mode === 'high_cut';
        const isSel = selectedBand === i;
        const isAct = draggingBand === i || isSel;
        const bd = bandPaths[i].join(' ');
        bandCurveEls[i].setAttribute('d', bd);
        bandCurveEls[i].setAttribute('stroke-opacity', isAct ? '0.88' : '0.4');
        bandCurveEls[i].setAttribute('stroke-width', isAct ? '1.7' : '1.15');
        if (isSel) {
          bandFillEls[i].setAttribute('d', `${bd} L ${curveXs[CURVE_N - 1].toFixed(1)} ${masterY.toFixed(1)} L ${curveXs[0].toFixed(1)} ${masterY.toFixed(1)} Z`);
          bandFillEls[i].style.display = '';
        } else {
          bandFillEls[i].style.display = 'none';
        }

        const nx = toX(br.freq);
        const ny = toY(cut ? masterDb : br.gain + masterDb);
        nodeEls[i].setAttribute('transform', `translate(${nx.toFixed(1)}, ${ny.toFixed(1)})`);
        nodeEls[i].classList.toggle('active', isAct);
        nodeEls[i].style.cursor = cut ? 'ew-resize' : 'grab';

        const card = body.querySelector(`[data-card="${i}"]`);
        card.classList.toggle('active-drag', isAct);
        const typeBtn = card.querySelector(`[data-type-btn="${i}"]`);
        if (typeBtn && b.type) {
          typeBtn.textContent = b.type.options[b.type.value ? 1 : 0];
          typeBtn.classList.toggle('active', !!b.type.value);
        }
        const fInp = card.querySelector(`[data-inp-freq="${i}"]`);
        const gInp = card.querySelector(`[data-inp-gain="${i}"]`);
        const qInp = card.querySelector(`[data-inp-q="${i}"]`);
        fInp.value = String(b.freq.value);
        fInp.style.setProperty('--fill-pct', `${(b.freq.value * 100).toFixed(1)}%`);
        gInp.value = String(b.gain.value);
        gInp.style.setProperty('--fill-pct', `${(b.gain.value * 100).toFixed(1)}%`);
        gInp.disabled = cut;
        card.querySelector(`[data-gain-row="${i}"]`).classList.toggle('disabled', cut);
        qInp.value = String(b.q.value);
        qInp.style.setProperty('--fill-pct', `${(b.q.value * 100).toFixed(1)}%`);

        const fVal = card.querySelector(`[data-val-freq="${i}"]`);
        const gVal = card.querySelector(`[data-val-gain="${i}"]`);
        const qVal = card.querySelector(`[data-val-q="${i}"]`);
        if (fVal.dataset.editing !== '1') fVal.textContent = fmtEqFreq(br.freq);
        if (gVal.dataset.editing !== '1') gVal.textContent = cut ? '—' : fmtEqDb(br.gain);
        if (qVal.dataset.editing !== '1') qVal.textContent = br.q.toFixed(2);
      }

      // Selected band stem + Q diamond handles
      const sb = bandReal[selectedBand];
      const sbCut = sb.mode === 'low_cut' || sb.mode === 'high_cut';
      const sbx = toX(sb.freq);
      const sby = toY(sbCut ? masterDb : sb.gain + masterDb);
      selStemEl.setAttribute('x1', sbx.toFixed(1));
      selStemEl.setAttribute('x2', sbx.toFixed(1));
      selStemEl.setAttribute('stroke', BAND_COLORS[selectedBand]);

      if (!sbCut) {
        const [fLow, fHigh] = bandwidthFreqs(sb.freq, sb.q);
        const lx = Math.max(padL + 6, toX(fLow));
        const rx = Math.min(padL + plotW - 6, toX(fHigh));
        qSpanEl.setAttribute('x1', lx.toFixed(1));
        qSpanEl.setAttribute('x2', rx.toFixed(1));
        qSpanEl.setAttribute('y1', sby.toFixed(1));
        qSpanEl.setAttribute('y2', sby.toFixed(1));
        qSpanEl.setAttribute('stroke', BAND_COLORS[selectedBand]);
        qSpanEl.style.display = '';
        qLeftEl.setAttribute('transform', `translate(${lx.toFixed(1)}, ${sby.toFixed(1)})`);
        qRightEl.setAttribute('transform', `translate(${rx.toFixed(1)}, ${sby.toFixed(1)})`);
        qLeftEl.querySelector('rect').setAttribute('stroke', BAND_COLORS[selectedBand]);
        qRightEl.querySelector('rect').setAttribute('stroke', BAND_COLORS[selectedBand]);
        qHandlesG.style.display = '';
      } else {
        qSpanEl.style.display = 'none';
        qHandlesG.style.display = 'none';
      }

      const callIdx = draggingBand !== null ? draggingBand : draggingQ ? selectedBand : hoveredBand;
      if (callIdx !== null) {
        const cb = bandReal[callIdx];
        const cut = cb.mode === 'low_cut' || cb.mode === 'high_cut';
        const note = freqToNoteName(cb.freq);
        const txt = `${curEq.bands[callIdx].label}: ${fmtEqFreq(cb.freq)}${note ? ` (${note})` : ''}${cut ? '' : ` · ${fmtEqDb(cb.gain)}`} · Q ${cb.q.toFixed(2)}`;
        showCallout(toX(cb.freq), toY(cut ? masterDb : cb.gain + masterDb), txt, BAND_COLORS[callIdx]);
      } else {
        calloutG.style.display = 'none';
      }
    };

    syncVisuals = () => { renderDbGrid(); renderPresetBar(); updateVisuals(); };

    // Wire top controls
    body.querySelector('#geqTabMain').addEventListener('click', () => {
      if (target === 'main') return;
      target = 'main';
      initialSnap = null;
      buildModalBody();
    });
    body.querySelector('#geqTabAmp').addEventListener('click', () => {
      if (target === 'amp') return;
      target = 'amp';
      initialSnap = null;
      buildModalBody();
    });
    toggleBtn.addEventListener('click', () => {
      const curEq = data[target];
      curEq.on = !curEq.on;
      compareOriginal = false;
      updateVisuals();
      pusher.push({ On: curEq.on }, true);
    });
    compareBtn.addEventListener('click', () => {
      const curEq = data[target];
      if (!compareOriginal) {
        editedBeforeCompare = captureSnapshot(curEq);
        applySnapshotLocal(curEq, initialSnap);
        compareOriginal = true;
      } else if (editedBeforeCompare) {
        applySnapshotLocal(curEq, editedBeforeCompare);
        compareOriginal = false;
      }
      updateVisuals();
      pusher.push(snapshotToProps(curEq, captureSnapshot(curEq)), true);
    });
    resetBtn.addEventListener('click', async () => {
      try {
        data = await post('/api/globaleq', { target, reset: true });
        compareOriginal = false;
        updateBtn();
        updateVisuals();
        toast?.(`Reset ${target === 'main' ? 'Main Out' : 'Amp Out'} Global EQ`, true);
      } catch (e) { toast?.(e.message); }
    });
    body.querySelectorAll('[data-scale]').forEach((btn) => {
      btn.addEventListener('click', () => {
        dbRange = Number(btn.dataset.scale) || 18;
        body.querySelectorAll('[data-scale]').forEach((b) => b.classList.toggle('active', Number(b.dataset.scale) === dbRange));
        renderDbGrid();
        updateVisuals();
      });
    });

    masterInp.addEventListener('pointerdown', () => { dragging = true; });
    const endMaster = () => { dragging = false; };
    masterInp.addEventListener('pointerup', endMaster);
    masterInp.addEventListener('pointercancel', endMaster);
    masterInp.addEventListener('input', () => {
      const curEq = data[target];
      curEq.masterGain.value = realToParam(curEq.masterGain, parseFloat(masterInp.value));
      compareOriginal = false;
      updateVisuals();
      pusher.push({ MasterGain: curEq.masterGain.value });
    });
    masterInp.addEventListener('dblclick', () => {
      const curEq = data[target];
      if (typeof curEq.masterGain.def !== 'number') return;
      curEq.masterGain.value = curEq.masterGain.def;
      compareOriginal = false;
      updateVisuals();
      pusher.push({ MasterGain: curEq.masterGain.value }, true);
    });
    wireInlineEdit(
      masterVal,
      () => paramToReal(data[target].masterGain, data[target].masterGain.value).toFixed(1),
      (raw) => {
        if (raw !== null) {
          const v = parseFloat(raw);
          if (Number.isFinite(v)) {
            data[target].masterGain.value = realToParam(data[target].masterGain, v);
            compareOriginal = false;
            pusher.push({ MasterGain: data[target].masterGain.value }, true);
          }
        }
        updateVisuals();
      },
    );

    // Wire band cards
    for (let i = 0; i < 4; i++) {
      const card = body.querySelector(`[data-card="${i}"]`);
      card.addEventListener('pointerdown', () => { selectedBand = i; updateVisuals(); });
      const typeBtn = card.querySelector(`[data-type-btn="${i}"]`);
      typeBtn?.addEventListener('click', (e) => {
        e.stopPropagation();
        const b = data[target].bands[i];
        b.type.value = !b.type.value;
        compareOriginal = false;
        updateVisuals();
        pusher.push({ [b.type.key]: b.type.value }, true);
      });
      for (const [attr, field] of [['data-inp-freq', 'freq'], ['data-inp-gain', 'gain'], ['data-inp-q', 'q']]) {
        const inp = card.querySelector(`[${attr}="${i}"]`);
        inp.addEventListener('pointerdown', () => { dragging = true; selectedBand = i; });
        const end = () => { dragging = false; };
        inp.addEventListener('pointerup', end);
        inp.addEventListener('pointercancel', end);
        inp.addEventListener('input', () => {
          const p = data[target].bands[i][field];
          p.value = parseFloat(inp.value);
          compareOriginal = false;
          updateVisuals();
          pusher.push({ [p.key]: p.value });
        });
        inp.addEventListener('dblclick', () => {
          const p = data[target].bands[i][field];
          if (typeof p.def !== 'number') return;
          p.value = p.def;
          compareOriginal = false;
          updateVisuals();
          pusher.push({ [p.key]: p.value }, true);
        });
      }
      wireInlineEdit(
        card.querySelector(`[data-val-freq="${i}"]`),
        () => String(Math.round(paramToReal(data[target].bands[i].freq, data[target].bands[i].freq.value))),
        (raw) => {
          if (raw !== null) {
            const hz = parseFreqInput(raw);
            if (hz !== null) {
              const p = data[target].bands[i].freq;
              p.value = realToParam(p, hz);
              compareOriginal = false;
              pusher.push({ [p.key]: p.value }, true);
            }
          }
          updateVisuals();
        },
      );
      wireInlineEdit(
        card.querySelector(`[data-val-gain="${i}"]`),
        () => paramToReal(data[target].bands[i].gain, data[target].bands[i].gain.value).toFixed(1),
        (raw) => {
          if (raw !== null) {
            const db = parseFloat(raw);
            if (Number.isFinite(db)) {
              const p = data[target].bands[i].gain;
              p.value = realToParam(p, db);
              compareOriginal = false;
              pusher.push({ [p.key]: p.value }, true);
            }
          }
          updateVisuals();
        },
        () => {
          const m = bandModeOf(data[target], i);
          return m !== 'low_cut' && m !== 'high_cut';
        },
      );
      wireInlineEdit(
        card.querySelector(`[data-val-q="${i}"]`),
        () => paramToReal(data[target].bands[i].q, data[target].bands[i].q.value).toFixed(2),
        (raw) => {
          if (raw !== null) {
            const qv = parseFloat(raw);
            if (Number.isFinite(qv)) {
              const p = data[target].bands[i].q;
              p.value = realToParam(p, qv);
              compareOriginal = false;
              pusher.push({ [p.key]: p.value }, true);
            }
          }
          updateVisuals();
        },
      );
    }

    // SVG coordinate helper & crosshair HUD
    const svgPt = (ev) => {
      const r = svg.getBoundingClientRect();
      return { x: ((ev.clientX - r.left) / r.width) * W, y: ((ev.clientY - r.top) / r.height) * H };
    };
    svg.addEventListener('pointermove', (ev) => {
      const pt = svgPt(ev);
      if (pt.x >= padL && pt.x <= padL + plotW && pt.y >= padT && pt.y <= padT + plotH) {
        crossX.setAttribute('x1', pt.x.toFixed(1));
        crossX.setAttribute('x2', pt.x.toFixed(1));
        crossY.setAttribute('y1', pt.y.toFixed(1));
        crossY.setAttribute('y2', pt.y.toFixed(1));
        crossX.style.display = '';
        crossY.style.display = '';
        const hz = xToFreq(pt.x);
        const db = yToDb(pt.y);
        const note = freqToNoteName(hz);
        hudEl.textContent = `${fmtEqFreq(hz)}${note ? ` (${note})` : ''} · ${fmtEqDb(db)}`;
      } else {
        crossX.style.display = 'none';
        crossY.style.display = 'none';
        if (draggingBand === null && !draggingQ) hudEl.textContent = defaultHint;
      }
    });
    svg.addEventListener('pointerleave', () => {
      crossX.style.display = 'none';
      crossY.style.display = 'none';
      if (draggingBand === null && !draggingQ) hudEl.textContent = defaultHint;
    });

    // Q diamond side-handles drag
    for (const hEl of [qLeftEl, qRightEl]) {
      const side = hEl.dataset.qSide;
      hEl.addEventListener('pointerdown', (ev) => {
        ev.preventDefault();
        ev.stopPropagation();
        dragging = true;
        draggingQ = true;
        hEl.setPointerCapture(ev.pointerId);
        const onMove = (me) => {
          const b = data[target].bands[selectedBand];
          const centerHz = paramToReal(b.freq, b.freq.value);
          const handleHz = xToFreq(svgPt(me).x);
          const qVal = qFromBandwidthHandle(centerHz, handleHz, side, b.q.min, b.q.max);
          b.q.value = realToParam(b.q, qVal);
          compareOriginal = false;
          updateVisuals();
          pusher.push({ [b.q.key]: b.q.value });
        };
        const onUp = () => {
          dragging = false;
          draggingQ = false;
          hEl.removeEventListener('pointermove', onMove);
          hEl.removeEventListener('pointerup', onUp);
          hEl.removeEventListener('pointercancel', onUp);
          updateVisuals();
        };
        hEl.addEventListener('pointermove', onMove);
        hEl.addEventListener('pointerup', onUp);
        hEl.addEventListener('pointercancel', onUp);
      });
    }

    // Band node drag, wheel Q, right-click Shelf/Cut toggle, double-click reset
    nodeEls.forEach((nodeEl, i) => {
      nodeEl.addEventListener('pointerenter', () => { hoveredBand = i; updateVisuals(); });
      nodeEl.addEventListener('pointerleave', () => { if (hoveredBand === i) hoveredBand = null; updateVisuals(); });
      nodeEl.addEventListener('contextmenu', (ev) => {
        const b = data[target].bands[i];
        if (!b.type) return;
        ev.preventDefault();
        b.type.value = !b.type.value;
        selectedBand = i;
        compareOriginal = false;
        updateVisuals();
        pusher.push({ [b.type.key]: b.type.value }, true);
      });
      nodeEl.addEventListener('dblclick', (ev) => {
        ev.preventDefault();
        const b = data[target].bands[i];
        const props = {};
        if (typeof b.gain.def === 'number') { b.gain.value = b.gain.def; props[b.gain.key] = b.gain.def; }
        if (typeof b.q.def === 'number') { b.q.value = b.q.def; props[b.q.key] = b.q.def; }
        compareOriginal = false;
        updateVisuals();
        if (Object.keys(props).length) pusher.push(props, true);
      });
      nodeEl.addEventListener('wheel', (ev) => {
        ev.preventDefault();
        const b = data[target].bands[i];
        const curQ = paramToReal(b.q, b.q.value);
        const factor = ev.deltaY < 0 ? 1.08 : 1 / 1.08;
        b.q.value = realToParam(b.q, curQ * factor);
        selectedBand = i;
        compareOriginal = false;
        updateVisuals();
        pusher.push({ [b.q.key]: b.q.value });
      }, { passive: false });
      nodeEl.addEventListener('pointerdown', (ev) => {
        if (ev.button !== 0) return;
        ev.preventDefault();
        ev.stopPropagation();
        selectedBand = i;
        dragging = true;
        draggingBand = i;
        nodeEl.setPointerCapture(ev.pointerId);
        const startPt = svgPt(ev);
        const b = data[target].bands[i];
        const startFreq = paramToReal(b.freq, b.freq.value);
        const startGain = paramToReal(b.gain, b.gain.value);
        const startQ = paramToReal(b.q, b.q.value);
        const masterDb = paramToReal(data[target].masterGain, data[target].masterGain.value);
        const cut = bandModeOf(data[target], i) === 'low_cut' || bandModeOf(data[target], i) === 'high_cut';
        updateVisuals();

        const onMove = (me) => {
          const pt = svgPt(me);
          if (me.shiftKey && !cut) {
            const dy = startPt.y - pt.y;
            const nextQ = startQ * Math.pow(1.015, dy);
            b.q.value = realToParam(b.q, nextQ);
            compareOriginal = false;
            updateVisuals();
            pusher.push({ [b.q.key]: b.q.value });
            return;
          }
          const scale = me.altKey ? 0.25 : 1;
          const dx = (pt.x - startPt.x) * scale;
          const dy = (pt.y - startPt.y) * scale;
          const nextHz = snapEqFreq(xToFreq(toX(startFreq) + dx), b.freq.min, b.freq.max);
          b.freq.value = realToParam(b.freq, nextHz);
          const props = { [b.freq.key]: b.freq.value };
          if (!cut) {
            const nextDb = Math.max(b.gain.min, Math.min(b.gain.max, Math.round((yToDb(toY(startGain + masterDb) + dy) - masterDb) * 10) / 10));
            b.gain.value = realToParam(b.gain, nextDb);
            props[b.gain.key] = b.gain.value;
          }
          compareOriginal = false;
          updateVisuals();
          pusher.push(props);
        };
        const onUp = () => {
          dragging = false;
          draggingBand = null;
          nodeEl.removeEventListener('pointermove', onMove);
          nodeEl.removeEventListener('pointerup', onUp);
          nodeEl.removeEventListener('pointercancel', onUp);
          updateVisuals();
        };
        nodeEl.addEventListener('pointermove', onMove);
        nodeEl.addEventListener('pointerup', onUp);
        nodeEl.addEventListener('pointercancel', onUp);
      });
    });

    renderDbGrid();
    renderPresetBar();
    updateVisuals();
  }

  button.addEventListener('click', (e) => {
    e.stopPropagation();
    const m = ensureModal();
    isOpen = true;
    initialSnap = null;
    m.hidden = false;
    buildModalBody();
    load(true);
  });

  load();

  return {
    reload: () => load(false),
    onChange(path, prop, value) {
      const key = path === '/Evil/Engine/GlobalEQMain' ? 'main' : path === '/Evil/Engine/GlobalEQAmp' ? 'amp' : null;
      if (!key) return;
      if (data?.[key] && prop === 'On') { data[key].on = !!value; updateBtn(); }
      if (prop === 'Curve') return;
      if (dragging) return;
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => load(false), 180);
    },
  };
}

// =========================================================================================
// 2. Per-Slot EQ & Mix Dedicated Studio Modal Dialog
// =========================================================================================
export function openSlotEqModal({ block, slotControls, write, onUpdate }) {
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

  const W = 680, H = 264, padL = 40, padR = 14, padT = 16, padB = 28;
  const plotW = W - padL - padR;
  const plotH = H - padT - padB;
  const logMin = Math.log10(20), logMax = Math.log10(20000);
  const toX = (f) => padL + ((Math.log10(Math.max(20, Math.min(20000, f))) - logMin) / (logMax - logMin)) * plotW;
  const xToFreq = (x) => Math.pow(10, logMin + (Math.max(0, Math.min(plotW, x - padL)) / plotW) * (logMax - logMin));
  let dbRange = 18;
  const toY = (db) => padT + ((dbRange - Math.max(-dbRange, Math.min(dbRange, db))) / (2 * dbRange)) * plotH;
  const yToDb = (y) => dbRange - (Math.max(0, Math.min(plotH, y - padT)) / plotH) * (2 * dbRange);

  const CURVE_N = 170;
  const curveFreqs = Array.from({ length: CURVE_N }, (_, i) => Math.pow(10, logMin + (i / (CURVE_N - 1)) * (logMax - logMin)));
  const curveXs = curveFreqs.map((f) => toX(f));
  const majorFreqs = [[20, '20'], [50, '50'], [100, '100'], [200, '200'], [500, '500'], [1000, '1k'], [2000, '2k'], [5000, '5k'], [10000, '10k'], [20000, '20k']];
  const minorFreqs = [30, 40, 60, 80, 150, 300, 400, 700, 1500, 3000, 4000, 7000, 15000];

  let selectedBand = 'mid'; // 'lc' | 'mid' | 'hc'
  let draggingNode = null; // 'lc' | 'mid' | 'hc' | 'q' | null
  let hoveredNode = null;

  let modal = document.getElementById('slotEqModal');
  if (modal) modal.remove();
  modal = document.createElement('div');
  modal.id = 'slotEqModal';
  modal.className = 'modal';
  modal.innerHTML = `
    <div class="modal-box seq-modal-box">
      <div class="file-modal-head">
        <h3>${esc(block.name)} — Slot EQ &amp; Mix</h3>
        <button type="button" class="close" id="seqCloseBtn" aria-label="Close">×</button>
      </div>
      <div class="seq-modal">
        <div class="seq-main">
          <div class="seq-graph-col">
            <svg class="seq-svg" id="seqSvg" viewBox="0 0 ${W} ${H}">
              <defs>
                <clipPath id="seqPlotClip"><rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" /></clipPath>
                <linearGradient id="seqFillOn" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stop-color="#3ddc97" stop-opacity="0.24" />
                  <stop offset="100%" stop-color="#3ddc97" stop-opacity="0.02" />
                </linearGradient>
                <linearGradient id="seqFillOff" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stop-color="#9aa3b2" stop-opacity="0.12" />
                  <stop offset="100%" stop-color="#9aa3b2" stop-opacity="0.01" />
                </linearGradient>
              </defs>
              <rect x="${padL}" y="${padT}" width="${plotW}" height="${plotH}" fill="#0c0e13" stroke="#262b36" stroke-width="1" rx="3" />
              ${minorFreqs.map((f) => `<line x1="${toX(f).toFixed(1)}" y1="${padT}" x2="${toX(f).toFixed(1)}" y2="${padT + plotH}" stroke="#151922" stroke-width="0.75" />`).join('')}
              ${majorFreqs.map(([f, lbl]) => `
                <line x1="${toX(f).toFixed(1)}" y1="${padT}" x2="${toX(f).toFixed(1)}" y2="${padT + plotH}" stroke="#202531" stroke-width="1" />
                <text x="${toX(f).toFixed(1)}" y="${H - 8}" fill="#7c8697" font-size="9.5" text-anchor="middle">${lbl}</text>`).join('')}
              <g data-seq-db-grid></g>
              <g clip-path="url(#seqPlotClip)">
                <path data-lc-curve fill="none" stroke="#38bdf8" stroke-width="1.2" stroke-opacity="0.48" />
                <path data-hc-curve fill="none" stroke="#ec4899" stroke-width="1.2" stroke-opacity="0.48" />
                <path data-mid-fill fill="#f59e0b" fill-opacity="0.11" />
                <path data-mid-curve fill="none" stroke="#f59e0b" stroke-width="1.3" stroke-opacity="0.55" />
                <path data-total-fill fill="url(#seqFillOn)" />
                <path data-total-curve fill="none" stroke="#3ddc97" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" />
                <line data-sel-stem y1="${padT}" y2="${padT + plotH}" stroke-width="1" stroke-opacity="0.3" stroke-dasharray="3 3" style="pointer-events:none" />
                <line data-q-span stroke="#f59e0b" stroke-width="1.25" stroke-opacity="0.6" stroke-dasharray="3 2" style="pointer-events:none" />
                <line data-cross-x y1="${padT}" y2="${padT + plotH}" stroke="#94a3b8" stroke-width="0.8" stroke-opacity="0.28" stroke-dasharray="2 3" style="display:none;pointer-events:none" />
                <line data-cross-y x1="${padL}" x2="${padL + plotW}" stroke="#94a3b8" stroke-width="0.8" stroke-opacity="0.28" stroke-dasharray="2 3" style="display:none;pointer-events:none" />
              </g>
              <text data-seq-hud x="${padL + plotW - 6}" y="${padT + 13}" fill="#7f8b9c" font-size="9.5" font-weight="600" text-anchor="end" style="pointer-events:none"></text>
              <g data-q-handles>
                <g class="eq-q-handle" data-seq-q-side="left" style="cursor:ew-resize">
                  <circle r="10" fill="transparent" />
                  <rect x="-3.8" y="-3.8" width="7.6" height="7.6" transform="rotate(45)" fill="#0f1217" stroke="#f59e0b" stroke-width="1.7" />
                </g>
                <g class="eq-q-handle" data-seq-q-side="right" style="cursor:ew-resize">
                  <circle r="10" fill="transparent" />
                  <rect x="-3.8" y="-3.8" width="7.6" height="7.6" transform="rotate(45)" fill="#0f1217" stroke="#f59e0b" stroke-width="1.7" />
                </g>
              </g>
              <g data-seq-nodes>
                <g class="eq-node" data-seq-node="lc" style="cursor:ew-resize">
                  <circle class="eq-node-halo" r="14" fill="#38bdf8" fill-opacity="0.16" />
                  <circle class="eq-node-dot" r="8" fill="#12161e" stroke="#38bdf8" stroke-width="2.2" />
                  <text y="3.2" fill="#f3f5f8" font-size="8.5" font-weight="700" text-anchor="middle" style="pointer-events:none">LC</text>
                </g>
                <g class="eq-node" data-seq-node="mid" style="cursor:grab">
                  <circle class="eq-node-halo" r="15" fill="#f59e0b" fill-opacity="0.18" />
                  <circle class="eq-node-dot" r="8.5" fill="#12161e" stroke="#f59e0b" stroke-width="2.2" />
                  <text y="3.2" fill="#f3f5f8" font-size="9.5" font-weight="700" text-anchor="middle" style="pointer-events:none">M</text>
                </g>
                <g class="eq-node" data-seq-node="hc" style="cursor:ew-resize">
                  <circle class="eq-node-halo" r="14" fill="#ec4899" fill-opacity="0.16" />
                  <circle class="eq-node-dot" r="8" fill="#12161e" stroke="#ec4899" stroke-width="2.2" />
                  <text y="3.2" fill="#f3f5f8" font-size="8.5" font-weight="700" text-anchor="middle" style="pointer-events:none">HC</text>
                </g>
              </g>
              <g data-seq-callout style="display:none;pointer-events:none">
                <rect data-callout-bg rx="5" fill="#10141c" fill-opacity="0.95" stroke="#384354" stroke-width="1" />
                <text data-callout-txt fill="#eef3fa" font-size="10" font-weight="600"></text>
              </g>
            </svg>
          </div>

          <div class="seq-sidebar">
            <div class="seq-side-row">
              <span class="seq-lbl">EQ</span>
              <button type="button" class="seq-switch" id="seqEqSwitch" role="switch" aria-label="Toggle Slot EQ"></button>
            </div>
            <div class="seq-band-tabs" title="Select band to edit">
              <button type="button" class="chip seq-band-tab" data-seq-tab="lc">Low Cut</button>
              <button type="button" class="chip seq-band-tab" data-seq-tab="mid">Mid</button>
              <button type="button" class="chip seq-band-tab" data-seq-tab="hc">High Cut</button>
            </div>
            <div class="seq-field-group">
              <span class="seq-field-lbl">Frequency</span>
              <div class="seq-num-box" id="seqFreqBox" title="Click to type frequency or drag node on graph"></div>
            </div>
            <div class="seq-field-group" id="seqGainGroup">
              <span class="seq-field-lbl">Gain</span>
              <div class="seq-num-box" id="seqGainBox" title="Click to type Mid gain in dB"></div>
            </div>
            <div class="seq-field-group" id="seqQGroup">
              <span class="seq-field-lbl">Q</span>
              <div class="seq-num-box" id="seqQBox" title="Click to type Mid Q"></div>
            </div>
            <div class="seq-side-spacer"></div>
            <button type="button" class="chip seq-reset-btn" id="seqResetBtn" title="Reset Slot EQ, Mix & Phase to defaults">Reset</button>
            <button type="button" class="chip seq-scale-btn" id="seqScaleBtn" title="Cycle vertical dB display scale"></button>
          </div>
        </div>

        <div class="seq-bottom-row">
          ${cMix ? `
            <div class="seq-slider-ctrl seq-mix-ctrl" title="Wet/Dry Block Mix (double-click to reset to 100%)">
              <span class="seq-lbl">Block Mix</span>
              <input type="range" class="seq-range" id="seqMix" min="0" max="100" step="1" />
              <strong class="seq-val" id="seqMixVal"></strong>
            </div>` : ''}
          ${(cPhL || cPhR) ? `
            <div class="seq-phase-wrap">
              <span class="seq-lbl">Phase Φ</span>
              <button type="button" class="seq-switch" id="seqPhaseSwitch" role="switch" aria-label="Invert stereo phase"></button>
              <div class="seq-phase-lr" title="Independent Left / Right polarity invert">
                ${cPhL ? '<button type="button" class="chip seq-lr-btn" id="seqPhaseL">L</button>' : ''}
                ${cPhR ? '<button type="button" class="chip seq-lr-btn" id="seqPhaseR">R</button>' : ''}
              </div>
            </div>` : ''}
        </div>
      </div>
    </div>`;

  const close = () => {
    document.removeEventListener('keydown', onKey);
    modal.remove();
  };
  const onKey = (e) => { if (e.key === 'Escape') close(); };
  document.addEventListener('keydown', onKey);
  modal.addEventListener('click', (e) => { if (e.target === modal) close(); });
  modal.querySelector('#seqCloseBtn').addEventListener('click', close);
  document.body.append(modal);

  const svg = modal.querySelector('#seqSvg');
  const dbGridG = svg.querySelector('[data-seq-db-grid]');
  const lcCurveEl = svg.querySelector('[data-lc-curve]');
  const hcCurveEl = svg.querySelector('[data-hc-curve]');
  const midCurveEl = svg.querySelector('[data-mid-curve]');
  const midFillEl = svg.querySelector('[data-mid-fill]');
  const totalCurveEl = svg.querySelector('[data-total-curve]');
  const totalFillEl = svg.querySelector('[data-total-fill]');
  const selStemEl = svg.querySelector('[data-sel-stem]');
  const qSpanEl = svg.querySelector('[data-q-span]');
  const qHandlesG = svg.querySelector('[data-q-handles]');
  const qLeftEl = svg.querySelector('[data-seq-q-side="left"]');
  const qRightEl = svg.querySelector('[data-seq-q-side="right"]');
  const crossX = svg.querySelector('[data-cross-x]');
  const crossY = svg.querySelector('[data-cross-y]');
  const hudTxt = svg.querySelector('[data-seq-hud]');
  const lcNode = svg.querySelector('[data-seq-node="lc"]');
  const midNode = svg.querySelector('[data-seq-node="mid"]');
  const hcNode = svg.querySelector('[data-seq-node="hc"]');
  const calloutG = svg.querySelector('[data-seq-callout]');
  const calloutBg = calloutG.querySelector('[data-callout-bg]');
  const calloutTxt = calloutG.querySelector('[data-callout-txt]');
  const eqSwitch = modal.querySelector('#seqEqSwitch');
  const freqBox = modal.querySelector('#seqFreqBox');
  const gainGroup = modal.querySelector('#seqGainGroup');
  const gainBox = modal.querySelector('#seqGainBox');
  const qGroup = modal.querySelector('#seqQGroup');
  const qBox = modal.querySelector('#seqQBox');
  const scaleBtn = modal.querySelector('#seqScaleBtn');
  const mixInp = modal.querySelector('#seqMix');
  const mixVal = modal.querySelector('#seqMixVal');
  const phaseSwitch = modal.querySelector('#seqPhaseSwitch');
  const phaseLBtn = modal.querySelector('#seqPhaseL');
  const phaseRBtn = modal.querySelector('#seqPhaseR');

  const setCtrl = (ctrl, val) => {
    if (!ctrl) return;
    ctrl.value = val;
    write(block.path, ctrl.key, val);
    onUpdate?.();
  };

  const renderDbGrid = () => {
    const step = dbRange === 24 ? 8 : dbRange === 18 ? 6 : 4;
    const lines = [];
    for (let db = -dbRange; db <= dbRange; db += step) {
      const y = toY(db);
      const isZero = db === 0;
      lines.push(`
        <line x1="${padL}" y1="${y.toFixed(1)}" x2="${padL + plotW}" y2="${y.toFixed(1)}"
              stroke="${isZero ? '#343c4c' : '#181c24'}" stroke-width="${isZero ? '1.2' : '0.8'}" />
        <text x="${padL - 6}" y="${(y + 3.2).toFixed(1)}" fill="${isZero ? '#9aa4b4' : '#6c7585'}"
              font-size="9.5" text-anchor="end">${db > 0 ? '+' : ''}${db}</text>`);
    }
    dbGridG.innerHTML = lines.join('');
    scaleBtn.textContent = `±${dbRange} dB`;
  };

  const showCallout = (ax, ay, text, color) => {
    calloutTxt.textContent = text;
    const w = Math.max(96, text.length * 6.3 + 16);
    const h = 22;
    let bx = ax + 14;
    if (bx + w > padL + plotW - 4) bx = ax - w - 14;
    bx = Math.max(padL + 4, bx);
    let by = ay - h - 10;
    if (by < padT + 4) by = ay + 14;
    by = Math.min(padT + plotH - h - 4, by);
    calloutBg.setAttribute('x', bx.toFixed(1));
    calloutBg.setAttribute('y', by.toFixed(1));
    calloutBg.setAttribute('width', w.toFixed(1));
    calloutBg.setAttribute('height', String(h));
    calloutBg.setAttribute('stroke', color);
    calloutTxt.setAttribute('x', (bx + 8).toFixed(1));
    calloutTxt.setAttribute('y', (by + 14.8).toFixed(1));
    calloutG.style.display = '';
  };

  const updateVisuals = () => {
    const eqOn = !!cOn?.value;
    const lcHz = cHP ? paramToReal(cHP, cHP.value) : 25;
    const hcHz = cLP ? paramToReal(cLP, cLP.value) : 16000;
    const midHz = cF ? paramToReal(cF, cF.value) : 566;
    const midDb = cG ? paramToReal(cG, cG.value) : 0;
    const midQ = cQ ? paramToReal(cQ, cQ.value) : 0.7;

    eqSwitch.classList.toggle('on', eqOn);
    eqSwitch.setAttribute('aria-checked', String(eqOn));

    const lcActive = cHP && lcHz > cHP.min + 1;
    const hcActive = cLP && hcHz < cLP.max - 50;
    const cLc = lcActive ? computeBiquadCoeffs('low_cut', SR, lcHz, 0.707, 0) : null;
    const cHc = hcActive ? computeBiquadCoeffs('high_cut', SR, hcHz, 0.707, 0) : null;
    const cMid = computeBiquadCoeffs('peaking', SR, midHz, Math.max(0.25, midQ), midDb);

    const lcPts = [], hcPts = [], midPts = [], totPts = [];
    const zY = toY(0);
    for (let p = 0; p < CURVE_N; p++) {
      const f = curveFreqs[p];
      const xStr = curveXs[p].toFixed(1);
      const dLc = cLc ? biquadMagDb(cLc, SR, f) : 0;
      const dHc = cHc ? biquadMagDb(cHc, SR, f) : 0;
      const dMid = biquadMagDb(cMid, SR, f);
      const pref = p === 0 ? 'M' : 'L';
      if (cLc) lcPts.push(`${pref} ${xStr} ${toY(dLc).toFixed(1)}`);
      if (cHc) hcPts.push(`${pref} ${xStr} ${toY(dHc).toFixed(1)}`);
      midPts.push(`${pref} ${xStr} ${toY(dMid).toFixed(1)}`);
      totPts.push(`${pref} ${xStr} ${toY(dLc + dHc + dMid).toFixed(1)}`);
    }

    lcCurveEl.setAttribute('d', lcPts.join(' '));
    lcCurveEl.style.display = cLc ? '' : 'none';
    hcCurveEl.setAttribute('d', hcPts.join(' '));
    hcCurveEl.style.display = cHc ? '' : 'none';
    const midD = midPts.join(' ');
    midCurveEl.setAttribute('d', midD);
    midFillEl.setAttribute('d', `${midD} L ${curveXs[CURVE_N - 1].toFixed(1)} ${zY.toFixed(1)} L ${curveXs[0].toFixed(1)} ${zY.toFixed(1)} Z`);
    const totD = totPts.join(' ');
    totalCurveEl.setAttribute('d', totD);
    totalCurveEl.setAttribute('stroke', eqOn ? '#3ddc97' : '#7c8594');
    totalFillEl.setAttribute('d', `${totD} L ${curveXs[CURVE_N - 1].toFixed(1)} ${zY.toFixed(1)} L ${curveXs[0].toFixed(1)} ${zY.toFixed(1)} Z`);
    totalFillEl.setAttribute('fill', eqOn ? 'url(#seqFillOn)' : 'url(#seqFillOff)');

    const lcX = toX(lcHz), midX = toX(midHz), midY = toY(midDb), hcX = toX(hcHz);
    lcNode.setAttribute('transform', `translate(${lcX.toFixed(1)}, ${zY.toFixed(1)})`);
    midNode.setAttribute('transform', `translate(${midX.toFixed(1)}, ${midY.toFixed(1)})`);
    hcNode.setAttribute('transform', `translate(${hcX.toFixed(1)}, ${zY.toFixed(1)})`);
    lcNode.classList.toggle('active', selectedBand === 'lc' || draggingNode === 'lc');
    midNode.classList.toggle('active', selectedBand === 'mid' || draggingNode === 'mid' || draggingNode === 'q');
    hcNode.classList.toggle('active', selectedBand === 'hc' || draggingNode === 'hc');

    const stemX = selectedBand === 'lc' ? lcX : selectedBand === 'hc' ? hcX : midX;
    const stemClr = selectedBand === 'lc' ? '#38bdf8' : selectedBand === 'hc' ? '#ec4899' : '#f59e0b';
    selStemEl.setAttribute('x1', stemX.toFixed(1));
    selStemEl.setAttribute('x2', stemX.toFixed(1));
    selStemEl.setAttribute('stroke', stemClr);

    if (selectedBand === 'mid' && cQ) {
      const [fL, fH] = bandwidthFreqs(midHz, midQ);
      const lx = Math.max(padL + 6, toX(fL)), rx = Math.min(padL + plotW - 6, toX(fH));
      qSpanEl.setAttribute('x1', lx.toFixed(1));
      qSpanEl.setAttribute('x2', rx.toFixed(1));
      qSpanEl.setAttribute('y1', midY.toFixed(1));
      qSpanEl.setAttribute('y2', midY.toFixed(1));
      qSpanEl.style.display = '';
      qLeftEl.setAttribute('transform', `translate(${lx.toFixed(1)}, ${midY.toFixed(1)})`);
      qRightEl.setAttribute('transform', `translate(${rx.toFixed(1)}, ${midY.toFixed(1)})`);
      qHandlesG.style.display = '';
    } else {
      qSpanEl.style.display = 'none';
      qHandlesG.style.display = 'none';
    }

    const focus = draggingNode || hoveredNode;
    if (focus === 'lc') showCallout(lcX, zY, `Low Cut: ${fmtEqFreq(lcHz)}`, '#38bdf8');
    else if (focus === 'hc') showCallout(hcX, zY, `High Cut: ${fmtEqFreq(hcHz)}`, '#ec4899');
    else if (focus === 'mid' || focus === 'q') {
      const note = freqToNoteName(midHz);
      showCallout(midX, midY, `Mid: ${fmtEqFreq(midHz)}${note ? ` (${note})` : ''} · ${fmtEqDb(midDb)} · Q ${midQ.toFixed(2)}`, '#f59e0b');
    } else {
      calloutG.style.display = 'none';
    }

    // Sidebar
    modal.querySelectorAll('[data-seq-tab]').forEach((b) => b.classList.toggle('active', b.dataset.seqTab === selectedBand));
    const selHz = selectedBand === 'lc' ? lcHz : selectedBand === 'hc' ? hcHz : midHz;
    if (freqBox.dataset.editing !== '1') freqBox.textContent = fmtEqFreq(selHz);
    gainGroup.style.display = selectedBand === 'mid' && cG ? '' : 'none';
    qGroup.style.display = selectedBand === 'mid' && cQ ? '' : 'none';
    if (gainBox.dataset.editing !== '1') gainBox.textContent = fmtEqDb(midDb);
    if (qBox.dataset.editing !== '1') qBox.textContent = midQ.toFixed(2);

    if (cMix && mixInp) {
      const pct = Math.round(paramToReal(cMix, cMix.value));
      mixInp.value = String(pct);
      mixInp.style.setProperty('--fill-pct', `${pct}%`);
      if (mixVal.dataset.editing !== '1') mixVal.textContent = `${pct} %`;
    }
    if (phaseSwitch) {
      const both = !!(cPhL?.value && cPhR?.value);
      phaseSwitch.classList.toggle('on', both);
      phaseSwitch.setAttribute('aria-checked', String(both));
    }
    phaseLBtn?.classList.toggle('active', !!cPhL?.value);
    phaseRBtn?.classList.toggle('active', !!cPhR?.value);
  };

  // Wire controls
  eqSwitch.addEventListener('click', () => { setCtrl(cOn, !cOn.value); updateVisuals(); });
  modal.querySelectorAll('[data-seq-tab]').forEach((b) => {
    b.addEventListener('click', () => { selectedBand = b.dataset.seqTab; updateVisuals(); });
  });
  scaleBtn.addEventListener('click', () => {
    dbRange = dbRange === 12 ? 18 : dbRange === 18 ? 24 : 12;
    renderDbGrid();
    updateVisuals();
  });
  modal.querySelector('#seqResetBtn').addEventListener('click', () => {
    if (cHP && typeof cHP.def === 'number') setCtrl(cHP, cHP.def);
    if (cLP && typeof cLP.def === 'number') setCtrl(cLP, cLP.def);
    if (cF && typeof cF.def === 'number') setCtrl(cF, cF.def);
    if (cG && typeof cG.def === 'number') setCtrl(cG, cG.def);
    if (cQ && typeof cQ.def === 'number') setCtrl(cQ, cQ.def);
    if (cMix && typeof cMix.def === 'number') setCtrl(cMix, cMix.def);
    if (cPhL) setCtrl(cPhL, false);
    if (cPhR) setCtrl(cPhR, false);
    updateVisuals();
  });

  if (cMix && mixInp) {
    mixInp.addEventListener('input', () => {
      setCtrl(cMix, realToParam(cMix, parseFloat(mixInp.value)));
      updateVisuals();
    });
    mixInp.addEventListener('dblclick', () => {
      setCtrl(cMix, typeof cMix.def === 'number' ? cMix.def : 1);
      updateVisuals();
    });
  }
  phaseSwitch?.addEventListener('click', () => {
    const next = !(cPhL?.value && cPhR?.value);
    if (cPhL) setCtrl(cPhL, next);
    if (cPhR) setCtrl(cPhR, next);
    updateVisuals();
  });
  phaseLBtn?.addEventListener('click', () => { setCtrl(cPhL, !cPhL.value); updateVisuals(); });
  phaseRBtn?.addEventListener('click', () => { setCtrl(cPhR, !cPhR.value); updateVisuals(); });

  wireInlineEdit(
    freqBox,
    () => {
      const c = selectedBand === 'lc' ? cHP : selectedBand === 'hc' ? cLP : cF;
      return c ? String(Math.round(paramToReal(c, c.value))) : '';
    },
    (raw) => {
      if (raw !== null) {
        const hz = parseFreqInput(raw);
        const c = selectedBand === 'lc' ? cHP : selectedBand === 'hc' ? cLP : cF;
        if (hz !== null && c) setCtrl(c, realToParam(c, hz));
      }
      updateVisuals();
    },
  );
  wireInlineEdit(
    gainBox,
    () => (cG ? paramToReal(cG, cG.value).toFixed(1) : '0.0'),
    (raw) => {
      if (raw !== null && cG) {
        const db = parseFloat(raw);
        if (Number.isFinite(db)) setCtrl(cG, realToParam(cG, db));
      }
      updateVisuals();
    },
  );
  wireInlineEdit(
    qBox,
    () => (cQ ? paramToReal(cQ, cQ.value).toFixed(2) : '0.70'),
    (raw) => {
      if (raw !== null && cQ) {
        const qv = parseFloat(raw);
        if (Number.isFinite(qv)) setCtrl(cQ, realToParam(cQ, qv));
      }
      updateVisuals();
    },
  );

  // SVG hover crosshair & interactive dragging
  const svgPt = (ev) => {
    const r = svg.getBoundingClientRect();
    return { x: ((ev.clientX - r.left) / r.width) * W, y: ((ev.clientY - r.top) / r.height) * H };
  };
  svg.addEventListener('pointermove', (ev) => {
    const pt = svgPt(ev);
    if (pt.x >= padL && pt.x <= padL + plotW && pt.y >= padT && pt.y <= padT + plotH) {
      crossX.setAttribute('x1', pt.x.toFixed(1));
      crossX.setAttribute('x2', pt.x.toFixed(1));
      crossY.setAttribute('y1', pt.y.toFixed(1));
      crossY.setAttribute('y2', pt.y.toFixed(1));
      crossX.style.display = '';
      crossY.style.display = '';
      const hz = xToFreq(pt.x);
      const note = freqToNoteName(hz);
      hudTxt.textContent = `${fmtEqFreq(hz)}${note ? ` (${note})` : ''} · ${fmtEqDb(yToDb(pt.y))}`;
    } else {
      crossX.style.display = 'none';
      crossY.style.display = 'none';
      if (!draggingNode) hudTxt.textContent = '';
    }
  });
  svg.addEventListener('pointerleave', () => {
    crossX.style.display = 'none';
    crossY.style.display = 'none';
    if (!draggingNode) hudTxt.textContent = '';
  });

  const wireCutDrag = (nodeEl, id, ctrl) => {
    if (!ctrl) { nodeEl.style.display = 'none'; return; }
    nodeEl.addEventListener('pointerenter', () => { hoveredNode = id; updateVisuals(); });
    nodeEl.addEventListener('pointerleave', () => { if (hoveredNode === id) hoveredNode = null; updateVisuals(); });
    nodeEl.addEventListener('dblclick', () => { if (typeof ctrl.def === 'number') { setCtrl(ctrl, ctrl.def); updateVisuals(); } });
    nodeEl.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      selectedBand = id;
      draggingNode = id;
      nodeEl.setPointerCapture(ev.pointerId);
      const startX = svgPt(ev).x;
      const startHz = paramToReal(ctrl, ctrl.value);
      const onMove = (me) => {
        const dx = (svgPt(me).x - startX) * (me.altKey ? 0.25 : 1);
        const hz = snapEqFreq(xToFreq(toX(startHz) + dx), ctrl.min, ctrl.max);
        setCtrl(ctrl, realToParam(ctrl, hz));
        updateVisuals();
      };
      const onUp = () => {
        draggingNode = null;
        nodeEl.removeEventListener('pointermove', onMove);
        nodeEl.removeEventListener('pointerup', onUp);
        nodeEl.removeEventListener('pointercancel', onUp);
        updateVisuals();
      };
      nodeEl.addEventListener('pointermove', onMove);
      nodeEl.addEventListener('pointerup', onUp);
      nodeEl.addEventListener('pointercancel', onUp);
      updateVisuals();
    });
  };
  wireCutDrag(lcNode, 'lc', cHP);
  wireCutDrag(hcNode, 'hc', cLP);

  if (cF && cG) {
    midNode.addEventListener('pointerenter', () => { hoveredNode = 'mid'; updateVisuals(); });
    midNode.addEventListener('pointerleave', () => { if (hoveredNode === 'mid') hoveredNode = null; updateVisuals(); });
    midNode.addEventListener('dblclick', () => {
      if (typeof cG.def === 'number') setCtrl(cG, cG.def);
      if (cQ && typeof cQ.def === 'number') setCtrl(cQ, cQ.def);
      updateVisuals();
    });
    midNode.addEventListener('wheel', (ev) => {
      if (!cQ) return;
      ev.preventDefault();
      const nextQ = paramToReal(cQ, cQ.value) * (ev.deltaY < 0 ? 1.08 : 1 / 1.08);
      setCtrl(cQ, realToParam(cQ, nextQ));
      updateVisuals();
    }, { passive: false });
    midNode.addEventListener('pointerdown', (ev) => {
      if (ev.button !== 0) return;
      ev.preventDefault();
      ev.stopPropagation();
      selectedBand = 'mid';
      draggingNode = 'mid';
      midNode.setPointerCapture(ev.pointerId);
      const startPt = svgPt(ev);
      const startHz = paramToReal(cF, cF.value);
      const startDb = paramToReal(cG, cG.value);
      const startQ = cQ ? paramToReal(cQ, cQ.value) : 0.7;
      const onMove = (me) => {
        const pt = svgPt(me);
        if (me.shiftKey && cQ) {
          setCtrl(cQ, realToParam(cQ, startQ * Math.pow(1.015, startPt.y - pt.y)));
          updateVisuals();
          return;
        }
        const scale = me.altKey ? 0.25 : 1;
        const hz = snapEqFreq(xToFreq(toX(startHz) + (pt.x - startPt.x) * scale), cF.min, cF.max);
        const db = Math.max(cG.min, Math.min(cG.max, Math.round(yToDb(toY(startDb) + (pt.y - startPt.y) * scale) * 10) / 10));
        setCtrl(cF, realToParam(cF, hz));
        setCtrl(cG, realToParam(cG, db));
        updateVisuals();
      };
      const onUp = () => {
        draggingNode = null;
        midNode.removeEventListener('pointermove', onMove);
        midNode.removeEventListener('pointerup', onUp);
        midNode.removeEventListener('pointercancel', onUp);
        updateVisuals();
      };
      midNode.addEventListener('pointermove', onMove);
      midNode.addEventListener('pointerup', onUp);
      midNode.addEventListener('pointercancel', onUp);
      updateVisuals();
    });
  } else {
    midNode.style.display = 'none';
  }

  for (const hEl of [qLeftEl, qRightEl]) {
    const side = hEl.dataset.seqQSide;
    hEl.addEventListener('pointerdown', (ev) => {
      if (!cF || !cQ) return;
      ev.preventDefault();
      ev.stopPropagation();
      selectedBand = 'mid';
      draggingNode = 'q';
      hEl.setPointerCapture(ev.pointerId);
      const onMove = (me) => {
        const qVal = qFromBandwidthHandle(paramToReal(cF, cF.value), xToFreq(svgPt(me).x), side, cQ.min, cQ.max);
        setCtrl(cQ, realToParam(cQ, qVal));
        updateVisuals();
      };
      const onUp = () => {
        draggingNode = null;
        hEl.removeEventListener('pointermove', onMove);
        hEl.removeEventListener('pointerup', onUp);
        hEl.removeEventListener('pointercancel', onUp);
        updateVisuals();
      };
      hEl.addEventListener('pointermove', onMove);
      hEl.addEventListener('pointerup', onUp);
      hEl.addEventListener('pointercancel', onUp);
    });
  }

  renderDbGrid();
  updateVisuals();
  return { close, refresh: updateVisuals };
}
