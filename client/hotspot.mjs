// Linux standalone ad-hoc Wi-Fi hotspot fallback (NetworkManager / nmcli).
// Zero external dependencies.
//
// Activates an isolated Wi-Fi Access Point (10.42.0.1/24) IF AND ONLY IF:
//   1. The user explicitly enabled standalone Wi-Fi fallback in hotspot settings, AND
//   2. No normal client Wi-Fi network is connected (or actively connecting) for
//      `fallbackDelaySecs` consecutive seconds.
//
// On non-Linux platforms (macOS / Windows) or hosts without an AP-capable Wi-Fi
// adapter / NetworkManager, probing cleanly reports `supported: false` and never
// touches networking.
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { qrSvg } from './ui/qr.js';

export const HOTSPOT_CON_NAME = 'headrush-hotspot';
export const HOTSPOT_AP_IP = '10.42.0.1';

export const DEFAULT_HOTSPOT_CONFIG = Object.freeze({
  enabled: false,
  ssid: 'HeadRush',
  password: 'headrush',
  fallbackDelaySecs: 20,
  channel: 6,
});

function execFileResult(cmd, args, timeout = 15_000) {
  return new Promise((resolve) => {
    execFile(cmd, args, { timeout, maxBuffer: 1024 * 1024 }, (err, stdout, stderr) => {
      if (!err) {
        resolve({ ok: true, stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), code: 0 });
        return;
      }
      resolve({
        ok: false,
        stdout: String(stdout ?? ''),
        stderr: String(stderr ?? err.message ?? ''),
        code: typeof err.code === 'number' ? err.code : -1,
      });
    });
  });
}

/**
 * Validate and normalize hotspot configuration. Accepts both camelCase and snake_case
 * keys (`fallbackDelaySecs` / `fallback_delay_secs`). Throws a 400 error if a non-empty
 * WPA2 password is shorter than 8 characters.
 */
export function sanitizeHotspotConfig(raw = {}, base = DEFAULT_HOTSPOT_CONFIG) {
  const src = raw && typeof raw === 'object' ? raw : {};
  const enabled = src.enabled !== undefined ? !!src.enabled : !!base.enabled;

  const rawSsid = src.ssid !== undefined ? String(src.ssid) : String(base.ssid ?? DEFAULT_HOTSPOT_CONFIG.ssid);
  const ssid = rawSsid.trim().slice(0, 32) || DEFAULT_HOTSPOT_CONFIG.ssid;

  const rawPass = src.password !== undefined ? String(src.password) : String(base.password ?? '');
  const password = rawPass.trim().slice(0, 63);
  if (password.length > 0 && password.length < 8) {
    throw Object.assign(
      new Error('WPA2 password must be at least 8 characters (or leave blank for an open network)'),
      { status: 400 },
    );
  }

  const rawDelay = src.fallbackDelaySecs ?? src.fallback_delay_secs ?? base.fallbackDelaySecs ?? DEFAULT_HOTSPOT_CONFIG.fallbackDelaySecs;
  const parsedDelay = Number.parseInt(String(rawDelay), 10);
  const fallbackDelaySecs = Number.isFinite(parsedDelay)
    ? Math.max(5, Math.min(300, parsedDelay))
    : DEFAULT_HOTSPOT_CONFIG.fallbackDelaySecs;

  const rawChan = src.channel ?? base.channel ?? DEFAULT_HOTSPOT_CONFIG.channel;
  const parsedChan = Number.parseInt(String(rawChan), 10);
  const channel = [1, 6, 11].includes(parsedChan) ? parsedChan : DEFAULT_HOTSPOT_CONFIG.channel;

  return { enabled, ssid, password, fallbackDelaySecs, channel };
}

/**
 * Escape special characters for standard ZXing `WIFI:` QR payloads.
 */
