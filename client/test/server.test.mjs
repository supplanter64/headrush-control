import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs/promises';
import os from 'node:os';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');

function createMockCoreUnit() {
  const calls = [];
  const fsProps = {
    ExtAmpTip: false, ExtAmpRing: false, ExtAmpBoth: false,
    LastScene: -1, LastSceneState: 0,
  };
  const fsMeta = {
    ExtAmpTip: { type: 'boolean' }, ExtAmpRing: { type: 'boolean' }, ExtAmpBoth: { type: 'boolean' },
  };
  for (let i = 1; i <= 10; i++) {
    fsProps[`FootSwitchOn${i}`] = i === 1;
    fsProps[`FootSwitchText${i}`] = `SW ${i}`;
    fsProps[`UserFootSwitchText${i}`] = '';
    fsProps[`FootSwitchColour${i}`] = 1;
    fsProps[`ModeNew${i}`] = i === 2 ? 2 : i === 3 ? 1 : 0;
    fsProps[`Module${i}`] = i === 1 || i === 3 ? 'Anxiety OD' : 'Unassigned';
    fsProps[`ModuleList${i}`] = ['Unassigned', 'Anxiety OD', 'Neural Amp Modeler'];
    fsProps[`Operation${i}`] = i === 1 || i === 3 ? 'On' : '';
    if (i === 2) {
      fsProps.Scene2_2_Effect = 'Neural Amp Modeler';
      fsProps.Scene2_2_Mode = 1;
      fsProps.Scene2Slot2Preset = 'No Preset';
    }
    fsProps[`SceneActive${i}`] = false;
    fsProps[`SceneState${i}`] = 0;
    fsProps[`SceneNumberOfStates${i}`] = 1;
    fsProps[`MacroColour${i}`] = 1;
    fsProps[`State2MacroColour${i}`] = 2;
    fsMeta[`FootSwitchOn${i}`] = { type: 'boolean' };
    fsMeta[`ModeNew${i}`] = { type: 'integer', minimum: 0, maximum: 2 };
    fsMeta[`MacroColour${i}`] = { type: 'integer', minimum: 0, maximum: 13 };
    fsMeta[`State2MacroColour${i}`] = { type: 'integer', minimum: 0, maximum: 13 };
    fsMeta[`SceneNumberOfStates${i}`] = { type: 'integer', minimum: 1, maximum: 2 };
    fsMeta[`SceneActive${i}`] = { type: 'boolean' };
  }

  const objects = {
    '/Evil/API/Rigs': {
      meta: { properties: { loadedColor: { type: 'integer', minimum: 1, maximum: 13 } } },
      value: {
        product: 'HV01', hasVocals: true, hasExtAmp: true, hasAltOut: true, hasSeperateOutput: true, hasSongView: false,
        loadedID: 'rig-1', loadedSrID: 'sr-1', loadedName: 'Mock Rig', loadedColor: 2, loadedProgMIDICC: -1, dirty: false,
        RigIds: ['rig-1'], RigSrIds: ['sr-1'], RigNames: ['Mock Rig'], RigColors: [2],
        AllRigIds: ['rig-1'], AllRigNames: ['Mock Rig'], AllRigColors: [2],
      },
    },
    '/Evil/API/Setlists': {
      meta: { properties: {} },
      value: { SetlistIds: ['sl-1'], SetlistNames: ['USER'], SetlistCounts: [1], loadedID: 'sl-1', loadedName: 'USER' },
    },
    '/Evil/API/Blocks': {
      meta: { properties: {} },
      value: {
        ModuleTypes: ['Empty Slot', 'Anxiety OD', 'Neural Amp Modeler', 'Anxiety OD 2'],
        BlockSelectorCategories: ['Overdrive', 'Clone'],
        BlockSelectorCategoriesForDisplay: ['Overdrive', 'Clone'],
      },
    },
    '/Evil/Engine/CPUMeter': {
      meta: { properties: { CPUTimeSmoothed: { type: 'number', minimum: 0, maximum: 200, 'x-options': { format: '%.0f %%' } } } },
      value: { CPUTimeSmoothed: 0.25 },
    },
    '/Evil/Engine/Tempo': {
      meta: { properties: { Tempo: { type: 'number', minimum: 30, maximum: 240, 'x-options': { format: '%.2f BPM' } } } },
      value: { Tempo: 0.4285714 },
    },
    '/Evil/Engine/Patch/Chain': {
      meta: {
        properties: {
          Routing: { type: 'integer', minimum: 0, maximum: 9 },
          ...Object.fromEntries(Array.from({ length: 14 }, (_, i) => [`ModuleType${i + 1}`, { type: 'integer', minimum: 0, maximum: 10 }])),
          CanDouble1: { type: 'boolean' },
          CanDouble2: { type: 'boolean' },
          DoubleSwitch: { type: 'boolean', 'x-options': { strings: ['A', 'B'] } },
        },
      },
      value: {
        Routing: 0, ModuleType1: 1, ModuleType2: 2, CanDouble1: false, CanDouble2: true, DoubleSwitch: false,
        ...Object.fromEntries(Array.from({ length: 12 }, (_, i) => [`ModuleType${i + 3}`, 0])),
      },
    },
    '/Evil/Engine/Patch/Rig': {
      meta: { properties: { ExtAmp: { type: 'integer', minimum: 0, maximum: 3, 'x-options': { strings: ['None', 'Tip', 'Ring', 'Both'] } }, MIDIOut: { type: 'string' } } },
      value: { ExtAmp: 0, MIDIOut: '--' },
    },
    '/Evil/Engine/Patch/Anxiety_OD': {
      meta: { properties: { On: { type: 'boolean' }, Drive: { type: 'number', minimum: 0, maximum: 100, 'x-options': { format: '%.0f %%', default: 0.5 } }, PresetName: { type: 'string' } } },
      value: { On: true, Drive: 0.5, PresetName: '+Default', order: ['Drive'], labels: ['Drive'] },
    },
    '/Evil/Engine/Patch/Anxiety_OD_2': {
      meta: { properties: { On: { type: 'boolean' }, Drive: { type: 'number', minimum: 0, maximum: 100, 'x-options': { format: '%.0f %%', default: 0.5 } }, PresetName: { type: 'string' } } },
      value: { On: true, Drive: 0.5, PresetName: '+Default', order: ['Drive'], labels: ['Drive'] },
    },
    ...Object.fromEntries(['GlobalEQMain', 'GlobalEQAmp'].map((eqName) => [
      `/Evil/Engine/${eqName}`,
      {
        meta: {
          properties: {
            On: { type: 'boolean' },
            MasterGain: { type: 'number', minimum: -12, maximum: 12, 'x-options': { format: '%.1f dB', default: 0.5 } },
            Curve: { type: 'array', readOnly: true },
            ...Object.fromEntries([1, 2, 3, 4].flatMap((b) => [
              [`Freq${b}`, { type: 'number', minimum: 20, maximum: 20000, 'x-options': { format: '%.0f Hz', normalizeAlgo: 6, default: 0.5 } }],
              [`Gain${b}`, { type: 'number', minimum: -18, maximum: 18, 'x-options': { format: '%.1f dB', default: 0.5 } }],
              [`Q${b}`, { type: 'number', minimum: 0.2, maximum: 10, 'x-options': { format: '%.1f', normalizeAlgo: 5, default: 0.2 } }],
              [`Type${b}`, { type: 'boolean', 'x-options': { strings: ['Shelf', 'Cut'], default: false } }],
            ])),
          },
        },
        value: {
          On: eqName === 'GlobalEQMain',
          MasterGain: 0.5,
          Curve: [0.5, 0.5],
          ...Object.fromEntries([1, 2, 3, 4].flatMap((b) => [
            [`Freq${b}`, 0.5], [`Gain${b}`, 0.5], [`Q${b}`, 0.2], [`Type${b}`, false],
          ])),
        },
      },
    ])),
    '/Evil/Engine/Patch/Neural_Amp_Modeler': {
      meta: {
        properties: {
          On: { type: 'boolean' },
          Doubling: { type: 'boolean', 'x-options': { default: false, strings: ['Single', 'Double'] } },
          DoubleMode: { type: 'boolean', 'x-options': { default: false, strings: ['Stereo', 'Switch'] } },
          Input: { type: 'number', minimum: -20, maximum: 20, 'x-options': { format: '% .1f dB', default: 0.5 } },
          Input2: { type: 'number', minimum: -20, maximum: 20, 'x-options': { format: '% .1f dB', default: 0.5 } },
          LoadedClone: { type: 'string', 'x-options': { fileType: 9, startPath: 'Neural Amp Modeler' } },
          LoadedClone2: { type: 'string', 'x-options': { fileType: 9, startPath: 'Neural Amp Modeler' } },
          Width: { type: 'number', minimum: 0, maximum: 100, 'x-options': { format: '%.0f', default: 1 } },
          Balance: { type: 'number', minimum: -100, maximum: 100, 'x-options': { format: '%.0f', default: 0.5 } },
          PresetName: { type: 'string' },
          PresetName2: { type: 'string' },
        },
      },
      value: {
        On: true, Doubling: true, DoubleMode: false, Input: 0.5, Input2: 0.6,
        LoadedClone: 'Neural Amp Modeler/User/Amp.nam', LoadedClone2: '',
        Width: 1, Balance: 0.5, PresetName: '+Default', PresetName2: 'My Custom',
        order: ['Doubling', 'DoubleMode', 'Input', 'LoadedClone', 'Input2', 'LoadedClone2', 'Width', 'Balance'],
        labels: ['', '', 'Input', 'Model File', 'Input', 'Model File', '', ''],
      },
    },
    '/Evil/Engine/FootSwitch': { meta: { properties: fsMeta }, value: fsProps },
    '/Evil/Engine/Pedal1': { meta: { properties: { PedalMode: { type: 'integer', minimum: 0, maximum: 2 }, AutoEngageMode: { type: 'integer', minimum: 0, maximum: 2 }, AutoEngageDelay: { type: 'number', minimum: 0, maximum: 5000 } } }, value: { PedalMode: 1, AutoEngageMode: 0, AutoEngageDelay: 0, Module1: 'Unassigned', Module2: 'Unassigned', Module3: 'Unassigned', Module4: 'Unassigned', ModuleList1: ['Unassigned'], ModuleList2: ['Unassigned'], ModuleList3: ['Unassigned'], ModuleList4: ['Unassigned'] } },
    '/Evil/Engine/Pedal2': { meta: { properties: { AutoEngageMode: { type: 'integer', minimum: 0, maximum: 2 }, AutoEngageDelay: { type: 'number', minimum: 0, maximum: 5000 } } }, value: { AutoEngageMode: 0, AutoEngageDelay: 0, Module1: 'Unassigned', Module2: 'Unassigned', Module3: 'Unassigned', Module4: 'Unassigned', ModuleList1: ['Unassigned'], ModuleList2: ['Unassigned'], ModuleList3: ['Unassigned'], ModuleList4: ['Unassigned'] } },
    '/Evil/Engine/MIDIOutCtrl': {
      meta: {
        properties: Object.fromEntries([1, 2, 3, 4, 5].flatMap((n) => [
          [`Type${n}`, { type: 'integer', minimum: 0, maximum: 4, 'x-options': { strings: ['None', 'Program Change', 'Control Change', 'Note-On', 'Note-Off'] } }],
          [`Chan${n}`, { type: 'integer', minimum: 1, maximum: 16 }],
          [`Val1${n}`, { type: 'integer', minimum: 0, maximum: 127 }],
          [`Val2${n}`, { type: 'integer', minimum: 0, maximum: 127 }],
          [`MSB${n}`, { type: 'integer', minimum: -1, maximum: 127 }],
          [`LSB${n}`, { type: 'integer', minimum: -1, maximum: 127 }],
        ])),
      },
      value: {
        LoadedPreset: '',
        ...Object.fromEntries([1, 2, 3, 4, 5].flatMap((n) => [
          [`Type${n}`, 0], [`Chan${n}`, 1], [`Val1${n}`, 0], [`Val2${n}`, 0], [`MSB${n}`, -1], [`LSB${n}`, -1],
        ])),
      },
    },
    '/Evil/Engine/Settings/Midi': {
      meta: { properties: { Channel: { type: 'integer', minimum: 0, maximum: 16, 'x-options': { strings: ['Omni', ...Array.from({ length: 16 }, (_, i) => String(i + 1))] } }, MIDIThrough: { type: 'boolean' }, MBCIn: { type: 'boolean' }, SendProgramChange: { type: 'boolean' }, ReceiveProgramChange: { type: 'boolean' } } },
      value: { Channel: 0, MIDIThrough: false, MBCIn: false, SendProgramChange: false, ReceiveProgramChange: false, order: ['MIDIThrough', 'Channel'], labels: ['MIDI Thru', 'MIDI Channel'] },
    },
    '/Evil/Engine/Settings/Audio': {
      meta: { properties: { PhantomPower: { type: 'boolean' }, GuitarOutXLR: { type: 'boolean' }, GuitarOutTFS: { type: 'boolean' }, MainOutLevel: { type: 'boolean', 'x-options': { strings: ['Line', 'Amp'] } } } },
      value: { PhantomPower: false, GuitarOutXLR: true, GuitarOutTFS: true, MainOutLevel: false, order: ['PhantomPower', 'GuitarOutXLR', 'GuitarOutTFS', 'MainOutLevel'], labels: ['Mic +48V', 'Output|Guitar|XLR', 'Output|Guitar|1/4"', 'Output Levels|1/4" Level'] },
    },
    '/Evil/Engine/Settings/General': {
      meta: { properties: { ConfirmDirtyFlag: { type: 'boolean' } } },
      value: { ConfirmDirtyFlag: true, order: ['ConfirmDirtyFlag'], labels: ['Confirm Unsaved'] },
    },
    '/Evil/Engine/Settings/ExpressionPedal': {
      meta: { properties: { PedalPolarity: { type: 'boolean', 'x-options': { strings: ['Normal', 'Reverse'] } } } },
      value: { PedalPolarity: false, order: ['PedalPolarity'], labels: ['Pedal Polarity'] },
    },
    '/Evil/Engine/Settings/StorageInfo': {
      meta: { properties: { UsedSpace: { type: 'number' }, UsedSpaceString: { type: 'string' } } },
      value: { UsedSpace: 0.25, UsedSpaceString: '1.25 GB used of 5.00 GB' },
    },
  };

  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      res.setHeader('Content-Type', 'application/json');
      if (req.url === '/api/v1/subtree') {
        return res.end(JSON.stringify(objects));
      }
      if (req.url.startsWith('/api/v1/object-meta')) {
        const p = req.url.slice('/api/v1/object-meta'.length);
        if (!objects[p]) { res.statusCode = 404; return res.end('{}'); }
        return res.end(JSON.stringify(objects[p].meta));
      }
      if (req.url.startsWith('/api/v1/object-properties')) {
        const p = req.url.slice('/api/v1/object-properties'.length);
        if (!objects[p]) { res.statusCode = 404; return res.end('{}'); }
        if (req.method === 'PUT') {
          const patch = JSON.parse(body);
          Object.assign(objects[p].value, patch);
          calls.push({ kind: 'put', path: p, patch });
          return res.end(JSON.stringify({ ok: true }));
        }
        return res.end(JSON.stringify(objects[p].value));
      }
      if (req.url.startsWith('/api/v1/object-method')) {
        const rest = req.url.slice('/api/v1/object-method'.length);
        const lastSlash = rest.lastIndexOf('/');
        const p = rest.slice(0, lastSlash);
        const method = rest.slice(lastSlash + 1);
        const args = JSON.parse(body || '{}').arguments ?? [];
        calls.push({ kind: 'call', path: p, method, args });
        let ret = true;
        if (method === 'categoryOfBlock') ret = args[0] === 'Anxiety OD' ? 'Overdrive' : 'Clone';
        else if (method === 'categoryBlocks') ret = args[0] === 'Overdrive' ? ['Anxiety OD'] : ['Neural Amp Modeler'];
        else if (method === 'blockPresets') ret = ['+Default', 'My Custom'];
        else if (method === 'serializeBlock') ret = JSON.stringify({ data: { [args[0]]: {} } });
        else if (method === 'ls') ret = args[1] === 0 ? ['User'] : ['Amp.nam'];
        else if (method === 'presets') ret = ['Lead PC'];
        else if (method === 'operationList') ret = ['On'];
        else if (method === 'operationEnableList') ret = [true];
        else if (method === 'paramList') ret = [];
        else if (method === 'getSetlist') ret = JSON.stringify({ id: args[0], name: 'USER', rigs: ['rig-1'], rig_names: ['Mock Rig'] });
        return res.end(JSON.stringify({ methodReturnValue: ret }));
      }
      res.statusCode = 404;
      res.end('{}');
    });
  });

  return { server, calls, objects };
}

