// Shared interactive panels for both Editor and Performance views:
//  - Theme persistence (Dark / High-Contrast Stage / Sunlight)
//  - Connection status & unit host switcher + LAN QR code for phones/iPads
//  - Interactive Tempo & Tap Tempo popover
//  - Drum Machine control panel
import { qrSvg } from './qr.js';

const THEME_KEY = 'hrTheme';
const THEME_META_COLOR = { dark: '#0e0f11', contrast: '#000000', sunlight: '#eef2f6' };
const THEME_LABELS = { dark: 'Dark', contrast: 'High Contrast', sunlight: 'Sunlight' };
const themeListeners = new Set();

export function getTheme() {
  const t = localStorage.getItem(THEME_KEY);
  return ['dark', 'contrast', 'sunlight'].includes(t) ? t : 'dark';
}

export function applyTheme(theme) {
  const valid = ['dark', 'contrast', 'sunlight'].includes(theme) ? theme : 'dark';
  document.documentElement.dataset.theme = valid;
  localStorage.setItem(THEME_KEY, valid);
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', THEME_META_COLOR[valid]);
  for (const fn of themeListeners) fn(valid);
  return valid;
}

export function cycleTheme() {
  const order = ['dark', 'contrast', 'sunlight'];
  const next = order[(order.indexOf(getTheme()) + 1) % order.length];
  return applyTheme(next);
}

export function onThemeChange(fn) {
  themeListeners.add(fn);
  fn(getTheme());
  return () => themeListeners.delete(fn);
}

// Apply saved theme immediately on module load (works on both Editor & Performance Mode).
applyTheme(getTheme());

