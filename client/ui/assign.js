// Hardware Assignments view: Footswitches & Scenes (FS 1-6/8/10), HeadRush Control (HC 1-12), + Expression Pedals (Pedal 1 & 2).
// Renders inside #editor (full width) so 6 footswitch cards and 4 pedal slots have room to breathe.
import { renderHcSwitchesSection } from './hc-editor.js';
import { createColorSelect, isColorSelectOpen } from './color-select.js';

const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
    else if (k === 'style') n.style.cssText = v;
    else if (k.startsWith('on')) n.addEventListener(k.slice(2), v);
    else if (v !== undefined && v !== null) n.setAttribute(k, v);
  }
  for (const k of kids) if (k !== null && k !== undefined && k !== false) n.append(k);
  return n;
};

const post = async (url, body) => {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `${url} failed (${r.status})`);
  return j;
};

const COLOURS = {
  Off: '#5b6068', Green: '#3ddc97', 'Dark Green': '#2fa36e', Yellow: '#f2d24b', Orange: '#f29a3b', Red: '#e5534b',
  Pink: '#f06ab4', Purple: '#a66cf2', Blue: '#4b8bf2', 'Light Blue': '#5cc8f2', White: '#e8eaed', Grey: '#8b9098',
  Turquoise: '#33d1c4', Black: '#5b6068',
};

