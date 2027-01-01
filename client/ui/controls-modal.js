// Performance Mode external controls:
//  - Keyboard & Bluetooth page-turner pedal keybindings (persisted in localStorage)
//  - Web MIDI Input listener + MIDI Learn for USB/Bluetooth MIDI foot controllers
const KEYS_STORAGE = 'hrPerformKeys';
const MIDI_STORAGE = 'hrPerformMidi';

export const DEFAULT_KEYS = {
  prevRig: 'ArrowLeft',
  nextRig: 'ArrowRight',
  tuner: 't',
  tapTempo: ' ',
  toggleDual: 'a',
  cycleBank: 'b',
  fs1: '1', fs2: '2', fs3: '3', fs4: '4', fs5: '5',
  fs6: '6', fs7: '7', fs8: '8', fs9: '9', fs10: '0',
};

const ACTIONS = [
  { id: 'prevRig', label: 'Previous Rig' },
  { id: 'nextRig', label: 'Next Rig' },
  { id: 'tuner', label: 'Toggle Tuner' },
  { id: 'tapTempo', label: 'Tap Tempo' },
  { id: 'toggleDual', label: 'Switch Dual A / B' },
  { id: 'cycleBank', label: 'Cycle Bank (Core)', bankedOnly: true },
  ...Array.from({ length: 10 }, (_, i) => ({ id: `fs${i + 1}`, label: `Footswitch ${i + 1}`, fs: i + 1 })),
  ...Array.from({ length: 12 }, (_, i) => ({ id: `hc${i + 1}`, label: `HeadRush Control · HC ${i + 1}`, hc: i + 1 })),
];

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

export function normalizeKey(key) {
  if (!key) return '';
  return key.length === 1 ? key.toLowerCase() : key;
}

export function formatKey(key) {
  if (!key) return '—';
  const map = {
    ArrowLeft: '← Left', ArrowRight: '→ Right', ArrowUp: '↑ Up', ArrowDown: '↓ Down',
    PageUp: 'Page Up', PageDown: 'Page Down', ' ': 'Space', Enter: 'Enter',
  };
  return map[key] ?? (key.length === 1 ? key.toUpperCase() : key);
}

export function formatMidi(b) {
  if (!b) return '—';
  const ch = b.ch ? `Ch ${b.ch}` : 'Any Ch';
  if (b.type === 'cc') return `${ch} · CC ${b.num}`;
  if (b.type === 'note') return `${ch} · Note ${b.num}`;
  if (b.type === 'pc') return `${ch} · PC ${b.num}`;
  return '—';
}

export function parseMidiMessage(data) {
  if (!data || data.length < 2) return null;
  const status = data[0] & 0xf0;
  const ch = (data[0] & 0x0f) + 1;
  const d1 = data[1];
  const d2 = data[2] ?? 0;
  if (status === 0xb0 && d2 >= 64) return { type: 'cc', ch, num: d1, val: d2, text: `Ch ${ch} · CC ${d1} = ${d2}` };
  if (status === 0x90 && d2 > 0) return { type: 'note', ch, num: d1, val: d2, text: `Ch ${ch} · Note ${d1} (vel ${d2})` };
  if (status === 0xc0) return { type: 'pc', ch, num: d1, val: null, text: `Ch ${ch} · PC ${d1}` };
  return null;
}

export function parseMidiRelease(data) {
  if (!data || data.length < 2) return null;
  const status = data[0] & 0xf0;
  const ch = (data[0] & 0x0f) + 1;
  const d1 = data[1];
  const d2 = data[2] ?? 0;
  if (status === 0xb0 && d2 < 64) return { type: 'cc', ch, num: d1, val: d2 };
  if (status === 0x80 || (status === 0x90 && d2 === 0)) return { type: 'note', ch, num: d1, val: 0 };
  return null;
}

function loadJson(key, fallback) {
  try { return { ...fallback, ...JSON.parse(localStorage.getItem(key) || '{}') }; }
  catch { return { ...fallback }; }
}

