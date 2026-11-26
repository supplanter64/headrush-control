// Pure viewport-clamping geometry for anchored dropdown menus (⋯ rig & preset menus).
export function clampMenuPosition(anchorRect, menuSize, viewport, pad = 10) {
  const mw = menuSize.width || 210;
  const mh = menuSize.height || 180;
  const vw = viewport.width || 1024;
  const vh = viewport.height || 768;
  const left = Math.max(pad, Math.min(vw - mw - pad, anchorRect.right - mw));
  const below = anchorRect.bottom + 6;
  const top = below + mh <= vh - pad ? below : Math.max(pad, anchorRect.top - mh - 6);
  return { left: Math.round(left), top: Math.round(top) };
}