const el = (tag, attrs = {}, ...kids) => {
  const n = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') n.className = v;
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

// Track open popovers so only one stays open at a time and clicking outside / Escape closes them.
// On tablet/desktop, position each popover inside the viewport near its trigger so wrapped
// toolbars never clip wide popovers off the left or right edge; on phones (<=680px), CSS renders
// popovers as a bottom sheet.
const popovers = new Map(); // pop -> anchor
function positionPopover(pop, anchor) {
  if (pop.hidden) return;
  if (window.innerWidth <= 680) {
    pop.style.position = '';
    pop.style.left = '';
    pop.style.right = '';
    pop.style.top = '';
    return;
  }
  const rect = anchor.getBoundingClientRect();
  const pw = pop.offsetWidth || 320;
  const pad = 10;
  const left = Math.max(pad, Math.min(window.innerWidth - pw - pad, rect.right - pw));
  const top = Math.min(window.innerHeight - 120, rect.bottom + 8);
  pop.style.position = 'fixed';
  pop.style.left = `${Math.round(left)}px`;
  pop.style.right = 'auto';
  pop.style.top = `${Math.round(top)}px`;
}
function registerPopover(pop, anchor, onOpen) {
  popovers.set(pop, anchor);
  anchor.addEventListener('click', (e) => {
    e.stopPropagation();
    const opening = pop.hidden;
    for (const p of popovers.keys()) p.hidden = true;
    if (opening) {
      pop.hidden = false;
      onOpen?.();
      requestAnimationFrame(() => positionPopover(pop, anchor));
    }
  });
  pop.addEventListener('click', (e) => e.stopPropagation());
}
document.addEventListener('click', () => { for (const p of popovers.keys()) p.hidden = true; });
document.addEventListener('keydown', (e) => { if (e.key === 'Escape') for (const p of popovers.keys()) p.hidden = true; });
window.addEventListener('resize', () => { for (const [p, a] of popovers) if (!p.hidden) positionPopover(p, a); });

// ---- 1 & 2. Connection status, host switcher & LAN QR -----------------------------------
export function initConnectionPanel({ button, toast, defaultQr = 'perform' }) {
  const wrap = button.parentElement;
  const pop = el('div', { class: 'popover conn-pop', hidden: '' });
  wrap.append(pop);

  // 1-click header Unit Switcher: shown automatically next to the Live button whenever 2+ units are online.
  const switcher = el('div', {
    id: 'unitSwitcher',
    class: 'seg unit-switch',
    role: 'group',
    'aria-label': 'Switch HeadRush unit',
    hidden: '',
  });
  wrap.parentElement?.insertBefore(switcher, wrap);

  let status = null;
  let discovered = [];
  let scanning = false;
  let switching = false;
  let qrMode = defaultQr; // 'perform' | 'classic' | 'edit'
  let manualDraft = '';
  let hotspotModal = null;

  const apBadge = el('span', {
    class: 'ap-badge',
    hidden: '',
    title: 'Standalone Wi-Fi hotspot active',
  }, '📡 AP');
  button.append(apBadge);

  const isUnitActive = (u, unit) => !!(unit?.host && (unit.host === u.host || unit.hostName === u.hostName));

  function renderSwitcher() {
    if (!Array.isArray(discovered) || discovered.length < 2) {
      switcher.hidden = true;
      return;
    }
    const unit = status?.unit;
    switcher.hidden = false;
    switcher.replaceChildren(...discovered.map((u) => {
      const target = u.hostName || u.host;
      const active = isUnitActive(u, unit);
      return el('button', {
        type: 'button',
        class: active ? 'active' : '',
        disabled: switching ? '' : undefined,
        title: `Switch to ${u.modelName || target} (${u.host})`,
        'aria-pressed': active ? 'true' : 'false',
        onclick: () => { if (!active && !switching) setHost(target); },
      }, u.shortName || target);
    }));
  }

  const shortHost = (d) => {
    if (!d?.host) return '';
    return (d.hostName || d.host).replace(/\.local$/, '');
  };

  function updateApBadge(hs) {
    const active = !!hs?.active;
    apBadge.hidden = !active;
    if (active) {
      apBadge.title = `Standalone Wi-Fi "${hs.ssid || 'HeadRush'}" active (${hs.apIp || '10.42.0.1'})`;
    }
  }

  function updateButton(d) {
    if (!d) return;
    button.classList.toggle('on', !!d.connected);
    button.classList.toggle('off', !d.connected);
    const hostTag = shortHost(d);
    const label = d.connected ? (hostTag ? `Live · ${hostTag}` : 'Live') : 'Unit offline';
    const textEl = button.querySelector('#connText');
    if (textEl) textEl.textContent = label;
    button.title = d.host
      ? `${d.hostName && d.hostName !== d.host ? `${d.hostName} (${d.host})` : d.host} · click for unit & LAN settings`
      : 'Click for unit & LAN settings';
  }

  async function refreshStatus() {
    try {
      const r = await fetch('/api/status');
      if (!r.ok) return;
      status = await r.json();
      if (Array.isArray(status.units) && status.units.length) discovered = status.units;
      if (!manualDraft && status.unit.mode === 'manual' && status.unit.host) manualDraft = status.unit.host;
      updateButton(status.unit);
      updateApBadge(status.hotspot);
      renderSwitcher();
      if (!pop.hidden) render();
      hotspotModal?.refreshLive?.();
    } catch {}
  }

  async function setHost(host) {
    switching = true;
    renderSwitcher();
    render();
    try {
      status = await post('/api/host', { host });
      if (Array.isArray(status.units) && status.units.length) discovered = status.units;
      manualDraft = status.unit.mode === 'manual' ? (status.unit.host ?? '') : '';
      updateButton(status.unit);
      if (status.unit.connected) toast?.(`Connected to ${status.unit.hostName || status.unit.host}`, true);
      else toast?.(status.unit.lastError || `Connecting to ${host || 'auto-discovered unit'}…`);
    } catch (e) {
      toast?.(e.message);
    } finally {
      switching = false;
      renderSwitcher();
      render();
    }
  }

  async function scan() {
    scanning = true;
    render();
    try {
      const r = await post('/api/discover', {});
      discovered = r.units ?? [];
      renderSwitcher();
      if (!discovered.length) toast?.('No HeadRush units answered mDNS scan');
    } catch (e) {
      toast?.(e.message);
    } finally {
      scanning = false;
      render();
    }
  }

  const escapeWifiQr = (s) => String(s ?? '').replace(/([\\;,"\\:])/g, '\\$1');
  const buildWifiQrPayload = (ssid, pass) => (pass
    ? `WIFI:T:WPA;S:${escapeWifiQr(ssid)};P:${escapeWifiQr(pass)};;`
    : `WIFI:T:nopass;S:${escapeWifiQr(ssid)};;`);

  function hotspotSummary(hs, cfg) {
    if (!hs || !hs.supported) {
      return {
        pillClass: 'pill',
        pillText: 'Linux only',
        detail: 'Requires Linux NetworkManager with an AP-capable Wi-Fi adapter.',
        bannerClass: 'hs-status',
        bannerText: 'Unsupported on this host (requires Linux NetworkManager + AP-capable Wi-Fi).',
      };
    }
    if (hs.active) {
      const ip = hs.apIp || '10.42.0.1';
      return {
        pillClass: 'pill ok',
        pillText: 'AP Active',
        detail: `Broadcasting "${hs.ssid || cfg?.ssid || 'HeadRush'}" on ${ip}`,
        bannerClass: 'hs-status ok',
        bannerText: `ACTIVE · Broadcasting "${hs.ssid || cfg?.ssid || 'HeadRush'}" on ${hs.interface || 'Wi-Fi'} (${ip})`,
      };
    }
    if (hs.state === 'wifi_connected') {
      const net = hs.connectedWifi || 'Wi-Fi';
      return hs.enabled
        ? {
          pillClass: 'pill ok',
          pillText: 'Standby',
          detail: `Connected to "${net}" — AP stays off while Wi-Fi is connected.`,
          bannerClass: 'hs-status',
          bannerText: `Standby · Connected to Wi-Fi "${net}" (${hs.interface || 'Wi-Fi'}) — hotspot stays off while Wi-Fi is connected.`,
        }
        : {
          pillClass: 'pill',
          pillText: 'Off',
          detail: `Connected to "${net}". Standalone fallback is disabled.`,
          bannerClass: 'hs-status',
          bannerText: `Disabled · Connected to Wi-Fi "${net}" (${hs.interface || 'Wi-Fi'}).`,
        };
    }
    if (hs.state === 'waiting') {
      const secs = hs.countdownSecs ?? cfg?.fallbackDelaySecs ?? 20;
      return {
        pillClass: 'pill warn',
        pillText: `Waiting ${secs}s`,
        detail: `No Wi-Fi on ${hs.interface || 'adapter'} — AP activates in ${secs}s.`,
        bannerClass: 'hs-status warn',
        bannerText: `Waiting (${secs}s) · No Wi-Fi connected on ${hs.interface || 'Wi-Fi'} — hotspot will activate automatically if Wi-Fi stays disconnected.`,
      };
    }
    if (hs.state === 'error') {
      return {
        pillClass: 'pill err',
        pillText: 'Error',
        detail: hs.lastError || 'Failed to start standalone Wi-Fi AP.',
        bannerClass: 'hs-status err',
        bannerText: `Error: ${hs.lastError || 'Failed to start standalone Wi-Fi AP'}`,
      };
    }
    return {
      pillClass: 'pill',
      pillText: 'Off',
      detail: 'Automatically starts an AP only when enabled and Wi-Fi is disconnected.',
      bannerClass: 'hs-status',
      bannerText: 'Disabled · Standalone Wi-Fi fallback is turned off.',
    };
  }

  async function stopHotspotNow() {
    try {
      const r = await post('/api/network/hotspot/stop', {});
      if (status && r.status) status.hotspot = r.status;
      updateApBadge(r.status);
      toast?.('Stopping hotspot & retrying Wi-Fi…', true);
      refreshStatus();
    } catch (e) {
      toast?.(e.message);
    }
  }

  async function openHotspotModal() {
    let data;
    try {
      const r = await fetch('/api/network/hotspot');
      if (r.ok) data = await r.json();
    } catch {}
    const cfg = data?.config ?? status?.hotspotConfig ?? {
      enabled: false,
      ssid: 'HeadRush',
      password: 'headrush',
      fallbackDelaySecs: 20,
      channel: 6,
    };
    if (data?.status && status) status.hotspot = data.status;
    if (data?.config && status) status.hotspotConfig = data.config;

    const port = status?.bridge?.port ?? (Number(window.location.port) || 8787);
    const stagePath = defaultQr === 'classic' ? '/classic' : '/perform';

    const close = () => {
      if (hotspotModal) {
        hotspotModal.modal.remove();
        hotspotModal = null;
      }
    };

    const pill = el('span', { class: 'pill' }, '');
    const statusBanner = el('div', { class: 'hs-status' }, '');
    const errBox = el('div', { class: 'pop-err', hidden: '' }, '');

    const enabledCb = el('input', { type: 'checkbox', id: 'hsEnabled' });
    enabledCb.checked = !!cfg.enabled;

    const ssidInput = el('input', {
      type: 'text',
      id: 'hsSsid',
      maxlength: '32',
      placeholder: 'HeadRush',
      autocomplete: 'off',
      spellcheck: 'false',
    });
    ssidInput.value = cfg.ssid || 'HeadRush';

    const passInput = el('input', {
      type: 'password',
      id: 'hsPass',
      maxlength: '63',
      placeholder: 'headrush (blank = open)',
      autocomplete: 'new-password',
      spellcheck: 'false',
    });
    passInput.value = cfg.password ?? '';

    const showBtn = el('button', {
      type: 'button',
      class: 'chip',
      onclick: () => {
        const showing = passInput.type === 'text';
        passInput.type = showing ? 'password' : 'text';
        showBtn.textContent = showing ? 'Show' : 'Hide';
      },
    }, 'Show');

    const delayChoices = Array.from(new Set([10, 20, 30, 45, 60, Number(cfg.fallbackDelaySecs) || 20])).sort((a, b) => a - b);
    const delaySel = el('select', { id: 'hsDelay' },
      ...delayChoices.map((d) => {
        const opt = el('option', { value: String(d) }, `${d} seconds`);
        if (d === (Number(cfg.fallbackDelaySecs) || 20)) opt.selected = true;
        return opt;
      }));

    const chanSel = el('select', { id: 'hsChan' },
      ...[1, 6, 11].map((c) => {
        const opt = el('option', { value: String(c) }, `Channel ${c}`);
        if (c === (Number(cfg.channel) || 6)) opt.selected = true;
        return opt;
      }));

    const qrBox = el('div', { class: 'qr-box' });
    const qrSsidStrong = el('strong', {}, '');
    const qrUrlCode = el('code', { class: 'hs-url-code' }, '');
    const qrCard = el('div', { class: 'hs-qr-card' },
      qrBox,
      el('div', { class: 'hs-qr-info' },
        el('div', { class: 'hs-qr-title' }, 'Stage Join QR (Wi-Fi)'),
        el('div', { class: 'pop-hint' }, 'When the hotspot is active, scan with your iPad or phone camera to join ', qrSsidStrong, ', then open:'),
        qrUrlCode));

    function updateQrPreview() {
      const liveSsid = ssidInput.value.trim() || 'HeadRush';
      const livePass = passInput.value.trim();
      const hs = status?.hotspot ?? data?.status;
      const ip = hs?.apIp || '10.42.0.1';
      qrSsidStrong.textContent = liveSsid;
      qrUrlCode.textContent = `http://${ip}:${port}${stagePath}`;
      try {
        qrBox.innerHTML = qrSvg(buildWifiQrPayload(liveSsid, livePass));
        qrCard.hidden = false;
      } catch {
        if (hs?.wifiQrSvg) {
          qrBox.innerHTML = hs.wifiQrSvg;
          qrCard.hidden = false;
        } else {
          qrCard.hidden = true;
        }
      }
    }
    ssidInput.addEventListener('input', updateQrPreview);
    passInput.addEventListener('input', updateQrPreview);

    const stopBtn = el('button', {
      type: 'button',
      class: 'hs-danger-btn',
      hidden: '',
      onclick: async () => {
        stopBtn.disabled = true;
        try {
          await stopHotspotNow();
          close();
        } finally {
          stopBtn.disabled = false;
        }
      },
    }, 'Stop Hotspot & Retry Wi-Fi');

    const saveBtn = el('button', {
      type: 'button',
      class: 'primary',
      onclick: async () => {
        errBox.hidden = true;
        const enabled = enabledCb.checked;
        const ssid = ssidInput.value.trim() || 'HeadRush';
        const password = passInput.value.trim();
        const fallbackDelaySecs = Number.parseInt(delaySel.value, 10) || 20;
        const channel = Number.parseInt(chanSel.value, 10) || 6;
        if (password.length > 0 && password.length < 8) {
          errBox.textContent = 'WPA2 password must be at least 8 characters (or leave blank for an open network).';
          errBox.hidden = false;
          return;
        }
        saveBtn.disabled = true;
        try {
          const r = await post('/api/network/hotspot/config', {
            enabled,
            ssid,
            password,
            fallbackDelaySecs,
            channel,
          });
          if (status) {
            status.hotspot = r.status;
            status.hotspotConfig = r.config;
          }
          updateApBadge(r.status);
          if (!pop.hidden) render();
          toast?.(enabled ? `Standalone Wi-Fi fallback enabled (${ssid})` : 'Standalone Wi-Fi fallback saved (disabled)', true);
          close();
        } catch (e) {
          errBox.textContent = e.message;
          errBox.hidden = false;
        } finally {
          saveBtn.disabled = false;
        }
      },
    }, 'Save Settings');

    function refreshLive() {
      const hs = status?.hotspot ?? data?.status;
      const curCfg = status?.hotspotConfig ?? cfg;
      const info = hotspotSummary(hs, curCfg);
      pill.className = info.pillClass;
      pill.textContent = info.pillText;
      statusBanner.className = info.bannerClass;
      statusBanner.textContent = info.bannerText;
      stopBtn.hidden = !hs?.active;
      updateQrPreview();
    }

    const onKey = (e) => {
      if (e.key === 'Escape') {
        document.removeEventListener('keydown', onKey);
        close();
      }
    };
    document.addEventListener('keydown', onKey);

    const modal = el('div', {
      id: 'hotspotModal',
      class: 'modal',
      onclick: (e) => {
        if (e.target === modal) {
          document.removeEventListener('keydown', onKey);
          close();
        }
      },
    }, el('div', { class: 'modal-box hs-modal-box' },
      el('div', { class: 'file-modal-head' },
        el('div', { class: 'api-head-left' },
          el('h3', {}, 'Standalone Wi-Fi Hotspot'),
          pill),
        el('button', {
          class: 'close',
          'aria-label': 'Close',
          onclick: () => { document.removeEventListener('keydown', onKey); close(); },
        }, '×')),
      el('div', { class: 'hs-intro' },
        'Automatically starts a standalone Wi-Fi Access Point (',
        el('strong', {}, `10.42.0.1:${port}`),
        ') ',
        el('strong', {}, 'if and only if'),
        ' enabled and ',
        el('strong', {}, 'no regular Wi-Fi is connected'),
        ' — ideal for controlling HeadRush from an iPad or phone at venues without Wi-Fi.'),
      statusBanner,
      errBox,
      el('label', { class: 'hs-toggle-row' },
        enabledCb,
        el('span', {}, 'Enable Standalone Ad-Hoc Wi-Fi Fallback when offline')),
      el('div', { class: 'hs-grid' },
        el('label', { class: 'hs-field' },
          el('span', { class: 'label' }, 'Hotspot Network Name (SSID)'),
          ssidInput),
        el('label', { class: 'hs-field' },
          el('span', { class: 'label' }, 'WPA2 Password (8+, blank = Open)'),
          el('div', { class: 'hs-pass-row' }, passInput, showBtn)),
        el('label', { class: 'hs-field' },
          el('span', { class: 'label' }, 'Offline Wait Delay'),
          delaySel),
        el('label', { class: 'hs-field' },
          el('span', { class: 'label' }, '2.4 GHz Channel'),
          chanSel)),
      qrCard,
      el('div', { class: 'hs-actions' },
        el('div', {}, stopBtn),
        el('div', { class: 'modal-actions' },
          el('button', {
            type: 'button',
            onclick: () => { document.removeEventListener('keydown', onKey); close(); },
          }, 'Cancel'),
          saveBtn))));

    if (hotspotModal) hotspotModal.modal.remove();
    document.body.append(modal);
    hotspotModal = { modal, refreshLive };
    refreshLive();
  }

  let apiModal = null;
  function ensureApiModal() {
    if (apiModal) return apiModal;
    const body = el('div', { class: 'api-modal-body' });
    const title = el('h3', {}, 'API & Firmware Check');
    const pill = el('span', { class: 'pill' }, 'Checking…');
    const close = () => { modal.hidden = true; };
    const recheckBtn = el('button', { class: 'primary', onclick: () => loadApiDiff() }, 'Re-check');
    const dlBtn = el('button', {
      onclick: () => {
        const a = document.createElement('a');
        a.href = '/api/schema/live';
        a.download = '';
        document.body.append(a);
        a.click();
        a.remove();
        toast?.('Downloading live privacy-safe JSON API schema…', true);
      },
    }, 'Download JSON');
    const modal = el('div', {
      id: 'apiDiffModal',
      class: 'modal',
      hidden: '',
      onclick: (e) => { if (e.target === modal) close(); },
    }, el('div', { class: 'modal-box api-modal-box' },
      el('div', { class: 'file-modal-head' },
        el('div', { class: 'api-head-left' }, title, pill),
        el('button', { class: 'close', 'aria-label': 'Close', onclick: close }, '×')),
      body,
      el('div', { class: 'modal-actions' }, dlBtn, recheckBtn, el('button', { onclick: close }, 'Close'))));
    document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !modal.hidden) close(); });
    document.body.append(modal);
    apiModal = { modal, body, pill, recheckBtn, dlBtn };
    return apiModal;
  }

  async function loadApiDiff() {
    const ui = ensureApiModal();
    ui.modal.hidden = false;
    ui.pill.className = 'pill';
    ui.pill.textContent = 'Checking…';
    ui.recheckBtn.disabled = true;
    ui.body.replaceChildren(el('div', { class: 'pop-empty' }, 'Reading live /api/v1/subtree from unit and comparing against saved baseline…'));
    try {
      const r = await fetch('/api/schema/diff');
      const d = await r.json().catch(() => ({}));
      if (!r.ok) throw new Error(d.error ?? `API check failed (${r.status})`);
      const u = d.unit ?? {};
      const b = d.baseline ?? {};
      const diff = d.diff;
      const summary = el('div', { class: 'kv api-summary' },
        el('span', {}, 'Unit'), el('strong', {}, `${u.modelName ?? 'Unknown'} (${u.product ?? '?'})`),
        el('span', {}, 'Host'), el('span', {}, u.host || 'Connected unit'),
        el('span', {}, 'Live API'), el('span', {}, `${u.objectCount ?? 0} objects · ${u.modelCount ?? 0} models · ${u.footswitches ?? '?'} footswitches`),
        el('span', {}, 'Baseline'), el('span', {}, b.found ? `${b.file} (${b.objectCount} objects · ${b.modelCount ?? '?'} models)` : `${b.file} (not saved yet)`));

      if (!b.found) {
        ui.pill.className = 'pill warn';
        ui.pill.textContent = 'No baseline';
        ui.body.replaceChildren(
          summary,
          el('div', { class: 'pop-note' },
            'No saved baseline schema exists yet for this unit model. Run ',
            el('code', {}, 'npm run api:update'),
            ' or click ',
            el('strong', {}, 'Download JSON'),
            ' to save one.'));
      } else if (!diff.hasChanges) {
        ui.pill.className = 'pill ok';
        ui.pill.textContent = 'In sync · 0 changes';
        ui.body.replaceChildren(
          summary,
          el('div', { class: 'api-ok-banner' }, 'Live unit API matches the saved baseline schema with zero differences.'));
      } else {
        ui.pill.className = 'pill warn';
        ui.pill.textContent = 'Drift detected';
        const groups = [];
        const addGroup = (heading, items) => {
          if (!items.length) return;
          groups.push(el('div', { class: 'api-diff-group' },
            el('div', { class: 'label' }, heading),
            ...items.map(([cls, text]) => el('div', { class: `api-diff-line ${cls}` }, text))));
        };
        addGroup('Unit capabilities', diff.unitChanges.map((c) => ['mod', `~ ${c.field}: ${JSON.stringify(c.from)} → ${JSON.stringify(c.to)}`]));
        addGroup('Object paths', [
          ...diff.pathsAdded.map((p) => ['add', `+ ${p}`]),
          ...diff.pathsRemoved.map((p) => ['rem', `- ${p}`]),
        ]);
        for (const [objPath, ch] of Object.entries(diff.objectChanges ?? {})) {
          addGroup(objPath, [
            ...ch.propsAdded.map((k) => ['add', `+ prop ${k}`]),
            ...ch.propsRemoved.map((k) => ['rem', `- prop ${k}`]),
            ...ch.propsChanged.map((c) => ['mod', `~ prop ${c.name}`]),
            ...ch.methodsAdded.map((k) => ['add', `+ method ${k}`]),
            ...ch.methodsRemoved.map((k) => ['rem', `- method ${k}`]),
            ...ch.methodsChanged.map((c) => ['mod', `~ method ${c.name}`]),
          ]);
        }
        addGroup(`Patch models (+${diff.modelsAdded.length} / -${diff.modelsRemoved.length})`, [
          ...diff.modelsAdded.map((m) => ['add', `+ ${m}`]),
          ...diff.modelsRemoved.map((m) => ['rem', `- ${m}`]),
        ]);
        ui.body.replaceChildren(
          summary,
          el('div', { class: 'api-diff-list' }, ...groups),
          el('div', { class: 'pop-note' },
            'New models, presets, and parameters work automatically. To refresh the saved baseline and docs, run ',
            el('code', {}, 'npm run api:update'),
            '.'));
      }
    } catch (e) {
      ui.pill.className = 'pill err';
      ui.pill.textContent = 'Error';
      ui.body.replaceChildren(el('div', { class: 'pop-err' }, e.message));
    } finally {
      ui.recheckBtn.disabled = false;
    }
  }

  function render() {
    if (!status) {
      pop.replaceChildren(el('div', { class: 'pop-empty' }, 'Loading bridge status…'));
      return;
    }
    const { unit, bridge } = status;
    const modeLabel = unit.mode === 'auto' ? 'Auto (mDNS)' : 'Manual';
    const hostDetail = unit.host
      ? (unit.hostName && unit.hostName !== unit.host ? `${unit.hostName} (${unit.host})` : unit.host)
      : 'Searching…';

    const input = el('input', {
      type: 'text',
      placeholder: 'headrushflexprime.local or IP',
      autocomplete: 'off',
      spellcheck: 'false',
    });
    input.value = manualDraft;
    input.addEventListener('input', () => { manualDraft = input.value; });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && input.value.trim()) setHost(input.value.trim()); });

    const quickChips = (discovered?.length ? discovered : (unit.candidates ?? []).map((c) => ({ hostName: c, host: c }))).map((u) => {
      const target = u.hostName || u.host;
      const label = u.shortName ? `${u.shortName} (${u.host})` : u.product ? `${u.product} (${u.host})` : target;
      const active = isUnitActive(u, unit);
      return el('button', {
        class: `chip ${active ? 'active' : ''}`,
        disabled: switching ? '' : undefined,
        onclick: () => setHost(target),
      }, label);
    });

    const unitSection = el('div', { class: 'pop-section' },
      el('div', { class: 'pop-head' },
        el('span', { class: 'label' }, 'Unit connection'),
        el('span', { class: `pill ${unit.connected ? 'ok' : 'err'}` }, unit.connected ? 'Live' : 'Offline')),
      el('div', { class: 'kv' },
        el('span', {}, 'Target'), el('strong', {}, hostDetail),
        el('span', {}, 'Mode'), el('span', {}, modeLabel),
        unit.product ? el('span', {}, 'Device') : null, unit.product ? el('span', {}, unit.product) : null,
        typeof unit.cpu === 'number' ? el('span', {}, 'DSP load') : null, typeof unit.cpu === 'number' ? el('span', {}, `${unit.cpu}%`) : null),
      unit.lastError && !unit.connected ? el('div', { class: 'pop-err' }, unit.lastError) : null,
      el('div', { class: 'host-row' },
        input,
        el('button', {
          class: 'primary',
          disabled: switching ? '' : undefined,
          onclick: () => setHost(input.value.trim()),
        }, switching ? '…' : 'Connect')),
      el('div', { class: 'chip-row' },
        el('button', {
          class: `chip ${unit.mode === 'auto' ? 'active' : ''}`,
          disabled: switching ? '' : undefined,
          onclick: () => setHost(''),
        }, 'Auto-discover'),
        el('button', {
          class: 'chip',
          disabled: scanning ? '' : undefined,
          onclick: scan,
        }, scanning ? 'Scanning…' : 'Scan LAN'),
        el('button', {
          class: 'chip',
          disabled: unit.connected ? undefined : '',
          title: 'Compare live unit API against saved docs/api-<model>.json baseline',
          onclick: () => { pop.hidden = true; loadApiDiff(); },
        }, 'API Check'),
        ...quickChips));

    // LAN / QR section
    const qrList = qrMode === 'perform'
      ? bridge.performUrls
      : qrMode === 'classic'
        ? (bridge.urls ?? []).map((u) => `${u.replace(/\/$/, '')}/classic`)
        : qrMode === 'basic'
          ? (bridge.urls ?? []).map((u) => `${u.replace(/\/$/, '')}/basic`)
          : (bridge.urls ?? []).map((u) => `${u.replace(/\/$/, '')}/advanced`);
    const primaryUrl = qrList?.[0] ?? null;
    let lanBody;
    if (!bridge.lanEnabled) {
      lanBody = el('div', { class: 'pop-note' },
        'Bridge is listening on localhost only. Start with ',
        el('code', {}, 'BIND=0.0.0.0 node client/server.mjs'),
        ' to open on a phone or iPad.');
    } else if (!primaryUrl) {
      lanBody = el('div', { class: 'pop-note' }, 'No LAN IPv4 address detected.');
    } else {
      const qrBox = el('div', { class: 'qr-box' });
      try { qrBox.innerHTML = qrSvg(primaryUrl); } catch { qrBox.textContent = primaryUrl; }
      const copyBtn = el('button', {
        class: 'chip',
        onclick: async () => {
          try { await navigator.clipboard.writeText(primaryUrl); toast?.('Copied LAN URL', true); }
          catch { toast?.(primaryUrl, true); }
        },
      }, 'Copy URL');
      lanBody = el('div', { class: 'lan-grid' },
        qrBox,
        el('div', { class: 'lan-info' },
          el('div', { class: 'seg' },
            el('button', { class: qrMode === 'advanced' || qrMode === 'edit' ? 'active' : '', onclick: () => { qrMode = 'advanced'; render(); } }, 'Advanced'),
            el('button', { class: qrMode === 'basic' ? 'active' : '', onclick: () => { qrMode = 'basic'; render(); } }, 'Basic'),
            el('button', { class: qrMode === 'classic' ? 'active' : '', onclick: () => { qrMode = 'classic'; render(); } }, 'Classic'),
            el('button', { class: qrMode === 'perform' ? 'active' : '', onclick: () => { qrMode = 'perform'; render(); } }, 'Perform')),
          el('a', { class: 'lan-url', href: primaryUrl, target: '_blank', rel: 'noopener' }, primaryUrl),
          copyBtn,
          el('div', { class: 'pop-hint' }, 'Scan with a phone or iPad on the same Wi-Fi.')));
    }

    const lanSection = el('div', { class: 'pop-section' },
      el('div', { class: 'pop-head' },
        el('span', { class: 'label' }, 'Phone & iPad (LAN)'),
        el('span', { class: `pill ${bridge.lanEnabled && primaryUrl ? 'ok' : ''}` }, bridge.lanEnabled ? `:${bridge.port}` : 'Local only')),
      lanBody);

    const hs = status.hotspot;
    const hsCfg = status.hotspotConfig;
    const hsInfo = hotspotSummary(hs, hsCfg);
    const hotspotSection = el('div', { class: 'pop-section' },
      el('div', { class: 'pop-head' },
        el('span', { class: 'label' }, 'Standalone Wi-Fi (AP)'),
        el('span', { class: hsInfo.pillClass }, hsInfo.pillText)),
      el('div', { class: 'pop-note' }, hsInfo.detail),
      el('div', { class: 'chip-row' },
        el('button', {
          class: `chip ${hs?.active || hsCfg?.enabled ? 'active' : ''}`,
          onclick: () => { pop.hidden = true; openHotspotModal(); },
        }, 'Standalone Wi-Fi…'),
        hs?.active ? el('button', {
          class: 'chip danger-chip',
          onclick: () => { stopHotspotNow(); },
        }, 'Stop AP & Retry Wi-Fi') : null));

    const curTheme = getTheme();
    const displaySection = el('div', { class: 'pop-section' },
      el('div', { class: 'pop-head' },
        el('span', { class: 'label' }, 'Display theme'),
        el('span', { class: 'pill' }, THEME_LABELS[curTheme])),
      el('div', { class: 'seg' },
        ...['dark', 'contrast', 'sunlight'].map((t) => el('button', {
          class: curTheme === t ? 'active' : '',
          onclick: () => { applyTheme(t); render(); toast?.(`Theme: ${THEME_LABELS[t]}`, true); },
        }, THEME_LABELS[t]))));

    const hp = status.hostPower;
    const hostPowerSection = hp?.supported ? el('div', { class: 'pop-section' },
      el('div', { class: 'pop-head' },
        el('span', { class: 'label' }, 'Host Power'),
        el('span', { class: 'pill' }, hp.hostname || 'Linux')),
      el('div', { class: 'pop-note' }, 'Flushes filesystem buffers before restarting or powering off this Linux host safely.'),
      el('div', { class: 'chip-row' },
        el('button', {
          type: 'button',
          class: 'chip danger-chip',
          onclick: () => { pop.hidden = true; confirmHostPower('reboot', hp.hostname); },
        }, '↻ Restart Host'),
        el('button', {
          type: 'button',
          class: 'chip danger-chip',
          onclick: () => { pop.hidden = true; confirmHostPower('poweroff', hp.hostname); },
        }, '⏻ Power Off Host'))) : null;

    pop.replaceChildren(unitSection, displaySection, lanSection, hotspotSection, hostPowerSection);
  }

  let powerModal = null;
  function confirmHostPower(action, hostname) {
    const isReboot = action === 'reboot';
    const hostLabel = hostname ? ` (${hostname})` : '';
    if (!powerModal) {
      const titleEl = el('h3', {});
      const msgEl = el('div', { class: 'pop-note', style: 'margin:10px 0 14px;line-height:1.5' });
      const errEl = el('div', { class: 'pop-err', hidden: '' });
      const confirmBtn = el('button', { type: 'button', class: 'danger' });
      const close = () => { modal.hidden = true; };
      const modal = el('div', {
        id: 'hostPowerModal',
        class: 'modal',
        hidden: '',
        onclick: (e) => { if (e.target === modal) close(); },
      }, el('div', { class: 'modal-box', style: 'width:min(440px,92vw)' },
        el('div', { class: 'file-modal-head' },
          titleEl,
          el('button', { type: 'button', class: 'close', 'aria-label': 'Close', onclick: close }, '×')),
        msgEl,
        errEl,
        el('div', { class: 'modal-actions' },
          el('button', { type: 'button', onclick: close }, 'Cancel'),
          confirmBtn)));
      document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !modal.hidden) close(); });
      document.body.append(modal);
      powerModal = { modal, titleEl, msgEl, errEl, confirmBtn, close };
    }
    powerModal.titleEl.textContent = isReboot ? `Restart Host${hostLabel}` : `Power Off Host${hostLabel}`;
    powerModal.msgEl.textContent = isReboot
      ? 'Safely flush filesystem buffers and restart this Linux host? The page will reconnect automatically once it finishes booting.'
      : 'Safely flush filesystem buffers and power off this Linux host? Wait ~15 seconds for the activity LED to stop before unplugging power.';
    powerModal.errEl.hidden = true;
    powerModal.confirmBtn.disabled = false;
    powerModal.confirmBtn.textContent = isReboot ? '↻ Restart Host' : '⏻ Power Off Host';
    powerModal.confirmBtn.onclick = async () => {
      powerModal.confirmBtn.disabled = true;
      powerModal.errEl.hidden = true;
      try {
        await post(`/api/system/host/${action}`, {});
        powerModal.close();
        if (isReboot) {
          toast?.('Restarting host safely… waiting for reconnect', true);
          const deadline = Date.now() + 90_000;
          await new Promise((r) => setTimeout(r, 8000));
          while (Date.now() < deadline) {
            try {
              const r = await fetch('/api/status', { cache: 'no-store' });
              if (r.ok) { location.reload(); return; }
            } catch {}
            await new Promise((r) => setTimeout(r, 1500));
          }
          toast?.('Host is still rebooting — reload once it is back online');
        } else {
          toast?.('Powering off host safely — wait ~15 s before unplugging power', true);
        }
      } catch (e) {
        powerModal.errEl.textContent = e.message;
        powerModal.errEl.hidden = false;
        powerModal.confirmBtn.disabled = false;
      }
    };
    powerModal.modal.hidden = false;
  }

  onThemeChange(() => { if (!pop.hidden) render(); });

  registerPopover(pop, button, refreshStatus);
  refreshStatus();

  return {
    onDeviceEvent(d) {
      updateButton(d);
      if (status) { status.unit = { ...status.unit, ...d }; renderSwitcher(); if (!pop.hidden) render(); }
      if (d.connected) refreshStatus();
    },
    onUnitsEvent(units) {
      if (!Array.isArray(units)) return;
      discovered = units;
      renderSwitcher();
      if (!pop.hidden) render();
    },
    onHotspotEvent(hs) {
      if (!hs || typeof hs !== 'object') return;
      const prevActive = !!status?.hotspot?.active;
      if (status) status.hotspot = hs;
      updateApBadge(hs);
      if (!pop.hidden) render();
      hotspotModal?.refreshLive?.();
      if (prevActive !== !!hs.active) refreshStatus();
    },
    refreshStatus,
  };
}