export function escapeWifiQr(s) {
  let out = '';
  for (const ch of String(s ?? '')) {
    if (ch === '\\' || ch === ';' || ch === ',' || ch === '"' || ch === ':') out += '\\';
    out += ch;
  }
  return out;
}

/**
 * Build a standard iOS/Android camera-scannable `WIFI:` QR string.
 */
export function buildWifiQrPayload(ssid, password) {
  const s = escapeWifiQr(ssid);
  if (!password) return `WIFI:T:nopass;S:${s};;`;
  return `WIFI:T:WPA;S:${s};P:${escapeWifiQr(password)};;`;
}

/**
 * Render an inline SVG QR code for joining the standalone Wi-Fi hotspot.
 * Returns null if the combined SSID + password exceeds the built-in QR generator capacity.
 */
export function renderWifiQrSvg(ssid, password) {
  try {
    return qrSvg(buildWifiQrPayload(ssid, password));
  } catch {
    return null;
  }
}

/**
 * Split a single `nmcli -t` terse line on unescaped `:` into at most `maxParts` fields
 * and unescape `\:` / `\\` inside the final field.
 */
function splitTerseFields(line, maxParts = 4) {
  const parts = [];
  let cur = '';
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '\\' && i + 1 < line.length) {
      cur += line[i + 1];
      i++;
      continue;
    }
    if (ch === ':' && parts.length < maxParts - 1) {
      parts.push(cur);
      cur = '';
      continue;
    }
    cur += ch;
  }
  parts.push(cur);
  return parts;
}

/**
 * Parse `nmcli -t -f DEVICE,TYPE,STATE,CONNECTION dev status` output.
 *
 * Returns one of:
 *   - `{ kind: 'hotspot_active', iface }`
 *   - `{ kind: 'connected_client', iface, connection }`
 *   - `{ kind: 'connecting', iface, connection }`
 *   - `{ kind: 'disconnected', iface }`
 *   - `{ kind: 'no_adapter' }`
 */
export function parseNmcliWifiStatus(output) {
  let firstWifiIface = null;
  let connecting = null;

  for (const rawLine of String(output ?? '').split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const [dev = '', devType = '', rawState = '', rawConn = ''] = splitTerseFields(line, 4);
    if (devType !== 'wifi' || !dev || dev.startsWith('p2p-dev-')) continue;
    if (!firstWifiIface) firstWifiIface = dev;

    const state = rawState.toLowerCase();
    const conn = rawConn === '--' ? '' : rawConn;

    if (state === 'connected') {
      if (conn === HOTSPOT_CON_NAME) {
        return { kind: 'hotspot_active', iface: dev };
      }
      return { kind: 'connected_client', iface: dev, connection: conn || 'Wi-Fi' };
    }
    if (state.startsWith('connecting')) {
      connecting = { kind: 'connecting', iface: dev, connection: conn || 'Wi-Fi' };
    }
  }

  if (connecting) return connecting;
  if (firstWifiIface) return { kind: 'disconnected', iface: firstWifiIface };
  return { kind: 'no_adapter' };
}

export class HotspotManager {
  constructor({
    dataDir,
    getPort = () => 8787,
    onChange = null,
    platform = process.platform,
    execNmcli = null,
    now = () => Date.now(),
    tickMs = 5_000,
    errorBackoffMs = 30_000,
  } = {}) {
    this._configFile = dataDir ? path.join(dataDir, 'hotspot.json') : null;
    this._dataDir = dataDir || null;
    this._getPort = getPort;
    this._onChange = onChange;
    this._platform = platform;
    this._execNmcli = execNmcli;
    this._now = now;
    this._tickMs = tickMs;
    this._errorBackoffMs = errorBackoffMs;
    this._settleMs = (platform === 'linux' && !execNmcli) ? 1500 : 0;

    this._config = { ...DEFAULT_HOTSPOT_CONFIG };
    this._supported = false;
    this._probed = false;
    this._running = false;
    this._timer = null;
    this._tickInFlight = null;
    this._wakeRequested = false;

    this._disconnectedSince = null;
    this._errorBackoffUntil = null;
    this._manualStopCooldownUntil = null;
    this._manualStopRequested = false;
    this._appliedProfile = null; // { ssid, password, channel }

    this._status = {
      supported: false,
      enabled: false,
      active: false,
      state: 'unsupported',
      interface: null,
      connectedWifi: null,
      ssid: this._config.ssid,
      apIp: null,
      apUrl: null,
      performUrl: null,
      wifiQrSvg: renderWifiQrSvg(this._config.ssid, this._config.password),
      countdownSecs: null,
      lastError: null,
    };
  }

