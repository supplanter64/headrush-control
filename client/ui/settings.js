// Global Settings view: Audio I/O (including Core's Output Routing Matrix), General,
// Expression Pedal, MIDI settings, and onboard storage gauge. Renders inside #editor.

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
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `${url} failed (${r.status})`);
  return j;
};

const TABS = [
  ['audio', 'Audio I/O'],
  ['general', 'General'],
  ['pedal', 'Expression Pedal'],
  ['midi', 'MIDI'],
];

const CLASSIC_TABS = [
  ['general', 'General'],
  ['audio', 'Audio'],
  ['midi', 'MIDI'],
  ['pedal', 'Expression Pedal'],
];

export function createSettingsController({ container, toast, onClose, layout = 'studio', footerNode = null }) {
  const isClassic = layout === 'classic';
  const st = { open: false, tab: isClassic ? 'general' : 'audio', data: null };
  let reloadTimer = null;
  let pendingRefresh = false;

  const isInteracting = () => {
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
    const r = await fetch('/api/settings');
    if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? 'could not read global settings');
    st.data = await r.json();
    if (st.open) {
      if (isInteracting()) { pendingRefresh = true; return; }
      render();
    }
  }

  async function open(tab = st.tab) {
    st.open = true;
    st.tab = tab;
    if (isClassic) renderClassicStatus('Loading global settings…');
    else container.replaceChildren(el('div', { class: 'empty' }, 'Loading global settings…'));
    try { await load(); }
    catch (e) {
      toast(e.message);
      if (isClassic) renderClassicStatus(e.message);
      else container.replaceChildren(el('div', { class: 'empty' }, e.message));
    }
  }

  function close() {
    st.open = false;
  }

  async function save(section, props) {
    try {
      st.data = await post('/api/settings', { section, props });
      if (st.open) render();
    } catch (e) {
      toast(e.message);
    }
  }

  function renderControl(section, c) {
    if (c.kind === 'choice') {
      const sel = el('select', { onchange: () => save(section, { [c.key]: +sel.value }) },
        ...c.options.map((opt, i) => el('option', { value: String((c.min ?? 0) + i) }, opt)));
      sel.value = String(c.value);
      return el('div', { class: 'set-item' },
        el('span', { class: 'set-label' }, c.label),
        sel);
    }
    if (c.kind === 'toggle') {
      const [offTxt, onTxt] = c.states ?? ['Off', 'On'];
      if (offTxt === 'Off' && onTxt === 'On') {
        const sw = el('button', {
          type: 'button',
          class: `seq-switch ${c.value ? 'on' : ''}`,
          role: 'switch',
          'aria-checked': String(!!c.value),
          'aria-label': c.label,
          onclick: () => save(section, { [c.key]: !c.value }),
        });
        return el('div', { class: 'set-item' },
          el('span', { class: 'set-label' }, c.label),
          sw);
      }
      const btn = el('button', {
        class: `chip ${c.value ? 'active' : ''}`,
        onclick: () => save(section, { [c.key]: !c.value }),
      }, c.value ? onTxt : offTxt);
      return el('div', { class: 'set-item' },
        el('span', { class: 'set-label' }, c.label),
        btn);
    }
    if (c.kind === 'int') {
      const inp = el('input', {
        type: 'number', min: String(c.min), max: String(c.max), value: String(c.value),
        onchange: () => save(section, { [c.key]: Math.round(Number(inp.value) || 0) }),
      });
      return el('div', { class: 'set-item' },
        el('span', { class: 'set-label' }, c.label),
        inp);
    }
    return null;
  }

  function renderSection(sectionId) {
    const sec = st.data.sections?.[sectionId];
    if (!sec) return el('div', { class: 'empty' }, 'No settings available.');

    // Group controls preserving order. Controls with a `row` property inside a group
    // (e.g. Core's Output | Guitar | XLR / 1/4" / Phones) render as a crisp routing matrix.
    const groups = [];
    const byGroup = new Map();
    for (const c of sec.controls) {
      let g = byGroup.get(c.group);
      if (!g) { g = { name: c.group, flat: [], matrixRows: new Map(), cols: [] }; byGroup.set(c.group, g); groups.push(g); }
      if (c.row && c.kind === 'toggle') {
        if (!g.cols.includes(c.label)) g.cols.push(c.label);
        if (!g.matrixRows.has(c.row)) g.matrixRows.set(c.row, new Map());
        g.matrixRows.get(c.row).set(c.label, c);
      } else {
        g.flat.push(c);
      }
    }

    return el('div', { class: 'hw-stack' }, ...groups.map((g) => {
      const kids = [el('div', { class: 'pop-head' }, el('strong', {}, g.name))];
      if (g.flat.length) {
        kids.push(el('div', { class: 'set-grid' }, ...g.flat.map((c) => renderControl(sectionId, c))));
      }
      if (g.matrixRows.size) {
        const thead = el('tr', {}, el('th', {}, 'Source'), ...g.cols.map((col) => el('th', {}, col)));
        const tbody = [...g.matrixRows.entries()].map(([rowName, colMap]) =>
          el('tr', {},
            el('td', { class: 'mx-row-name' }, rowName),
            ...g.cols.map((col) => {
              const c = colMap.get(col);
              if (!c) return el('td', {}, '—');
              const [offTxt, onTxt] = c.states ?? ['Off', 'On'];
              if (offTxt === 'Off' && onTxt === 'On') {
                return el('td', {}, el('button', {
                  type: 'button',
                  class: `seq-switch ${c.value ? 'on' : ''}`,
                  role: 'switch',
                  'aria-checked': String(!!c.value),
                  'aria-label': `${rowName} ${col}`,
                  onclick: () => save(sectionId, { [c.key]: !c.value }),
                }));
              }
              return el('td', {}, el('button', {
                class: `chip mx-btn ${c.value ? 'active' : ''}`,
                onclick: () => save(sectionId, { [c.key]: !c.value }),
              }, c.value ? onTxt : offTxt));
            })));
        kids.push(el('div', { class: 'mx-wrap' }, el('table', { class: 'mx-table' }, el('thead', {}, thead), el('tbody', {}, ...tbody))));
      }
      return el('div', { class: 'hw-card' }, ...kids);
    }));
  }

  function renderClassicControl(section, c) {
    if (c.kind === 'choice') {
      const min = c.min ?? 0;
      if (c.options.length === 2 && c.options.every((o) => String(o).length <= 12)) {
        return el('div', { class: 'hr-gs-row' },
          el('span', { class: 'hr-gs-lbl' }, c.label),
          el('div', { class: 'hr-seg-pair' }, ...c.options.map((opt, i) => {
            const val = min + i;
            return el('button', {
              type: 'button',
              class: c.value === val ? 'active' : '',
              onclick: () => save(section, { [c.key]: val }),
            }, opt);
          })));
      }
      const sel = el('select', { class: 'hr-param-select hr-gs-select', onchange: () => save(section, { [c.key]: +sel.value }) },
        ...c.options.map((opt, i) => el('option', { value: String(min + i) }, opt)));
      sel.value = String(c.value);
      return el('div', { class: 'hr-gs-row' },
        el('span', { class: 'hr-gs-lbl' }, c.label),
        sel);
    }
    if (c.kind === 'toggle') {
      const [offTxt, onTxt] = c.states ?? ['Off', 'On'];
      const isSimpleOnOff = offTxt === 'Off' && onTxt === 'On';
      if (isSimpleOnOff) {
        return el('div', { class: 'hr-gs-row' },
          el('span', { class: 'hr-gs-lbl' }, c.label),
          el('button', {
            type: 'button',
            class: `hr-switch ${c.value ? 'on' : ''}`,
            role: 'switch',
            'aria-checked': String(!!c.value),
            'aria-label': c.label,
            onclick: () => save(section, { [c.key]: !c.value }),
          }));
      }
      return el('div', { class: 'hr-gs-row' },
        el('span', { class: 'hr-gs-lbl' }, c.label),
        el('div', { class: 'hr-seg-pair' },
          el('button', { type: 'button', class: !c.value ? 'active' : '', onclick: () => { if (c.value) save(section, { [c.key]: false }); } }, offTxt),
          el('button', { type: 'button', class: c.value ? 'active' : '', onclick: () => { if (!c.value) save(section, { [c.key]: true }); } }, onTxt)));
    }
    if (c.kind === 'int') {
      const inp = el('input', {
        type: 'number', class: 'hr-gs-num', min: String(c.min), max: String(c.max), value: String(c.value),
        onchange: () => save(section, { [c.key]: Math.round(Number(inp.value) || 0) }),
      });
      return el('div', { class: 'hr-gs-row' },
        el('span', { class: 'hr-gs-lbl' }, c.label),
        inp);
    }
    return null;
  }

  function renderClassicSection(sectionId) {
    const sec = st.data.sections?.[sectionId];
    if (!sec) return el('div', { class: 'hr-empty-state' }, 'No settings available.');

    const groups = [];
    const byGroup = new Map();
    for (const c of sec.controls) {
      let g = byGroup.get(c.group);
      if (!g) { g = { name: c.group, flat: [], matrixRows: new Map(), cols: [] }; byGroup.set(c.group, g); groups.push(g); }
      if (c.row && c.kind === 'toggle') {
        if (!g.cols.includes(c.label)) g.cols.push(c.label);
        if (!g.matrixRows.has(c.row)) g.matrixRows.set(c.row, new Map());
        g.matrixRows.get(c.row).set(c.label, c);
      } else {
        g.flat.push(c);
      }
    }

    return el('div', { class: 'hr-gs-cards' }, ...groups.map((g) => {
      const kids = [el('div', { class: 'hr-gs-card-head' }, g.name)];
      if (g.flat.length) {
        kids.push(el('div', { class: 'hr-gs-rows' }, ...g.flat.map((c) => renderClassicControl(sectionId, c))));
      }
      if (g.matrixRows.size) {
        const thead = el('tr', {}, el('th', {}, 'Source'), ...g.cols.map((col) => el('th', {}, col)));
        const tbody = [...g.matrixRows.entries()].map(([rowName, colMap]) =>
          el('tr', {},
            el('td', { class: 'mx-row-name' }, rowName),
            ...g.cols.map((col) => {
              const c = colMap.get(col);
              if (!c) return el('td', {}, '—');
              const [offTxt, onTxt] = c.states ?? ['Off', 'On'];
              return el('td', {}, el('button', {
                type: 'button',
                class: `hr-gs-mx-btn ${c.value ? 'active' : ''}`,
                onclick: () => save(sectionId, { [c.key]: !c.value }),
              }, c.value ? onTxt : offTxt));
            })));
        kids.push(el('div', { class: 'mx-wrap' }, el('table', { class: 'mx-table hr-gs-mx-table' }, el('thead', {}, thead), el('tbody', {}, ...tbody))));
      }
      return el('div', { class: 'hr-gs-card' }, ...kids);
    }));
  }

  function renderClassicStatus(message) {
    const activeTabMeta = CLASSIC_TABS.find(([id]) => id === st.tab) ?? CLASSIC_TABS[0];
    const sidebar = el('nav', { class: 'hr-gs-sidebar', 'aria-label': 'Global Settings categories' },
      el('div', { class: 'hr-gs-tabs' }, ...CLASSIC_TABS.map(([id, label]) =>
        el('button', {
          type: 'button',
          class: `hr-gs-tab ${st.tab === id ? 'active' : ''}`,
          'aria-current': st.tab === id ? 'page' : undefined,
          onclick: () => { st.tab = id; renderClassicStatus(message); },
        }, label))));
    const pane = el('div', { class: 'hr-gs-pane' },
      el('div', { class: 'hr-gs-pane-head' },
        el('h4', {}, activeTabMeta[1]),
        el('span', { class: 'hr-gs-pane-sub' }, message)),
      el('div', { class: 'hr-gs-card' },
        el('div', { class: 'hr-gs-rows' },
          el('div', { class: 'hr-gs-row' }, el('span', { class: 'hr-gs-lbl', style: 'color:var(--hr-muted)' }, message)))),
      st.tab === 'general' && footerNode ? footerNode : null);
    container.replaceChildren(el('div', { class: 'hr-gs-shell' }, sidebar, pane));
  }

  function renderClassic() {
    const model = st.data.capabilities?.modelName;
    const storage = st.data.storage;
    const pct = storage ? Math.min(100, Math.max(0, Math.round((storage.used ?? 0) * 100))) : null;
    const activeTabMeta = CLASSIC_TABS.find(([id]) => id === st.tab) ?? CLASSIC_TABS[0];

    const storageCard = storage?.text
      ? el('div', { class: 'hr-gs-storage', title: storage.text },
          el('div', { class: 'hr-gs-storage-meta' }, el('span', {}, 'Storage'), el('span', {}, storage.text)),
          el('div', { class: 'hr-gs-storage-bar' }, el('div', { class: 'hr-gs-storage-fill', style: `width:${pct}%` })))
      : null;

    const sidebar = el('nav', { class: 'hr-gs-sidebar', 'aria-label': 'Global Settings categories' },
      el('div', { class: 'hr-gs-tabs' }, ...CLASSIC_TABS.map(([id, label]) =>
        el('button', {
          type: 'button',
          class: `hr-gs-tab ${st.tab === id ? 'active' : ''}`,
          'aria-current': st.tab === id ? 'page' : undefined,
          onclick: () => { st.tab = id; render(); },
        }, label))),
      el('div', { class: 'hr-gs-side-foot' }, storageCard));

    const pane = el('div', { class: 'hr-gs-pane' },
      el('div', { class: 'hr-gs-pane-head' },
        el('h4', {}, activeTabMeta[1]),
        el('span', { class: 'hr-gs-pane-sub' }, model ? `${model} · Saved automatically on unit` : 'Saved automatically on unit')),
      renderClassicSection(st.tab),
      st.tab === 'general' && footerNode ? footerNode : null);

    container.replaceChildren(el('div', { class: 'hr-gs-shell' }, sidebar, pane));
  }

  function render() {
    if (!st.open || !st.data) return;
    if (isClassic) { renderClassic(); return; }
    const model = st.data.capabilities?.modelName;
    const storage = st.data.storage;
    const pct = storage ? Math.min(100, Math.max(0, Math.round((storage.used ?? 0) * 100))) : null;

    const storageBadge = storage?.text
      ? el('div', { class: 'storage-box', title: storage.text },
          el('div', { class: 'storage-meta' }, el('span', { class: 'label' }, 'Storage'), el('span', {}, storage.text)),
          el('div', { class: 'storage-bar' }, el('div', { class: 'storage-fill', style: `width:${pct}%` })))
      : null;

    const head = el('div', { class: 'assign-head' },
      el('div', {},
        el('h2', {}, 'Global Settings'),
        el('div', { class: 'sub' }, model ? `${model} · hardware-wide settings (saved automatically on the unit)` : 'Hardware-wide settings')),
      el('div', { class: 'seg' }, ...TABS.map(([id, label]) =>
        el('button', { class: st.tab === id ? 'active' : '', onclick: () => { st.tab = id; render(); } }, label))),
      el('div', { class: 'spacer' }),
      storageBadge,
      el('button', { class: 'ghost', onclick: () => { close(); onClose?.(); } }, 'Close'));

    container.replaceChildren(head, renderSection(st.tab));
  }

  return {
    get isOpen() { return st.open; },
    open,
    close,
    refreshSoon() {
      if (!st.open) return;
      if (isInteracting()) { pendingRefresh = true; return; }
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(() => {
        if (!st.open) return;
        if (isInteracting()) { pendingRefresh = true; return; }
        load().catch(() => {});
      }, 250);
    },
  };
}