export function createAssignController({ container, presetCache, modal, toast, onClose }) {
  const st = { open: false, tab: 'fs', bank: 'all', pedal: 1, data: null, extAmp: null, midi: null, hc: { rig: '', switches: [] }, hcSceneTabs: new Map(), sceneTab: Array(12).fill(1) };
  let reloadTimer = null;
  let pendingRefresh = false;
  let lastLocalSave = 0;

  const isInteracting = () => {
    if (container.classList.contains('is-dragging')) return true;
    if (isColorSelectOpen()) return true;
    const a = document.activeElement;
    return !!(a && container.contains(a) && a.matches('input, select, textarea'));
  };

  container.addEventListener('focusout', () => {
    if (st.open && pendingRefresh) {
      setTimeout(() => {
        if (st.open && pendingRefresh && !isInteracting()) {
          pendingRefresh = false;
          load().catch(() => {});
        }
      }, 150);
    }
  });

  async function load() {
    const [r, ea, md, hc] = await Promise.all([
      fetch('/api/assign'),
      fetch('/api/extamp').then((x) => (x.ok ? x.json() : { available: false })).catch(() => ({ available: false })),
      fetch('/api/midi').then((x) => (x.ok ? x.json() : null)).catch(() => null),
      fetch('/api/hc-switches').then((x) => (x.ok ? x.json() : { rig: '', switches: [] })).catch(() => ({ rig: '', switches: [] })),
    ]);
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? 'could not read hardware assignments');
    st.data = await r.json();
    st.extAmp = ea;
    st.midi = md;
    st.hc = hc;
    if (st.open) {
      if (isInteracting()) { pendingRefresh = true; return; }
      render();
    }
  }

  async function open(tab = st.tab) {
    st.open = true;
    st.tab = tab;
    container.replaceChildren(el('div', { class: 'empty' }, 'Loading hardware assignments…'));
    try { await load(); }
    catch (e) { toast(e.message); container.replaceChildren(el('div', { class: 'empty' }, e.message)); }
  }

  function close() {
    st.open = false;
  }

  async function saveFs(n, props, createState2 = false) {
    lastLocalSave = performance.now();
    try {
      const updated = await post('/api/assign/footswitch', { n, props, createState2 });
      if (st.data) st.data.switches[n - 1] = updated;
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

  async function triggerFs(n) {
    try { await post('/api/footswitch', { n }); }
    catch (e) { toast(e.message); }
  }

  async function swapFs(from, to) {
    if (from === to) return;
    lastLocalSave = performance.now();
    // Keep selected scene state tab paired with the moved switch.
    const tmpTab = st.sceneTab[from - 1];
    st.sceneTab[from - 1] = st.sceneTab[to - 1];
    st.sceneTab[to - 1] = tmpTab;
    try {
      st.data = await post('/api/assign/footswitch/move', { from, to });
      if (st.open) render();
      toast(`Swapped FS ${from} and FS ${to}`, true);
    } catch (e) {
      toast(e.message);
      load().catch(() => {});
    }
  }

  function startCardDrag(e, sw, card) {
    if (e.button !== 0 || e.target.closest('button, select, input')) return;
    const x0 = e.clientX, y0 = e.clientY;
    let ghost = null, targetN = null, targetEl = null;

    const findTarget = (cx, cy) => {
      const hit = document.elementFromPoint(cx, cy)?.closest?.('.fs-card[data-fs]');
      if (!hit || hit === card) return null;
      return hit;
    };
    const setTarget = (elHit) => {
      if (elHit === targetEl) return;
      targetEl?.classList.remove('drop-target');
      targetEl = elHit;
      targetN = elHit ? Number(elHit.dataset.fs) : null;
      targetEl?.classList.add('drop-target');
    };

    const move = (ev) => {
      if (!ghost) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return;
        ghost = el('div', { class: 'fs-drag-ghost', style: `--c: ${card.style.getPropertyValue('--c')}` },
          el('span', { class: 'fs-id' }, `FS ${sw.n}`),
          el('span', {}, sw.text || sw.module || 'Unassigned'));
        document.body.append(ghost);
        card.classList.add('dragging');
        container.classList.add('is-dragging');
      }
      ghost.style.transform = `translate(${ev.clientX - ghost.offsetWidth / 2}px, ${ev.clientY - ghost.offsetHeight / 2}px)`;
      setTarget(findTarget(ev.clientX, ev.clientY));
    };

    const end = (ev) => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      if (!ghost) return;
      ghost.remove();
      card.classList.remove('dragging');
      container.classList.remove('is-dragging');
      const to = ev.type === 'pointerup' ? targetN : null;
      setTarget(null);
      if (to != null && to !== sw.n) swapFs(sw.n, to);
    };

    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
  }

  function captureScrollState() {
    const inner = new Map();
    container.querySelectorAll('.fs-card[data-fs] .scene-slots').forEach((el) => {
      const n = el.closest('.fs-card[data-fs]')?.dataset.fs;
      if (n) inner.set(`fs:${n}`, el.scrollTop);
    });
    container.querySelectorAll('.hc-card[data-hc] .hc-scene-slots').forEach((el) => {
      const n = el.closest('.hc-card[data-hc]')?.dataset.hc;
      if (n) inner.set(`hc:${n}`, el.scrollTop);
    });
    return { inner, containerTop: container.scrollTop, winX: window.scrollX, winY: window.scrollY };
  }

  function restoreScrollState(snap) {
    if (!snap) return;
    container.querySelectorAll('.fs-card[data-fs] .scene-slots').forEach((el) => {
      const n = el.closest('.fs-card[data-fs]')?.dataset.fs;
      if (n && snap.inner.has(`fs:${n}`)) el.scrollTop = snap.inner.get(`fs:${n}`);
    });
    container.querySelectorAll('.hc-card[data-hc] .hc-scene-slots').forEach((el) => {
      const n = el.closest('.hc-card[data-hc]')?.dataset.hc;
      if (n && snap.inner.has(`hc:${n}`)) el.scrollTop = snap.inner.get(`hc:${n}`);
    });
    if (snap.containerTop) container.scrollTop = snap.containerTop;
    if (window.scrollY !== snap.winY || window.scrollX !== snap.winX) {
      window.scrollTo(snap.winX, snap.winY);
    }
  }

  function render() {
    if (!st.open || !st.data) return;
    const scrollSnap = captureScrollState();
    const count = st.data.switches.length;
    const model = st.data.capabilities?.modelName;
    const subText = [model, `${count} footswitches${st.data.banks === 2 ? ' (Bank A 1–5 · Bank B 6–10)' : ''}`, 'expression pedals']
      .filter(Boolean).join(' · ');

    const midiTabLabel = st.extAmp?.available ? 'Ext Amp & MIDI' : 'MIDI Out';
    const hcCount = st.hc?.switches?.length ?? 0;
    const head = el('div', { class: 'assign-head' },
      el('div', {},
        el('h2', {}, 'Hardware Assignments'),
        el('div', { class: 'sub' }, subText)),
      el('div', { class: 'seg' },
        el('button', { class: st.tab === 'fs' ? 'active' : '', onclick: () => { st.tab = 'fs'; render(); } }, `Footswitches (1–${count})`),
        el('button', { class: st.tab === 'hc' ? 'active' : '', onclick: () => { st.tab = 'hc'; render(); } }, hcCount ? `HeadRush Control (${hcCount})` : 'HeadRush Control'),
        el('button', { class: st.tab === 'pedal' ? 'active' : '', onclick: () => { st.tab = 'pedal'; render(); } }, 'Expression Pedals'),
        el('button', { class: st.tab === 'midi' ? 'active' : '', onclick: () => { st.tab = 'midi'; render(); } }, midiTabLabel)),
      st.tab === 'fs' && st.data.banks === 2
        ? el('div', { class: 'seg' },
            el('button', { class: st.bank === 'all' ? 'active' : '', onclick: () => { st.bank = 'all'; render(); } }, 'All (10)'),
            el('button', { class: st.bank === 'A' ? 'active' : '', onclick: () => { st.bank = 'A'; render(); } }, 'Bank A (1–5)'),
            el('button', { class: st.bank === 'B' ? 'active' : '', onclick: () => { st.bank = 'B'; render(); } }, 'Bank B (6–10)'))
        : null,
      el('div', { class: 'spacer' }),
      el('button', { class: 'ghost', onclick: () => { close(); onClose?.(); } }, 'Close'));

    const body = st.tab === 'fs'
      ? renderSwitches()
      : st.tab === 'hc'
        ? renderHcSwitchesSection({
            rigName: st.hc?.rig || '',
            switches: st.hc?.switches ?? [],
            chain: st.hc?.chain?.length ? st.hc.chain : (st.data.chain ?? []),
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
          })
        : st.tab === 'pedal' ? renderPedals() : renderExtAmpMidi();
    container.replaceChildren(head, body);
    restoreScrollState(scrollSnap);
  }

  async function saveExtAmp(body) {
    lastLocalSave = performance.now();
    try {
      st.extAmp = await post('/api/extamp', body);
      if (st.open) render();
    } catch (e) { toast(e.message); }
  }

  async function saveMidi(body, okMsg) {
    lastLocalSave = performance.now();
    try {
      st.midi = await post('/api/midi', body);
      if (okMsg) toast(okMsg, true);
      if (st.open) render();
    } catch (e) { toast(e.message); }
  }

  function renderExtAmpMidi() {
    const sections = [];

    if (st.extAmp?.available) {
      const { live, rigDefault, options } = st.extAmp;
      const rigSel = el('select', { onchange: () => saveExtAmp({ rigDefault: +rigSel.value }) },
        ...options.map((opt, i) => el('option', { value: String(i) }, opt)));
      rigSel.value = String(rigDefault);

      sections.push(el('div', { class: 'hw-card' },
        el('div', { class: 'pop-head' },
          el('strong', {}, 'External Amp Switching (TRS Relay)'),
          el('span', { class: 'pill ok' }, 'Core / Prime')),
        el('div', { class: 'extamp-row' },
          el('div', { class: 'extamp-live' },
            el('span', { class: 'label' }, 'Live relay state'),
            el('div', { class: 'chip-row' },
              el('button', { class: `chip ${live.tip ? 'active' : ''}`, onclick: () => saveExtAmp({ live: { ExtAmpTip: !live.tip } }) }, `Tip ${live.tip ? '●' : ''}`),
              el('button', { class: `chip ${live.ring ? 'active' : ''}`, onclick: () => saveExtAmp({ live: { ExtAmpRing: !live.ring } }) }, `Ring ${live.ring ? '●' : ''}`),
              el('button', { class: `chip ${live.both ? 'active' : ''}`, onclick: () => saveExtAmp({ live: { ExtAmpBoth: !live.both } }) }, `Both ${live.both ? '●' : ''}`))),
          el('label', { class: 'extamp-def' },
            el('span', { class: 'label' }, 'State on rig load'),
            rigSel))));
    }

    const m = st.midi;
    if (m) {
      const rigMidiSel = el('select', { onchange: () => saveMidi({ rigMidiOut: rigMidiSel.value }, 'Updated rig-load MIDI message') },
        el('option', { value: '--' }, 'None (--)'),
        ...m.presets.map((p) => el('option', { value: p }, p)));
      rigMidiSel.value = m.rigMidiOut || '--';

      const chSel = el('select', { onchange: () => saveMidi({ settings: { Channel: +chSel.value } }) },
        ...m.settings.channels.map((c, i) => el('option', { value: String(i) }, c)));
      chSel.value = String(m.settings.channel);

      const flagBtn = (label, key, val) => el('button', {
        class: `chip ${val ? 'active' : ''}`,
        onclick: () => saveMidi({ settings: { [key]: !val } }),
      }, label);

      sections.push(el('div', { class: 'hw-card' },
        el('div', { class: 'pop-head' }, el('strong', {}, 'Rig-Load MIDI & Global MIDI Settings')),
        el('div', { class: 'midi-top-grid' },
          el('label', {}, el('span', { class: 'label' }, 'Send MIDI preset on rig load'), rigMidiSel),
          el('label', {}, el('span', { class: 'label' }, 'Global MIDI channel'), chSel)),
        el('div', { class: 'chip-row' },
          flagBtn('MIDI Thru', 'MIDIThrough', m.settings.midiThrough),
          flagBtn('Receive MIDI Clock', 'MBCIn', m.settings.receiveClock),
          flagBtn('Send Program Change', 'SendProgramChange', m.settings.sendPC),
          flagBtn('Receive Program Change', 'ReceiveProgramChange', m.settings.receivePC))));

      const preSel = el('select', { onchange: () => preSel.value && saveMidi({ presetAction: 'load', preset: preSel.value }, `Loaded MIDI preset “${preSel.value}”`) },
        el('option', { value: '' }, m.preset ? `Preset: ${m.preset}` : 'Load MIDI preset…'),
        ...m.presets.map((p) => { const o = el('option', { value: p }, p); if (p === m.preset) o.selected = true; return o; }));

      const createPreset = async () => {
        if (!modal) return;
        let saved;
        const c = await modal('Save MIDI Out preset',
          'Saves the 5 MIDI messages below as a reusable MIDI Out preset on the unit.',
          [{ label: 'Cancel' }, {
            label: 'Save preset', primary: true,
            run: async (val) => { saved = val.trim(); st.midi = await post('/api/midi', { presetAction: 'create', preset: saved }); },
          }],
          { input: m.preset || '' });
        if (c === 'Save preset') { toast(`Saved MIDI preset “${saved}”`, true); render(); }
      };

      const deletePreset = async () => {
        if (!modal || !m.preset) return;
        const target = m.preset;
        const c = await modal(`Delete MIDI preset “${target}”?`,
          'Permanently deletes this MIDI Out preset from the unit.',
          [{ label: 'Cancel' }, {
            label: 'Delete', danger: true,
            run: async () => { st.midi = await post('/api/midi', { presetAction: 'delete', preset: target }); },
          }]);
        if (c === 'Delete') { toast(`Deleted MIDI preset “${target}”`, true); render(); }
      };

      const msgRows = m.messages.map((msg) => {
        const typeSel = el('select', { onchange: () => saveMidi({ messageProps: { [`Type${msg.n}`]: +typeSel.value } }) },
          ...m.types.map((t, i) => el('option', { value: String(i) }, t)));
        typeSel.value = String(msg.type);

        const numInp = (key, val, min, max, disabled) => {
          const inp = el('input', {
            type: 'number', min: String(min), max: String(max), value: String(val),
            disabled: disabled ? '' : undefined,
            onchange: () => {
              const clamped = Math.min(max, Math.max(min, Math.round(Number(inp.value) || 0)));
              inp.value = String(clamped);
              saveMidi({ messageProps: { [key]: clamped } });
            },
          });
          return inp;
        };

        const active = msg.type !== 0;
        const isPC = msg.type === 1;
        return el('div', { class: `midi-row ${active ? 'assigned' : ''}` },
          el('span', { class: 'slot-n' }, `#${msg.n}`),
          el('label', {}, el('span', { class: 'label' }, 'Type'), typeSel),
          el('label', {}, el('span', { class: 'label' }, 'Ch'), numInp(`Chan${msg.n}`, msg.chan, 1, 16, !active)),
          el('label', {}, el('span', { class: 'label' }, isPC ? 'Prog #' : msg.type === 2 ? 'CC #' : 'Note'), numInp(`Val1${msg.n}`, msg.val1, 0, 127, !active)),
          el('label', {}, el('span', { class: 'label' }, msg.type === 2 ? 'Value' : 'Vel'), numInp(`Val2${msg.n}`, msg.val2, 0, 127, !active || isPC)),
          el('label', {}, el('span', { class: 'label' }, 'MSB (-1=off)'), numInp(`MSB${msg.n}`, msg.msb, -1, 127, !isPC)),
          el('label', {}, el('span', { class: 'label' }, 'LSB (-1=off)'), numInp(`LSB${msg.n}`, msg.lsb, -1, 127, !isPC)));
      });

      sections.push(el('div', { class: 'hw-card' },
        el('div', { class: 'pop-head' },
          el('strong', {}, 'MIDI Out Messages (1–5)'),
          el('div', { class: 'chip-row' },
            preSel,
            el('button', { class: 'chip active', onclick: () => saveMidi({ action: 'test' }, 'Sent MIDI test message') }, 'Test Send'),
            m.preset ? el('button', { class: 'chip', onclick: () => saveMidi({ presetAction: 'save' }, `Saved “${m.preset}”`) }, 'Save') : null,
            el('button', { class: 'chip', onclick: createPreset }, 'Save as…'),
            m.preset ? el('button', { class: 'chip danger-chip', onclick: deletePreset }, 'Delete') : null)),
        el('div', { class: 'midi-rows' }, ...msgRows)));
    }

    return el('div', { class: 'hw-stack' }, ...sections);
  }

  function renderSwitches() {
    const { palette, switches, banks } = st.data;
    const renderCard = (sw) => {
      const idx = sw.n - 1;
      const lit = sw.modeName === 'scene' ? sw.active : sw.on;
      const modeSel = el('select', { onchange: () => saveFs(sw.n, { [`ModeNew${sw.n}`]: +modeSel.value }) },
        el('option', { value: '0' }, 'Toggle'),
        el('option', { value: '1' }, 'Hold'),
        el('option', { value: '2' }, 'Scene'));
      modeSel.value = String(sw.mode);

      const labelInp = el('input', {
        type: 'text', placeholder: sw.text || `FS ${sw.n}`, maxLength: '40',
        value: sw.userText,
        onchange: () => saveFs(sw.n, { [`UserFootSwitchText${sw.n}`]: labelInp.value }),
      });

      const canTrigger = sw.modeName === 'scene' || (sw.modeName === 'toggle' && sw.module && sw.module !== 'Unassigned');
      const bankTag = banks === 2 ? ` · ${sw.n <= 5 ? 'A' : 'B'}${sw.n <= 5 ? sw.n : sw.n - 5}` : '';
      const cardHead = el('div', { class: 'fs-card-head', title: 'Drag header to swap with another footswitch' },
        el('span', { class: 'fs-grip', 'aria-hidden': 'true' }, '⋮⋮'),
        el('span', { class: 'fs-id' }, `FS ${sw.n}${bankTag}`),
        el('span', { class: `pill ${lit ? 'ok' : ''}` }, sw.modeName === 'scene' ? (sw.active ? `Active · S${sw.state + 1}` : 'Scene') : (sw.on ? 'On' : 'Off')),
        el('span', { class: 'spacer' }),
        canTrigger ? el('button', { class: 'chip', onclick: () => triggerFs(sw.n) }, sw.modeName === 'scene' ? 'Recall' : 'Toggle') : null);

      const commonRow = el('div', { class: 'assign-row' },
        el('label', {}, el('span', { class: 'label' }, 'Mode'), modeSel),
        el('label', {}, el('span', { class: 'label' }, 'Custom label'), labelInp));

      let detail;
      if (sw.modeName !== 'scene') {
        const modSel = el('select', { onchange: () => saveFs(sw.n, { [`Module${sw.n}`]: modSel.value }) },
          ...sw.moduleList.map((m) => el('option', { value: m }, m)));
        modSel.value = sw.module;

        const opSel = el('select', { onchange: () => saveFs(sw.n, { [`Operation${sw.n}`]: opSel.value }) },
          ...(sw.operations.length
            ? sw.operations.map((o) => el('option', { value: o.label, disabled: o.disabled ? '' : undefined }, o.label))
            : [el('option', { value: '' }, '—')]));
        if (sw.operation) opSel.value = sw.operation;
        opSel.disabled = !sw.operations.length;

        detail = el('div', { class: 'assign-row' },
          el('label', {}, el('span', { class: 'label' }, 'Target block'), modSel),
          el('label', {}, el('span', { class: 'label' }, 'Operation'), opSel));
      } else {
        if (sw.states < 2) st.sceneTab[idx] = 1;
        const sIdx = st.sceneTab[idx];
        const prefix = sIdx === 2 ? 'State2' : '';
        const sc = sIdx === 2 ? sw.scene2 : sw.scene1;

        const colSel = createColorSelect({
          options: palette.map((name, i) => ({ value: i, label: name, hex: COLOURS[name] ?? COLOURS.Off })),
          value: sc.colour,
          ariaLabel: `FS ${sw.n} State ${sIdx} LED color`,
          onChange: (val) => saveFs(sw.n, { [`${prefix}MacroColour${sw.n}`]: +val }),
        });

        const stateBar = el('div', { class: 'scene-bar' },
          el('div', { class: 'seg' },
            el('button', { class: sIdx === 1 ? 'active' : '', onclick: () => { st.sceneTab[idx] = 1; render(); } }, 'State 1'),
            sw.states >= 2
              ? el('button', { class: sIdx === 2 ? 'active' : '', onclick: () => { st.sceneTab[idx] = 2; render(); } }, 'State 2')
              : el('button', { onclick: () => { st.sceneTab[idx] = 2; saveFs(sw.n, { [`SceneNumberOfStates${sw.n}`]: 2 }, true); } }, '+ State 2')),
          sw.states >= 2
            ? el('button', { class: 'chip', title: 'Use a single scene state', onclick: () => { st.sceneTab[idx] = 1; saveFs(sw.n, { [`SceneNumberOfStates${sw.n}`]: 1 }); } }, '1 state')
            : null,
          el('label', { class: 'inline-col' }, el('span', { class: 'label' }, 'LED'), colSel));

        const slotRows = sc.slots.length
          ? sc.slots.map((sl) => {
              const modeK = `${prefix}Scene${sw.n}_${sl.slot}_Mode`;
              const preK = `${prefix}Scene${sw.n}Slot${sl.slot}Preset`;
              const mSel = el('select', { class: 'mini-sel', onchange: () => saveFs(sw.n, { [modeK]: +mSel.value }) },
                el('option', { value: '0' }, 'No change'),
                el('option', { value: '1' }, 'On'),
                el('option', { value: '2' }, 'Off'));
              mSel.value = String(sl.mode);

              const pSel = buildSlotPresetSelect(sl.effect, sl.preset, (val) => saveFs(sw.n, { [preK]: val }));
              return el('div', { class: `scene-slot ${sl.mode || sl.preset !== 'No Preset' ? 'active' : ''}` },
                el('span', { class: 'slot-n' }, String(sl.slot)),
                el('span', { class: 'slot-eff', title: sl.effect }, sl.effect),
                mSel,
                pSel);
            })
          : [el('div', { class: 'pop-hint' }, 'No blocks in this rig yet.')];

        detail = el('div', { class: 'scene-box' }, stateBar, el('div', { class: 'scene-slots' }, ...slotRows));
      }

      const activeCol = sw.modeName === 'scene'
        ? (palette[(st.sceneTab[idx] === 2 ? sw.scene2.colour : sw.scene1.colour)] ?? sw.colourName)
        : sw.colourName;

      const card = el('div', {
        class: `fs-card ${lit ? 'lit' : ''}`,
        style: `--c: ${COLOURS[activeCol] ?? COLOURS.Green}`,
        'data-fs': String(sw.n),
      }, cardHead, commonRow, detail);
      cardHead.addEventListener('pointerdown', (e) => startCardDrag(e, sw, card));
      return card;
    };

    if (banks === 2) {
      const bankA = switches.slice(0, 5);
      const bankB = switches.slice(5, 10);
      const sections = [];
      if (st.bank === 'all' || st.bank === 'A') {
        sections.push(el('div', { class: 'bank-section' },
          el('div', { class: 'label bank-title' }, 'Bank A · Footswitches 1–5'),
          el('div', { class: 'fs-grid fs-grid-5' }, ...bankA.map(renderCard))));
      }
      if (st.bank === 'all' || st.bank === 'B') {
        sections.push(el('div', { class: 'bank-section' },
          el('div', { class: 'label bank-title' }, 'Bank B · Footswitches 6–10'),
          el('div', { class: 'fs-grid fs-grid-5' }, ...bankB.map(renderCard))));
      }
      return el('div', { class: 'bank-stack' }, ...sections);
    }

    const colsCls = switches.length === 8 ? 'fs-grid-4' : '';
    return el('div', { class: `fs-grid ${colsCls}` }, ...switches.map(renderCard));
  }

  function buildSlotPresetSelect(effectName, currentPreset, onPick) {
    const base = effectName.replace(/ 2$/, '');
    const sel = el('select', { class: 'mini-sel preset-mini', title: `Preset for ${effectName}` });
    const populate = (presets) => {
      const cur = currentPreset || 'No Preset';
      const opts = [el('option', { value: 'No Preset' }, 'No preset')];
      if (cur !== 'No Preset' && !presets.includes(cur)) opts.push(el('option', { value: cur }, cur));
      for (const p of presets) opts.push(el('option', { value: p }, p));
      sel.replaceChildren(...opts);
      sel.value = cur;
    };
    sel.addEventListener('change', () => onPick(sel.value));
    const cached = presetCache.get(base);
    if (cached) populate(cached);
    else {
      populate([]);
      fetch(`/api/presets?model=${encodeURIComponent(base)}`)
        .then((r) => (r.ok ? r.json() : { presets: [] }))
        .then(({ presets = [] }) => { presetCache.set(base, presets); populate(presets); })
        .catch(() => {});
    }
    return sel;
  }

  function renderPedals() {
    const ped = st.data.pedals[st.pedal - 1];
    const switcher = el('div', { class: 'pedal-bar' },
      el('div', { class: 'seg' },
        el('button', { class: st.pedal === 1 ? 'active' : '', onclick: () => { st.pedal = 1; render(); } }, 'Pedal 1 (Onboard)'),
        el('button', { class: st.pedal === 2 ? 'active' : '', onclick: () => { st.pedal = 2; render(); } }, 'Pedal 2 (External)')));

    const settings = [];
    if (ped.modes) {
      const modeSel = el('select', { onchange: () => savePedal(ped.pedal, { PedalMode: +modeSel.value }) },
        ...ped.modes.map((m, i) => el('option', { value: String(i) }, m)));
      modeSel.value = String(ped.mode);
      settings.push(el('label', {}, el('span', { class: 'label' }, 'Mode'), modeSel));
    }
    if (ped.banks) {
      const bankSel = el('select', { onchange: () => savePedal(ped.pedal, { PedalAssignmentEdit: +bankSel.value }) },
        ...ped.banks.map((b, i) => el('option', { value: String(i) }, `Bank ${b}${ped.activeBank === b ? ' (active)' : ''}`)));
      bankSel.value = String(ped.bank);
      settings.push(el('label', {}, el('span', { class: 'label' }, 'Edit bank'), bankSel));
    }
    const aeSel = el('select', { onchange: () => savePedal(ped.pedal, { AutoEngageMode: +aeSel.value }) },
      ...ped.autoEngageModes.map((m, i) => el('option', { value: String(i) }, m)));
    aeSel.value = String(ped.autoEngageMode);
    settings.push(el('label', {}, el('span', { class: 'label' }, 'Auto-engage'), aeSel));

    const delayMs = Math.round((ped.autoEngageDelay ?? 0) * 5000);
    const delayOut = el('span', { class: 'sl-val' }, `${delayMs} ms`);
    const delayInp = el('input', { type: 'range', min: '0', max: '1', step: '0.002', value: String(ped.autoEngageDelay ?? 0) });
    delayInp.addEventListener('input', () => { delayOut.textContent = `${Math.round(+delayInp.value * 5000)} ms`; });
    delayInp.addEventListener('change', () => savePedal(ped.pedal, { AutoEngageDelay: +delayInp.value }));
    settings.push(el('label', { class: 'delay-wrap' }, el('span', { class: 'label' }, 'Auto-engage delay'), el('div', { class: 'delay-sl' }, delayInp, delayOut)));

    const rows = ped.slots.map((sl) => {
      const modSel = el('select', { onchange: () => savePedal(ped.pedal, { [`Module${sl.slot}`]: modSel.value }) },
        ...sl.moduleList.map((m) => el('option', { value: m }, m)));
      modSel.value = sl.module;

      const paramSel = el('select', { onchange: () => savePedal(ped.pedal, { [`Param${sl.slot}`]: paramSel.value }) },
        ...(sl.params.length ? sl.params.map((p) => el('option', { value: p }, p)) : [el('option', { value: '' }, '—')]));
      if (sl.param) paramSel.value = sl.param;
      paramSel.disabled = !sl.params.length;

      const pctInput = (key, val) => {
        const inp = el('input', {
          type: 'number', min: '0', max: '100', step: '1', value: String(Math.round(val * 100)),
          onchange: () => {
            const pct = Math.min(100, Math.max(0, Number(inp.value) || 0));
            inp.value = String(Math.round(pct));
            savePedal(ped.pedal, { [key]: pct / 100 });
          },
        });
        return inp;
      };

      return el('div', { class: `pedal-slot ${sl.module !== 'Unassigned' ? 'assigned' : ''}` },
        el('span', { class: 'slot-n' }, `#${sl.slot}`),
        el('label', {}, el('span', { class: 'label' }, 'Block'), modSel),
        el('label', {}, el('span', { class: 'label' }, 'Parameter'), paramSel),
        el('label', { class: 'pct' }, el('span', { class: 'label' }, 'Min %'), pctInput(`Min${sl.slot}`, sl.min)),
        el('label', { class: 'pct' }, el('span', { class: 'label' }, 'Max %'), pctInput(`Max${sl.slot}`, sl.max)));
    });

    return el('div', { class: 'pedal-wrap' },
      switcher,
      el('div', { class: 'pedal-settings' }, ...settings),
      el('div', { class: 'pedal-slots' }, ...rows));
  }

  function patchCardLed(n) {
    const sw = st.data?.switches?.[n - 1];
    if (!sw) return;
    const card = container.querySelector(`.fs-card[data-fs="${n}"]`);
    if (!card) return;
    const lit = sw.modeName === 'scene' ? sw.active : sw.on;
    card.classList.toggle('lit', !!lit);
    const pill = card.querySelector('.fs-card-head .pill');
    if (pill) {
      pill.className = `pill ${lit ? 'ok' : ''}`;
      pill.textContent = sw.modeName === 'scene'
        ? (sw.active ? `Active · S${sw.state + 1}` : 'Scene')
        : (sw.on ? 'On' : 'Off');
    }
  }

  function refreshSoon() {
    if (!st.open) return;
    if (performance.now() - lastLocalSave < 600) return;
    if (isInteracting()) { pendingRefresh = true; return; }
    clearTimeout(reloadTimer);
    reloadTimer = setTimeout(() => {
      if (!st.open) return;
      if (isInteracting()) { pendingRefresh = true; return; }
      load().catch(() => {});
    }, 250);
  }

  function onFootSwitchChange(prop, value) {
    if (!st.open) return;
    // Live LED / press / scene-state pulses (including Tap Tempo LED blinking every beat!)
    // must NEVER rebuild the DOM or collapse open dropdowns/inputs — patch in place instead.
    const led = /^(FootSwitchOn|SceneActive|SceneState)(\d+)$/.exec(prop);
    if (led) {
      const n = Number(led[2]);
      const sw = st.data?.switches?.[n - 1];
      if (sw) {
        if (led[1] === 'FootSwitchOn') sw.on = !!value;
        else if (led[1] === 'SceneActive') sw.active = !!value;
        else if (led[1] === 'SceneState') sw.state = value;
        patchCardLed(n);
      }
      return;
    }
    if (/^(FootswitchHeld\d+|ModuleList\d+|LastScene|LastSceneState|MetronomeColour)$/.test(prop)) return;
    if (/^ExtAmp(Tip|Ring|Both)$/.test(prop)) {
      if (st.tab === 'midi') refreshSoon();
      return;
    }
    refreshSoon();
  }

  return {
    get isOpen() { return st.open; },
    open,
    close,
    refreshSoon,
    onFootSwitchChange,
    onHcSwitchesChange(hc) {
      if (!hc) return;
      st.hc = hc;
      if (st.open && st.tab === 'hc' && !isInteracting()) render();
    },
  };
}
