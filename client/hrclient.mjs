// HeadRush Flex Prime client. Zero dependencies; needs Node 22+ (global fetch + WebSocket).
// Protocol was read from the unit's own web editor bundle:
//   GET  /api/v1/subtree[/path]               -> {path: {meta, value}} for the whole tree
//   GET  /api/v1/object-properties/<path>     -> {prop: value}
//   GET  /api/v1/object-meta/<path>           -> {properties, x-methods, ...}
//   PUT  /api/v1/object-properties/<path>     -> body is a JSON object of {prop: value}
//   POST /api/v1/object-method/<path>/<name>  -> body {"arguments":[...]}, reply {"methodReturnValue":...}
//   ws://host/  pushes {notification: objectAdded|objectRemoved|objectPropertyAdded|
//                       objectPropertyRemoved|propertyValueChanged|webAccessChanged, ...}
import { EventEmitter } from 'node:events';
import dns from 'node:dns/promises';

export const DEFAULT_HOSTS = [
  'headrushflexprime.local',
  'headrushcore.local',
  'headrushprime.local',
];

export class HeadRush extends EventEmitter {
  constructor({ host = process.env.HR_HOST || null, candidates = DEFAULT_HOSTS, timeoutMs = 10000, wsStaleMs = 12000 } = {}) {
    super();
    this.candidates = candidates;
    this.fixedHost = Boolean(host);
    this.host = null;
    this.hostName = null;
    this.base = null;
    this.wsUrl = null;
    this.timeoutMs = timeoutMs;
    this.wsStaleMs = wsStaleMs;
    this.ws = null;
    this.wantWs = false;
    this.retryMs = 1000;
    this.lastError = null;
    this.#retryTimer = null;
    this.#staleTimer = null;
    this.#lastMsgAt = 0;
    this.#discovering = null;
    if (host) this.#setHost(host, host);
  }

  #retryTimer;
  #staleTimer;
  #lastMsgAt;
  #discovering;