// ---- 3a. Interactive Tempo & Tap Tempo --------------------------------------------------
export function initTempoPanel({ button, getBpm, toast }) {
  const wrap = button.parentElement;
  const pop = el('div', { class: 'popover tempo-pop', hidden: '' });
  wrap.append(pop);

  let taps = [];
  let bpmInput = null;
  let tapInfo = null;

  async function sendBpm(bpm) {
    const clamped = Math.min(240, Math.max(30, Math.round(bpm * 10) / 10));
    try {
      await post('/api/set', { path: '/Evil/Engine/Tempo', props: { Tempo: clamped }, real: true });
      if (bpmInput) bpmInput.value = clamped.toFixed(1);
    } catch (e) { toast?.(e.message); }
  }

  function onTap() {
    const now = performance.now();
    if (taps.length && now - taps[taps.length - 1] > 2500) taps = [];
    taps.push(now);
    if (taps.length > 5) taps.shift();
    if (taps.length >= 2) {
      let sum = 0;
      for (let i = 1; i < taps.length; i++) sum += taps[i] - taps[i - 1];
      const bpm = 60000 / (sum / (taps.length - 1));
      if (tapInfo) tapInfo.textContent = `${bpm.toFixed(1)} BPM (${taps.length} taps)`;
      sendBpm(bpm);
    } else if (tapInfo) {
      tapInfo.textContent = 'Tap again…';
    }
  }

  function render() {
    const cur = getBpm() ?? 120;
    bpmInput = el('input', { type: 'number', min: '30', max: '240', step: '0.5', value: cur.toFixed(1) });
    bpmInput.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') { const v = parseFloat(bpmInput.value); if (Number.isFinite(v)) sendBpm(v); }
    });
    tapInfo = el('div', { class: 'pop-hint' }, 'Tap repeatedly or type a BPM (30–240)');

    pop.replaceChildren(
      el('div', { class: 'pop-head' }, el('span', { class: 'label' }, 'Tempo')),
      el('button', { class: 'tap-btn', onclick: onTap }, 'TAP TEMPO'),
      tapInfo,
      el('div', { class: 'bpm-row' },
        el('button', { class: 'chip', onclick: () => sendBpm((parseFloat(bpmInput.value) || cur) - 1) }, '−1'),
        bpmInput,
        el('button', { class: 'chip', onclick: () => sendBpm((parseFloat(bpmInput.value) || cur) + 1) }, '+1'),
        el('button', { class: 'primary', onclick: () => { const v = parseFloat(bpmInput.value); if (Number.isFinite(v)) sendBpm(v); } }, 'Set')));
  }

  registerPopover(pop, button, () => { taps = []; render(); });
  return {
    tap: onTap,
    syncBpm(bpm) {
      if (!pop.hidden && bpmInput && document.activeElement !== bpmInput && Number.isFinite(bpm)) {
        bpmInput.value = bpm.toFixed(1);
      }
    },
  };
}

