// Signal-chain diagram. Draws the unit's five signal paths with our own icons, so nothing
// from HeadRush is needed (their artwork is optional). Slot groupings come from the unit's
// editor (Chain.Routing 0-4); the look follows a compact line-and-block style:
// blocks on a signal line, empty slots as dots, path B on a second line.

// pre: serial slots before the split; a/b: the two parallel paths; post: serial after the merge.
// Routings 5-9 are available on vocal-capable units (HeadRush Core / Prime, hasVocals = true).
export const ROUTINGS = [
  { id: 0, name: 'Straight Path', pre: range(1, 14), a: [], b: [], post: [] },
  { id: 1, name: 'Middle Split 3-4-3', pre: range(1, 3), a: range(4, 7), b: range(8, 11), post: range(12, 14) },
  { id: 2, name: 'Middle Split 5-3-3', pre: range(1, 5), a: range(6, 8), b: range(9, 11), post: range(12, 14) },
  { id: 3, name: 'Middle Split 7-2-3', pre: range(1, 7), a: range(8, 9), b: range(10, 11), post: range(12, 14) },
  { id: 4, name: 'Immediate Split', pre: [], a: range(1, 5), b: range(6, 10), post: range(11, 14) },
  { id: 5, name: 'Vocal Straight', vocal: true, ioKind: 'vox', pre: range(1, 14), a: [], b: [], post: [] },
  { id: 6, name: 'Dual Path 7-7', vocal: true, dual: 'rows', rowA: range(1, 7), rowB: range(8, 14), a: [], b: [], pre: [], post: [], ioA: 'guit', ioB: 'vox' },
  { id: 7, name: 'Dual Path 4-10', vocal: true, dual: 'side', leftTop: [1, 2], leftBot: [3, 4], rightTop: range(5, 9), rightBot: range(10, 14), a: [], b: [], pre: [], post: [] },
  { id: 8, name: 'Dual Path 2-12', vocal: true, dual: 'side', leftTop: [1], leftBot: [2], rightTop: range(3, 8), rightBot: range(9, 14), a: [], b: [], pre: [], post: [] },
  { id: 9, name: 'Dual Guitar', vocal: true, dual: 'rows', rowA: range(1, 7), rowB: range(8, 14), a: [], b: [], pre: [], post: [], ioA: 'guitA', ioB: 'guitB' },
];
function range(a, b) { return Array.from({ length: b - a + 1 }, (_, i) => a + i); }

