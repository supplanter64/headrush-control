// Custom color-swatch dropdown (rounded square + color name) for Studio & HC Assign views.
// Appends its popup menu to document.body and clamps to viewport so it is never clipped by cards.
import { clampMenuPosition } from './menu-pos.js';

let activeMenu = null;

function closeActiveMenu() {
  if (!activeMenu) return;
  activeMenu.menu.remove();
  activeMenu.btn.setAttribute('aria-expanded', 'false');
  activeMenu.btn.classList.remove('open');
  activeMenu = null;
}

document.addEventListener('click', (e) => {
  if (!activeMenu) return;
  if (activeMenu.menu.contains(e.target) || activeMenu.btn.contains(e.target)) return;
  closeActiveMenu();
});
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && activeMenu) {
    e.stopPropagation();
    closeActiveMenu();
  }
});
window.addEventListener('scroll', (e) => {
  if (activeMenu && !activeMenu.menu.contains(e.target)) closeActiveMenu();
}, true);
window.addEventListener('resize', () => closeActiveMenu());

export function isColorSelectOpen() {
  return !!activeMenu;
}

/**
 * Create a color dropdown button + popup menu with rounded color squares.
 * @param {{
 *   options: Array<{ value: number|string, label: string, hex: string }>,
 *   value: number|string,
 *   ariaLabel?: string,
 *   onChange: (value: number|string) => void,
 * }} opts
 */
export function createColorSelect({ options, value, ariaLabel = 'Color', onChange }) {
  let current = String(value ?? options[0]?.value ?? '');
  const findOpt = (v) => options.find((o) => String(o.value) === String(v)) ?? options[0];
  const curOpt = findOpt(current);

  const swatch = document.createElement('span');
  swatch.className = 'cselect-swatch';
  swatch.style.background = curOpt?.hex || '#5b6068';

  const lbl = document.createElement('span');
  lbl.className = 'cselect-lbl';
  lbl.textContent = curOpt?.label ?? '';

  const caret = document.createElement('span');
  caret.className = 'cselect-caret';
  caret.textContent = '▾';

  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'cselect-btn';
  btn.setAttribute('aria-haspopup', 'listbox');
  btn.setAttribute('aria-expanded', 'false');
  btn.setAttribute('aria-label', ariaLabel);
  btn.append(swatch, lbl, caret);

  btn.addEventListener('click', (e) => {
    e.stopPropagation();
    if (activeMenu?.btn === btn) {
      closeActiveMenu();
      return;
    }
    closeActiveMenu();

    const menu = document.createElement('div');
    menu.className = 'cselect-menu';
    menu.setAttribute('role', 'listbox');
    menu.setAttribute('aria-label', ariaLabel);

    for (const opt of options) {
      const isSel = String(opt.value) === current;
      const item = document.createElement('button');
      item.type = 'button';
      item.className = `cselect-item ${isSel ? 'active' : ''}`;
      item.setAttribute('role', 'option');
      item.setAttribute('aria-selected', String(isSel));

      const sw = document.createElement('span');
      sw.className = 'cselect-swatch';
      sw.style.background = opt.hex || '#5b6068';

      const txt = document.createElement('span');
      txt.className = 'cselect-item-lbl';
      txt.textContent = opt.label;

      item.append(sw, txt);
      item.addEventListener('click', (ev) => {
        ev.stopPropagation();
        current = String(opt.value);
        swatch.style.background = opt.hex || '#5b6068';
        lbl.textContent = opt.label;
        closeActiveMenu();
        onChange?.(opt.value);
      });
      menu.append(item);
    }

    document.body.append(menu);
    const rect = btn.getBoundingClientRect();
    const mw = Math.max(rect.width, 152);
    menu.style.minWidth = `${Math.round(mw)}px`;
    const mh = Math.min(menu.scrollHeight || 260, 280);
    const pos = clampMenuPosition(rect, { width: mw, height: mh }, { width: window.innerWidth, height: window.innerHeight });
    menu.style.left = `${Math.round(pos.left)}px`;
    menu.style.top = `${Math.round(pos.top)}px`;

    btn.setAttribute('aria-expanded', 'true');
    btn.classList.add('open');
    activeMenu = { btn, menu };
  });

  return btn;
}