// ---- 3b. Drum Machine Panel -------------------------------------------------------------
export function initDrumsPanel({ button, toast }) {
  const wrap = button.parentElement;
  const pop = el('div', { class: 'popover drums-pop', hidden: '' });
  wrap.append(pop);

  let d = null;
  let reloadTimer = null;
  let pendingSync = false;
  let activeSlider = null; // 'Vol' | 'Intensity' | null
  let ui = null; // persistent DOM refs so beat/bar ticks & SSE never collapse dropdowns or reset sliders

  const isSelectOpen = () => {
    const ae = document.activeElement;
    return !!(ae && pop.contains(ae) && ae.tagName === 'SELECT');
  };

  pop.addEventListener('focusout', () => {
    setTimeout(() => {
      if (pendingSync && !pop.hidden && !activeSlider && !isSelectOpen()) {
        pendingSync = false;
        syncDom();
      }
    }, 0);
  });

  const updateBtn = () => {
    button.classList.toggle('playing', !!d?.playing);
    button.classList.toggle('muted', !!d?.playing && !!d?.muted);
  };

  const formatBeat = () => (d?.playing && d.bar >= 0
    ? `Bar ${d.bar + 1}${d.barCount ? `/${d.barCount}` : ''} · Beat ${d.beat + 1}${d.beatCount ? `/${d.beatCount}` : ''}`
    : (d?.playing ? 'Playing' : 'Stopped'));

  function patchBeatOnly() {
    if (!ui || !d) return;
    ui.beatPill.className = `pill ${d.playing ? 'ok' : ''}`;
    ui.beatPill.textContent = formatBeat();
    ui.playBtn.className = d.playing ? 'primary' : '';
    ui.playBtn.textContent = d.playing ? 'Stop' : 'Play';
    ui.muteBtn.className = d.muted ? 'active' : '';
    ui.muteBtn.textContent = d.muted ? 'Unmute' : 'Mute';
    ui.fillBtn.className = d.fillEngaged ? 'active' : '';
  }

  function syncOptions(sel, items, getVal, getLabel, selectedVal) {
    if (document.activeElement === sel) { pendingSync = true; return; }
    const sig = items.map((x, i) => `${getVal(x, i)}\0${getLabel(x, i)}`).join('\n');
    if (sel.dataset.sig !== sig) {
      sel.dataset.sig = sig;
      sel.replaceChildren(...items.map((x, i) => el('option', { value: String(getVal(x, i)) }, getLabel(x, i))));
    }
    const nextVal = String(selectedVal ?? '');
    if (sel.value !== nextVal) sel.value = nextVal;
  }

  function buildDom() {
    const beatPill = el('span', { class: 'pill' }, 'Stopped');
    const playBtn = el('button', { onclick: () => send({ action: 'togglePlay' }) }, 'Play');
    const muteBtn = el('button', { onclick: () => send({ action: 'toggleMute' }) }, 'Mute');
    const fillBtn = el('button', { onclick: () => send({ action: 'playFill' }) }, 'Fill');
    const bridgeBtn = el('button', { onclick: () => send({ action: 'playBridge' }) }, 'Bridge');
    const outroBtn = el('button', { onclick: () => send({ action: 'playOutro' }) }, 'Outro');
    const accentBtn = el('button', { onclick: () => send({ action: 'playAccent' }) }, 'Accent');

    const styleSel = el('select', {
      onchange: () => {
        const val = +styleSel.value;
        if (d) d.style = val;
        styleSel.blur();
        send({ props: { StyleList: val } });
      },
    });
    const variSel = el('select', {
      onchange: () => {
        const val = variSel.value;
        if (d) d.variation = val;
        variSel.blur();
        send({ props: { StyleVari: val } });
      },
    });
    const kitSel = el('select', {
      onchange: () => {
        const val = kitSel.value;
        if (d) d.kit = val;
        kitSel.blur();
        send({ props: { Kit: val } });
      },
    });

    const mkSlider = (label, key, fmtVal) => {
      const out = el('span', { class: 'sl-val' }, '');
      const inp = el('input', { type: 'range', min: '0', max: '1', step: '0.01' });
      const endDrag = () => {
        if (activeSlider === key) activeSlider = null;
        if (pendingSync && !pop.hidden && !isSelectOpen()) { pendingSync = false; syncDom(); }
      };
      inp.addEventListener('pointerdown', () => { activeSlider = key; });
      inp.addEventListener('pointerup', endDrag);
      inp.addEventListener('pointercancel', endDrag);
      inp.addEventListener('blur', endDrag);
      inp.addEventListener('input', () => {
        activeSlider = key;
        out.textContent = fmtVal(+inp.value);
      });
      inp.addEventListener('change', () => {
        const val = +inp.value;
        if (d) d[key === 'Vol' ? 'vol' : 'intensity'] = val;
        activeSlider = null;
        send({ props: { [key]: val } });
      });
      return { row: el('label', { class: 'sl-row' }, el('span', { class: 'label' }, label), inp, out), inp, out, fmtVal };
    };

    const vol = mkSlider('Volume', 'Vol', (v) => `${Math.round(v * 100)}%`);
    const intensity = mkSlider('Intensity', 'Intensity', (v) => `${Math.round(v * 200 - 100)}%`);

    const mkSwitch = (label, prop, getter) => {
      const btn = el('button', {
        type: 'button',
        class: 'seq-switch',
        role: 'switch',
        'aria-checked': 'false',
        'aria-label': label,
        onclick: () => send({ props: { [prop]: !getter() } }),
      });
      return { btn, wrap: el('label', { class: 'switch-pair' }, el('span', { class: 'label' }, label), btn) };
    };
    const autoTempo = mkSwitch('Auto tempo', 'AutoTempo', () => d?.autoTempo);
    const countIn = mkSwitch('Count-in', 'CountIn', () => d?.countIn);
    const autoFill = mkSwitch('Auto fill', 'AutoFill', () => d?.autoFill);

    pop.replaceChildren(
      el('div', { class: 'pop-head' }, el('span', { class: 'label' }, 'Drum Machine'), beatPill),
      el('div', { class: 'drum-transport' }, playBtn, muteBtn, fillBtn, bridgeBtn, outroBtn, accentBtn),
      el('div', { class: 'drum-selects' },
        el('label', {}, el('span', { class: 'label' }, 'Style'), styleSel),
        el('label', {}, el('span', { class: 'label' }, 'Pattern'), variSel),
        el('label', {}, el('span', { class: 'label' }, 'Kit'), kitSel)),
      vol.row,
      intensity.row,
      el('div', { class: 'drum-switches' }, autoTempo.wrap, countIn.wrap, autoFill.wrap));

    ui = { beatPill, playBtn, muteBtn, fillBtn, styleSel, variSel, kitSel, vol, intensity, autoTempoBtn: autoTempo.btn, countInBtn: countIn.btn, autoFillBtn: autoFill.btn };
  }

  function syncDom() {
    if (!d) {
      ui = null;
      pop.replaceChildren(el('div', { class: 'pop-empty' }, 'Drum machine unavailable (unit offline).'));
      return;
    }
    if (!ui) buildDom();
    patchBeatOnly();
    syncOptions(ui.styleSel, d.styles ?? [], (_, i) => i, (s) => s, d.style);
    syncOptions(ui.variSel, d.variations ?? [], (v) => v, (v) => v, d.variation);
    syncOptions(ui.kitSel, d.kits ?? [], (k) => k, (k) => k, d.kit);

    if (activeSlider !== 'Vol') {
      const v = d.vol ?? 0.7;
      ui.vol.inp.value = String(v);
      ui.vol.out.textContent = ui.vol.fmtVal(v);
    }
    if (activeSlider !== 'Intensity') {
      const v = d.intensity ?? 0.5;
      ui.intensity.inp.value = String(v);
      ui.intensity.out.textContent = ui.intensity.fmtVal(v);
    }
    ui.autoTempoBtn.classList.toggle('on', !!d.autoTempo);
    ui.autoTempoBtn.setAttribute('aria-checked', String(!!d.autoTempo));
    ui.countInBtn.classList.toggle('on', !!d.countIn);
    ui.countInBtn.setAttribute('aria-checked', String(!!d.countIn));
    ui.autoFillBtn.classList.toggle('on', !!d.autoFill);
    ui.autoFillBtn.setAttribute('aria-checked', String(!!d.autoFill));
  }

  async function load() {
    try {
      const r = await fetch('/api/drums');
      if (!r.ok) return;
      d = await r.json();
      updateBtn();
      if (!pop.hidden) syncDom();
    } catch {}
  }

  async function send(body) {
    try {
      d = await post('/api/drums', body);
      updateBtn();
      if (!pop.hidden) syncDom();
    } catch (e) { toast?.(e.message); }
  }

  registerPopover(pop, button, () => { syncDom(); load(); });
  load();

  return {
    reload: load,
    onChange(prop, value) {
      if (!d) { clearTimeout(reloadTimer); reloadTimer = setTimeout(load, 200); return; }
      const beatProps = { isPlaying: 'playing', isMuted: 'muted', isFillEngaged: 'fillEngaged',
        currentBar: 'bar', currentBeat: 'beat', barCount: 'barCount', beatCount: 'beatCount' };
      if (prop in beatProps) {
        d[beatProps[prop]] = prop.startsWith('is') ? !!value : value;
        updateBtn();
        if (!pop.hidden) patchBeatOnly();
        return;
      }
      const direct = { Vol: 'vol', Intensity: 'intensity', AutoTempo: 'autoTempo', CountIn: 'countIn', AutoFill: 'autoFill' };
      if (prop in direct) {
        d[direct[prop]] = ['AutoTempo', 'CountIn', 'AutoFill'].includes(prop) ? !!value : value;
        if (!pop.hidden) syncDom();
        return;
      }
      // StyleList, StyleVari, StyleVariList, Kit, LoadedPreset -> debounced reload (deferred if user is in a select)
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(load, 220);
    },
  };
}