// ---- Categories: our own line icons (24x24, stroke) and colours -------------------------
const ICONS = {
  amp: '<rect x="3" y="6" width="18" height="12" rx="2"/><path d="M3 10h18"/><circle cx="7" cy="14" r="1"/><circle cx="12" cy="14" r="1"/><circle cx="17" cy="14" r="1"/>',
  cab: '<rect x="4" y="3" width="16" height="18" rx="2"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.5"/>',
  nam: '<circle cx="6" cy="7" r="2"/><circle cx="6" cy="17" r="2"/><circle cx="18" cy="12" r="2"/><path d="M8 7l8 4.5M8 17l8-4.5M6 9v6"/>',
  vocal: '<rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0014 0M12 18v3M9 21h6"/>',
  drive: '<path d="M2 12h3l2-6 3 12 3-12 3 12 2-6h4"/>',
  dist: '<path d="M2 12h3v-6h4v12h4v-12h4v12h3v-6h2"/>',
  comp: '<path d="M3 8h13M3 16h13M16 5v14M20 9l-3 3 3 3"/>',
  vol: '<path d="M4 10v4h4l5 4V6L8 10H4z"/><path d="M16 9a4 4 0 010 6M18.5 7a7 7 0 010 10"/>',
  eq: '<path d="M2 15c3 0 3-6 6-6s3 8 6 8 3-10 6-10h2"/>',
  delay: '<path d="M4 6v12M9 8v8M13.5 9.5v5M17.5 11v2M21 11.5v1"/>',
  reverb: '<path d="M3 7c3-2 6 2 9 0s6-2 9 0M3 12c3-2 6 2 9 0s6-2 9 0M3 17c3-2 6 2 9 0s6-2 9 0"/>',
  mod: '<path d="M2 12c2.5-6 5-6 7.5 0s5 6 7.5 0 3.5-4 5-3"/>',
  phase: '<path d="M2 12c2.5-6 5-6 7.5 0s5 6 7.5 0M2 12c2.5 6 5 6 7.5 0s5-6 7.5 0"/>',
  filter: '<path d="M2 9h9c4 0 5 1 7 10"/><path d="M14 5l2 2"/>',
  pitch: '<path d="M9 18V5l10-2v13"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>',
  rhythm: '<path d="M2 16h3V8h3v8h3V8h3v8h3V8h3v8h2"/>',
  synth: '<rect x="3" y="5" width="18" height="14" rx="1"/><path d="M8 5v9M12 5v9M16 5v9M6.5 14h3M10.5 14h3M14.5 14h3"/>',
  util: '<path d="M6 4v16M12 4v16M18 4v16"/><circle cx="6" cy="9" r="2"/><circle cx="12" cy="15" r="2"/><circle cx="18" cy="8" r="2"/>',
  loop: '<path d="M4 10a6 6 0 0110-4l2 2M20 14a6 6 0 01-10 4l-2-2"/><path d="M16 4v4h-4M8 20v-4h4"/>',
  fx: '<circle cx="12" cy="12" r="8"/><path d="M9 9l6 6M15 9l-6 6"/>',
};
const CATS = {
  Amp: ['amp', '#ef5350'], Clone: ['nam', '#ef5350'], Cab: ['cab', '#c77d4a'], Vocal: ['vocal', '#33d1c4'],
  Overdrive: ['drive', '#f39c3b'], Distortion: ['dist', '#f36b3b'], Compressor: ['comp', '#d9b53b'],
  'Volume/Dynamics': ['vol', '#9aa3ad'], Dynamics: ['vol', '#9aa3ad'], Eq: ['eq', '#8bc34a'],
  Delay: ['delay', '#3ddc84'], Reverb: ['reverb', '#ef5b9c'], Chorus: ['mod', '#4b8bf2'], Phaser: ['phase', '#5c9cf2'],
  Vib: ['mod', '#7c8cf8'], Filter: ['filter', '#c86cf2'], Pitch: ['pitch', '#a66cf2'], Rhythmic: ['rhythm', '#f06ab4'],
  Synth: ['synth', '#a66cf2'], Utility: ['util', '#9aa3ad'], 'FX-Loop': ['loop', '#9aa3ad'],
};
// The unit uses two names per category: Blocks.categoryOfBlock returns the display name
// ("Distortion/Fuzz"), while the selector lists use the short one ("Distortion").
const DISPLAY = {
  'Cab/IR': 'Cab', 'Distortion/Fuzz': 'Distortion', EQ: 'Eq', 'Phaser/Flanger': 'Phaser',
  'Vib/Trem/Rotary': 'Vib', 'Wah/Filter': 'Filter',
};
export const catInfo = (c) => CATS[c] ?? CATS[DISPLAY[c]] ?? ['fx', '#9aa3ad'];
export function catIcon(category, cls = 'glyph') {
  const [icon] = catInfo(category);
  return `<svg class="${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round">${ICONS[icon]}</svg>`;
}

// ---- Geometry (diagram units, scaled to the container width) ----------------------------
const P = 100;   // slot pitch
const S = 56;    // block square
const DOT = 9;   // empty-slot dot radius
const IOW = 54, IOH = 40;
const ROWGAP = 118; // between line A and line B (or row 1 and row 2)
const TOP = 26;     // room above the first line for footswitch badges

