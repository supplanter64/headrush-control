import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  HOTSPOT_CON_NAME,
  HOTSPOT_AP_IP,
  DEFAULT_HOTSPOT_CONFIG,
  sanitizeHotspotConfig,
  escapeWifiQr,
  buildWifiQrPayload,
  renderWifiQrSvg,
  parseNmcliWifiStatus,
  HotspotManager,
} from '../hotspot.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

describe('hotspot pure helpers', () => {
  it('parses nmcli dev status across all Wi-Fi states', () => {
    assert.deepEqual(
      parseNmcliWifiStatus('eth0:ethernet:connected:Wired\nwlan0:wifi:connected:Studio\\:5G\n'),
      { kind: 'connected_client', iface: 'wlan0', connection: 'Studio:5G' },
    );

    assert.deepEqual(
      parseNmcliWifiStatus(`p2p-dev-wlan0:wifi-p2p:disconnected:--\nwlan0:wifi:connected:${HOTSPOT_CON_NAME}\n`),
      { kind: 'hotspot_active', iface: 'wlan0' },
    );

    assert.deepEqual(
      parseNmcliWifiStatus('wlan0:wifi:connecting (getting IP configuration):VenueWiFi\n'),
      { kind: 'connecting', iface: 'wlan0', connection: 'VenueWiFi' },
    );

    assert.deepEqual(
      parseNmcliWifiStatus('lo:loopback:connected:lo\nwlp2s0:wifi:disconnected:--\n'),
      { kind: 'disconnected', iface: 'wlp2s0' },
    );

    assert.deepEqual(
      parseNmcliWifiStatus('eth0:ethernet:connected:Wired\n'),
      { kind: 'no_adapter' },
    );
  });

  it('validates and clamps hotspot config safely', () => {
    assert.deepEqual(sanitizeHotspotConfig({}), DEFAULT_HOTSPOT_CONFIG);

    const custom = sanitizeHotspotConfig({
      enabled: true,
      ssid: '  My Stage Rig  ',
      password: 'stagepassword',
      fallback_delay_secs: 45,
      channel: 11,
    });
    assert.deepEqual(custom, {
      enabled: true,
      ssid: 'My Stage Rig',
      password: 'stagepassword',
      fallbackDelaySecs: 45,
      channel: 11,
    });

    // Blank password = open network allowed
    assert.equal(sanitizeHotspotConfig({ password: '' }).password, '');

    // Short non-empty WPA2 password rejected with 400
    assert.throws(
      () => sanitizeHotspotConfig({ password: 'short' }),
      (err) => err.status === 400 && /at least 8 characters/.test(err.message),
    );

    // Delay clamped to 5..300 and invalid channel falls back to 6
    assert.equal(sanitizeHotspotConfig({ fallbackDelaySecs: 1 }).fallbackDelaySecs, 5);
    assert.equal(sanitizeHotspotConfig({ fallbackDelaySecs: 999 }).fallbackDelaySecs, 300);
    assert.equal(sanitizeHotspotConfig({ channel: 3 }).channel, 6);
  });

  it('builds and renders properly escaped WIFI QR codes', () => {
    assert.equal(escapeWifiQr('A;B:C\\D,E"F'), 'A\\;B\\:C\\\\D\\,E\\"F');
    assert.equal(buildWifiQrPayload('HeadRush', 'headrush'), 'WIFI:T:WPA;S:HeadRush;P:headrush;;');
    assert.equal(buildWifiQrPayload('Stage;Net', ''), 'WIFI:T:nopass;S:Stage\\;Net;;');
    const svg = renderWifiQrSvg('HeadRush', 'headrush');
    assert.ok(typeof svg === 'string' && svg.startsWith('<svg'));
    // Oversized payload gracefully returns null instead of throwing
    assert.equal(renderWifiQrSvg('A'.repeat(32), 'B'.repeat(90)), null);
  });
});

