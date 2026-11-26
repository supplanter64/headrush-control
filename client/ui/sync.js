// Batch Rig & Resource Compare / Sync view between two online HeadRush units (e.g. Core <-> Flex Prime).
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

const shQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;

function buildUsbCopyScript(paths, srcName, dstName) {
  const lines = [
    `#!/usr/bin/env bash`,
    `# Copy ${paths.length} missing resource file(s): ${srcName} -> ${dstName}`,
    `# Adjust SRC and DST to your mounted USB Transfer volumes (e.g. /Volumes/HeadRush) or local backup folders.`,
    `set -euo pipefail`,
    `SRC="./HeadRush${srcName.replace(/\s+/g, '')}"`,
    `DST="/Volumes/HeadRush"`,
    ``,
    ...paths.map((p) => {
      const dir = p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : '';
      return `mkdir -p "$DST/"${shQuote(dir)} && cp -n "$SRC/"${shQuote(p)} "$DST/"${shQuote(p)}`;
    }),
    `echo "Done copying ${paths.length} resource file(s)."`,
  ];
  return lines.join('\n') + '\n';
}

export function createSyncController({ container, modal, toast, onDone, onClose }) {
  let open = false;
  let mode = 'rigs'; // 'rigs' | 'setlists' | 'files'
  let data = null;
  let slData = null;
  let resData = null;
  let error = null;
  let slError = null;
  let resError = null;
  let loading = false;
  let slLoading = false;
  let resLoading = false;
  let copying = false;
  let tab = 'onlyA';     // 'onlyA' | 'onlyB' | 'both'
  let slDir = 'AtoB';    // 'AtoB' | 'BtoA'
  let resTab = 'onlyA';  // 'onlyA' | 'onlyB' | 'both'
  let resCat = 'ALL';    // 'ALL' | 'NAM' | 'IR' | 'SuperClones' | 'Clones' | 'Reverbs'
  let q = '';
  let slQ = '';
  let resQ = '';
  let selected = new Set();
  let lastSummary = null;
  let lastSlSummary = null;

  async function loadRigsCompare() {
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

  async function loadSetlistsCompare() {
    slLoading = true;
    slError = null;
    render();
    try {
      const r = await fetch('/api/units/setlists');
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `setlist compare failed (${r.status})`);
      slData = j;
    } catch (e) {
      slError = e.message;
    } finally {
      slLoading = false;
      if (open) render();
    }
  }

  async function loadResourcesCompare() {
    resLoading = true;
    resError = null;
    render();
    try {
      const r = await fetch('/api/units/resources');
      const j = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(j.error ?? `resource scan failed (${r.status})`);
      resData = j;
    } catch (e) {
      resError = e.message;
    } finally {
      resLoading = false;
      if (open) render();
    }
  }

  async function copyText(text, label) {
    try {
      await navigator.clipboard.writeText(text);
      toast?.(`Copied ${label} to clipboard`, true);
    } catch {
      toast?.('Clipboard copy unavailable in this browser context', false);
    }
  }

  async function copyBatch(rigIds, sourceUnit, targetUnit) {
    if (!rigIds.length || copying) return;
    const count = rigIds.length;
    const names = rigIds.map((id) => (tab === 'onlyA' ? data.onlyA : data.onlyB).find((r) => r.id === id)?.name ?? id);
    const preview = names.slice(0, 4).join(', ') + (names.length > 4 ? ` + ${names.length - 4} more` : '');
    const c = await modal(
      `Copy ${count} rig${count === 1 ? '' : 's'} to ${targetUnit.shortName}?`,
      `Copies ${preview} from ${sourceUnit.modelName} to ${targetUnit.modelName} and saves each as a new rig on ${targetUnit.shortName}. Existing rigs are never overwritten, and any missing .nam / .wav / .sc files on ${targetUnit.shortName} will be listed afterward.`,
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
      const missCount = new Set((res.copied ?? []).flatMap((r) => (r.missingResources ?? []).map((m) => m.filePath))).size;
      toast?.(
        errN
          ? `Copied ${okN} rig(s) to ${targetUnit.shortName}, ${errN} failed`
          : missCount
            ? `Copied ${okN} rig(s) to ${targetUnit.shortName} — ${missCount} missing file(s) noted below`
            : `Copied ${okN} rig${okN === 1 ? '' : 's'} to ${targetUnit.shortName}`,
        errN === 0,
      );
      selected.clear();
      onDone?.();
      await loadRigsCompare();
    } catch (e) {
      toast?.(e.message, false);
    } finally {
      copying = false;
      if (open) render();
    }
  }

  function renderRigsMode(head) {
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
      const missingPaths = [...new Set((lastSummary.copied ?? []).flatMap((r) => (r.missingResources ?? []).map((m) => m.filePath)))];
      const errText = lastSummary.failed?.length
        ? ` · ${lastSummary.failed.length} failed (${lastSummary.failed.map((f) => `${f.name || f.id}: ${f.error}`).join('; ')})`
        : '';
      const skipText = skippedCount ? ` · ${skippedCount} incompatible block(s) skipped safely` : '';
      summaryBanner = el('div', { class: lastSummary.failed?.length || missingPaths.length ? 'sync-missing-box' : 'api-ok-banner' },
        el('div', {}, `Synced ${lastSummary.copied?.length ?? 0} rig(s) from ${lastSummary.sourceModel} → ${lastSummary.targetModel}${skipText}${errText}.`),
        missingPaths.length ? el('div', { class: 'pop-note' },
          `${missingPaths.length} required resource file(s) are missing on ${lastSummary.targetModel} (transfer via USB Transfer Mode, Dropbox, or TONE3000):`) : null,
        missingPaths.length ? el('pre', { class: 'sync-code' }, missingPaths.join('\n')) : null,
        missingPaths.length ? el('div', { class: 'chip-row' },
          el('button', { class: 'chip', onclick: () => copyText(missingPaths.join('\n'), 'missing file paths') }, 'Copy missing file paths'),
          el('button', {
            class: 'chip',
            onclick: () => copyText(buildUsbCopyScript(missingPaths, lastSummary.sourceModel.replace(/^HeadRush\s+/, ''), lastSummary.targetModel.replace(/^HeadRush\s+/, '')), 'macOS USB copy script'),
          }, 'Copy macOS USB copy script')) : null);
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
          ? el('span', { class: 'pop-hint' }, `Note: vocal blocks/routings from ${src.shortName} are safely adapted on ${dst.shortName}.`)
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

  function renderFilesMode(head) {
    if (resLoading && !resData) {
      container.replaceChildren(head, el('div', { class: 'empty' }, 'Scanning NAM, IR, SuperClones, Amp Clones & Reverbs on both units…'));
      return;
    }
    if (resError) {
      container.replaceChildren(head, el('div', { class: 'pop-err' }, resError));
      return;
    }
    if (!resData) return;

    const { unitA, unitB, roots, onlyA, onlyB, both } = resData;
    const tabs = el('div', { class: 'seg sync-tabs' },
      el('button', { class: resTab === 'onlyA' ? 'active' : '', onclick: () => { resTab = 'onlyA'; render(); } }, `Only on ${unitA.shortName} (${onlyA.length})`),
      el('button', { class: resTab === 'onlyB' ? 'active' : '', onclick: () => { resTab = 'onlyB'; render(); } }, `Only on ${unitB.shortName} (${onlyB.length})`),
      el('button', { class: resTab === 'both' ? 'active' : '', onclick: () => { resTab = 'both'; render(); } }, `On both (${both.length})`));

    const searchInput = el('input', {
      type: 'search',
      class: 'sl-search sync-search',
      placeholder: 'Filter files (.nam, .wav, .sc)…',
      autocomplete: 'off',
    });
    searchInput.value = resQ;
    searchInput.addEventListener('input', () => { resQ = searchInput.value; renderResList(); });

    const catChips = el('div', { class: 'chip-row' },
      ...[{ short: 'ALL', label: 'All types' }, ...roots].map((rt) => el('button', {
        class: `chip ${resCat === rt.short ? 'active' : ''}`,
        onclick: () => { resCat = rt.short; render(); },
      }, rt.short === 'ALL' ? 'All types' : rt.short)));

    const note = el('div', { class: 'pop-note' },
      'HeadRush’s web API only lists user files (no upload/download). Use this diff to see exactly which .nam, .wav, .sc, and clone files to copy via USB Transfer Mode, Dropbox, or TONE3000.');

    const listWrap = el('div', { class: 'sync-body' });

    function renderResList() {
      const ql = resQ.trim().toLowerCase();
      const base = resTab === 'onlyA' ? onlyA : resTab === 'onlyB' ? onlyB : both;
      const rows = base.filter((f) => (resCat === 'ALL' || f.short === resCat) && (!ql || f.path.toLowerCase().includes(ql)));
      const src = resTab === 'onlyB' ? unitB : unitA;
      const dst = resTab === 'onlyB' ? unitA : unitB;
      const paths = rows.map((r) => r.path);

      const actionBar = resTab !== 'both' ? el('div', { class: 'sync-batch-bar' },
        el('button', {
          class: 'chip',
          disabled: !paths.length ? '' : undefined,
          onclick: () => copyText(paths.join('\n'), `${paths.length} missing file paths`),
        }, `Copy file list (${paths.length})`),
        el('button', {
          class: 'chip',
          disabled: !paths.length ? '' : undefined,
          onclick: () => copyText(buildUsbCopyScript(paths, src.shortName, dst.shortName), `macOS USB script (${paths.length} files)`),
        }, `Copy macOS USB sync script (${src.shortName} → ${dst.shortName})`)) : null;

      listWrap.replaceChildren(...[
        actionBar,
        rows.length
          ? el('div', { class: 'sync-list' }, ...rows.map((f) => el('div', { class: 'sync-row' },
            el('span', { class: 'pill' }, f.short),
            el('span', { class: 'sync-name sync-path', title: f.path }, f.path),
            resTab === 'both' ? el('span', { class: 'pill ok' }, 'In sync') : null)))
          : el('div', { class: 'empty' }, ql || resCat !== 'ALL' ? 'No matching files.' : 'No differences found!'),
      ].filter(Boolean));
    }

    renderResList();
    container.replaceChildren(head, el('div', { class: 'sync-toolbar' }, tabs, searchInput), catChips, note, listWrap);
  }

  async function syncSetlist(sl, src, dst) {
    if (copying) return;
    const missN = sl.missingOnOtherCount ?? 0;
    const reuseN = Math.max(0, (sl.rigs?.length ?? sl.count) - missN);
    const detail = missN
      ? `Creates “${sl.name}” on ${dst.modelName} (${reuseN} existing rig${reuseN === 1 ? '' : 's'} reused, ${missN} missing rig${missN === 1 ? '' : 's'} copied & saved). Existing rigs and setlists are never overwritten.`
      : `All ${reuseN} rig${reuseN === 1 ? '' : 's'} in “${sl.name}” already exist on ${dst.modelName}. Creates the setlist linking them directly.`;
    const c = await modal(
      `Sync setlist “${sl.name}” to ${dst.shortName}?`,
      detail,
      [
        { label: 'Cancel' },
        { label: `Sync to ${dst.shortName}`, primary: true },
      ],
    );
    if (c === 'Cancel') return;
    copying = true;
    lastSlSummary = null;
    render();
    try {
      const res = await post('/api/units/sync-setlist', {
        sourceHost: src.host,
        targetHost: dst.host,
        setlistId: sl.id,
        copyMissingRigs: true,
      });
      lastSlSummary = res;
      toast?.(`Synced setlist “${res.savedSetlistName}” (${res.totalRigs} rigs) to ${dst.shortName}`, res.ok);
      onDone?.();
      await loadSetlistsCompare();
    } catch (e) {
      toast?.(e.message, false);
    } finally {
      copying = false;
      if (open) render();
    }
  }

  function renderSetlistsMode(head) {
    if (slLoading && !slData) {
      container.replaceChildren(head, el('div', { class: 'empty' }, 'Reading setlists from both units…'));
      return;
    }
    if (slError) {
      container.replaceChildren(head, el('div', { class: 'pop-err' }, slError));
      return;
    }
    if (!slData) return;

    const { unitA, unitB, setlistsA, setlistsB } = slData;
    const tabs = el('div', { class: 'seg sync-tabs' },
      el('button', { class: slDir === 'AtoB' ? 'active' : '', onclick: () => { slDir = 'AtoB'; render(); } }, `${unitA.shortName} → ${unitB.shortName} (${setlistsA.length})`),
      el('button', { class: slDir === 'BtoA' ? 'active' : '', onclick: () => { slDir = 'BtoA'; render(); } }, `${unitB.shortName} → ${unitA.shortName} (${setlistsB.length})`));

    const searchInput = el('input', {
      type: 'search',
      class: 'sl-search sync-search',
      placeholder: 'Filter setlists…',
      autocomplete: 'off',
    });
    searchInput.value = slQ;
    searchInput.addEventListener('input', () => { slQ = searchInput.value; renderSlList(); });

    let banner = null;
    if (lastSlSummary) {
      const missingPaths = (lastSlSummary.missingResources ?? []).map((m) => m.filePath);
      banner = el('div', { class: missingPaths.length || lastSlSummary.failed?.length ? 'sync-missing-box' : 'api-ok-banner' },
        el('div', {}, `Synced setlist “${lastSlSummary.savedSetlistName}” to ${lastSlSummary.targetModel}: ${lastSlSummary.reusedRigs} reused, ${lastSlSummary.copiedRigs} copied (${lastSlSummary.totalRigs} total).`),
        missingPaths.length ? el('div', { class: 'pop-note' }, `${missingPaths.length} resource file(s) missing on ${lastSlSummary.targetModel}:`) : null,
        missingPaths.length ? el('pre', { class: 'sync-code' }, missingPaths.join('\n')) : null,
        missingPaths.length ? el('div', { class: 'chip-row' },
          el('button', { class: 'chip', onclick: () => copyText(missingPaths.join('\n'), 'missing file paths') }, 'Copy missing file paths'),
          el('button', {
            class: 'chip',
            onclick: () => copyText(buildUsbCopyScript(missingPaths, lastSlSummary.sourceModel.replace(/^HeadRush\s+/, ''), lastSlSummary.targetModel.replace(/^HeadRush\s+/, '')), 'macOS USB copy script'),
          }, 'Copy macOS USB copy script')) : null);
    }

    const listWrap = el('div', { class: 'sync-body' });

    function renderSlList() {
      const ql = slQ.trim().toLowerCase();
      const src = slDir === 'AtoB' ? unitA : unitB;
      const dst = slDir === 'AtoB' ? unitB : unitA;
      const rows = (slDir === 'AtoB' ? setlistsA : setlistsB).filter((s) => !ql || s.name.toLowerCase().includes(ql));
      listWrap.replaceChildren(
        rows.length
          ? el('div', { class: 'sync-list' }, ...rows.map((sl) => el('div', { class: 'sync-row' },
            el('span', { class: 'sync-name' }, `${sl.name} (${sl.count} rig${sl.count === 1 ? '' : 's'})`),
            sl.missingOnOtherCount > 0
              ? el('span', { class: 'pill warn', title: `Missing: ${(sl.missingRigNames ?? []).slice(0, 6).join(', ')}` }, `${sl.missingOnOtherCount} missing on ${dst.shortName}`)
              : el('span', { class: 'pill ok' }, `All rigs on ${dst.shortName}`),
            el('button', {
              class: 'chip',
              disabled: copying || sl.count === 0 ? '' : undefined,
              onclick: () => syncSetlist(sl, src, dst),
            }, copying ? 'Syncing…' : `Sync → ${dst.shortName}`))))
          : el('div', { class: 'empty' }, ql ? 'No matching setlists.' : `No setlists found on ${src.shortName}.`));
    }

    renderSlList();
    container.replaceChildren(...[head, el('div', { class: 'sync-toolbar' }, tabs, searchInput), banner, listWrap].filter(Boolean));
  }

  function render() {
    if (!open) return;
    const subtitle = mode === 'rigs'
      ? (data ? `${data.unitA.modelName} (${data.unitA.rigCount} rigs)  ↔  ${data.unitB.modelName} (${data.unitB.rigCount} rigs)` : 'Compare rigs across two online HeadRush units')
      : mode === 'setlists'
        ? (slData ? `${slData.unitA.modelName} (${slData.unitA.setlistCount} setlists)  ↔  ${slData.unitB.modelName} (${slData.unitB.setlistCount} setlists)` : 'Copy setlists and missing rigs between units')
        : (resData ? `${resData.unitA.modelName} (${resData.unitA.fileCount} files)  ↔  ${resData.unitB.modelName} (${resData.unitB.fileCount} files)` : 'Compare NAM, IR, SuperClones, Amp Clones & Reverbs');

    const modeSeg = el('div', { class: 'seg' },
      el('button', {
        class: mode === 'rigs' ? 'active' : '',
        onclick: () => { mode = 'rigs'; render(); if (!data && !loading) loadRigsCompare(); },
      }, 'Rigs'),
      el('button', {
        class: mode === 'setlists' ? 'active' : '',
        onclick: () => { mode = 'setlists'; render(); if (!slData && !slLoading) loadSetlistsCompare(); },
      }, 'Setlists'),
      el('button', {
        class: mode === 'files' ? 'active' : '',
        onclick: () => { mode = 'files'; render(); if (!resData && !resLoading) loadResourcesCompare(); },
      }, 'Files (NAM / IR / Clones)'));

    const busy = loading || slLoading || resLoading || copying;
    const head = el('div', { class: 'assign-head' },
      el('div', {},
        el('h2', {}, 'Unit Compare & Sync'),
        el('div', { class: 'sub' }, subtitle)),
      modeSeg,
      el('div', { class: 'spacer' }),
      el('button', {
        class: 'ghost',
        disabled: busy ? '' : undefined,
        onclick: () => (mode === 'rigs' ? loadRigsCompare() : mode === 'setlists' ? loadSetlistsCompare() : loadResourcesCompare()),
      }, busy ? 'Scanning…' : 'Refresh'),
      el('button', { class: 'ghost', disabled: copying ? '' : undefined, onclick: () => { open = false; onClose?.(); } }, 'Close'));

    if (mode === 'rigs') renderRigsMode(head);
    else if (mode === 'setlists') renderSetlistsMode(head);
    else renderFilesMode(head);
  }

  return {
    get isOpen() { return open; },
    open() { open = true; mode = 'rigs'; loadRigsCompare(); },
    close() { open = false; },
  };
}
