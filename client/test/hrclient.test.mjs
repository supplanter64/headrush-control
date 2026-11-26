import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { HeadRush } from '../hrclient.mjs';

describe('HeadRush normalization & static helpers', () => {
  it('converts linear (algo 0) values accurately', () => {
    const pm = { minimum: 30, maximum: 240, 'x-options': {} };
    assert.ok(Math.abs(HeadRush.toReal(pm, 0.5) - 135) < 1e-9);
    assert.ok(Math.abs(HeadRush.toNorm(pm, 135) - 0.5) < 1e-9);
  });

  it('converts squared (algo 5, e.g. EQ Q) values accurately', () => {
    const pm = { minimum: 0.1, maximum: 10, 'x-options': { normalizeAlgo: 5 } };
    const norm = HeadRush.toNorm(pm, 0.6);
    assert.ok(Math.abs(norm - Math.sqrt(0.5 / 9.9)) < 1e-9);
    assert.ok(Math.abs(HeadRush.toReal(pm, norm) - 0.6) < 1e-9);
  });

  it('converts exponential (algo 6, e.g. frequencies) values accurately', () => {
    const pm = { minimum: 20, maximum: 20000, 'x-options': { normalizeAlgo: 6 } };
    const norm = HeadRush.toNorm(pm, 2000);
    assert.ok(Math.abs(HeadRush.toReal(pm, norm) - 2000) < 1e-6);
  });

  it('maps block names to Engine Patch paths', () => {
    assert.equal(HeadRush.blockPath('Anxiety OD'), '/Evil/Engine/Patch/Anxiety_OD');
    assert.equal(HeadRush.blockPath('BBD Delay 2'), '/Evil/Engine/Patch/BBD_Delay_2');
  });
});

describe('HeadRush typed setParams & readParams validation', () => {
  let server;
  let hr;
  let lastPut = null;
  const mockProps = { On: true, Gain: 0.5, Freq: 0.5, Mode: 1, PresetName: '+Default' };
  const mockMeta = {
    properties: {
      On: { type: 'boolean' },
      Gain: { type: 'number', minimum: -12, maximum: 12, 'x-options': { format: '%.1f dB' } },
      Freq: { type: 'number', minimum: 20, maximum: 20000, 'x-options': { normalizeAlgo: 6, format: '%.0f Hz' } },
      Mode: { type: 'integer', minimum: 0, maximum: 3 },
      PresetName: { type: 'string' },
    },
  };

  before(async () => {
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        res.setHeader('Content-Type', 'application/json');
        if (req.url === '/api/v1/object-meta/Evil/Engine/Patch/Test_Block') return res.end(JSON.stringify(mockMeta));
        if (req.url === '/api/v1/object-properties/Evil/Engine/Patch/Test_Block') {
          if (req.method === 'PUT') {
            lastPut = JSON.parse(body);
            Object.assign(mockProps, lastPut);
            return res.end(JSON.stringify({ ok: true }));
          }
          return res.end(JSON.stringify(mockProps));
        }
        res.statusCode = 404;
        res.end('{}');
      });
    });
    await new Promise((r) => server.listen(0, '127.0.0.1', r));
    const { port } = server.address();
    hr = new HeadRush({ host: `127.0.0.1:${port}` });
  });

  after(() => new Promise((r) => server.close(r)));

  it('rejects unknown properties, wrong types, out-of-range integers, and string props', async () => {
    const P = '/Evil/Engine/Patch/Test_Block';
    await assert.rejects(() => hr.setParams(P, { Nope: 1 }), /unknown property/);
    await assert.rejects(() => hr.setParams(P, { On: 'yes' }), /must be boolean/);
    await assert.rejects(() => hr.setParams(P, { Gain: 'abc' }), /must be a number/);
    await assert.rejects(() => hr.setParams(P, { Gain: Number.NaN }), /must be a number/);
    await assert.rejects(() => hr.setParams(P, { Mode: 1.5 }), /must be an integer/);
    await assert.rejects(() => hr.setParams(P, { Mode: 5 }), /out of range/);
    await assert.rejects(() => hr.setParams(P, { PresetName: 'x' }), /not writable through setParams/);
  });

  it('clamps normalized numbers to 0..1 and converts real units', async () => {
    const P = '/Evil/Engine/Patch/Test_Block';
    await hr.setParams(P, { Gain: 2.5, Mode: 2, On: false });
    assert.deepEqual(lastPut, { Gain: 1, Mode: 2, On: false });

    await hr.setParams(P, { Gain: 0, Freq: 2000 }, { real: true });
    assert.ok(Math.abs(lastPut.Gain - 0.5) < 1e-9);
    assert.ok(Math.abs(lastPut.Freq - Math.log(2000 / 20) / Math.log(20000 / 20)) < 1e-6);

    const read = await hr.readParams(P);
    assert.equal(read.On, false);
    assert.ok(Math.abs(read.Gain.real - 0) < 1e-6);
    assert.ok(Math.abs(read.Freq.real - 2000) < 1e-3);
  });

  it('reports accurate status() for manual vs auto targets', () => {
    const s = hr.status();
    assert.equal(s.mode, 'manual');
    assert.equal(s.connected, false);
    const autoHr = new HeadRush({ host: null });
    assert.equal(autoHr.status().mode, 'auto');
    assert.equal(autoHr.status().host, null);
  });
});