export function initPerformControls({ button, getSwitchCount, getHcSwitches, onAction, toast }) {
  let keys = loadJson(KEYS_STORAGE, DEFAULT_KEYS);
  const midiState = loadJson(MIDI_STORAGE, { enabled: false, deviceId: '', bindings: {} });
  if (!midiState.bindings || typeof midiState.bindings !== 'object') midiState.bindings = {};

  let tab = 'keys'; // 'keys' | 'midi'
  let learningKey = null;
  let learningMidi = null;
  let midiAccess = null;
  let midiError = null;
  let lastMidiText = '';

  const saveKeys = () => localStorage.setItem(KEYS_STORAGE, JSON.stringify(keys));
  const saveMidi = () => localStorage.setItem(MIDI_STORAGE, JSON.stringify(midiState));

  const visibleActions = () => {
    const count = getSwitchCount?.() || 6;
    const hcList = getHcSwitches?.() ?? [];
    const maxHc = Math.max(6, ...hcList.map((s) => s.n || 0));
    const hcByN = new Map(hcList.map((s) => [s.n, s]));
    return ACTIONS
      .filter((a) => (!a.fs || a.fs <= count) && (!a.bankedOnly || count === 10) && (!a.hc || a.hc <= maxHc))
      .map((a) => {
        if (!a.hc) return a;
        const sw = hcByN.get(a.hc);
        return sw ? { ...a, label: `HC ${a.hc} · ${sw.displayLabel || sw.label || sw.module || sw.mode}` } : a;
      });
  };

  // ---- Modal DOM ----
  const body = el('div', { class: 'ctrl-body' });
  const tabBar = el('div', { class: 'seg' });
  const close = () => {
    learningKey = null;
    learningMidi = null;
    modal.hidden = true;
  };
  const modal = el('div', {
    id: 'ctrlModal',
    class: 'modal',
    hidden: '',
    onclick: (e) => { if (e.target === modal) close(); },
  }, el('div', { class: 'modal-box ctrl-modal-box' },
    el('div', { class: 'file-modal-head' },
      el('div', { class: 'api-head-left' }, el('h3', {}, 'Shortcuts & Foot Controllers'), tabBar),
      el('button', { class: 'close', 'aria-label': 'Close', onclick: close }, '×')),
    body,
    el('div', { class: 'modal-actions' }, el('button', { onclick: close }, 'Close'))));
  document.body.append(modal);

  // ---- Web MIDI ----
  function handleMidiEvent(port, e) {
    if (midiState.deviceId && port.id !== midiState.deviceId) return;
    const msg = parseMidiMessage(e.data);
    if (!msg) {
      if (!midiState.enabled || learningMidi) return;
      const rel = parseMidiRelease(e.data);
      if (!rel) return;
      for (const [actionId, b] of Object.entries(midiState.bindings)) {
        if (!b) continue;
        if (b.type === rel.type && b.num === rel.num && (!b.ch || b.ch === rel.ch)) {
          onAction(actionId, { press: false });
          break;
        }
      }
      return;
    }
    lastMidiText = `${port.name || 'MIDI'}: ${msg.text}`;
    if (learningMidi) {
      midiState.bindings[learningMidi] = { type: msg.type, ch: msg.ch, num: msg.num };
      saveMidi();
      const action = visibleActions().find((a) => a.id === learningMidi) ?? ACTIONS.find((a) => a.id === learningMidi);
      learningMidi = null;
      toast?.(`Bound ${action?.label ?? 'action'} to ${msg.text}`, true);
      if (!modal.hidden) render();
      return;
    }
    if (!modal.hidden && tab === 'midi') {
      const mon = modal.querySelector('#midiMonitor');
      if (mon) mon.textContent = lastMidiText;
    }
    if (!midiState.enabled) return;
    for (const [actionId, b] of Object.entries(midiState.bindings)) {
      if (!b) continue;
      if (b.type === msg.type && b.num === msg.num && (!b.ch || b.ch === msg.ch)) {
        onAction(actionId, { press: true });
        break;
      }
    }
  }

  function attachMidiInputs() {
    if (!midiAccess) return;
    for (const input of midiAccess.inputs.values()) {
      input.onmidimessage = (e) => handleMidiEvent(input, e);
    }
  }

  async function connectMidi(userInitiated = false) {
    midiError = null;
    if (typeof navigator.requestMIDIAccess !== 'function') {
      midiError = 'Web MIDI is not supported in this browser (use Chrome, Edge, or Firefox on desktop/Android; use Keyboard / Bluetooth Pedal tab on iOS).';
      if (!modal.hidden) render();
      return;
    }
    try {
      midiAccess = await navigator.requestMIDIAccess({ sysex: false });
      midiAccess.onstatechange = () => {
        attachMidiInputs();
        if (!modal.hidden && tab === 'midi') render();
      };
      attachMidiInputs();
      midiState.enabled = true;
      saveMidi();
      if (userInitiated) toast?.(`Web MIDI active (${midiAccess.inputs.size} input${midiAccess.inputs.size === 1 ? '' : 's'})`, true);
    } catch (e) {
      midiError = e.message || 'MIDI permission denied';
    }
    if (!modal.hidden) render();
  }

  function render() {
    tabBar.replaceChildren(
      el('button', { class: tab === 'keys' ? 'active' : '', onclick: () => { tab = 'keys'; learningMidi = null; render(); } }, 'Keys & BT Pedal'),
      el('button', { class: tab === 'midi' ? 'active' : '', onclick: () => { tab = 'midi'; learningKey = null; render(); } }, 'Web MIDI'));

    if (tab === 'keys') {
      const quickBar = el('div', { class: 'chip-row' },
        el('button', {
          class: 'chip',
          title: 'Bind Previous/Next Rig to Page Up / Page Down for AirTurn, PageFlip, and Bluetooth page-turner pedals',
          onclick: () => { keys.prevRig = 'PageUp'; keys.nextRig = 'PageDown'; saveKeys(); render(); toast?.('Set Prev/Next Rig to Page Up / Page Down (Bluetooth pedal preset)', true); },
        }, 'Preset: AirTurn (Page Up/Dn)'),
        el('button', {
          class: 'chip',
          onclick: () => { keys = { ...DEFAULT_KEYS }; saveKeys(); learningKey = null; render(); toast?.('Restored default keyboard shortcuts', true); },
        }, 'Reset defaults'));

      const rows = visibleActions().map((a) => {
        const active = learningKey === a.id;
        return el('div', { class: `ctrl-row ${active ? 'learning' : ''}` },
          el('span', { class: 'ctrl-name' }, a.label),
          el('kbd', { class: 'ctrl-kbd' }, active ? 'Press key…' : formatKey(keys[a.id])),
          el('div', { class: 'ctrl-row-btns' },
            el('button', {
              class: `chip ${active ? 'active' : ''}`,
              onclick: () => { learningKey = active ? null : a.id; render(); },
            }, active ? 'Cancel' : 'Bind'),
            keys[a.id] ? el('button', {
              class: 'mini-btn',
              title: `Clear ${a.label}`,
              onclick: () => { keys[a.id] = ''; saveKeys(); render(); },
            }, '×') : null));
      });

      body.replaceChildren(
        el('div', { class: 'pop-note' }, 'Works with any desktop keyboard or Bluetooth foot pedal (AirTurn, PageFlip, Donner, etc.). Click Bind, then press a key or step on your pedal.'),
        quickBar,
        el('div', { class: 'ctrl-list' }, ...rows));
      return;
    }

    // Web MIDI tab
    const supported = typeof navigator.requestMIDIAccess === 'function';
    const inputs = midiAccess ? Array.from(midiAccess.inputs.values()) : [];
    const devSelect = el('select', {
      disabled: !midiAccess ? '' : undefined,
      onchange: () => { midiState.deviceId = devSelect.value; saveMidi(); },
    },
      el('option', { value: '' }, `All MIDI inputs (${inputs.length})`),
      ...inputs.map((inp) => el('option', { value: inp.id, selected: midiState.deviceId === inp.id ? '' : undefined }, inp.name || inp.id)));

    const topControls = el('div', { class: 'ctrl-midi-bar' },
      el('button', {
        class: midiState.enabled && midiAccess ? 'chip active' : 'primary',
        disabled: !supported ? '' : undefined,
        onclick: () => {
          if (midiState.enabled && midiAccess) {
            midiState.enabled = false; saveMidi(); learningMidi = null; render();
          } else {
            connectMidi(true);
          }
        },
      }, midiState.enabled && midiAccess ? 'Web MIDI: On' : 'Enable Web MIDI'),
      devSelect,
      el('button', {
        class: 'chip',
        onclick: () => { midiState.bindings = {}; saveMidi(); learningMidi = null; render(); toast?.('Cleared MIDI bindings', true); },
      }, 'Clear all'));

    const monitor = el('div', { id: 'midiMonitor', class: 'ctrl-monitor' },
      lastMidiText || (midiAccess ? (inputs.length ? 'Listening for CC (≥64), Note-On, or Program Change…' : 'No MIDI input devices detected.') : 'Enable Web MIDI to use USB or Bluetooth MIDI foot controllers.'));

    const rows = visibleActions().map((a) => {
      const b = midiState.bindings[a.id];
      const active = learningMidi === a.id;
      return el('div', { class: `ctrl-row ${active ? 'learning' : ''}` },
        el('span', { class: 'ctrl-name' }, a.label),
        el('kbd', { class: 'ctrl-kbd' }, active ? 'Step on pedal…' : formatMidi(b)),
        el('div', { class: 'ctrl-row-btns' },
          el('button', {
            class: `chip ${active ? 'active' : ''}`,
            disabled: !supported ? '' : undefined,
            onclick: async () => {
              if (!midiAccess) await connectMidi(false);
              if (!midiAccess) return;
              learningMidi = active ? null : a.id;
              render();
            },
          }, active ? 'Cancel' : 'Learn'),
          b ? el('button', {
            class: 'mini-btn',
            title: `Clear ${a.label}`,
            onclick: () => { delete midiState.bindings[a.id]; saveMidi(); render(); },
          }, '×') : null));
    });

    body.replaceChildren(...[
      midiError ? el('div', { class: 'pop-err' }, midiError) : null,
      topControls,
      monitor,
      el('div', { class: 'ctrl-list' }, ...rows),
    ].filter(Boolean));
  }

  button?.addEventListener('click', (e) => {
    e.stopPropagation();
    render();
    modal.hidden = false;
  });

  // Global keyboard handler (handles both key learning and live Perform triggers)
  document.addEventListener('keydown', (e) => {
    if (learningKey) {
      e.preventDefault();
      e.stopPropagation();
      if (e.key === 'Escape') { learningKey = null; render(); return; }
      const k = normalizeKey(e.key);
      keys[learningKey] = k;
      saveKeys();
      const action = ACTIONS.find((a) => a.id === learningKey);
      learningKey = null;
      toast?.(`Bound ${action?.label ?? 'action'} to ${formatKey(k)}`, true);
      render();
      return;
    }
    if (!modal.hidden) {
      if (e.key === 'Escape') close();
      return;
    }
    const sysModal = document.querySelector('#modal');
    if (sysModal && !sysModal.hidden) return;
    const eqModal = document.querySelector('#globalEqModal');
    if (eqModal && !eqModal.hidden) return;
    if (e.target.matches('input, select, textarea')) return;
    if (e.repeat) return;
    const k = normalizeKey(e.key);
    for (const a of visibleActions()) {
      if (keys[a.id] && normalizeKey(keys[a.id]) === k) {
        e.preventDefault();
        onAction(a.id, { press: true });
        return;
      }
    }
  });

  document.addEventListener('keyup', (e) => {
    if (learningKey || !modal.hidden) return;
    if (e.target.matches('input, select, textarea')) return;
    const k = normalizeKey(e.key);
    for (const a of visibleActions()) {
      if (a.hc && keys[a.id] && normalizeKey(keys[a.id]) === k) {
        e.preventDefault();
        onAction(a.id, { press: false });
        return;
      }
    }
  });

  // Auto-reconnect Web MIDI if previously enabled by the user
  if (midiState.enabled && typeof navigator.requestMIDIAccess === 'function') {
    connectMidi(false);
  }

  return { open: () => { render(); modal.hidden = false; }, close };
}
