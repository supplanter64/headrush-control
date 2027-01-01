// Reusable HeadRush Control (HC 1..12) Virtual Footswitch Editor.
// Shared between Studio Hardware Assign (assign.js) and Classic Hardware Assign (classic-assign.js).
import { createColorSelect } from './color-select.js';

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

const HC_COLOURS = [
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

const colorHex = (idx) => (HC_COLOURS[idx] ?? HC_COLOURS[1])[1];

/**
 * Render the HeadRush Control (HC 1..12) virtual footswitch editor.
 * @param {{
 *   rigName: string,
 *   switches: Array<any>,
 *   chain: Array<{slot: number, name?: string, path?: string}>,
 *   presetCache: Map<string, string[]>,
 *   sceneTabs: Map<number, number>,
 *   onUpdated: (res: { rig: string, switches: Array<any> }) => void,
 *   toast: (msg: string, ok?: boolean) => void,
 * }} opts
 */
export function renderHcSwitchesSection({ rigName, switches, chain, presetCache, sceneTabs, onUpdated, toast }) {
  const activeBlocks = (chain ?? []).filter((s) => s?.path && s?.name);

  async function addSwitch() {
    try {
      const firstMod = activeBlocks[0]?.name ?? '';
      const res = await post('/api/hc-switches/add', { mode: 'toggle', module: firstMod, color: 1 });
      onUpdated(res);
      toast?.(`Added HC ${res.added?.n ?? ''}`, true);
    } catch (e) { toast?.(e.message); }
  }

  async function updateSwitch(n, patch) {
    try {
      const res = await post('/api/hc-switches/update', { n, patch });
      onUpdated(res);
    } catch (e) { toast?.(e.message); }
  }

  async function removeSwitch(n) {
    try {
      const res = await post('/api/hc-switches/remove', { n });
      onUpdated(res);
      toast?.(`Removed HC ${n}`, true);
    } catch (e) { toast?.(e.message); }
  }

  async function triggerSwitch(n, press) {
    try {
      const res = await post('/api/hc-switches/trigger', press === undefined ? { n } : { n, press });
      onUpdated(res);
    } catch (e) { toast?.(e.message); }
  }

  const head = el('div', { class: 'hc-section-head' },
    el('div', {},
      el('div', { class: 'hc-title-row' },
        el('strong', {}, 'HeadRush Control Virtual Switches (HC)'),
        rigName ? el('span', { class: 'pill' }, rigName) : null,
        el('span', { class: 'pill' }, `${switches.length} / 12`)),
      el('div', { class: 'hc-sub' }, 'Stored locally by Rig name · triggerable in Perform Mode and via Web MIDI / Keyboard.')),
    el('button', {
      type: 'button',
      class: 'primary',
      disabled: switches.length >= 12 ? '' : undefined,
      onclick: addSwitch,
    }, '+ Add HC Switch'));

  if (!switches.length) {
    return el('div', { class: 'hc-section' },
      head,
      el('div', { class: 'hc-empty' },
        el('div', {}, 'No HeadRush Control (HC) switches defined for this rig yet.'),
        el('div', { class: 'hc-sub' }, 'Create virtual Toggle, Hold, or 2-state Scene switches to expand beyond your unit’s physical footswitches.'),
        el('button', { type: 'button', class: 'primary', onclick: addSwitch }, '+ Add HC 1')));
  }

  const cards = switches.map((sw) => {
    const lit = sw.mode === 'scene' ? sw.active : sw.on;
    const ledColor = sw.colorHex || colorHex(sw.color);

    const testBtn = el('button', {
      type: 'button',
      class: 'chip',
      title: sw.mode === 'hold' ? 'Press and hold to test momentary Hold' : `Trigger HC ${sw.n}`,
    }, sw.mode === 'hold' ? 'Hold' : 'Test');

    if (sw.mode === 'hold') {
      let holding = false;
      const release = () => {
        if (!holding) return;
        holding = false;
        triggerSwitch(sw.n, false);
      };
      testBtn.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        holding = true;
        triggerSwitch(sw.n, true);
      });
      testBtn.addEventListener('pointerup', release);
      testBtn.addEventListener('pointercancel', release);
      testBtn.addEventListener('pointerleave', release);
    } else {
      testBtn.addEventListener('click', () => triggerSwitch(sw.n));
    }

    const modeSel = el('select', {
      'aria-label': `HC ${sw.n} mode`,
      onchange: () => updateSwitch(sw.n, { mode: modeSel.value }),
    },
      el('option', { value: 'toggle' }, 'Toggle'),
      el('option', { value: 'hold' }, 'Hold (Momentary)'),
      el('option', { value: 'scene' }, 'Scene'));
    modeSel.value = sw.mode;

    const lblInp = el('input', {
      type: 'text',
      maxlength: '32',
      placeholder: sw.mode === 'scene' ? `HC ${sw.n} Scene` : (sw.module || `HC ${sw.n}`),
      value: sw.label || '',
      onchange: () => updateSwitch(sw.n, { label: lblInp.value.trim() }),
    });

    const hcColorOpts = HC_COLOURS.map(([name, hex], i) => ({ value: i, label: name, hex }));
    const colSel = createColorSelect({
      options: hcColorOpts,
      value: sw.color ?? 1,
      ariaLabel: `HC ${sw.n} color`,
      onChange: (val) => updateSwitch(sw.n, { color: +val }),
    });

    let modeBody;
    if (sw.mode === 'toggle' || sw.mode === 'hold') {
      const modSel = el('select', {
        'aria-label': `HC ${sw.n} target block`,
        onchange: () => updateSwitch(sw.n, { module: modSel.value }),
      },
        el('option', { value: '' }, 'Unassigned'),
        ...activeBlocks.map((b) => el('option', { value: b.name }, `Slot ${b.slot} · ${b.name}`)));
      if (sw.module && !activeBlocks.some((b) => b.name === sw.module)) {
        modSel.append(el('option', { value: sw.module }, `${sw.module} (not in rig)`));
      }
      modSel.value = sw.module || '';
      modeBody = el('div', { class: 'hc-row-fields' },
        el('label', { class: 'hc-field' }, el('span', { class: 'label' }, 'Target Block'), modSel),
        el('label', { class: 'hc-field' }, el('span', { class: 'label' }, 'LED Color'), colSel));
    } else {
      // Scene mode: 1 or 2 states with per-slot On/Off/No change + Preset picker
      const activeIdx = (sceneTabs.get(sw.n) === 1 && sw.sceneStates === 2) ? 1 : 0;
      const stObj = sw.states?.[activeIdx] ?? { name: `State ${activeIdx + 1}`, color: 1, slots: [] };
      const slotMap = new Map((stObj.slots ?? []).map((s) => [s.slot, s]));

      const patchState = (nextStatePatch) => {
        const nextStates = [
          structuredClone(sw.states?.[0] ?? { name: 'State 1', color: 1, slots: [] }),
          structuredClone(sw.states?.[1] ?? { name: 'State 2', color: 8, slots: [] }),
        ];
        nextStates[activeIdx] = { ...nextStates[activeIdx], ...nextStatePatch };
        updateSwitch(sw.n, { states: nextStates });
      };

      const statesCountSel = el('div', { class: 'seg' },
        el('button', {
          type: 'button',
          class: sw.sceneStates === 1 ? 'active' : '',
          onclick: () => { sceneTabs.set(sw.n, 0); updateSwitch(sw.n, { sceneStates: 1 }); },
        }, '1 State'),
        el('button', {
          type: 'button',
          class: sw.sceneStates === 2 ? 'active' : '',
          onclick: () => updateSwitch(sw.n, { sceneStates: 2 }),
        }, '2 States'));

      const stateSwitcher = sw.sceneStates === 2 ? el('div', { class: 'seg' },
        el('button', {
          type: 'button',
          class: activeIdx === 0 ? 'active' : '',
          onclick: () => { sceneTabs.set(sw.n, 0); onUpdated({ rig: rigName, switches }); },
        }, `State 1${sw.states?.[0]?.name ? ` · ${sw.states[0].name}` : ''}`),
        el('button', {
          type: 'button',
          class: activeIdx === 1 ? 'active' : '',
          onclick: () => { sceneTabs.set(sw.n, 1); onUpdated({ rig: rigName, switches }); },
        }, `State 2${sw.states?.[1]?.name ? ` · ${sw.states[1].name}` : ''}`)) : null;

      const stNameInp = el('input', {
        type: 'text',
        maxlength: '32',
        placeholder: `State ${activeIdx + 1}`,
        value: stObj.name || '',
        onchange: () => patchState({ name: stNameInp.value.trim() }),
      });

      const stColSel = createColorSelect({
        options: hcColorOpts,
        value: stObj.color ?? 1,
        ariaLabel: `HC ${sw.n} State ${activeIdx + 1} color`,
        onChange: (val) => patchState({ color: +val }),
      });

      const slotRows = activeBlocks.map((b) => {
        const cur = slotMap.get(b.slot) ?? { slot: b.slot, action: 0, preset: '' };
        const actSel = el('select', {
          class: 'hc-slot-act',
          onchange: () => {
            const nextSlots = [...(stObj.slots ?? []).filter((x) => x.slot !== b.slot)];
            const act = +actSel.value;
            if (act !== 0 || cur.preset) nextSlots.push({ slot: b.slot, action: act, preset: cur.preset || '' });
            patchState({ slots: nextSlots });
          },
        },
          el('option', { value: '0' }, 'No change'),
          el('option', { value: '1' }, 'On'),
          el('option', { value: '2' }, 'Off'));
        actSel.value = String(cur.action ?? 0);

        const preSel = el('select', {
          class: 'hc-slot-pre',
          onchange: () => {
            const nextSlots = [...(stObj.slots ?? []).filter((x) => x.slot !== b.slot)];
            const pr = preSel.value;
            if ((cur.action ?? 0) !== 0 || pr) nextSlots.push({ slot: b.slot, action: cur.action ?? 0, preset: pr });
            patchState({ slots: nextSlots });
          },
        }, el('option', { value: '' }, 'No preset'));

        const base = b.name.replace(/ 2$/, '');
        const fillPresets = (list) => {
          const opts = [el('option', { value: '' }, 'No preset')];
          for (const p of list) opts.push(el('option', { value: p }, p));
          if (cur.preset && !list.includes(cur.preset)) opts.push(el('option', { value: cur.preset }, cur.preset));
          preSel.replaceChildren(...opts);
          preSel.value = cur.preset || '';
        };
        const cached = presetCache?.get(base);
        if (cached) fillPresets(cached);
        else {
          if (cur.preset) preSel.append(el('option', { value: cur.preset }, cur.preset));
          preSel.value = cur.preset || '';
          fetch(`/api/presets?model=${encodeURIComponent(base)}`)
            .then((r) => (r.ok ? r.json() : { presets: [] }))
            .then(({ presets = [] }) => { presetCache?.set(base, presets); fillPresets(presets); })
            .catch(() => {});
        }

        return el('div', { class: `hc-scene-slot ${(cur.action || cur.preset) ? 'active' : ''}` },
          el('span', { class: 'hc-slot-name', title: `Slot ${b.slot} · ${b.name}` }, `${b.slot}. ${b.name}`),
          actSel,
          preSel);
      });

      modeBody = el('div', { class: 'hc-scene-box' },
        el('div', { class: 'hc-scene-bar' }, statesCountSel, stateSwitcher),
        el('div', { class: 'hc-row-fields' },
          el('label', { class: 'hc-field' }, el('span', { class: 'label' }, `State ${activeIdx + 1} Name`), stNameInp),
          el('label', { class: 'hc-field' }, el('span', { class: 'label' }, 'State Color'), stColSel)),
        slotRows.length
          ? el('div', { class: 'hc-scene-slots' }, ...slotRows)
          : el('div', { class: 'hc-sub' }, 'Add blocks to this rig to control them in a scene.'));
    }

    const statusPill = sw.mode === 'scene'
      ? (sw.active ? `Active · S${(sw.state ?? 0) + 1}` : 'Scene')
      : (sw.on ? 'On' : 'Off');

    return el('div', { class: `hc-card ${lit ? 'lit' : ''}`, style: `--hc-col:${ledColor}`, 'data-hc': String(sw.n) },
      el('div', { class: 'hc-card-head' },
        el('span', { class: 'hc-badge' }, `HC ${sw.n}`),
        el('span', { class: 'hc-led' }),
        el('span', { class: `pill ${lit ? 'ok' : ''}` }, statusPill),
        el('span', { class: 'spacer' }),
        testBtn,
        el('button', {
          type: 'button',
          class: 'chip danger-chip',
          title: `Remove HC ${sw.n}`,
          onclick: () => removeSwitch(sw.n),
        }, '×')),
      el('div', { class: 'hc-row-fields' },
        el('label', { class: 'hc-field' }, el('span', { class: 'label' }, 'Mode'), modeSel),
        el('label', { class: 'hc-field' }, el('span', { class: 'label' }, 'Label'), lblInp)),
      modeBody);
  });

  return el('div', { class: 'hc-section' }, head, el('div', { class: 'hc-grid' }, ...cards));
}