describe('HotspotManager state machine', () => {
  it('reports unsupported on non-Linux hosts without running nmcli', async () => {
    const calls = [];
    const mgr = new HotspotManager({
      platform: 'darwin',
      execNmcli: async (args) => { calls.push(args); return { ok: true, stdout: '', stderr: '' }; },
    });
    const st = await mgr.start();
    assert.equal(st.supported, false);
    assert.equal(st.state, 'unsupported');
    assert.equal(calls.length, 0);
    mgr.stop();
  });

  it('never activates while connected to normal Wi-Fi, activates only after offline delay, and tears down cleanly', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'hr-hs-test-'));
    try {
      let clock = 1_000_000;
      let wifiMode = 'connected_client'; // connected_client | disconnected | hotspot_active
      const nmcliLog = [];
      const events = [];

      const execNmcli = async (args) => {
        nmcliLog.push(args);
        const key = args.join(' ');
        if (key === '-t -f WIFI-PROPERTIES.AP dev show') {
          return { ok: true, stdout: 'WIFI-PROPERTIES.AP:yes\n', stderr: '' };
        }
        if (key === '-t -f DEVICE,TYPE,STATE,CONNECTION dev status') {
          if (wifiMode === 'connected_client') {
            return { ok: true, stdout: 'wlan0:wifi:connected:HomeStudio\n', stderr: '' };
          }
          if (wifiMode === 'hotspot_active') {
            return { ok: true, stdout: `wlan0:wifi:connected:${HOTSPOT_CON_NAME}\n`, stderr: '' };
          }
          return { ok: true, stdout: 'wlan0:wifi:disconnected:--\n', stderr: '' };
        }
        if (args[0] === 'connection' && args[1] === 'up' && args[2] === HOTSPOT_CON_NAME) {
          wifiMode = 'hotspot_active';
          return { ok: true, stdout: 'Connection successfully activated\n', stderr: '' };
        }
        if (args[0] === 'connection' && args[1] === 'down' && args[2] === HOTSPOT_CON_NAME) {
          wifiMode = 'disconnected';
          return { ok: true, stdout: '', stderr: '' };
        }
        if (key === '-t -f IP4.ADDRESS dev show wlan0') {
          return { ok: true, stdout: `IP4.ADDRESS[1]:${HOTSPOT_AP_IP}/24\n`, stderr: '' };
        }
        return { ok: true, stdout: '', stderr: '' };
      };

      const mgr = new HotspotManager({
        dataDir: dir,
        getPort: () => 8787,
        onChange: (st) => events.push(st),
        platform: 'linux',
        execNmcli,
        now: () => clock,
      });

      await mgr.loadConfig();
      await mgr.probeSupport();

      // 1. Disabled by default -> stays off even if Wi-Fi is disconnected
      wifiMode = 'disconnected';
      let st = await mgr.tick();
      assert.equal(st.supported, true);
      assert.equal(st.active, false);
      assert.equal(st.state, 'disabled');

      // 2. Enable fallback while normal Wi-Fi IS connected -> Standby, NEVER activates
      wifiMode = 'connected_client';
      await mgr.saveConfig({ enabled: true, ssid: 'StageHR', password: 'stagepassword', fallbackDelaySecs: 20, channel: 11 });
      st = mgr.status();
      assert.equal(st.state, 'wifi_connected');
      assert.equal(st.active, false);
      assert.equal(st.connectedWifi, 'HomeStudio');
      clock += 60_000;
      st = await mgr.tick();
      assert.equal(st.state, 'wifi_connected');
      assert.equal(st.active, false);

      // 3. Wi-Fi disconnects -> enters waiting countdown
      wifiMode = 'disconnected';
      st = await mgr.tick();
      assert.equal(st.state, 'waiting');
      assert.equal(st.countdownSecs, 20);
      assert.equal(st.active, false);

      clock += 10_000;
      st = await mgr.tick();
      assert.equal(st.state, 'waiting');
      assert.equal(st.countdownSecs, 10);

      // 4. Delay elapses -> brings up headrush-hotspot with autoconnect=no and 10.42.0.1/24
      clock += 10_000;
      st = await mgr.tick();
      assert.equal(st.state, 'active');
      assert.equal(st.active, true);
      assert.equal(st.apIp, HOTSPOT_AP_IP);
      assert.equal(st.apUrl, `http://${HOTSPOT_AP_IP}:8787`);
      assert.equal(st.performUrl, `http://${HOTSPOT_AP_IP}:8787/perform`);
      assert.ok(nmcliLog.some((a) => a.includes('autoconnect') && a.includes('no') && a.includes('StageHR')));
      assert.ok(nmcliLog.some((a) => a.includes('802-11-wireless.channel') && a.includes('11') && a.includes('10.42.0.1/24')));

      // 5. Manual Stop & Retry Wi-Fi tears down AP and scans Wi-Fi
      await mgr.requestStopAndRetryWifi();
      assert.equal(mgr.status().active, false);
      assert.ok(nmcliLog.some((a) => a[0] === 'connection' && a[1] === 'down' && a[2] === HOTSPOT_CON_NAME));
      assert.ok(nmcliLog.some((a) => a[0] === 'device' && a[1] === 'connect' && a[2] === 'wlan0'));

      // 6. Persisted config reloads on a new HotspotManager instance
      const mgr2 = new HotspotManager({ dataDir: dir, platform: 'linux', execNmcli });
      const reloaded = await mgr2.loadConfig();
      assert.equal(reloaded.enabled, true);
      assert.equal(reloaded.ssid, 'StageHR');
      assert.equal(reloaded.channel, 11);
      assert.ok(events.length > 0);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });
});