// ---- 3c. Global EQ (Main Out & Amp Out) -------------------------------------------------
const eqReal = (p, norm) => {
  if (p.algo === 6) return p.min * Math.pow(p.max / p.min, norm);
  if (p.algo === 5) return p.min + (p.max - p.min) * norm * norm;
  return p.min + (p.max - p.min) * norm;
};
const fmtEq = (format, v) => {
  const n = Math.abs(v) < 0.0005 ? 0 : v;
  return format
    .replace(/%([ +]?)\.(\d)f/, (_, flag, d) => (n >= 0 && flag ? (flag === '+' ? '+' : '') : '') + n.toFixed(+d))
    .replace('%%', '%');
};

function eqCurveSvg(curve, on) {
  const W = 320, H = 96;
  const pts = curve.length
    ? curve.map((v, i) => `${((i / (curve.length - 1)) * W).toFixed(1)},${((1 - v) * H).toFixed(1)}`).join(' ')
    : `0,${H / 2} ${W},${H / 2}`;
  const fill = `0,${H / 2} ${pts} ${W},${H / 2}`;
  return `<svg class="eq-svg ${on ? 'on' : ''}" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
    <line x1="0" y1="${H * 0.25}" x2="${W}" y2="${H * 0.25}" class="eq-grid"/>
    <line x1="0" y1="${H * 0.5}" x2="${W}" y2="${H * 0.5}" class="eq-zero"/>
    <line x1="0" y1="${H * 0.75}" x2="${W}" y2="${H * 0.75}" class="eq-grid"/>
    <polygon points="${fill}" class="eq-fill"/>
    <polyline points="${pts}" class="eq-line" fill="none"/>
  </svg>`;
}