function layout(routing) {
  const r = ROUTINGS[routing] ?? ROUTINGS[0];
  const slots = [], lines = [], dots = [];
  const ioNodes = [];
  const y1 = TOP + S / 2, y2 = y1 + ROWGAP;

  if (r.dual === 'rows') {
    // Two independent 7-slot horizontal rows (Dual 7-7 Guitar+Vocal or Dual Guitar).
    const x0 = IOW + 24;
    const right = x0 + 7 * P;
    const isVoxB = r.ioB === 'vox';
    ioNodes.push({ kind: 'in', name: 'Input', label: isVoxB ? 'IN' : 'IN A', cx: IOW / 2, cy: y1 });
    r.rowA.forEach((s, i) => slots.push({ slot: s, cx: x0 + (i + 0.5) * P, cy: y1, path: isVoxB ? 'Guitar' : 'A' }));
    ioNodes.push({ kind: 'out', name: 'Output', label: isVoxB ? 'OUT' : 'OUT A', cx: right + 24 + IOW / 2, cy: y1 });
    ioNodes.push({ kind: isVoxB ? 'voxIn' : 'in', name: isVoxB ? 'Input Vocal' : 'Input', label: isVoxB ? 'VOX IN' : 'IN B', cx: IOW / 2, cy: y2 });
    r.rowB.forEach((s, i) => slots.push({ slot: s, cx: x0 + (i + 0.5) * P, cy: y2, path: isVoxB ? 'Vocal' : 'B' }));
    ioNodes.push({ kind: isVoxB ? 'voxOut' : 'out', name: isVoxB ? 'Output Vocal' : 'Output', label: isVoxB ? 'VOX OUT' : 'OUT B', cx: right + 24 + IOW / 2, cy: y2 });
    lines.push({ d: `M ${IOW} ${y1} H ${right + 24}` });
    lines.push({ d: `M ${IOW} ${y2} H ${right + 24}` });
    return { slots, lines, dots, ioNodes, width: right + 24 + IOW, height: y2 + S / 2 + 34 };
  }

  if (r.dual === 'side') {
    // Two independent two-row return paths side-by-side: Vocal (left) and Guitar (right).
    const lw = r.leftTop.length * P;
    const rw = r.rightTop.length * P;
    const lx0 = IOW + 20, lRight = lx0 + lw;
    const gap = 36;
    const rxIn = lRight + 20 + IOW + gap;
    const rx0 = rxIn + IOW + 20, rRight = rx0 + rw;
    const mid = (y1 + y2) / 2;

    ioNodes.push({ kind: 'voxIn', name: 'Input Vocal', label: 'VOX IN', cx: IOW / 2, cy: y1 });
    r.leftTop.forEach((s, i) => slots.push({ slot: s, cx: lx0 + (i + 0.5) * P, cy: y1, path: 'Vocal' }));
    r.leftBot.forEach((s, i) => slots.push({ slot: s, cx: lx0 + (i + 0.5) * P, cy: y2, path: 'Vocal' }));
    ioNodes.push({ kind: 'voxOut', name: 'Output Vocal', label: 'VOX OUT', cx: lRight + 20 + IOW / 2, cy: y2 });
    lines.push({ d: `M ${IOW} ${y1} H ${lRight} Q ${lRight + 10} ${y1} ${lRight + 10} ${y1 + 10} V ${mid - 10} Q ${lRight + 10} ${mid} ${lRight} ${mid} H ${lx0} Q ${lx0 - 10} ${mid} ${lx0 - 10} ${mid + 10} V ${y2 - 10} Q ${lx0 - 10} ${y2} ${lx0} ${y2} H ${lRight + 20}` });

    ioNodes.push({ kind: 'in', name: 'Input', label: 'IN', cx: rxIn + IOW / 2, cy: y1 });
    r.rightTop.forEach((s, i) => slots.push({ slot: s, cx: rx0 + (i + 0.5) * P, cy: y1, path: 'Guitar' }));
    r.rightBot.forEach((s, i) => slots.push({ slot: s, cx: rx0 + (i + 0.5) * P, cy: y2, path: 'Guitar' }));
    ioNodes.push({ kind: 'out', name: 'Output', label: 'OUT', cx: rRight + 20 + IOW / 2, cy: y2 });
    lines.push({ d: `M ${rxIn + IOW} ${y1} H ${rRight} Q ${rRight + 10} ${y1} ${rRight + 10} ${y1 + 10} V ${mid - 10} Q ${rRight + 10} ${mid} ${rRight} ${mid} H ${rx0} Q ${rx0 - 10} ${mid} ${rx0 - 10} ${mid + 10} V ${y2 - 10} Q ${rx0 - 10} ${y2} ${rx0} ${y2} H ${rRight + 20}` });

    return { slots, lines, dots, ioNodes, width: rRight + 20 + IOW, height: y2 + S / 2 + 34 };
  }

  if (!r.a.length) {
    // Straight path (Guitar or Vocal): two rows of seven joined by a return line.
    const x0 = IOW + 24;
    const right = x0 + 7 * P;
    const vox = r.ioKind === 'vox';
    ioNodes.push({ kind: vox ? 'voxIn' : 'in', name: vox ? 'Input Vocal' : 'Input', label: vox ? 'VOX IN' : 'IN', cx: IOW / 2, cy: y1 });
    r.pre.forEach((s, i) => slots.push({ slot: s, cx: x0 + ((i % 7) + 0.5) * P, cy: i < 7 ? y1 : y2 }));
    ioNodes.push({ kind: vox ? 'voxOut' : 'out', name: vox ? 'Output Vocal' : 'Output', label: vox ? 'VOX OUT' : 'OUT', cx: right + 24 + IOW / 2, cy: y2 });
    const mid = (y1 + y2) / 2;
    lines.push({ d: `M ${IOW} ${y1} H ${right} Q ${right + 12} ${y1} ${right + 12} ${y1 + 12} V ${mid - 12} Q ${right + 12} ${mid} ${right} ${mid} H ${x0} Q ${x0 - 12} ${mid} ${x0 - 12} ${mid + 12} V ${y2 - 12} Q ${x0 - 12} ${y2} ${x0} ${y2} H ${right + 24}` });
    return { slots, lines, dots, ioNodes, width: right + 24 + IOW, height: y2 + S / 2 + 34 };
  }

  // Split paths: serial slots and path A share the main line; path B runs on a lower line.
  const yA = y1, yB = y2;
  let x = IOW + 16;
  ioNodes.push({ kind: 'in', name: 'Input', label: 'IN', cx: IOW / 2, cy: yA });
  r.pre.forEach((s) => { slots.push({ slot: s, cx: x + P / 2, cy: yA }); x += P; });
  const splitX = x + 8; x = splitX + 8;
  const n = Math.max(r.a.length, r.b.length);
  r.a.forEach((s, i) => slots.push({ slot: s, cx: x + (i + 0.5) * P, cy: yA, path: 'A' }));
  r.b.forEach((s, i) => slots.push({ slot: s, cx: x + (i + 0.5) * P, cy: yB, path: 'B' }));
  x += n * P;
  const mergeX = x + 8; x = mergeX + 30;
  ioNodes.push({ kind: 'mix', name: 'Mix', label: 'MIX', cx: mergeX, cy: yA });
  r.post.forEach((s) => { slots.push({ slot: s, cx: x + P / 2, cy: yA }); x += P; });
  x += 16;
  ioNodes.push({ kind: 'out', name: 'Output', label: 'OUT', cx: x + IOW / 2, cy: yA });
  lines.push({ d: `M ${IOW} ${yA} H ${x}` });
  lines.push({ d: `M ${splitX} ${yA} V ${yB - 14} Q ${splitX} ${yB} ${splitX + 14} ${yB} H ${mergeX - 14} Q ${mergeX} ${yB} ${mergeX} ${yB - 14} V ${yA}`, pathB: true });
  dots.push({ cx: splitX, cy: yA, r: 5 });
  return { slots, lines, dots, ioNodes, width: x + IOW, height: yB + S / 2 + 34, labels: [{ t: 'B', x: splitX + 8, y: yB - 8 }] };
}