  config() {
    return { ...this._config };
  }

  status() {
    return { ...this._status };
  }

  activeApIp() {
    return this._status.active ? this._status.apIp : null;
  }

  async loadConfig() {
    if (!this._configFile) return this.config();
    try {
      const raw = JSON.parse(await fs.readFile(this._configFile, 'utf8'));
      this._config = sanitizeHotspotConfig(raw, DEFAULT_HOTSPOT_CONFIG);
    } catch {
      this._config = { ...DEFAULT_HOTSPOT_CONFIG };
    }
    this._refreshStaticStatusFields();
    return this.config();
  }

  async saveConfig(patch) {
    const next = sanitizeHotspotConfig(patch, this._config);
    if (this._configFile && this._dataDir) {
      await fs.mkdir(this._dataDir, { recursive: true });
      await fs.writeFile(this._configFile, JSON.stringify(next, null, 2) + '\n', 'utf8');
    }
    this._config = next;
    this._errorBackoffUntil = null;
    this._refreshStaticStatusFields();
    this._emitIfChanged(this._status, true);
    if (this._running) {
      this.wake();
    } else if (this._probed && this._supported) {
      await this.tick();
    }
    return { config: this.config(), status: this.status() };
  }

  async requestStopAndRetryWifi() {
    if (!this._supported) {
      throw Object.assign(new Error('Standalone Wi-Fi hotspot is not supported on this host'), { status: 400 });
    }
    this._manualStopRequested = true;
    this._disconnectedSince = null;
    this._errorBackoffUntil = null;
    if (this._running) {
      this.wake();
    } else {
      await this.tick();
    }
    return this.status();
  }

  async _runNmcli(args) {
    if (this._execNmcli) return this._execNmcli(args);
    const first = await execFileResult('nmcli', args);
    if (first.ok) return first;
    const low = `${first.stderr} ${first.stdout}`.toLowerCase();
    if (
      low.includes('not authorized')
      || low.includes('insufficient privileges')
      || low.includes('permission denied')
      || low.includes('polkit')
    ) {
      const retry = await execFileResult('sudo', ['-n', 'nmcli', ...args]);
      if (retry.ok) return retry;
    }
    return first;
  }

  async probeSupport() {
    this._probed = true;
    if (this._platform !== 'linux') {
      this._supported = false;
      this._setStatus({
        supported: false,
        enabled: this._config.enabled,
        active: false,
        state: 'unsupported',
        interface: null,
        connectedWifi: null,
        apIp: null,
        apUrl: null,
        performUrl: null,
        countdownSecs: null,
        lastError: null,
      });
      return false;
    }
    const res = await this._runNmcli(['-t', '-f', 'WIFI-PROPERTIES.AP', 'dev', 'show']);
    this._supported = res.ok && res.stdout.includes('WIFI-PROPERTIES.AP:yes');
    if (!this._supported) {
      this._setStatus({
        supported: false,
        enabled: this._config.enabled,
        active: false,
        state: 'unsupported',
        interface: null,
        connectedWifi: null,
        apIp: null,
        apUrl: null,
        performUrl: null,
        countdownSecs: null,
        lastError: null,
      });
    } else {
      this._setStatus({
        supported: true,
        enabled: this._config.enabled,
        state: this._config.enabled ? 'disabled' : 'disabled',
      });
    }
    return this._supported;
  }