export function initGlobalEqPanel({ button, toast }) {
  const wrap = button.parentElement;
  const pop = el('div', { class: 'popover eq-pop', hidden: '' });
  wrap.append(pop);

  let data = null;
  let target = 'main'; // 'main' | 'amp'
  let reloadTimer = null;
  let interacting = false;
  let pendingRender = false;
  let selectedPresetId = '';
  let savingPreset = false;
  let presetDraft = '';
  pop.addEventListener('pointerdown', (e) => { if (e.target.closest('input, select')) interacting = true; });
  const endEqInteract = () => {
    if (!interacting) return;
    interacting = false;
    if (pendingRender && !pop.hidden) { pendingRender = false; render(); }
  };
  window.addEventListener('pointerup', endEqInteract);
  window.addEventListener('pointercancel', endEqInteract);

  const updateBtn = () => {
    const anyOn = !!(data?.main?.on || data?.amp?.on);
    button.classList.toggle('playing', anyOn);
    button.title = anyOn
      ? `Global EQ active (${[data.main.on && 'Main', data.amp.on && 'Amp'].filter(Boolean).join(' + ')})`
      : 'Global EQ (Main & Amp Out)';
  };

  async function load() {
    try {
      const r = await fetch('/api/globaleq');
      if (!r.ok) return;
      data = await r.json();
      updateBtn();
      if (!pop.hidden) {
        if (interacting) pendingRender = true;
        else render();
      }
    } catch {}
  }

  async function send(body) {
    try {
      data = await post('/api/globaleq', { target, ...body });
      updateBtn();
      if (!pop.hidden) render();
    } catch (e) { toast?.(e.message); }
  }

  function render() {
    const eq = data?.[target];
    if (!eq) {
      pop.replaceChildren(el('div', { class: 'pop-empty' }, 'Global EQ unavailable (unit offline).'));
      return;
    }

    const curveWrap = el('div', { class: 'eq-curve' });
    curveWrap.innerHTML = eqCurveSvg(eq.curve, eq.on);

    const slider = (label, param) => {
      const out = el('span', { class: 'sl-val' }, fmtEq(param.format, eqReal(param, param.value)));
      const inp = el('input', { type: 'range', min: '0', max: '1', step: '0.002', value: String(param.value) });
      inp.addEventListener('input', () => { out.textContent = fmtEq(param.format, eqReal(param, +inp.value)); });
      inp.addEventListener('change', () => send({ props: { [param.key]: +inp.value } }));
      inp.addEventListener('dblclick', () => { if (typeof param.def === 'number') send({ props: { [param.key]: param.def } }); });
      return el('label', { class: 'eq-sl' },
        el('div', { class: 'eq-sl-head' }, el('span', { class: 'label' }, label), out),
        inp);
    };

    const masterOut = el('span', { class: 'sl-val' }, fmtEq(eq.masterGain.format, eqReal(eq.masterGain, eq.masterGain.value)));
    const masterInp = el('input', { type: 'range', min: '0', max: '1', step: '0.002', value: String(eq.masterGain.value) });
    masterInp.addEventListener('input', () => { masterOut.textContent = fmtEq(eq.masterGain.format, eqReal(eq.masterGain, +masterInp.value)); });
    masterInp.addEventListener('change', () => send({ props: { MasterGain: +masterInp.value } }));
    masterInp.addEventListener('dblclick', () => { if (typeof eq.masterGain.def === 'number') send({ props: { MasterGain: eq.masterGain.def } }); });

    const bands = el('div', { class: 'eq-bands' }, ...eq.bands.map((b) => {
      const typeBtn = b.type
        ? el('button', {
            class: `chip ${b.type.value ? 'active' : ''}`,
            onclick: () => send({ props: { [b.type.key]: !b.type.value } }),
          }, b.type.options[b.type.value ? 1 : 0])
        : null;
      return el('div', { class: 'eq-band' },
        el('div', { class: 'eq-band-head' }, el('strong', {}, b.label), typeBtn),
        slider('Freq', b.freq),
        slider('Gain', b.gain),
        slider('Q', b.q));
    }));

    const presets = data.presets ?? [];
    if (selectedPresetId && !presets.some((p) => p.id === selectedPresetId)) selectedPresetId = '';
    const presetSel = el('select', {
      class: 'eq-preset-sel',
      'aria-label': 'Global EQ venue preset',
      onchange: async () => {
        const id = presetSel.value;
        selectedPresetId = id;
        if (!id) { render(); return; }
        try {
          const res = await post('/api/globaleq/presets/load', { id });
          data = res;
          updateBtn();
          toast?.(`Loaded Global EQ preset “${res.loadedPreset}”`, true);
          render();
        } catch (e) { toast?.(e.message); }
      },
    },
      el('option', { value: '' }, presets.length ? 'Venue presets…' : 'No saved venue presets'),
      ...presets.map((p) => {
        const opt = el('option', { value: p.id }, p.name);
        if (p.id === selectedPresetId) opt.selected = true;
        return opt;
      }));

    let presetBar;
    if (savingPreset) {
      const inp = el('input', {
        type: 'text',
        class: 'eq-preset-inp',
        placeholder: 'Venue name (e.g. Church FOH, FRFR)…',
        value: presetDraft,
        maxlength: '64',
        autocomplete: 'off',
      });
      inp.addEventListener('input', () => { presetDraft = inp.value; });
      const commitSave = async () => {
        const name = inp.value.trim();
        if (!name) return;
        try {
          const res = await post('/api/globaleq/presets/save', { name });
          data.presets = res.presets;
          selectedPresetId = res.preset.id;
          savingPreset = false;
          presetDraft = '';
          toast?.(`Saved Global EQ preset “${res.preset.name}”`, true);
          render();
        } catch (e) { toast?.(e.message); }
      };
      inp.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') commitSave();
        else if (e.key === 'Escape') { savingPreset = false; render(); }
      });
      presetBar = el('div', { class: 'eq-preset-bar' },
        inp,
        el('button', { type: 'button', class: 'primary', onclick: commitSave }, 'Save'),
        el('button', { type: 'button', class: 'chip', onclick: () => { savingPreset = false; render(); } }, 'Cancel'));
      setTimeout(() => inp.focus(), 0);
    } else {
      const delBtn = el('button', {
        type: 'button',
        class: 'chip danger',
        disabled: selectedPresetId ? undefined : '',
        title: selectedPresetId ? 'Delete selected venue preset' : 'Select a saved venue preset to delete',
        onclick: async () => {
          if (!selectedPresetId) return;
          try {
            const res = await post('/api/globaleq/presets/delete', { id: selectedPresetId });
            data.presets = res.presets;
            selectedPresetId = '';
            toast?.('Deleted Global EQ preset', true);
            render();
          } catch (e) { toast?.(e.message); }
        },
      }, 'Del');
      presetBar = el('div', { class: 'eq-preset-bar' },
        presetSel,
        el('button', {
          type: 'button',
          class: 'chip',
          title: 'Save current Main & Amp Global EQ as a reusable venue preset',
          onclick: () => {
            const cur = presets.find((p) => p.id === selectedPresetId);
            presetDraft = cur?.name ?? '';
            savingPreset = true;
            render();
          },
        }, 'Save…'),
        delBtn);
    }

    pop.replaceChildren(
      el('div', { class: 'pop-head' },
        el('div', { class: 'seg' },
          el('button', { class: target === 'main' ? 'active' : '', onclick: () => { target = 'main'; render(); } }, `Main Out${data.main.on ? ' ●' : ''}`),
          el('button', { class: target === 'amp' ? 'active' : '', onclick: () => { target = 'amp'; render(); } }, `Amp Out${data.amp.on ? ' ●' : ''}`)),
        el('div', { class: 'chip-row' },
          el('button', {
            type: 'button',
            class: `seq-switch ${eq.on ? 'on' : ''}`,
            role: 'switch',
            'aria-checked': String(!!eq.on),
            'aria-label': 'Toggle Global EQ',
            onclick: () => send({ props: { On: !eq.on } }),
          }),
          el('button', { class: 'chip', title: 'Reset bands to flat', onclick: () => send({ reset: true }) }, 'Reset'))),
      presetBar,
      curveWrap,
      el('label', { class: 'sl-row' }, el('span', { class: 'label' }, 'Master'), masterInp, masterOut),
      bands);
  }

  registerPopover(pop, button, load);
  load();

  return {
    reload: load,
    onChange(path, prop, value) {
      const key = path === '/Evil/Engine/GlobalEQMain' ? 'main' : path === '/Evil/Engine/GlobalEQAmp' ? 'amp' : null;
      if (!key) return;
      if (data?.[key] && prop === 'On') { data[key].on = !!value; updateBtn(); }
      if (data?.[key] && prop === 'Curve' && Array.isArray(value)) {
        data[key].curve = value;
        if (!pop.hidden && target === key) {
          const box = pop.querySelector('.eq-curve');
          if (box) box.innerHTML = eqCurveSvg(value, data[key].on);
        }
        return;
      }
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(load, 180);
    },
  };
}

