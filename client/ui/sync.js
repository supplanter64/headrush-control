// Batch Rig Compare & Sync view between two online HeadRush units (e.g. Core <-> Flex Prime).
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

const COLORS = [
  '#5b6068', '#3ddc97', '#2fa36e', '#f2d24b', '#f29a3b', '#e5534b', '#f06ab4',
  '#a66cf2', '#4b8bf2', '#5cc8f2', '#e8eaed', '#8b9098', '#33d1c4', '#32363c',
];
const colorHex = (i) => COLORS[i] ?? COLORS[0];

export function createSyncController({ container, modal, toast, onDone, onClose }) {
  let open = false;
  let data = null;
  let error = null;
  let loading = false;
  let copying = false;
  let tab = 'onlyA'; // 'onlyA' | 'onlyB' | 'both'
  let q = '';
  let selected = new Set();
  let lastSummary = null;

  async function load() {
    loading = true;
    error = null;
    render();
    try {
      const r = await fetch('/api/units/compare');
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `compare failed (${r.status})`);
      data = j;
      selected.clear();
    } catch (e) {
      error = e.message;
    } finally {
      loading = false;
      if (open) render();
    }
  }

  async function copyBatch(rigIds, sourceUnit, targetUnit) {
    if (!rigIds.length || copying) return;
    const count = rigIds.length;
    const names = rigIds.map((id) => (tab === 'onlyA' ? data.onlyA : data.onlyB).find((r) => r.id === id)?.name ?? id);
    const preview = names.slice(0, 4).join(', ') + (names.length > 4 ? ` + ${names.length - 4} more` : '');
    const c = await modal(
      `Copy ${count} rig${count === 1 ? '' : 's'} to ${targetUnit.shortName}?`,
      `Copies ${preview} from ${sourceUnit.modelName} to ${targetUnit.modelName} and saves each as a new rig on ${targetUnit.shortName}. Existing rigs on ${targetUnit.shortName} are never overwritten.`,
      [
        { label: 'Cancel' },
        { label: `Copy ${count} rig${count === 1 ? '' : 's'}`, primary: true },
      ],
    );
    if (c === 'Cancel') return;
    copying = true;
    lastSummary = null;
    render();
    try {
      const res = await post('/api/units/sync', {
        sourceHost: sourceUnit.host,
        targetHost: targetUnit.host,
        rigIds,
        saveOnTarget: true,
      });
      lastSummary = res;
      const okN = res.copied?.length ?? 0;
      const errN = res.failed?.length ?? 0;
      toast?.(
        errN
          ? `Copied ${okN} rig(s) to ${targetUnit.shortName}, ${errN} failed`
          : `Copied ${okN} rig${okN === 1 ? '' : 's'} to ${targetUnit.shortName}`,
        errN === 0,
      );
      selected.clear();
      onDone?.();
      await load();
    } catch (e) {
      toast?.(e.message, false);
    } finally {
      copying = false;
      if (open) render();
    }
  }

  function render() {
    if (!open) return;
    const head = el('div', { class: 'assign-head' },
      el('div', {},
        el('h2', {}, 'Unit Rig Compare & Sync'),
        el('div', { class: 'sub' }, data
          ? `${data.unitA.modelName} (${data.unitA.rigCount} rigs)  ↔  ${data.unitB.modelName} (${data.unitB.rigCount} rigs)`
          : 'Compare rigs across two online HeadRush units')),
      el('div', { class: 'spacer' }),
      el('button', { class: 'ghost', disabled: loading || copying ? '' : undefined, onclick: load }, loading ? 'Refreshing…' : 'Refresh'),
      el('button', { class: 'ghost', disabled: copying ? '' : undefined, onclick: () => { open = false; onClose?.(); } }, 'Close'));

    if (loading && !data) {
      container.replaceChildren(head, el('div', { class: 'empty' }, 'Reading rig lists from both units…'));
      return;
    }
    if (error) {
      container.replaceChildren(head, el('div', { class: 'pop-err' }, error));
      return;
    }
    if (!data) return;

    const { unitA, unitB, onlyA, onlyB, both } = data;
    const query = q.trim().toLowerCase();
    const filterList = (list) => list.filter((r) => !query || r.name.toLowerCase().includes(query));

    const fOnlyA = filterList(onlyA);
    const fOnlyB = filterList(onlyB);
    const fBoth = filterList(both);

    const tabs = el('div', { class: 'seg sync-tabs' },
      el('button', { class: tab === 'onlyA' ? 'active' : '', onclick: () => { tab = 'onlyA'; selected.clear(); render(); } }, `Only on ${unitA.shortName} (${onlyA.length})`),
      el('button', { class: tab === 'onlyB' ? 'active' : '', onclick: () => { tab = 'onlyB'; selected.clear(); render(); } }, `Only on ${unitB.shortName} (${onlyB.length})`),
      el('button', { class: tab === 'both' ? 'active' : '', onclick: () => { tab = 'both'; selected.clear(); render(); } }, `On both (${both.length})`));

    const searchInput = el('input', {
      type: 'search',
      class: 'sl-search sync-search',
      placeholder: 'Filter rigs…',
      autocomplete: 'off',
    });
    searchInput.value = q;
    searchInput.addEventListener('input', () => { q = searchInput.value; renderListOnly(); });

    const toolbar = el('div', { class: 'sync-toolbar' }, tabs, searchInput);

    let summaryBanner = null;
    if (lastSummary) {
      const skippedCount = (lastSummary.copied ?? []).reduce((n, r) => n + (r.skipped?.length ?? 0), 0);
      const errText = lastSummary.failed?.length
        ? ` · ${lastSummary.failed.length} failed (${lastSummary.failed.map((f) => `${f.name || f.id}: ${f.error}`).join('; ')})`
        : '';
      const skipText = skippedCount ? ` · ${skippedCount} incompatible block(s) skipped safely` : '';
      summaryBanner = el('div', { class: lastSummary.failed?.length ? 'pop-err' : 'api-ok-banner' },
        `Synced ${lastSummary.copied?.length ?? 0} rig(s) from ${lastSummary.sourceModel} → ${lastSummary.targetModel}${skipText}${errText}.`);
    }

    const listWrap = el('div', { class: 'sync-body' });

    function renderListOnly() {
      const ql = q.trim().toLowerCase();
      const fl = (list) => list.filter((r) => !ql || r.name.toLowerCase().includes(ql));
      if (tab === 'both') {
        const rows = fl(both);
        listWrap.replaceChildren(
          rows.length
            ? el('div', { class: 'sync-list' }, ...rows.map((r) => el('div', { class: 'sync-row' },
              el('span', { class: 'rig-dot', style: `background:${colorHex(r.colorA)}` }),
              el('span', { class: 'sync-name' }, r.name),
              el('span', { class: 'pill ok' }, 'In sync'))))
            : el('div', { class: 'empty' }, ql ? 'No matching shared rigs.' : 'No rigs share the same name on both units.'));
        return;
      }

      const isA = tab === 'onlyA';
      const src = isA ? unitA : unitB;
      const dst = isA ? unitB : unitA;
      const rows = fl(isA ? onlyA : onlyB);
      const batchBar = el('div', { class: 'sync-batch-bar' },
        el('button', {
          class: 'chip',
          disabled: copying || !rows.length ? '' : undefined,
          onclick: () => {
            const cap = rows.slice(0, 20);
            if (selected.size === cap.length) selected.clear();
            else { selected.clear(); cap.forEach((r) => selected.add(r.id)); }
            renderListOnly();
          },
        }, selected.size ? `Deselect (${selected.size})` : `Select up to ${Math.min(20, rows.length)}`),
        el('button', {
          class: 'primary sync-go-btn',
          disabled: copying || !selected.size ? '' : undefined,
          onclick: () => copyBatch(Array.from(selected), src, dst),
        }, copying ? 'Copying rigs…' : `Copy ${selected.size || ''} selected → ${dst.shortName}`),
        !dst.hasVocals && src.hasVocals
          ? el('span', { class: 'pop-hint' }, `Note: vocal blocks/routings from ${src.shortName} are safely skipped/adapted on ${dst.shortName}.`)
          : null);

      listWrap.replaceChildren(
        batchBar,
        rows.length
          ? el('div', { class: 'sync-list' }, ...rows.map((r) => {
            const checked = selected.has(r.id);
            const cb = el('input', { type: 'checkbox', disabled: copying ? '' : undefined });
            cb.checked = checked;
            cb.addEventListener('change', () => {
              if (cb.checked) {
                if (selected.size >= 20) { cb.checked = false; toast?.('Select up to 20 rigs per batch'); return; }
                selected.add(r.id);
              } else selected.delete(r.id);
              renderListOnly();
            });
            return el('div', { class: `sync-row ${checked ? 'selected' : ''}` },
              cb,
              el('span', { class: 'rig-dot', style: `background:${colorHex(r.color)}` }),
              el('span', { class: 'sync-name' }, r.name),
              el('button', {
                class: 'chip',
                disabled: copying ? '' : undefined,
                onclick: () => copyBatch([r.id], src, dst),
              }, `Copy → ${dst.shortName}`));
          }))
          : el('div', { class: 'empty' }, ql ? 'No matching rigs.' : `Every rig on ${src.shortName} is already on ${dst.shortName}!`));
    }

    renderListOnly();
    container.replaceChildren(...[head, toolbar, summaryBanner, listWrap].filter(Boolean));
  }

  return {
    get isOpen() { return open; },
    open() { open = true; load(); },
    close() { open = false; },
  };
}