  async _queryWifiStatus() {
    const res = await this._runNmcli(['-t', '-f', 'DEVICE,TYPE,STATE,CONNECTION', 'dev', 'status']);
    if (!res.ok) {
      throw new Error(res.stderr.trim() || 'nmcli dev status failed');
    }
    return parseNmcliWifiStatus(res.stdout);
  }

  async _queryApIp(iface) {
    const res = await this._runNmcli(['-t', '-f', 'IP4.ADDRESS', 'dev', 'show', iface]);
    if (!res.ok) return HOTSPOT_AP_IP;
    for (const rawLine of res.stdout.split(/\r?\n/)) {
      const idx = rawLine.indexOf(':');
      if (idx === -1) continue;
      const val = rawLine.slice(idx + 1).trim();
      const ip = val.split('/')[0].trim();
      if (ip && !ip.startsWith('127.')) return ip;
    }
    return HOTSPOT_AP_IP;
  }

  async _bringUpHotspot(iface, cfg) {
    // Delete any stale profile first so SSID, password, or channel edits always take effect.
    await this._runNmcli(['connection', 'delete', HOTSPOT_CON_NAME]).catch(() => {});

    const addRes = await this._runNmcli([
      'connection', 'add',
      'type', 'wifi',
      'ifname', iface,
      'con-name', HOTSPOT_CON_NAME,
      'autoconnect', 'no',
      'ssid', cfg.ssid,
    ]);
    if (!addRes.ok) {
      throw new Error(`nmcli connection add failed: ${(addRes.stderr || addRes.stdout).trim()}`);
    }

    const modArgs = [
      'connection', 'modify', HOTSPOT_CON_NAME,
      '802-11-wireless.mode', 'ap',
      '802-11-wireless.band', 'bg',
      '802-11-wireless.channel', String(cfg.channel),
      'ipv4.method', 'shared',
      'ipv4.addresses', `${HOTSPOT_AP_IP}/24`,
      'ipv6.method', 'disabled',
    ];
    if (cfg.password) {
      modArgs.push(
        'wifi-sec.key-mgmt', 'wpa-psk',
        'wifi-sec.proto', 'rsn',
        'wifi-sec.pairwise', 'ccmp',
        'wifi-sec.group', 'ccmp',
        'wifi-sec.psk', cfg.password,
      );
    }

    const modRes = await this._runNmcli(modArgs);
    if (!modRes.ok) {
      await this._runNmcli(['connection', 'delete', HOTSPOT_CON_NAME]).catch(() => {});
      throw new Error(`nmcli connection modify failed: ${(modRes.stderr || modRes.stdout).trim()}`);
    }

    const upRes = await this._runNmcli(['connection', 'up', HOTSPOT_CON_NAME]);
    if (!upRes.ok) {
      await this._runNmcli(['connection', 'delete', HOTSPOT_CON_NAME]).catch(() => {});
      throw new Error(`nmcli connection up failed: ${(upRes.stderr || upRes.stdout).trim()}`);
    }

    return this._queryApIp(iface);
  }

  async _listSavedWifiConnections() {
    const res = await this._runNmcli(['-t', '-f', 'NAME,TYPE', 'connection', 'show']).catch(() => null);
    if (!res?.ok) return [];
    const out = [];
    for (const rawLine of String(res.stdout ?? '').split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const idx = line.lastIndexOf(':');
      if (idx <= 0) continue;
      const name = line.slice(0, idx).replace(/\\:/g, ':').replace(/\\\\/g, '\\').trim();
      const type = line.slice(idx + 1).trim().toLowerCase();
      if ((type === '802-11-wireless' || type === 'wifi') && name && name !== HOTSPOT_CON_NAME) {
        out.push(name);
      }
    }
    return out;
  }