// ---- 3d. Mic / Vocal Dry Out Panel (shown automatically when unit hasVocals) ------------
export function initMicPanel({ button, toast }) {
  const wrap = button.parentElement;
  const pop = el('div', { class: 'popover mic-pop', hidden: '' });
  wrap.append(pop);

  let data = null;
  let target = 'mic'; // 'mic' | 'dryOut'
  let reloadTimer = null;
  let interacting = false;
  let pendingRender = false;
  const isMicEditing = () => {
    const ae = document.activeElement;
    return interacting || !!(ae && pop.contains(ae) && ae.tagName === 'SELECT');
  };
  pop.addEventListener('pointerdown', (e) => { if (e.target.closest('input, select')) interacting = true; });
  const endMicInteract = () => {
    if (!interacting) return;
    interacting = false;
    if (pendingRender && !pop.hidden && !isMicEditing()) { pendingRender = false; render(); }
  };
  window.addEventListener('pointerup', endMicInteract);
  window.addEventListener('pointercancel', endMicInteract);
  pop.addEventListener('focusout', () => {
    setTimeout(() => { if (pendingRender && !pop.hidden && !isMicEditing()) { pendingRender = false; render(); } }, 0);
  });

  const updateBtn = () => {
    const avail = !!data?.available;
    wrap.hidden = !avail;
    if (!avail) { pop.hidden = true; return; }
    const anyOn = !!(data.mic?.on || data.dryOut?.on);
    button.classList.toggle('playing', anyOn);
    button.title = anyOn
      ? `Mic channel active (${[data.mic.on && 'Mic In', data.dryOut.on && 'Dry Out'].filter(Boolean).join(' + ')})`
      : 'Mic Input & Vocal Dry Out';
  };

  async function load() {
    try {
      const r = await fetch('/api/mic');
      if (!r.ok) return;
      data = await r.json();
      updateBtn();
      if (!pop.hidden) {
        if (isMicEditing()) pendingRender = true;
        else render();
      }
    } catch {}
  }

  async function send(body) {
    try {
      data = await post('/api/mic', { target, ...body });
      updateBtn();
      if (!pop.hidden) render();
    } catch (e) { toast?.(e.message); }
  }

  function render() {
    const ch = data?.[target];
    if (!data?.available || !ch) {
      pop.replaceChildren(el('div', { class: 'pop-empty' }, 'Mic controls unavailable on this unit.'));
      return;
    }

    const dynParams = ch.params.filter((p) => !p.key.startsWith('EQ'));
    const eqParams = ch.params.filter((p) => p.key.startsWith('EQ'));

    const slider = (p) => {
      const out = el('span', { class: 'sl-val' }, fmtEq(p.format, eqReal(p, p.value)));
      const inp = el('input', { type: 'range', min: '0', max: '1', step: '0.002', value: String(p.value) });
      inp.addEventListener('input', () => { out.textContent = fmtEq(p.format, eqReal(p, +inp.value)); });
      inp.addEventListener('change', () => send({ props: { [p.key]: +inp.value } }));
      inp.addEventListener('dblclick', () => { if (typeof p.def === 'number') send({ props: { [p.key]: p.def } }); });
      return el('label', { class: 'sl-row mic-sl' }, el('span', { class: 'label' }, p.label), inp, out);
    };

    let presetRow = null;
    if (target === 'dryOut' && ch.presets?.length) {
      const sel = el('select', { class: 'preset-select', onchange: () => sel.value && send({ preset: sel.value }) },
        el('option', { value: '' }, ch.preset ? `Preset: ${ch.preset}` : 'Load Dry Out preset…'),
        ...ch.presets.map((p) => { const o = el('option', { value: p }, p); if (p === ch.preset) o.selected = true; return o; }));
      presetRow = el('div', { class: 'mic-preset' }, el('span', { class: 'label' }, 'Preset'), sel);
    }

    pop.replaceChildren(...[
      el('div', { class: 'pop-head' },
        el('div', { class: 'seg' },
          el('button', { class: target === 'mic' ? 'active' : '', onclick: () => { target = 'mic'; render(); } }, `Mic Input${data.mic.on ? ' ●' : ''}`),
          el('button', { class: target === 'dryOut' ? 'active' : '', onclick: () => { target = 'dryOut'; render(); } }, `Dry Out${data.dryOut.on ? ' ●' : ''}`)),
        el('button', {
          type: 'button',
          class: `seq-switch ${ch.on ? 'on' : ''}`,
          role: 'switch',
          'aria-checked': String(!!ch.on),
          'aria-label': target === 'mic' ? 'Toggle Mic Input' : 'Toggle Dry Out',
          onclick: () => send({ props: { On: !ch.on } }),
        })),
      presetRow,
      el('div', { class: 'mic-group' }, ...dynParams.map(slider)),
      el('div', { class: 'pop-section' },
        el('div', { class: 'pop-head' },
          el('span', { class: 'label' }, 'Channel EQ'),
          el('button', {
            type: 'button',
            class: `seq-switch ${ch.eqOn ? 'on' : ''}`,
            role: 'switch',
            'aria-checked': String(!!ch.eqOn),
            'aria-label': 'Toggle Channel EQ',
            onclick: () => send({ props: { EQOn: !ch.eqOn } }),
          })),
        el('div', { class: 'mic-group' }, ...eqParams.map(slider))),
    ].filter(Boolean));
  }

  registerPopover(pop, button, load);
  load();

  return {
    reload: load,
    onChange(path, prop, value) {
      const key = path === '/Evil/Engine/Mic' ? 'mic' : path === '/Evil/Engine/MicDryOut' ? 'dryOut' : null;
      if (!key || !data?.available) return;
      if (prop === 'On' && data[key]) { data[key].on = !!value; updateBtn(); }
      clearTimeout(reloadTimer);
      reloadTimer = setTimeout(load, 180);
    },
  };
}