describe('Bridge server API & validation paths', () => {
  let mock;
  let bridgeProc;
  let baseUrl;
  let tempDataDir;

  before(async () => {
    tempDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hr-test-'));
    mock = createMockCoreUnit();
    await new Promise((r) => mock.server.listen(0, '127.0.0.1', r));
    const mockPort = mock.server.address().port;
    const bridgePort = 18787 + Math.floor(Math.random() * 500);
    baseUrl = `http://127.0.0.1:${bridgePort}`;

    bridgeProc = spawn(process.execPath, [path.join(ROOT, 'client/server.mjs')], {
      env: { ...process.env, PORT: String(bridgePort), BIND: '127.0.0.1', HR_HOST: `127.0.0.1:${mockPort}`, HR_DATA_DIR: tempDataDir },
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('bridge startup timeout')), 5000);
      bridgeProc.stdout.on('data', (chunk) => {
        if (String(chunk).includes(`http://localhost:${bridgePort}`)) { clearTimeout(timer); resolve(); }
      });
      bridgeProc.on('exit', (code) => { clearTimeout(timer); reject(new Error(`bridge exited ${code}`)); });
    });
  });

  after(async () => {
    bridgeProc?.kill('SIGTERM');
    await new Promise((r) => mock.server.close(r));
    if (tempDataDir) await fs.rm(tempDataDir, { recursive: true, force: true });
  });

  const api = async (p, body) => {
    const r = await fetch(`${baseUrl}${p}`, body === undefined ? undefined : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    return { status: r.status, json: await r.json().catch(() => null) };
  };

  it('detects HeadRush Core capabilities and 10 footswitches dynamically', async () => {
    const st = await api('/api/state');
    assert.equal(st.status, 200);
    assert.equal(st.json.capabilities.modelName, 'HeadRush Core');
    assert.equal(st.json.capabilities.footswitches, 10);
    assert.equal(st.json.capabilities.banks, 2);
    assert.equal(st.json.capabilities.hasVocals, true);
    assert.equal(st.json.capabilities.hasExtAmp, true);

    const fs = await api('/api/footswitches');
    assert.equal(fs.status, 200);
    assert.equal(fs.json.length, 10);
    assert.equal(fs.json[0].bank, 'A');
    assert.equal(fs.json[9].bank, 'B');
  });

  it('enforces write allowlist and typed parameter validation on /api/set', async () => {
    const blocked = await api('/api/set', { path: '/Evil/Engine/Patch/Chain', props: { Routing: 1 } });
    assert.equal(blocked.status, 403);

    const badType = await api('/api/set', { path: '/Evil/Engine/Patch/Anxiety_OD', props: { Drive: 'bad' } });
    assert.equal(badType.status, 400);

    const ok = await api('/api/set', { path: '/Evil/Engine/Patch/Anxiety_OD', props: { Drive: 0.8 } });
    assert.equal(ok.status, 200);
    const rigs = await api('/api/rigs');
    assert.equal(rigs.json.edited, true);
  });

  it('protects factory (+) presets and validates file paths against traversal', async () => {
    assert.equal((await api('/api/block/preset/save', { name: 'Anxiety OD', preset: '+Factory' })).status, 400);
    assert.equal((await api('/api/block/preset/rename', { name: 'Anxiety OD', oldPreset: '+Default', newPreset: 'X' })).status, 400);
    assert.equal((await api('/api/block/preset/delete', { name: 'Anxiety OD', preset: '+Default' })).status, 400);
    assert.equal((await api('/api/block/preset/save', { name: 'Anxiety OD', preset: 'Custom Lead' })).status, 200);

    assert.equal((await api('/api/files?dir=../../etc&fileType=9')).status, 400);
    assert.equal((await api('/api/files?dir=Rigs&fileType=9')).status, 400);
    const okFiles = await api('/api/files?dir=Neural%20Amp%20Modeler&fileType=9');
    assert.equal(okFiles.status, 200);
    assert.deepEqual(okFiles.json.files, ['Amp.nam']);

    assert.equal((await api('/api/block/file', { path: '/Evil/Engine/Patch/Neural_Amp_Modeler', key: 'LoadedClone', filePath: '../bad.nam' })).status, 400);
    assert.equal((await api('/api/block/file', { path: '/Evil/Engine/Patch/Neural_Amp_Modeler', key: 'LoadedClone', filePath: 'Neural Amp Modeler/User/Amp.nam' })).status, 200);
  });

  it('validates 10-switch moveAssignment, Ext Amp, MIDI Out, and rig export/import', async () => {
    assert.equal((await api('/api/assign/footswitch/move', { from: 1, to: 11 })).status, 400);
    const moved = await api('/api/assign/footswitch/move', { from: 2, to: 10 });
    assert.equal(moved.status, 200);
    assert.ok(mock.calls.some((c) => c.method === 'moveAssignment' && c.args[0] === 1 && c.args[1] === 9));

    const ea = await api('/api/extamp', { live: { ExtAmpTip: true }, rigDefault: 2 });
    assert.equal(ea.status, 200);
    assert.equal(ea.json.live.tip, true);
    assert.equal(ea.json.rigDefault, 2);

    const md = await api('/api/midi', { messageProps: { Type1: 1, Chan1: 3, Val11: 42 }, settings: { MIDIThrough: true }, rigMidiOut: 'Lead PC' });
    assert.equal(md.status, 200);
    assert.equal(md.json.messages[0].type, 1);
    assert.equal(md.json.messages[0].chan, 3);
    assert.equal(md.json.messages[0].val1, 42);
    assert.equal(md.json.settings.midiThrough, true);
    assert.equal(md.json.rigMidiOut, 'Lead PC');

    const exp = await api('/api/rig/export');
    assert.equal(exp.status, 200);
    assert.equal(exp.json.format, 'headrush-rig-snapshot/v1');
    assert.equal((await api('/api/rig/import', { snapshot: { format: 'wrong' } })).status, 400);

    const gs = await api('/api/settings');
    assert.equal(gs.status, 200);
    assert.equal(gs.json.storage.text, '1.25 GB used of 5.00 GB');
    assert.ok(gs.json.sections.audio.controls.some((c) => c.key === 'GuitarOutXLR' && c.group === 'Output' && c.row === 'Guitar' && c.label === 'XLR'));
    assert.equal((await api('/api/settings', { section: 'nope', props: { x: 1 } })).status, 400);
    assert.equal((await api('/api/settings', { section: 'audio', props: { PhantomPower: 'yes' } })).status, 400);
    const gsUp = await api('/api/settings', { section: 'audio', props: { PhantomPower: true } });
    assert.equal(gsUp.status, 200);
    assert.equal(gsUp.json.sections.audio.controls.find((c) => c.key === 'PhantomPower').value, true);
  });

  it('serves PWA manifest/icons and live API schema diff endpoints', async () => {
    const manifest = await fetch(`${baseUrl}/manifest.webmanifest`);
    assert.equal(manifest.status, 200);
    assert.match(manifest.headers.get('content-type') ?? '', /manifest\+json/);
    const mJson = await manifest.json();
    assert.equal(mJson.display, 'standalone');
    assert.equal(mJson.name, 'HeadRush Control');

    const icon = await fetch(`${baseUrl}/apple-touch-icon.png`);
    assert.equal(icon.status, 200);
    assert.equal(icon.headers.get('content-type'), 'image/png');
    assert.ok((await icon.arrayBuffer()).byteLength > 200);

    const diff = await api('/api/schema/diff');
    assert.equal(diff.status, 200);
    assert.equal(diff.json.unit.product, 'HV01');
    assert.equal(diff.json.baseline.file, 'docs/api-core.json');
    assert.equal(diff.json.baseline.found, true);
    assert.equal(typeof diff.json.diff.hasChanges, 'boolean');

    const live = await fetch(`${baseUrl}/api/schema/live`);
    assert.equal(live.status, 200);
    assert.match(live.headers.get('content-disposition') ?? '', /api-core\.json/);
    const liveJson = await live.json();
    assert.equal(liveJson.unit.product, 'HV01');
    assert.equal(liveJson.objects['/Evil/API/Rigs'] !== undefined, true);

    const status = await api('/api/status');
    assert.equal(status.status, 200);
    assert.ok(Array.isArray(status.json.units));

    const classicHtml = await fetch(`${baseUrl}/classic`);
    assert.equal(classicHtml.status, 200);
    assert.match(classicHtml.headers.get('content-type') ?? '', /text\/html/);
    assert.match(await classicHtml.text(), /HeadRush Classic/);

    // Default landing page preference API & root redirect
    const prefs0 = await api('/api/ui-prefs');
    assert.equal(prefs0.status, 200);
    assert.equal(prefs0.json.defaultView, 'advanced');

    const badPref = await api('/api/ui-prefs', { defaultView: 'bogus' });
    assert.equal(badPref.status, 400);

    const setBasic = await api('/api/ui-prefs', { defaultView: 'basic' });
    assert.equal(setBasic.status, 200);
    assert.equal(setBasic.json.defaultView, 'basic');
    const basicRedir = await fetch(`${baseUrl}/`, { redirect: 'manual' });
    assert.equal(basicRedir.status, 302);
    assert.equal(basicRedir.headers.get('location'), '/basic');

    const setClassic = await api('/api/ui-prefs', { defaultView: 'classic' });
    assert.equal(setClassic.status, 200);
    assert.equal(setClassic.json.defaultView, 'classic');

    const rootRedir = await fetch(`${baseUrl}/`, { redirect: 'manual' });
    assert.equal(rootRedir.status, 302);
    assert.equal(rootRedir.headers.get('location'), '/classic');

    for (const p of ['/advanced', '/basic', '/studio']) {
      const r = await fetch(`${baseUrl}${p}`);
      assert.equal(r.status, 200, `${p} should return 200`);
      assert.match(await r.text(), /HeadRush Control/);
    }

    // Legacy 'studio' normalizes to 'advanced' and root serves 200
    const setLegacy = await api('/api/ui-prefs', { defaultView: 'studio' });
    assert.equal(setLegacy.status, 200);
    assert.equal(setLegacy.json.defaultView, 'advanced');
    const rootOk = await fetch(`${baseUrl}/`, { redirect: 'manual' });
    assert.equal(rootOk.status, 200);
  });

  it('transfers a rig cleanly from Core to a second mock Flex Prime unit, handling vocal routing fallback', async () => {
    // Create a second mock unit simulating a non-vocal Flex Prime (HG12) missing Neural Amp Modeler.
    const destState = { routing: 0, slots: Array(14).fill(0), tempo: 0.5, deserialized: [] };
    const destServer = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        res.setHeader('Content-Type', 'application/json');
        if (req.url === '/api/v1/object-meta/Evil/Engine/Patch/Chain') {
          return res.end(JSON.stringify({ properties: { Routing: { type: 'integer', minimum: 0, maximum: 4 } } }));
        }
        if (req.url === '/api/v1/object-meta/Evil/Engine/Tempo') {
          return res.end(JSON.stringify({ properties: { Tempo: { type: 'number', minimum: 30, maximum: 240 } } }));
        }
        if (req.url === '/api/v1/object-meta/Evil/API/Rigs') {
          return res.end(JSON.stringify({ properties: { loadedColor: { type: 'integer', minimum: 1, maximum: 13 } } }));
        }
        if (req.url === '/api/v1/object-meta/Evil/Engine/Patch/Anxiety_OD') {
          return res.end(JSON.stringify({ properties: { On: { type: 'boolean' } } }));
        }
        if (req.url === '/api/v1/object-properties/Evil/API/Rigs') {
          if (req.method === 'PUT') return res.end('{"ok":true}');
          return res.end(JSON.stringify({ product: 'HG12', hasVocals: false, loadedColor: 1 }));
        }
        if (req.url === '/api/v1/object-properties/Evil/API/Blocks') {
          return res.end(JSON.stringify({ ModuleTypes: ['Empty Slot', 'Anxiety OD'] }));
        }
        if (req.url === '/api/v1/object-properties/Evil/Engine/Patch/Chain') {
          if (req.method === 'PUT') { destState.routing = JSON.parse(body).Routing; return res.end('{"ok":true}'); }
          return res.end(JSON.stringify({ Routing: destState.routing, ...Object.fromEntries(destState.slots.map((v, i) => [`ModuleType${i + 1}`, v])) }));
        }
        if (req.url === '/api/v1/object-properties/Evil/Engine/Tempo') {
          if (req.method === 'PUT') { destState.tempo = JSON.parse(body).Tempo; return res.end('{"ok":true}'); }
          return res.end(JSON.stringify({ Tempo: destState.tempo }));
        }
        if (req.url === '/api/v1/object-properties/Evil/Engine/Patch/Anxiety_OD') {
          return res.end('{"ok":true}');
        }
        if (req.url === '/api/v1/object-method/Evil/Engine/Patch/Chain/setModuleTypeInternal') {
          const [slot, idx] = JSON.parse(body).arguments;
          destState.slots[slot] = idx;
          return res.end(JSON.stringify({ methodReturnValue: true }));
        }
        if (req.url === '/api/v1/object-method/Evil/API/Blocks/deserializeBlock') {
          destState.deserialized.push(JSON.parse(body).arguments[0]);
          return res.end(JSON.stringify({ methodReturnValue: true }));
        }
        res.statusCode = 404;
        res.end('{}');
      });
    });
    await new Promise((r) => destServer.listen(0, '127.0.0.1', r));
    const destPort = destServer.address().port;
    try {
      // Simulate Core using Vocal routing 6 before transferring to Flex Prime (non-vocal).
      mock.objects['/Evil/Engine/Patch/Chain'].value.Routing = 6;
      const res = await api('/api/rig/transfer', { targetHost: `127.0.0.1:${destPort}`, switchToTarget: false });
      assert.equal(res.status, 200);
      assert.equal(res.json.targetModel, 'HeadRush Flex Prime');
      assert.equal(res.json.blocks, 1);
      assert.deepEqual(res.json.skipped, ['Neural Amp Modeler']);
      assert.equal(res.json.warnings.length, 1);
      assert.equal(destState.routing, 0);
      assert.equal(destState.slots[0], 1);
      assert.ok(destState.deserialized.includes('Anxiety OD'));
    } finally {
      mock.objects['/Evil/Engine/Patch/Chain'].value.Routing = 0;
      await new Promise((r) => destServer.close(r));
    }
  });

  it('supports coalesced Undo/Redo, multi-step history jump, and hardware assignment undo', async () => {
    const startH = await api('/api/history');
    assert.equal(startH.status, 200);
    const baseCount = startH.json.cursor;

    // Two rapid edits to the same parameter should coalesce into a single history step
    const origDrive = mock.objects['/Evil/Engine/Patch/Anxiety_OD'].value.Drive;
    await api('/api/set', { path: '/Evil/Engine/Patch/Anxiety_OD', props: { Drive: 0.25 } });
    await api('/api/set', { path: '/Evil/Engine/Patch/Anxiety_OD', props: { Drive: 0.9 } });
    const h1 = await api('/api/history');
    assert.equal(h1.json.cursor, baseCount + 1);
    assert.equal(mock.objects['/Evil/Engine/Patch/Anxiety_OD'].value.Drive, 0.9);

    // Hardware assignment edit (FS 1 label) creates a second distinct step
    await api('/api/assign/footswitch', { n: 1, props: { UserFootSwitchText1: 'Solo Boost' } });
    const h2 = await api('/api/history');
    assert.equal(h2.json.cursor, baseCount + 2);
    assert.equal(mock.objects['/Evil/Engine/FootSwitch'].value.UserFootSwitchText1, 'Solo Boost');

    // Undo FS label edit
    const u1 = await api('/api/history/undo', {});
    assert.equal(u1.status, 200);
    assert.equal(u1.json.direction, 'undo');
    assert.equal(mock.objects['/Evil/Engine/FootSwitch'].value.UserFootSwitchText1, '');

    // Undo coalesced Drive edit -> restores original pre-drag value directly!
    const u2 = await api('/api/history/undo', {});
    assert.equal(u2.status, 200);
    assert.equal(mock.objects['/Evil/Engine/Patch/Anxiety_OD'].value.Drive, origDrive);

    // Jump forward 2 steps at once back to both edits applied
    const j = await api('/api/history/jump', { index: baseCount + 2 });
    assert.equal(j.status, 200);
    assert.equal(j.json.direction, 'redo');
    assert.equal(j.json.applied, 2);
    assert.equal(mock.objects['/Evil/Engine/Patch/Anxiety_OD'].value.Drive, 0.9);
    assert.equal(mock.objects['/Evil/Engine/FootSwitch'].value.UserFootSwitchText1, 'Solo Boost');

    // A/B Compare toggle: jump to saved original (0) and back to edited state!
    const c1 = await api('/api/history/compare', {});
    assert.equal(c1.status, 200);
    assert.equal(c1.json.comparing, true);
    assert.equal(mock.objects['/Evil/Engine/FootSwitch'].value.UserFootSwitchText1, '');
    const c2 = await api('/api/history/compare', {});
    assert.equal(c2.status, 200);
    assert.equal(c2.json.comparing, false);
    assert.equal(mock.objects['/Evil/Engine/FootSwitch'].value.UserFootSwitchText1, 'Solo Boost');
  });

  it('compares rig inventories between two units and batch-syncs missing rigs safely', async () => {
    const savedNames = [];
    const savedSetlists = [];
    const destSlots = Array(14).fill(0);
    const destServer = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => (body += c));
      req.on('end', () => {
        res.setHeader('Content-Type', 'application/json');
        if (req.url === '/api/v1/object-meta/Evil/Engine/Patch/Chain') return res.end(JSON.stringify({ properties: { Routing: { type: 'integer', minimum: 0, maximum: 4 } } }));
        if (req.url === '/api/v1/object-meta/Evil/Engine/Tempo') return res.end(JSON.stringify({ properties: { Tempo: { type: 'number', minimum: 30, maximum: 240 } } }));
        if (req.url === '/api/v1/object-meta/Evil/API/Rigs') return res.end(JSON.stringify({ properties: { loadedColor: { type: 'integer', minimum: 1, maximum: 13 } } }));
        if (req.url === '/api/v1/object-meta/Evil/Engine/Patch/Anxiety_OD') return res.end(JSON.stringify({ properties: { On: { type: 'boolean' } } }));
        if (req.url === '/api/v1/object-properties/Evil/API/Rigs') {
          if (req.method === 'PUT') return res.end('{"ok":true}');
          return res.end(JSON.stringify({
            product: 'HG12', hasVocals: false, hasSongView: false, loadedID: 'fp-1', loadedName: 'Flex Only', loadedColor: 1,
            AllRigIds: ['fp-1', ...savedNames.map((n, i) => `saved-${i}`)],
            AllRigNames: ['Flex Only', ...savedNames],
            AllRigColors: [3, ...savedNames.map(() => 2)],
          }));
        }
        if (req.url === '/api/v1/object-properties/Evil/API/Setlists') {
          return res.end(JSON.stringify({
            SetlistIds: ['dsl-1'], SetlistNames: ['Flex Set'], SetlistCounts: [1], loadedID: 'dsl-1', loadedName: 'Flex Set',
          }));
        }
        if (req.url === '/api/v1/object-properties/Evil/API/Blocks') return res.end(JSON.stringify({ ModuleTypes: ['Empty Slot', 'Anxiety OD'] }));
        if (req.url === '/api/v1/object-properties/Evil/Engine/Patch/Chain') {
          if (req.method === 'PUT') return res.end('{"ok":true}');
          return res.end(JSON.stringify({ Routing: 0, ...Object.fromEntries(destSlots.map((v, i) => [`ModuleType${i + 1}`, v])) }));
        }
        if (req.url === '/api/v1/object-properties/Evil/Engine/Tempo') return res.end(JSON.stringify({ Tempo: 0.5 }));
        if (req.url === '/api/v1/object-properties/Evil/Engine/Patch/Anxiety_OD') return res.end('{"ok":true}');
        if (req.url === '/api/v1/object-method/Evil/Engine/Patch/Chain/setModuleTypeInternal') {
          const [slot, idx] = JSON.parse(body).arguments;
          destSlots[slot] = idx;
          return res.end(JSON.stringify({ methodReturnValue: true }));
        }
        if (req.url === '/api/v1/object-method/Evil/API/Blocks/deserializeBlock') return res.end(JSON.stringify({ methodReturnValue: true }));
        if (req.url === '/api/v1/object-method/Evil/API/Rigs/saveRigAs') {
          savedNames.push(JSON.parse(body).arguments[0]);
          return res.end(JSON.stringify({ methodReturnValue: true }));
        }
        if (req.url === '/api/v1/object-method/Evil/API/Setlists/getSetlist') {
          return res.end(JSON.stringify({ methodReturnValue: JSON.stringify({ id: 'dsl-1', name: 'Flex Set', rigs: ['fp-1'], rig_names: ['Flex Only'] }) }));
        }
        if (req.url === '/api/v1/object-method/Evil/API/Setlists/saveSetlist') {
          const [payloadStr, name] = JSON.parse(body).arguments;
          savedSetlists.push({ name, payload: JSON.parse(payloadStr) });
          return res.end(JSON.stringify({ methodReturnValue: `new-sl-${savedSetlists.length}` }));
        }
        if (req.url === '/api/v1/object-method/Evil/API/FileAccess/ls') {
          const [dir, ft] = JSON.parse(body).arguments;
          if (ft === 0) return res.end(JSON.stringify({ methodReturnValue: dir === 'Impulse Responses' ? ['OwnHammer'] : [] }));
          if (dir === 'Impulse Responses/OwnHammer' && ft === 2) return res.end(JSON.stringify({ methodReturnValue: ['Cab412.wav'] }));
          return res.end(JSON.stringify({ methodReturnValue: [] }));
        }
        res.statusCode = 404;
        res.end('{}');
      });
    });
    await new Promise((r) => destServer.listen(0, '127.0.0.1', r));
    const destPort = destServer.address().port;
    const srcPort = mock.server.address().port;
    try {
      const cmp = await api(`/api/units/compare?a=127.0.0.1:${srcPort}&b=127.0.0.1:${destPort}`);
      assert.equal(cmp.status, 200);
      assert.equal(cmp.json.unitA.modelName, 'HeadRush Core');
      assert.equal(cmp.json.unitB.modelName, 'HeadRush Flex Prime');
      assert.deepEqual(cmp.json.onlyA.map((r) => r.name), ['Mock Rig']);
      assert.deepEqual(cmp.json.onlyB.map((r) => r.name), ['Flex Only']);
      assert.deepEqual(cmp.json.both, []);

      // Exported snapshot includes file-backed block resources (Neural Amp Modeler)
      const exp = await api('/api/rig/export');
      assert.equal(exp.status, 200);
      assert.ok(exp.json.resources.some((r) => r.block === 'Neural Amp Modeler' && r.filePath === 'Neural Amp Modeler/User/Amp.nam'));

      // Importing snapshot with a missing file flags missingResources
      const impMiss = await api('/api/rig/import', {
        snapshot: {
          ...exp.json,
          resources: [{ block: 'Neural Amp Modeler', key: 'LoadedClone', fileType: 9, startPath: 'Neural Amp Modeler', filePath: 'Neural Amp Modeler/User/MissingAmp.nam' }],
        },
      });
      assert.equal(impMiss.status, 200);
      assert.equal(impMiss.json.missingResources.length, 1);
      assert.equal(impMiss.json.missingResources[0].filePath, 'Neural Amp Modeler/User/MissingAmp.nam');

      // Compare setlists before sync: Core's USER setlist has 1 rig missing on Flex Prime
      const slCmp = await api(`/api/units/setlists?a=127.0.0.1:${srcPort}&b=127.0.0.1:${destPort}`);
      assert.equal(slCmp.status, 200);
      assert.equal(slCmp.json.setlistsA[0].name, 'USER');
      assert.equal(slCmp.json.setlistsA[0].missingOnOtherCount, 1);

      // Sync the setlist from Core -> Flex Prime (auto-copies missing Mock Rig + saves setlist!)
      const slSync = await api('/api/units/sync-setlist', {
        sourceHost: `127.0.0.1:${srcPort}`,
        targetHost: `127.0.0.1:${destPort}`,
        setlistId: 'sl-1',
        copyMissingRigs: true,
      });
      assert.equal(slSync.status, 200);
      assert.equal(slSync.json.ok, true);
      assert.equal(slSync.json.savedSetlistName, 'USER');
      assert.equal(slSync.json.copiedRigs, 1);
      assert.equal(slSync.json.totalRigs, 1);
      assert.deepEqual(savedNames, ['Mock Rig']);
      assert.equal(savedSetlists.length, 1);
      assert.equal(savedSetlists[0].payload.data[0].id, 'saved-0');

      // Resource diff compares NAM/IR/Clones/Reverbs recursively across both units
      const rdiff = await api(`/api/units/resources?a=127.0.0.1:${srcPort}&b=127.0.0.1:${destPort}`);
      assert.equal(rdiff.status, 200);
      assert.ok(rdiff.json.onlyA.some((f) => f.path === 'Neural Amp Modeler/Amp.nam'));
      assert.ok(rdiff.json.onlyB.some((f) => f.path === 'Impulse Responses/OwnHammer/Cab412.wav'));
    } finally {
      await new Promise((r) => destServer.close(r));
    }
  });

  it('exposes Single/Double controls, hides B controls in Single mode, and switches A/B & Side B presets', async () => {
    // Initially Doubling = true (Double Stereo mode)
    const dbl = await api('/api/block?name=Neural%20Amp%20Modeler');
    assert.equal(dbl.status, 200);
    assert.equal(dbl.json.dual.enabled, true);
    assert.equal(dbl.json.dual.canDouble, true);
    assert.equal(dbl.json.dual.mode, false);
    assert.equal(dbl.json.dual.width.key, 'Width');
    assert.equal(dbl.json.dual.balance.key, 'Balance');
    assert.deepEqual(dbl.json.groups.map((g) => g.title), ['A', 'B']);

    // Switch to Single mode (Doubling = false): B group disappears
    const toSingle = await api('/api/set', { path: '/Evil/Engine/Patch/Neural_Amp_Modeler', props: { Doubling: false } });
    assert.equal(toSingle.status, 200);
    const single = await api('/api/block?name=Neural%20Amp%20Modeler');
    assert.equal(single.status, 200);
    assert.equal(single.json.dual.enabled, false);
    assert.deepEqual(single.json.groups.map((g) => g.title), ['Parameters']);
    assert.ok(!single.json.groups[0].controls.some((c) => /2$/.test(c.key)));

    // Switch back to Double + Switch mode, then flip DoubleSwitch to B
    await api('/api/set', { path: '/Evil/Engine/Patch/Neural_Amp_Modeler', props: { Doubling: true } });
    await api('/api/set', { path: '/Evil/Engine/Patch/Neural_Amp_Modeler', props: { DoubleMode: true } });
    const sw = await api('/api/chain/double-switch', { active: true });
    assert.equal(sw.status, 200);
    assert.equal(sw.json.activeSide, 1);
    const afterSw = await api('/api/block?name=Neural%20Amp%20Modeler');
    assert.equal(afterSw.json.dual.mode, true);
    assert.equal(afterSw.json.dual.activeSide, 1);

    // /api/state exposes doubleMode, doubleSwitch, and Side A/B preset names for Performance Mode
    const st = await api('/api/state');
    assert.equal(st.status, 200);
    assert.equal(st.json.doubleSwitch, true);
    const namSlot = st.json.chain.find((s) => s.name === 'Neural Amp Modeler');
    assert.equal(namSlot.doubling, true);
    assert.equal(namSlot.doubleMode, true);
    assert.equal(namSlot.presetA, '+Default');
    assert.equal(namSlot.presetB, 'My Custom');

    // /api/footswitches exposes sceneModules for Scene switches and module for Hold switches
    const fsw = await api('/api/footswitches');
    assert.equal(fsw.status, 200);
    assert.equal(fsw.json[1].mode, 'scene');
    assert.deepEqual(fsw.json[1].sceneModules, ['Neural Amp Modeler']);
    assert.equal(fsw.json[2].mode, 'hold');
    assert.equal(fsw.json[2].module, 'Anxiety OD');

    // Load a preset onto Side B (side: 1)
    mock.calls.length = 0;
    const pB = await api('/api/block/preset', { name: 'Neural Amp Modeler', preset: '+Default', side: 1 });
    assert.equal(pB.status, 200);
    assert.ok(mock.calls.some((c) => c.kind === 'call' && c.method === 'loadBlockPreset' && c.args[2] === 1));
  });

  it('supports cross-rig block Copy/Paste/Duplicate and persistent Global EQ Venue Presets', async () => {
    // Copy slot 1 (Anxiety OD) into bridge clipboard
    const cp = await api('/api/block/copy', { slot: 1 });
    assert.equal(cp.status, 200);
    assert.equal(cp.json.clipboard.name, 'Anxiety OD');
    const cb = await api('/api/block/clipboard');
    assert.equal(cb.json.clipboard.base, 'Anxiety OD');

    // Duplicate slot 1 -> lands in next empty slot (slot 3) as Anxiety OD 2
    const dup = await api('/api/block/duplicate', { slot: 1 });
    assert.equal(dup.status, 200);
    assert.equal(dup.json.slot, 3);
    assert.equal(dup.json.name, 'Anxiety OD 2');

    // Pasting a third instance into slot 4 is rejected with 409
    const third = await api('/api/block/paste', { slot: 4, mode: 'replace' });
    assert.equal(third.status, 409);

    // Pasting over slot 3 (replacing Anxiety OD 2) succeeds cleanly
    const repl = await api('/api/block/paste', { slot: 3, mode: 'replace' });
    assert.equal(repl.status, 200);
    assert.equal(repl.json.name, 'Anxiety OD 2');

    // Clean up slot 3
    await api('/api/slot', { slot: 3, model: null });

    // Save, list, load, and delete Global EQ venue presets
    await api('/api/globaleq', { target: 'main', props: { MasterGain: 0.7, Gain1: 0.65 } });
    const saved = await api('/api/globaleq/presets/save', { name: 'Church FOH' });
    assert.equal(saved.status, 200);
    assert.equal(saved.json.preset.name, 'Church FOH');
    assert.equal(saved.json.presets.length, 1);

    // Change live EQ, then reload saved venue preset and verify MasterGain restored
    await api('/api/globaleq', { target: 'main', props: { MasterGain: 0.2 } });
    const loaded = await api('/api/globaleq/presets/load', { id: saved.json.preset.id });
    assert.equal(loaded.status, 200);
    assert.equal(loaded.json.loadedPreset, 'Church FOH');
    assert.equal(loaded.json.main.masterGain.value, 0.7);
    assert.equal(loaded.json.main.bands[0].gain.value, 0.65);

    const del = await api('/api/globaleq/presets/delete', { id: saved.json.preset.id });
    assert.equal(del.status, 200);
    assert.equal(del.json.presets.length, 0);
  });

  it('exposes hostPower capability in /api/status and guards reboot/poweroff on non-Linux hosts', async () => {
    const st = await api('/api/status');
    assert.equal(st.status, 200);
    assert.equal(typeof st.json.hostPower?.supported, 'boolean');
    assert.equal(st.json.hostPower.supported, process.platform === 'linux');
    assert.equal(typeof st.json.hostPower.hostname, 'string');

    if (process.platform !== 'linux') {
      const rb = await api('/api/system/host/reboot', {});
      assert.equal(rb.status, 400);
      assert.match(rb.json.error, /Linux/i);
      const po = await api('/api/system/host/poweroff', {});
      assert.equal(po.status, 400);
      assert.match(po.json.error, /Linux/i);
    }
  });

  it('supports CRUD and triggering of virtual HeadRush Control (HC) switches via /api/hc-switches*', async () => {
    const init = await api('/api/hc-switches');
    assert.equal(init.status, 200);
    assert.equal(Array.isArray(init.json.switches), true);
    assert.equal(Array.isArray(init.json.chain), true);
    assert.ok(init.json.chain.some((s) => s.name === 'Anxiety OD' && s.path));

    const added = await api('/api/hc-switches/add', { mode: 'toggle', module: 'Anxiety OD', label: 'Lead OD', color: 5 });
    assert.equal(added.status, 200);
    assert.equal(added.json.added.n, 1);
    assert.equal(added.json.switches.length, 1);
    assert.equal(added.json.switches[0].label, 'Lead OD');

    const trig = await api('/api/hc-switches/trigger', { n: 1 });
    assert.equal(trig.status, 200);
    assert.equal(trig.json.ok, true);
    assert.equal(trig.json.mode, 'toggle');

    const upd = await api('/api/hc-switches/update', { n: 1, patch: { mode: 'hold', label: 'Momentary OD' } });
    assert.equal(upd.status, 200);
    assert.equal(upd.json.updated.mode, 'hold');

    const rem = await api('/api/hc-switches/remove', { n: 1 });
    assert.equal(rem.status, 200);
    assert.equal(rem.json.switches.length, 0);
  });
});