  async _tearDownHotspot(iface) {
    await this._runNmcli(['connection', 'down', HOTSPOT_CON_NAME]).catch(() => {});
    await this._runNmcli(['connection', 'delete', HOTSPOT_CON_NAME]).catch(() => {});
    if (iface) {
      // Allow Pi/brcmfmac Wi-Fi drivers to exit AP mode back to STA mode before scanning.
      if (this._settleMs > 0) await new Promise((r) => setTimeout(r, this._settleMs));
      await this._runNmcli(['device', 'wifi', 'rescan', 'ifname', iface]).catch(() => {});
      if (this._settleMs > 0) await new Promise((r) => setTimeout(r, this._settleMs));
      await this._runNmcli(['device', 'connect', iface]).catch(() => {});

      // If autoconnect didn't immediately join a saved network, explicitly try saved Wi-Fi profiles.
      try {
        const after = await this._queryWifiStatus();
        if (after.kind === 'disconnected') {
          const saved = await this._listSavedWifiConnections();
          for (const conName of saved) {
            const up = await this._runNmcli(['connection', 'up', conName]).catch(() => null);
            if (up?.ok) break;
          }
        }
      } catch {}
    }
  }

  _profileMatches(cfg) {
    return !!(
      this._appliedProfile
      && this._appliedProfile.ssid === cfg.ssid
      && this._appliedProfile.password === cfg.password
      && this._appliedProfile.channel === cfg.channel
    );
  }

  _refreshStaticStatusFields() {
    this._status = {
      ...this._status,
      enabled: this._config.enabled,
      ssid: this._config.ssid,
      wifiQrSvg: renderWifiQrSvg(this._config.ssid, this._config.password),
    };
  }

  _setStatus(patch) {
    const next = {
      ...this._status,
      ...patch,
      enabled: this._config.enabled,
      ssid: this._config.ssid,
      wifiQrSvg: renderWifiQrSvg(this._config.ssid, this._config.password),
    };
    this._emitIfChanged(next, false);
  }

  _emitIfChanged(next, force) {
    const changed = force || JSON.stringify(next) !== JSON.stringify(this._status);
    this._status = next;
    if (changed && typeof this._onChange === 'function') {
      try {
        this._onChange(this.status());
      } catch {}
    }
  }

  async tick() {
    if (this._tickInFlight) return this._tickInFlight;
    this._tickInFlight = this._tickBody().finally(() => {
      this._tickInFlight = null;
    });
    return this._tickInFlight;
  }