  #setHost(host, hostName = host) {
    if (this.host && this.host !== host) this.metaCache?.clear();
    this.host = host;
    this.hostName = hostName;
    this.base = `http://${host}/api/v1`;
    this.wsUrl = `ws://${host}/`;
  }

  status() {
    return {
      connected: this.ws?.readyState === 1,
      host: this.host,
      hostName: this.hostName,
      mode: this.fixedHost ? 'manual' : 'auto',
      candidates: this.candidates,
      lastError: this.lastError,
    };
  }

  // Switch target unit at runtime. Passing null/"" returns to mDNS auto-discovery.
  setTarget(host) {
    const clean = typeof host === 'string' ? host.trim() : '';
    clearTimeout(this.#retryTimer);
    this.#retryTimer = null;
    clearInterval(this.#staleTimer);
    this.#staleTimer = null;
    this.#discovering = null;
    this.retryMs = 1000;
    this.lastError = null;
    this.metaCache?.clear();
    if (clean) {
      this.fixedHost = true;
      this.#setHost(clean, clean);
    } else {
      this.fixedHost = false;
      this.host = null;
      this.hostName = null;
      this.base = null;
      this.wsUrl = null;
    }
    const old = this.ws;
    this.ws = null;
    if (old) {
      old.onopen = old.onmessage = old.onerror = old.onclose = null;
      try { old.close(); } catch {}
    }
    this.emit('host', { host: this.host, hostName: this.hostName, mode: this.fixedHost ? 'manual' : 'auto' });
    return this.wantWs ? this.connect() : this.resolveHost({ refresh: true });
  }

  // Probe one candidate mDNS hostname (IPv4 lookup + HeadRush API check).
  static async #probeCandidate(name, timeoutMs = 2500) {
    const { address } = await dns.lookup(name, { family: 4 });
    const res = await fetch(`http://${address}/api/v1/object-properties/Evil/API/Rigs`, {
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`${name} (${address}) returned HTTP ${res.status}`);
    const rigs = await res.json().catch(() => ({}));
    return { host: address, hostName: name, product: rigs.product || null };
  }

  // Probe candidate mDNS hostnames in parallel; first one that resolves and answers wins.
  static async discover(candidates = DEFAULT_HOSTS, { timeoutMs = 2500 } = {}) {
    try {
      return await Promise.any(candidates.map((name) => HeadRush.#probeCandidate(name, timeoutMs)));
    } catch {
      throw new Error(`no HeadRush unit found (tried ${candidates.join(', ')})`);
    }
  }

  // Scan all candidates and return every reachable unit on the LAN.
  static async discoverAll(candidates = DEFAULT_HOSTS, { timeoutMs = 2500 } = {}) {
    const results = await Promise.allSettled(candidates.map((name) => HeadRush.#probeCandidate(name, timeoutMs)));
    const seen = new Set();
    return results
      .filter((r) => r.status === 'fulfilled' && !seen.has(r.value.host) && seen.add(r.value.host))
      .map((r) => r.value);
  }

  async resolveHost({ refresh = false } = {}) {
    if (this.fixedHost) return this.host;
    if (this.host && !refresh) return this.host;
    if (!this.#discovering) {
      this.#discovering = HeadRush.discover(this.candidates)
        .then(({ host, hostName }) => {
          const changed = this.host !== host || this.hostName !== hostName;
          this.#setHost(host, hostName);
          if (changed) this.emit('host', { host, hostName });
          return host;
        })
        .finally(() => { this.#discovering = null; });
    }
    return this.#discovering;
  }

  async #http(method, endpoint, body) {
    const host = await this.resolveHost();
    const url = `http://${host}/api/v1${endpoint}`;
    let res;
    try {
      res = await fetch(url, {
        method,
        headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
    } catch (e) {
      // If the discovered IP stopped answering (e.g. DHCP change), re-discover next time.
      if (!this.fixedHost && this.host === host) { this.host = null; this.base = null; this.wsUrl = null; }
      throw e;
    }
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${url} -> ${res.status} ${text.slice(0, 200)}`);
    return text ? JSON.parse(text) : null;
  }

  // Paths look like "/Evil/Engine/Tempo".
  subtree(path = '') { return this.#http('GET', `/subtree${path}`); }
  meta(path) { return this.#http('GET', `/object-meta${path}`); }
  get(path) { return this.#http('GET', `/object-properties${path}`); }
  set(path, props) { return this.#http('PUT', `/object-properties${path}`, props); }
  async call(path, method, args = []) {
    const r = await this.#http('POST', `/object-method${path}/${method}`, { arguments: args });
    return r?.methodReturnValue;
  }

  // ---- Typed parameter access -------------------------------------------------------------
  // Raw set() does NOT validate: the unit accepted {"Tone":"abc"} and stored the string.
  // setParams() checks every value against the object's metadata before sending.
  // Number properties are stored normalized 0..1; metadata min/max give the real-unit range.

  async schema(path) {
    this.metaCache ??= new Map();
    if (!this.metaCache.has(path)) this.metaCache.set(path, await this.meta(path));
    return this.metaCache.get(path);
  }

  // Real units <-> normalized. normalizeAlgo 5 is squared (e.g. EQ Q), 6 is exponential (frequencies);
  // everything else is linear.
  static toReal(pm, norm) {
    const { minimum: lo, maximum: hi } = pm;
    const algo = pm['x-options']?.normalizeAlgo;
    if (algo === 6) return lo * Math.pow(hi / lo, norm);
    if (algo === 5) return lo + (hi - lo) * norm * norm;
    return lo + (hi - lo) * norm;
  }
  static toNorm(pm, real) {
    const { minimum: lo, maximum: hi } = pm;
    const algo = pm['x-options']?.normalizeAlgo;
    if (algo === 6) return Math.log(real / lo) / Math.log(hi / lo);
    if (algo === 5) return Math.sqrt(Math.max(0, (real - lo) / (hi - lo)));
    return (real - lo) / (hi - lo);
  }

  // props: {Name: value}. With {real: true}, numbers are given in real units (%, dB, Hz...).
  async setParams(path, props, { real = false } = {}) {
    const m = await this.schema(path);
    const out = {};
    for (const [k, v] of Object.entries(props)) {
      const pm = m.properties?.[k];
      if (!pm) throw new Error(`${path}: unknown property "${k}"`);
      if (pm.type === 'boolean') {
        if (typeof v !== 'boolean') throw new Error(`${path}.${k} must be boolean, got ${JSON.stringify(v)}`);
        out[k] = v;
      } else if (pm.type === 'number') {
        if (typeof v !== 'number' || !Number.isFinite(v)) throw new Error(`${path}.${k} must be a number, got ${JSON.stringify(v)}`);
        const n = real ? HeadRush.toNorm(pm, v) : v;
        out[k] = Math.min(1, Math.max(0, n));
      } else if (pm.type === 'integer') {
        if (!Number.isInteger(v)) throw new Error(`${path}.${k} must be an integer, got ${JSON.stringify(v)}`);
        if (pm.minimum !== undefined && (v < pm.minimum || v > pm.maximum)) throw new Error(`${path}.${k} out of range ${pm.minimum}..${pm.maximum}`);
        out[k] = v;
      } else {
        throw new Error(`${path}.${k}: type "${pm.type}" is not writable through setParams`);
      }
    }
    return this.set(path, out);
  }

  // Read a block's parameters as {name: {norm, real, format}} for numbers, raw value otherwise.
  async readParams(path) {
    const [m, v] = await Promise.all([this.schema(path), this.get(path)]);
    const r = {};
    for (const [k, pm] of Object.entries(m.properties ?? {})) {
      if (pm.type === 'number' && typeof v[k] === 'number' && pm.minimum !== undefined) {
        r[k] = { norm: v[k], real: HeadRush.toReal(pm, v[k]), format: pm['x-options']?.format };
      } else r[k] = v[k];
    }
    return r;
  }

  // ---- Chain and blocks -------------------------------------------------------------------
  static blockPath(name) { return `/Evil/Engine/Patch/${name.replace(/ /g, '_')}`; }

  // The 14 slots of the loaded rig: [{slot, type, name, path}] (name "Empty Slot" when empty).
  async chain() {
    const [c, b] = await Promise.all([this.get('/Evil/Engine/Patch/Chain'), this.get('/Evil/API/Blocks')]);
    return Array.from({ length: 14 }, (_, i) => {
      const type = c[`ModuleType${i + 1}`];
      const name = b.ModuleTypes[type];
      return { slot: i + 1, type, name, path: type === 0 ? null : HeadRush.blockPath(name) };
    });
  }

  setBypass(blockName, on) { return this.setParams(HeadRush.blockPath(blockName), { On: on }); }

  // Real-unit snapshot of one block, the same format as inside .rig files.
  async serializeBlock(blockName) {
    const s = await this.call('/Evil/API/Blocks', 'serializeBlock', [blockName, 0]);
    return s ? JSON.parse(s) : null;
  }
  blockPresets(blockName) { return this.call('/Evil/API/Blocks', 'blockPresets', [blockName]); }
  categoryBlocks(category) { return this.call('/Evil/API/Blocks', 'categoryBlocks', [category, true]); }

  // Convenience wrappers for calls seen in the editor.
  ls(dir = '', files = false) { return this.call('/Evil/API/FileAccess', 'ls', [dir, files ? 1 : 0]); }
  async rigs() {
    const v = await this.get('/Evil/API/Rigs');
    return { loaded: { id: v.loadedID, name: v.loadedName, dirty: v.dirty, color: v.loadedColor },
             all: v.AllRigIds.map((id, i) => ({ id, name: v.AllRigNames[i], color: v.AllRigColors[i] })) };
  }

  #scheduleReconnect() {
    if (!this.wantWs || this.#retryTimer) return;
    const wait = this.retryMs;
    this.retryMs = Math.min(this.retryMs * 2, 15000);
    this.#retryTimer = setTimeout(() => {
      this.#retryTimer = null;
      if (this.wantWs) this.connect().catch(() => {});
    }, wait);
  }

  // Live notifications. Emits 'notification' (raw), plus 'change' {path, prop, value},
  // 'host' {host, hostName}, 'open', 'close', 'error'. Reconnects with backoff until disconnect().
  async connect() {
    this.wantWs = true;
    clearTimeout(this.#retryTimer);
    this.#retryTimer = null;
    try {
      await this.resolveHost({ refresh: !this.host });
    } catch (e) {
      this.lastError = e.message;
      this.emit('error', e);
      this.#scheduleReconnect();
      throw e;
    }
    return new Promise((resolve, reject) => {
      const ws = new WebSocket(this.wsUrl);
      this.ws = ws;
      let opened = false;
      const stopWatchdog = () => {
        clearInterval(this.#staleTimer);
        this.#staleTimer = null;
      };
      const startWatchdog = () => {
        stopWatchdog();
        if (!(this.wsStaleMs > 0)) return;
        this.#lastMsgAt = Date.now();
        // HeadRush units emit CPUMeter updates every ~0.8s while connected; prolonged silence
        // means the TCP socket went half-open (e.g. after macOS sleep/wake or a Wi-Fi roam).
        this.#staleTimer = setInterval(() => {
          if (this.ws !== ws || ws.readyState !== 1) return stopWatchdog();
          if (Date.now() - this.#lastMsgAt > this.wsStaleMs) {
            stopWatchdog();
            this.lastError = 'WebSocket stalled; reconnecting…';
            try { ws.close(); } catch {}
            // Ensure reconnect proceeds even if a half-open socket delays onclose.
            if (this.ws === ws) {
              this.ws = null;
              this.retryMs = 500;
              this.emit('close');
              this.#scheduleReconnect();
            }
          }
        }, Math.min(5000, Math.max(1000, Math.floor(this.wsStaleMs / 2))));
        this.#staleTimer.unref?.();
      };
      ws.onopen = () => {
        opened = true;
        this.retryMs = 1000;
        this.lastError = null;
        startWatchdog();
        this.emit('open');
        resolve();
      };
      ws.onmessage = (e) => {
        this.#lastMsgAt = Date.now();
        let msg;
        try { msg = JSON.parse(String(e.data)); } catch { return this.emit('badmessage', e.data); }
        this.emit('notification', msg);
        // Observed shape: {notification, objectPath, propertyName, propertyValue}
        if (msg.notification === 'propertyValueChanged') {
          this.emit('change', { path: msg.objectPath, prop: msg.propertyName, value: msg.propertyValue });
        }
        if (msg.notification === 'webAccessChanged' && msg.enabled === false) this.disconnect();
      };
      ws.onerror = (e) => {
        const err = e.error ?? new Error(`websocket failed (${this.host})`);
        this.lastError = err.message;
        this.emit('error', err);
        if (!opened) reject(err);
      };
      ws.onclose = () => {
        if (this.ws !== ws) return;
        stopWatchdog();
        this.ws = null;
        if (!this.fixedHost) { this.host = null; this.base = null; this.wsUrl = null; }
        this.emit('close');
        this.#scheduleReconnect();
      };
    });
  }

  disconnect() {
    this.wantWs = false;
    clearTimeout(this.#retryTimer);
    this.#retryTimer = null;
    clearInterval(this.#staleTimer);
    this.#staleTimer = null;
    this.ws?.close();
  }
}