describe('Hotspot HTTP endpoints on server.mjs', () => {
  let proc;
  let baseUrl;
  let dataDir;

  before(async () => {
    dataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hr-hs-srv-'));
    proc = spawn(process.execPath, [path.join(ROOT, 'client/server.mjs')], {
      env: {
        ...process.env,
        PORT: '0',
        BIND: '127.0.0.1',
        HR_HOST: '127.0.0.1:1',
        HR_DATA_DIR: dataDir,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    baseUrl = await new Promise((resolve, reject) => {
      let out = '';
      const t = setTimeout(() => reject(new Error(`server startup timeout: ${out}`)), 8000);
      proc.stdout.on('data', (chunk) => {
        out += chunk.toString();
        const m = /http:\/\/localhost:(\d+)/.exec(out);
        if (m) {
          clearTimeout(t);
          resolve(`http://127.0.0.1:${m[1]}`);
        }
      });
      proc.once('exit', (code) => {
        clearTimeout(t);
        reject(new Error(`server exited early (${code}): ${out}`));
      });
    });
  });

  after(async () => {
    if (proc && !proc.killed) {
      proc.kill('SIGTERM');
      await new Promise((r) => proc.once('exit', r));
    }
    if (dataDir) await fs.rm(dataDir, { recursive: true, force: true });
  });

  it('serves hotspot config/status, validates password length, and persists updates', async () => {
    const statusRes = await fetch(`${baseUrl}/api/status`);
    assert.equal(statusRes.status, 200);
    const statusBody = await statusRes.json();
    assert.ok(statusBody.hotspot);
    assert.equal(statusBody.hotspotConfig.ssid, 'HeadRush');
    assert.equal(statusBody.hotspotConfig.enabled, false);

    // Reject short WPA2 password
    const badRes = await fetch(`${baseUrl}/api/network/hotspot/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled: true, ssid: 'GigAP', password: '123' }),
    });
    assert.equal(badRes.status, 400);

    // Save valid config
    const okRes = await fetch(`${baseUrl}/api/network/hotspot/config`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        enabled: true,
        ssid: 'GigHeadRush',
        password: 'rigpassword',
        fallbackDelaySecs: 30,
        channel: 1,
      }),
    });
    assert.equal(okRes.status, 200);
    const saved = await okRes.json();
    assert.equal(saved.config.enabled, true);
    assert.equal(saved.config.ssid, 'GigHeadRush');
    assert.equal(saved.config.fallbackDelaySecs, 30);
    assert.equal(saved.config.channel, 1);
    assert.ok(saved.status.wifiQrSvg?.startsWith('<svg'));

    // Verify GET reflects saved config & file exists in HR_DATA_DIR
    const getRes = await fetch(`${baseUrl}/api/network/hotspot`);
    assert.equal(getRes.status, 200);
    const got = await getRes.json();
    assert.equal(got.config.ssid, 'GigHeadRush');
    const disk = JSON.parse(await fs.readFile(path.join(dataDir, 'hotspot.json'), 'utf8'));
    assert.equal(disk.ssid, 'GigHeadRush');
  });
});