  async _tickBody() {
    if (!this._probed) await this.probeSupport();
    if (!this._supported) return this.status();

    const cfg = this.config();
    const port = Number(this._getPort?.() ?? 8787) || 8787;

    let wifi;
    try {
      wifi = await this._queryWifiStatus();
    } catch (err) {
      this._setStatus({
        supported: true,
        active: false,
        state: 'error',
        countdownSecs: null,
        lastError: err.message || 'Failed to query Wi-Fi status',
      });
      return this.status();
    }

    // 1. Manual Stop & Retry Wi-Fi takes priority.
    if (this._manualStopRequested) {
      this._manualStopRequested = false;
      this._disconnectedSince = null;
      this._appliedProfile = null;
      this._manualStopCooldownUntil = this._now() + Math.max(cfg.fallbackDelaySecs, 45) * 1000;
      if (wifi.kind === 'hotspot_active') {
        await this._tearDownHotspot(wifi.iface);
        // Re-check status after teardown attempt.
        try { wifi = await this._queryWifiStatus(); } catch {}
      }
      if (wifi.kind === 'connected_client') {
        this._manualStopCooldownUntil = null;
      }
      this._setStatus({
        supported: true,
        active: false,
        state: wifi.kind === 'connected_client' ? 'wifi_connected' : (cfg.enabled ? 'waiting' : 'disabled'),
        interface: wifi.iface ?? null,
        connectedWifi: wifi.kind === 'connected_client' ? wifi.connection : null,
        apIp: null,
        apUrl: null,
        performUrl: null,
        countdownSecs: wifi.kind === 'connected_client' ? null : (cfg.enabled ? Math.max(cfg.fallbackDelaySecs, 45) : null),
        lastError: null,
      });
      return this.status();
    }

    // 2. If feature is disabled, ensure hotspot is torn down and stay inactive.
    if (!cfg.enabled) {
      this._disconnectedSince = null;
      this._errorBackoffUntil = null;
      this._appliedProfile = null;
      if (wifi.kind === 'hotspot_active') {
        await this._tearDownHotspot(wifi.iface);
        try { wifi = await this._queryWifiStatus(); } catch {}
      }
      this._setStatus({
        supported: true,
        active: false,
        state: wifi.kind === 'connected_client' ? 'wifi_connected' : 'disabled',
        interface: wifi.iface ?? null,
        connectedWifi: wifi.kind === 'connected_client' ? wifi.connection : null,
        apIp: null,
        apUrl: null,
        performUrl: null,
        countdownSecs: null,
        lastError: null,
      });
      return this.status();
    }

    // 3. STRICT FALLBACK GUARD: never activate while connected to (or connecting to) normal Wi-Fi.
    if (wifi.kind === 'connected_client' || wifi.kind === 'connecting') {
      this._disconnectedSince = null;
      this._errorBackoffUntil = null;
      this._appliedProfile = null;
      this._setStatus({
        supported: true,
        active: false,
        state: 'wifi_connected',
        interface: wifi.iface,
        connectedWifi: wifi.connection,
        apIp: null,
        apUrl: null,
        performUrl: null,
        countdownSecs: null,
        lastError: null,
      });
      return this.status();
    }

    // 4. Hotspot is already broadcasting.
    if (wifi.kind === 'hotspot_active') {
      this._disconnectedSince = null;
      let apIp;
      if (this._appliedProfile && !this._profileMatches(cfg)) {
        // User edited SSID/password/channel while active — re-apply cleanly.
        try {
          apIp = await this._bringUpHotspot(wifi.iface, cfg);
          this._appliedProfile = { ssid: cfg.ssid, password: cfg.password, channel: cfg.channel };
        } catch (err) {
          this._errorBackoffUntil = this._now() + this._errorBackoffMs;
          this._setStatus({
            supported: true,
            active: false,
            state: 'error',
            interface: wifi.iface,
            connectedWifi: null,
            apIp: null,
            apUrl: null,
            performUrl: null,
            countdownSecs: null,
            lastError: err.message,
          });
          return this.status();
        }
      } else {
        if (!this._appliedProfile) {
          this._appliedProfile = { ssid: cfg.ssid, password: cfg.password, channel: cfg.channel };
        }
        apIp = await this._queryApIp(wifi.iface);
      }

      this._setStatus({
        supported: true,
        active: true,
        state: 'active',
        interface: wifi.iface,
        connectedWifi: null,
        apIp,
        apUrl: `http://${apIp}:${port}`,
        performUrl: `http://${apIp}:${port}/perform`,
        countdownSecs: null,
        lastError: null,
      });
      return this.status();
    }

    // 5. No Wi-Fi adapter present.
    if (wifi.kind === 'no_adapter') {
      this._disconnectedSince = null;
      this._appliedProfile = null;
      this._setStatus({
        supported: true,
        active: false,
        state: 'error',
        interface: null,
        connectedWifi: null,
        apIp: null,
        apUrl: null,
        performUrl: null,
        countdownSecs: null,
        lastError: 'No Wi-Fi adapter found on this host',
      });
      return this.status();
    }

    // 6. Wi-Fi adapter is disconnected and fallback is enabled.
    const now = this._now();
    if (this._errorBackoffUntil && now < this._errorBackoffUntil) {
      return this.status();
    }
    this._errorBackoffUntil = null;

    if (this._manualStopCooldownUntil && now < this._manualStopCooldownUntil) {
      const rem = Math.max(1, Math.ceil((this._manualStopCooldownUntil - now) / 1000));
      this._setStatus({
        supported: true,
        active: false,
        state: 'waiting',
        interface: wifi.iface,
        connectedWifi: null,
        apIp: null,
        apUrl: null,
        performUrl: null,
        countdownSecs: rem,
        lastError: null,
      });
      return this.status();
    }
    this._manualStopCooldownUntil = null;

    if (this._disconnectedSince === null) {
      this._disconnectedSince = now;
    }
    const elapsedSecs = Math.max(0, Math.floor((now - this._disconnectedSince) / 1000));
    if (elapsedSecs < cfg.fallbackDelaySecs) {
      this._setStatus({
        supported: true,
        active: false,
        state: 'waiting',
        interface: wifi.iface,
        connectedWifi: null,
        apIp: null,
        apUrl: null,
        performUrl: null,
        countdownSecs: cfg.fallbackDelaySecs - elapsedSecs,
        lastError: null,
      });
      return this.status();
    }

    // Double-check Wi-Fi is STILL disconnected right before activating the hotspot.
    let recheck;
    try {
      recheck = await this._queryWifiStatus();
    } catch {
      recheck = wifi;
    }
    if (recheck.kind === 'connected_client' || recheck.kind === 'connecting') {
      this._disconnectedSince = null;
      this._setStatus({
        supported: true,
        active: false,
        state: 'wifi_connected',
        interface: recheck.iface,
        connectedWifi: recheck.connection,
        apIp: null,
        apUrl: null,
        performUrl: null,
        countdownSecs: null,
        lastError: null,
      });
      return this.status();
    }

    try {
      const apIp = await this._bringUpHotspot(wifi.iface, cfg);
      this._disconnectedSince = null;
      this._appliedProfile = { ssid: cfg.ssid, password: cfg.password, channel: cfg.channel };
      this._setStatus({
        supported: true,
        active: true,
        state: 'active',
        interface: wifi.iface,
        connectedWifi: null,
        apIp,
        apUrl: `http://${apIp}:${port}`,
        performUrl: `http://${apIp}:${port}/perform`,
        countdownSecs: null,
        lastError: null,
      });
    } catch (err) {
      this._disconnectedSince = null;
      this._appliedProfile = null;
      this._errorBackoffUntil = this._now() + this._errorBackoffMs;
      this._setStatus({
        supported: true,
        active: false,
        state: 'error',
        interface: wifi.iface,
        connectedWifi: null,
        apIp: null,
        apUrl: null,
        performUrl: null,
        countdownSecs: null,
        lastError: err.message,
      });
    }
    return this.status();
  }

  async start() {
    await this.loadConfig();
    await this.probeSupport();
    if (!this._supported) return this.status();
    if (this._running) return this.status();
    this._running = true;
    await this.tick();
    this._scheduleNext(this._tickMs);
    return this.status();
  }

  wake() {
    if (!this._running) return;
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
    if (this._tickInFlight) {
      this._wakeRequested = true;
      return;
    }
    this._scheduleNext(50);
  }

  _scheduleNext(delayMs) {
    if (!this._running) return;
    if (this._timer) clearTimeout(this._timer);
    this._timer = setTimeout(async () => {
      this._timer = null;
      if (!this._running) return;
      try {
        await this.tick();
      } catch {}
      if (!this._running) return;
      const nextDelay = this._wakeRequested ? 50 : this._tickMs;
      this._wakeRequested = false;
      this._scheduleNext(nextDelay);
    }, delayMs);
    this._timer.unref?.();
  }

  stop() {
    this._running = false;
    this._wakeRequested = false;
    if (this._timer) {
      clearTimeout(this._timer);
      this._timer = null;
    }
  }
}
