import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { HcSwitchStore, sanitizeHcSwitch, normalizeRigSwitches, MAX_HC_SWITCHES } from '../hc-switches.mjs';
import { parseMidiRelease } from '../ui/controls-modal.js';

test('sanitizeHcSwitch & normalizeRigSwitches validate and bound fields', () => {
  const sw = sanitizeHcSwitch({
    n: 99,
    mode: 'invalid',
    label: '  Lead Boost  ',
    color: 5,
    module: 'Anxiety OD',
    sceneStates: 9,
    states: [
      { name: 'Lead', color: 5, slots: [{ slot: 2, action: 1, preset: 'Solo' }, { slot: 3, action: 0, preset: '' }] },
    ],
  });
  assert.equal(sw.n, MAX_HC_SWITCHES);
  assert.equal(sw.mode, 'toggle');
  assert.equal(sw.label, 'Lead Boost');
  assert.equal(sw.sceneStates, 2);
  assert.deepEqual(sw.states[0].slots, [{ slot: 2, action: 1, preset: 'Solo' }]);

  const list = normalizeRigSwitches([{ n: 3 }, { n: 1 }, { n: 3, label: 'dup' }]);
  assert.deepEqual(list.map((s) => s.n), [1, 3]);
});

test('HcSwitchStore persists per rig name, handles rename, and plans toggle/hold/scene triggers', async () => {
  const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hr-hc-test-'));
  try {
    const store = new HcSwitchStore({ dataDir: tmpDir });
    const chain = [
      { slot: 1, name: 'Anxiety OD', path: '/Evil/Engine/Patch/Anxiety_OD', on: false },
      { slot: 2, name: 'Eleven Reverb', path: '/Evil/Engine/Patch/Eleven_Reverb', on: true },
    ];

    // Add HC 1 (Toggle) and HC 2 (Hold) and HC 3 (2-State Scene)
    const hc1 = await store.add('My Rig', { mode: 'toggle', module: 'Anxiety OD', label: 'Drive', color: 4 });
    assert.equal(hc1.n, 1);
    const hc2 = await store.add('My Rig', { mode: 'hold', module: 'Eleven Reverb', label: 'Wash', color: 8 });
    assert.equal(hc2.n, 2);
    const hc3 = await store.add('My Rig', {
      mode: 'scene',
      sceneStates: 2,
      states: [
        { name: 'Lead', color: 5, slots: [{ slot: 1, action: 1, preset: 'Boost' }, { slot: 2, action: 1, preset: '' }] },
        { name: 'Clean', color: 1, slots: [{ slot: 1, action: 2, preset: '' }] },
      ],
    });
    assert.equal(hc3.n, 3);

    // Toggle plan flips Anxiety OD from false -> true
    const tPlan = await store.planTrigger('My Rig', 1, { chain });
    assert.equal(tPlan.nextOn, true);
    assert.deepEqual(tPlan.actions, [{ kind: 'bypass', slot: 1, name: 'Anxiety OD', path: '/Evil/Engine/Patch/Anxiety_OD', on: true }]);

    // Hold plan respects press=true and press=false explicitly
    const hDown = await store.planTrigger('My Rig', 2, { press: true, chain });
    assert.equal(hDown.nextOn, true);
    const hUp = await store.planTrigger('My Rig', 2, { press: false, chain });
    assert.equal(hUp.nextOn, false);

    // 2-State Scene plan activates State 0 first, then toggles to State 1 on second press
    const s1 = await store.planTrigger('My Rig', 3, { chain });
    assert.equal(s1.sceneState, 0);
    assert.equal(s1.sceneName, 'Lead');
    assert.equal(s1.actions.length, 3); // 1 preset + 2 bypasses

    const s2 = await store.planTrigger('My Rig', 3, { chain });
    assert.equal(s2.sceneState, 1);
    assert.equal(s2.sceneName, 'Clean');
    assert.deepEqual(s2.actions, [{ kind: 'bypass', slot: 1, name: 'Anxiety OD', path: '/Evil/Engine/Patch/Anxiety_OD', on: false }]);

    // Enriched view reflects live sceneModules and active state
    const enriched = await store.listEnriched('My Rig', chain);
    assert.equal(enriched.length, 3);
    assert.equal(enriched[2].active, true);
    assert.equal(enriched[2].state, 1);
    assert.deepEqual(enriched[2].sceneModules, ['Anxiety OD', 'Eleven Reverb']);

    // Rig rename migrates switches and persists across fresh store reload
    assert.equal(await store.renameRig('My Rig', 'Stage Rig'), true);
    const reloaded = new HcSwitchStore({ dataDir: tmpDir });
    assert.equal((await reloaded.list('My Rig')).length, 0);
    assert.equal((await reloaded.list('Stage Rig')).length, 3);

    // Remove HC 2
    await reloaded.remove('Stage Rig', 2);
    assert.deepEqual((await reloaded.list('Stage Rig')).map((s) => s.n), [1, 3]);
  } finally {
    await fs.rm(tmpDir, { recursive: true, force: true });
  }
});

test('parseMidiRelease parses CC < 64 and Note-Off messages for momentary Hold', () => {
  assert.deepEqual(parseMidiRelease([0xb0, 20, 0]), { type: 'cc', ch: 1, num: 20, val: 0 });
  assert.equal(parseMidiRelease([0xb0, 20, 127]), null);
  assert.deepEqual(parseMidiRelease([0x82, 60, 0]), { type: 'note', ch: 3, num: 60, val: 0 });
  assert.deepEqual(parseMidiRelease([0x92, 60, 0]), { type: 'note', ch: 3, num: 60, val: 0 });
  assert.equal(parseMidiRelease([0x92, 60, 100]), null);
});
