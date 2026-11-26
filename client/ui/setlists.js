// Setlist Manager view: create, rename, delete, add/remove, and reorder rigs in setlists.
// Renders inside #editor (full width) in a 3-column layout matching the Model Browser.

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

const post = async (url, body) => {
  const r = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error ?? `${url} failed (${r.status})`);
  return j;
};

export function createSetlistManager({ container, modal, toast, onSwitchSetlist, onRigsChanged, onClose }) {
  const st = {
    open: false,
    overview: null,
    selectedId: null,
    detail: null,
    draftRigs: null,
    dirty: false,
    search: '',
    saving: false,
  };

  async function loadOverview(keepId = st.selectedId) {
    const r = await fetch('/api/setlists');
    if (!r.ok) throw new Error('could not read setlists');
    st.overview = await r.json();
    const list = st.overview.setlists;
    const nextId = (keepId && list.some((s) => s.id === keepId))
      ? keepId
      : (st.overview.loadedId && list.some((s) => s.id === st.overview.loadedId) ? st.overview.loadedId : list[0]?.id ?? null);
    if (nextId) await selectSetlist(nextId);
    else { st.selectedId = null; st.detail = null; st.draftRigs = []; st.dirty = false; render(); }
  }

  async function selectSetlist(id) {
    st.selectedId = id;
    st.detail = null;
    st.draftRigs = null;
    st.dirty = false;
    render();
    try {
      const r = await fetch(`/api/setlist?id=${encodeURIComponent(id)}`);
      if (!r.ok) throw new Error((await r.json().catch(() => ({}))).error ?? 'could not read setlist');
      if (st.selectedId !== id) return;
      st.detail = await r.json();
      st.draftRigs = st.detail.rigs.map((x) => ({ ...x }));
      st.dirty = false;
      render();
    } catch (e) {
      toast(e.message);
    }
  }

  async function open() {
    st.open = true;
    container.replaceChildren(el('div', { class: 'empty' }, 'Loading setlists…'));
    try { await loadOverview(); }
    catch (e) { toast(e.message); container.replaceChildren(el('div', { class: 'empty' }, e.message)); }
  }

  function close() {
    st.open = false;
  }

  function moveRig(idx, delta) {
    const to = idx + delta;
    if (!st.draftRigs || to < 0 || to >= st.draftRigs.length) return;
    const [item] = st.draftRigs.splice(idx, 1);
    st.draftRigs.splice(to, 0, item);
    st.dirty = true;
    render();
  }

  function removeRig(idx) {
    if (!st.draftRigs) return;
    st.draftRigs.splice(idx, 1);
    st.dirty = true;
    render();
  }

  function addRig(rig) {
    if (!st.draftRigs || st.detail?.readonly) return;
    st.draftRigs.push({ id: rig.id, name: rig.name });
    st.dirty = true;
    render();
  }

  async function saveCurrent() {
    if (!st.detail || st.detail.readonly || !st.draftRigs) return;
    st.saving = true;
    render();
    try {
      await post('/api/setlist/save', {
        id: st.detail.id,
        name: st.detail.name,
        rigIds: st.draftRigs.map((r) => r.id),
      });
      st.dirty = false;
      toast(`Saved setlist “${st.detail.name}”`, true);
      await loadOverview(st.detail.id);
      onRigsChanged?.();
    } catch (e) {
      toast(e.message);
    } finally {
      st.saving = false;
      render();
    }
  }

  async function createNew() {
    let created;
    const c = await modal('New setlist',
      'Create a new empty setlist on the unit. You can then add and reorder rigs.',
      [{ label: 'Cancel' }, {
        label: 'Create', primary: true,
        run: async (val) => { created = await post('/api/setlist/save', { name: val, rigIds: [], saveAs: true }); },
      }],
      { input: '' });
    if (c === 'Create' && created) {
      toast(`Created setlist “${created.name}”`, true);
      await loadOverview(created.id);
      onRigsChanged?.();
    }
  }

  async function renameCurrent() {
    if (!st.detail || st.detail.readonly) return;
    let renamed;
    const c = await modal(`Rename “${st.detail.name}”`,
      'Enter a new name for this setlist.',
      [{ label: 'Cancel' }, {
        label: 'Rename', primary: true,
        run: async (val) => { renamed = await post('/api/setlist/rename', { id: st.detail.id, name: val }); },
      }],
      { input: st.detail.name });
    if (c === 'Rename' && renamed) {
      toast(`Renamed setlist to “${renamed.name}”`, true);
      await loadOverview(st.detail.id);
      onRigsChanged?.();
    }
  }

  async function deleteCurrent() {
    if (!st.detail || st.detail.readonly) return;
    const name = st.detail.name;
    const c = await modal(`Delete setlist “${name}”?`,
      'Removes the setlist only — the rigs themselves stay on the unit.',
      [{ label: 'Cancel' }, {
        label: 'Delete', danger: true,
        run: async () => { await post('/api/setlist/delete', { id: st.detail.id }); },
      }]);
    if (c === 'Delete') {
      toast(`Deleted setlist “${name}”`, true);
      await loadOverview(null);
      onRigsChanged?.();
    }
  }

  function render() {
    if (!st.open || !st.overview) return;
    const head = el('div', { class: 'assign-head' },
      el('div', {},
        el('h2', {}, 'Setlist Manager'),
        el('div', { class: 'sub' }, 'Create, rename, delete, add rigs, and reorder your setlists')),
      el('div', { class: 'spacer' }),
      el('button', { class: 'ghost', onclick: createNew }, '+ New setlist'),
      el('button', { class: 'ghost', onclick: () => { close(); onClose?.(); } }, 'Close'));

    // Col 1: Setlists
    const col1 = el('div', { class: 'col' },
      el('div', { class: 'col-title' }, `Setlists (${st.overview.setlists.length})`),
      ...st.overview.setlists.map((s) => el('button', {
        class: `item ${s.id === st.selectedId ? 'current' : ''}`,
        onclick: () => selectSetlist(s.id),
      },
        el('span', {}, s.name),
        el('span', { class: s.id === st.overview.loadedId ? 'in-slot' : 'hint' },
          s.id === st.overview.loadedId ? `loaded · ${s.count}` : String(s.count)))));

    // Col 2: Selected setlist rigs & actions
    const col2 = el('div', { class: 'col setlist-col' });
    if (!st.detail) {
      col2.append(el('div', { class: 'col-title' }, 'Rigs in setlist'), el('div', { class: 'placeholder' }, st.selectedId ? 'Loading…' : 'Choose a setlist.'));
    } else {
      const ro = st.detail.readonly;
      const bar = el('div', { class: 'setlist-actions' },
        el('strong', { class: 'sl-title' }, st.detail.name),
        ro ? el('span', { class: 'pill' }, 'Read-only') : null,
        el('span', { class: 'spacer' }),
        el('button', { class: 'chip', onclick: () => onSwitchSetlist?.(st.detail.id) }, 'Load'),
        !ro ? el('button', { class: 'chip', onclick: renameCurrent }, 'Rename') : null,
        !ro ? el('button', { class: 'chip danger-chip', onclick: deleteCurrent }, 'Delete') : null,
        !ro ? el('button', {
          class: `chip ${st.dirty ? 'active' : ''}`,
          disabled: !st.dirty || st.saving ? '' : undefined,
          onclick: saveCurrent,
        }, st.saving ? 'Saving…' : 'Save') : null);

      const list = el('div', { class: 'setlist-rigs' },
        ...(st.draftRigs?.length
          ? st.draftRigs.map((r, i) => el('div', { class: 'sl-rig-row' },
              el('span', { class: 'slot-n' }, String(i + 1)),
              el('span', { class: 'slot-eff', title: r.name }, r.name),
              !ro ? el('button', { class: 'mini-btn', disabled: i === 0 ? '' : undefined, title: 'Move up', onclick: () => moveRig(i, -1) }, '↑') : null,
              !ro ? el('button', { class: 'mini-btn', disabled: i === st.draftRigs.length - 1 ? '' : undefined, title: 'Move down', onclick: () => moveRig(i, 1) }, '↓') : null,
              !ro ? el('button', { class: 'mini-btn danger', title: 'Remove from setlist', onclick: () => removeRig(i) }, '×') : null))
          : [el('div', { class: 'placeholder' }, ro ? 'No rigs in this setlist.' : 'Empty setlist. Click + Add on rigs to the right.')]));

      col2.append(bar, list);
    }

    // Col 3: All rigs library
    const search = el('input', { type: 'search', class: 'sl-search', placeholder: 'Filter all rigs…', autocomplete: 'off' });
    search.value = st.search;
    const libList = el('div', { class: 'setlist-rigs' });
    const renderLib = () => {
      const q = st.search.trim().toLowerCase();
      const ro = !st.detail || st.detail.readonly;
      const items = st.overview.allRigs.filter((r) => !q || r.name.toLowerCase().includes(q));
      libList.replaceChildren(...(items.length
        ? items.map((r) => el('div', { class: 'sl-rig-row' },
            el('span', { class: 'slot-eff', title: r.name }, r.name),
            el('button', {
              class: 'chip',
              disabled: ro ? '' : undefined,
              onclick: () => addRig(r),
            }, '+ Add')))
        : [el('div', { class: 'placeholder' }, 'No rigs match.')]));
    };
    search.addEventListener('input', () => { st.search = search.value; renderLib(); });
    renderLib();

    const col3 = el('div', { class: 'col setlist-col' },
      el('div', { class: 'col-title' }, `All Rigs (${st.overview.allRigs.length})`),
      search,
      libList);

    container.replaceChildren(head, el('div', { class: 'browser setlist-browser' }, col1, col2, col3));
  }

  return {
    get isOpen() { return st.open; },
    open,
    close,
  };
}