// ---- Rendering --------------------------------------------------------------------------
// opts: { chain, routing, selected, target (empty slot being filled), showArt, imgFor(name),
//         footswitch: {blockName: 'FS3'}, onSelect(name), onToggle(slot), onEmpty(slotNumber),
//         onMove(fromSlot, toSlot) — drag a block onto another slot }
export function renderChain(root, opts) {
  const L = layout(opts.routing);
  const { width, height } = L;
  const px = (v) => `${(v / width) * 100}%`, py = (v) => `${(v / height) * 100}%`;
  const bySlot = new Map(opts.chain.map((s) => [s.slot, s]));
  const NS = 'http://www.w3.org/2000/svg';

  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${width} ${height}`);
  svg.classList.add('chain-lines');
  const pathBUsed = L.slots.some((n) => n.path === 'B' && bySlot.get(n.slot)?.path);
  for (const l of L.lines) {
    const p = document.createElementNS(NS, 'path');
    p.setAttribute('d', l.d);
    if (l.pathB && !pathBUsed) p.classList.add('unused');
    svg.append(p);
  }
  for (const d of L.dots) {
    const c = document.createElementNS(NS, 'circle');
    c.setAttribute('cx', d.cx); c.setAttribute('cy', d.cy); c.setAttribute('r', d.r);
    c.classList.add('junction');
    svg.append(c);
  }
  for (const l of L.labels ?? []) {
    const t = document.createElementNS(NS, 'text');
    t.setAttribute('x', l.x); t.setAttribute('y', l.y); t.textContent = l.t;
    svg.append(t);
  }

  const els = [];
  const slotEls = new Map(); // slot number -> node, for drop highlighting
  for (const n of L.ioNodes) {
    const name = n.name ?? { in: 'Input', out: 'Output', mix: 'Mix' }[n.kind];
    const w = n.kind === 'mix' ? 30 : IOW, h = n.kind === 'mix' ? 30 : IOH;
    const b = document.createElement('button');
    b.className = `node io ${n.kind} ${opts.selected === name ? 'selected' : ''}`;
    b.dataset.name = name;
    b.style.cssText = `left:${px(n.cx - w / 2)};top:${py(n.cy - h / 2)};width:${px(w)};height:${py(h)}`;
    b.textContent = n.label ?? { in: 'IN', out: 'OUT', mix: 'MIX' }[n.kind];
    b.title = n.kind === 'mix' ? 'Merge: levels, pans and crossfade of paths A and B' : name;
    b.addEventListener('click', () => opts.onSelect(name));
    els.push(b);
  }
  for (const n of L.slots) {
    const s = bySlot.get(n.slot);
    if (!s?.path) {
      // Empty slot: a dot on the line; click it to put a block there.
      const w = DOT * 4;
      const b = document.createElement('button');
      b.className = `node empty ${opts.target === n.slot ? 'selected' : ''}`;
      b.style.cssText = `left:${px(n.cx - w / 2)};top:${py(n.cy - w / 2)};width:${px(w)};height:${py(w)}`;
      b.title = `Slot ${n.slot}${n.path ? ` · path ${n.path}` : ''}: empty. Click to add a block`;
      b.setAttribute('aria-label', `Add a block to slot ${n.slot}`);
      b.innerHTML = '<span class="dot"></span><span class="plus">+</span>';
      b.addEventListener('click', () => opts.onEmpty?.(n.slot));
      if (opts.onContextMenu) b.addEventListener('contextmenu', (e) => { e.preventDefault(); opts.onContextMenu(e, { slot: n.slot, empty: true }); });
      b.dataset.slot = n.slot;
      slotEls.set(n.slot, b);
      els.push(b);
      continue;
    }
    const [, colour] = catInfo(s.category);
    const fs = opts.footswitch?.[s.name];
    const fsTip = opts.footswitchTip?.[s.name] ?? fs ?? '';
    const box = document.createElement('div');
    box.className = `node block ${s.on ? '' : 'bypassed'} ${s.doubling ? 'doubled' : ''} ${opts.selected === s.name ? 'selected' : ''} ${opts.showArt ? 'art' : ''}`;
    box.style.cssText = `left:${px(n.cx - S / 2)};top:${py(n.cy - S / 2)};width:${px(S)};height:${py(S)}`;
    box.style.setProperty('--cat', colour);
    box.title = `${s.name}${s.category ? ` · ${s.category}` : ''} · slot ${s.slot}${n.path ? ` · path ${n.path}` : ''}${fsTip ? ` · ${fsTip}` : ''}${s.on ? '' : ' · bypassed'}`;
    box.innerHTML = `
      <span class="sq">${opts.showArt ? `<img src="${opts.imgFor(s.name)}" alt="" draggable="false">` : catIcon(s.category)}</span>
      ${fs ? `<span class="fs-badge" title="${escapeHtml(fsTip)}">${escapeHtml(fs)}</span>` : ''}
      ${s.doubling ? '<span class="dbl" title="Doubled: two instances (A/B) in this slot">A|B</span>' : ''}
      <button class="pwr" title="${s.on ? 'On: click to bypass' : 'Bypassed: click to turn on'}" aria-label="Bypass"></button>
      <span class="name">${escapeHtml(s.name)}</span>`;
    box.querySelector('.pwr').addEventListener('click', (e) => { e.stopPropagation(); opts.onToggle(s); });
    box.addEventListener('click', () => { if (!dragJustEnded) opts.onSelect(s.name); });
    box.addEventListener('dblclick', (e) => { e.preventDefault(); opts.onToggle(s); });
    if (opts.onContextMenu) box.addEventListener('contextmenu', (e) => { e.preventDefault(); opts.onContextMenu(e, s); });
    box.dataset.slot = n.slot;
    box.dataset.name = s.name;
    slotEls.set(n.slot, box);
    if (opts.onMove) box.addEventListener('pointerdown', (e) => startDrag(e, s, box));
    els.push(box);
  }

  // ---- Drag and drop: move a block to another slot ----
  // Mouse drags immediately (6px threshold); touch uses a 260ms press-and-hold so horizontal
  // scrolling of the signal chain stays smooth and native on tablets & phones.
  let dragJustEnded = false;
  const scrollParent = root.closest('.chain-scroll');
  function startDrag(e, s, box) {
    if (e.button !== 0 || e.target.closest('.pwr')) return;
    const isTouch = e.pointerType === 'touch';
    const pointerId = e.pointerId;
    const x0 = e.clientX, y0 = e.clientY;
    let ghost = null, target = null, armed = !isTouch, holdTimer = null;
    const slotAt = (cx, cy) => {
      const r = root.getBoundingClientRect();
      const dx = ((cx - r.left) / r.width) * width, dy = ((cy - r.top) / r.height) * height;
      let best = null, bestD = P * 0.6;
      for (const n of L.slots) { const d = Math.hypot(n.cx - dx, n.cy - dy); if (d < bestD) { bestD = d; best = n.slot; } }
      return best;
    };
    const setTarget = (t) => {
      if (t === target) return;
      slotEls.get(target)?.classList.remove('drop-target');
      target = t;
      if (t != null && t !== s.slot) slotEls.get(t)?.classList.add('drop-target');
    };
    const beginGhost = (cx, cy) => {
      const sq = box.querySelector('.sq').getBoundingClientRect();
      ghost = box.cloneNode(true);
      ghost.classList.add('drag-ghost');
      ghost.style.cssText = `position:fixed;left:0;top:0;width:${sq.width}px;height:${sq.height}px;--cat:${box.style.getPropertyValue('--cat')}`;
      document.body.append(ghost);
      box.classList.add('dragging');
      root.classList.add('is-dragging');
      ghost.style.transform = `translate(${cx - ghost.offsetWidth / 2}px, ${cy - ghost.offsetHeight / 2}px)`;
      setTarget(slotAt(cx, cy));
    };
    const preventScroll = (ev) => { if (ghost) ev.preventDefault(); };
    if (isTouch) {
      holdTimer = setTimeout(() => {
        holdTimer = null;
        armed = true;
        beginGhost(x0, y0);
        try { box.setPointerCapture(pointerId); } catch {}
      }, 260);
    }
    const move = (ev) => {
      if (ev.pointerId !== pointerId) return;
      if (!armed) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) > 8) {
          clearTimeout(holdTimer); holdTimer = null; cleanup();
        }
        return;
      }
      if (!ghost) {
        if (Math.hypot(ev.clientX - x0, ev.clientY - y0) < 6) return;
        beginGhost(ev.clientX, ev.clientY);
      }
      ghost.style.transform = `translate(${ev.clientX - ghost.offsetWidth / 2}px, ${ev.clientY - ghost.offsetHeight / 2}px)`;
      if (scrollParent) {
        const sr = scrollParent.getBoundingClientRect();
        if (ev.clientX < sr.left + 44) scrollParent.scrollLeft -= 10;
        else if (ev.clientX > sr.right - 44) scrollParent.scrollLeft += 10;
      }
      setTarget(slotAt(ev.clientX, ev.clientY));
    };
    const cleanup = () => {
      clearTimeout(holdTimer); holdTimer = null;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', end);
      window.removeEventListener('pointercancel', end);
      window.removeEventListener('touchmove', preventScroll);
    };
    const end = (ev) => {
      if (ev.pointerId !== pointerId) return;
      cleanup();
      if (!ghost) return;
      ghost.remove();
      box.classList.remove('dragging');
      root.classList.remove('is-dragging');
      const to = ev.type === 'pointerup' ? target : null;
      setTarget(null);
      dragJustEnded = true; setTimeout(() => (dragJustEnded = false), 0);
      if (to != null && to !== s.slot) opts.onMove(s.slot, to);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', end);
    window.addEventListener('pointercancel', end);
    if (isTouch) window.addEventListener('touchmove', preventScroll, { passive: false });
  }

  root.style.aspectRatio = `${width} / ${height}`;
  root.style.setProperty('--chain-min-w', `${Math.round(width * 0.78)}px`);
  root.replaceChildren(svg, ...els);
}

// Small diagram of a routing for the signal-path button and menu.
export function routingIcon(routing, size = 1) {
  const r = ROUTINGS[routing] ?? ROUTINGS[0];
  const NS = 'http://www.w3.org/2000/svg';
  const sq = 7 * size, g = 3 * size, rects = [];
  let w;
  if (r.dual === 'side') {
    const lc = r.leftTop.length, rc = Math.min(4, r.rightTop.length);
    for (let row = 0; row < 2; row++) for (let i = 0; i < lc; i++) rects.push([i * (sq + g), row * (sq + g), true]);
    const gap = sq * 0.7;
    const rx = lc * (sq + g) + gap;
    for (let row = 0; row < 2; row++) for (let i = 0; i < rc; i++) rects.push([rx + i * (sq + g), row * (sq + g), false]);
    w = rx + rc * (sq + g) - g;
  } else if (r.dual === 'rows') {
    for (let i = 0; i < 4; i++) rects.push([i * (sq + g), 0, false]);
    for (let i = 0; i < 4; i++) rects.push([i * (sq + g), sq + g, r.ioB === 'vox']);
    w = 4 * (sq + g) - g;
  } else if (!r.a.length) {
    for (let row = 0; row < 2; row++) for (let i = 0; i < 4; i++) rects.push([i * (sq + g), row * (sq + g), r.ioKind === 'vox']);
    w = 4 * (sq + g) - g;
  } else {
    const mid = (sq + g) / 2;
    let x = 0;
    r.pre.forEach(() => { rects.push([x, mid, false]); x += sq + g; });
    for (let i = 0; i < Math.max(r.a.length, r.b.length); i++) { rects.push([x, 0, false]); rects.push([x, sq + g, false]); x += sq + g; }
    r.post.forEach(() => { rects.push([x, mid, false]); x += sq + g; });
    w = x - g;
  }
  const h = 2 * (sq + g) - g;
  const svg = document.createElementNS(NS, 'svg');
  svg.setAttribute('viewBox', `0 0 ${w} ${h}`);
  svg.setAttribute('width', w); svg.setAttribute('height', h);
  svg.classList.add('routing-icon');
  for (const [x, y, vox] of rects) {
    const e = document.createElementNS(NS, 'rect');
    e.setAttribute('x', x); e.setAttribute('y', y); e.setAttribute('width', sq); e.setAttribute('height', sq); e.setAttribute('rx', 1.5 * size);
    if (vox) e.classList.add('vox');
    svg.append(e);
  }
  return svg;
}

export function escapeHtml(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
