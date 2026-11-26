// Rig switching test. Never saves. Ends with TestRig1 loaded and unedited.
//  1. clean switch TestRig1 -> Crunch -> TestRig1
//  2. edit TestRig1, try to switch: expect the save dialog; cancel and check we stayed
//  3. try again and discard: expect Crunch loaded, edit thrown away
//  4. back to TestRig1 and check the edit is gone
import { HeadRush } from './hrclient.mjs';

const hr = new HeadRush();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const R = '/Evil/API/Rigs', D = '/Evil/API/RigSaveDialog', OD = '/Evil/Engine/Patch/Anxiety_OD';
let events = [];
hr.on('change', (c) => { if (c.path === R || c.path === D) events.push(`${c.path.split('/').pop()}.${c.prop}=${JSON.stringify(c.value)}`); });

const rigs = await hr.get(R);
const idx = (name) => rigs.RigNames.indexOf(name);
const ref = (name) => ({ id: rigs.RigIds[idx(name)], sr: rigs.RigSrIds[idx(name)] });
const TEST = ref('TestRig1'), OTHER = ref('#HR - 01 Super Classic Crunch');
if (rigs.loadedName !== 'TestRig1' || rigs.dirty) { console.log('Aborting: need TestRig1 loaded and clean; have', rigs.loadedName, 'dirty', rigs.dirty); process.exit(1); }

await hr.connect();
const status = async (label) => {
  await sleep(1500);
  const [r, d] = await Promise.all([hr.get(R), hr.get(D)]);
  console.log(`\n# ${label}\n  loaded: ${r.loadedName}  dirty: ${r.dirty}  dialog: ${d.displayDialog}\n  events: ${events.join(', ') || 'none'}`);
  events = [];
  return { r, d };
};
const load = (rig) => hr.call(R, 'loadRigConfirm', [rig.id, rig.sr]);
const origTone = (await hr.get(OD)).Tone;

try {
  console.log('loadRigConfirm ->', await load(OTHER));
  await status('1a. clean switch to Crunch');
  console.log('loadRigConfirm ->', await load(TEST));
  await status('1b. back to TestRig1');

  await hr.set(OD, { Tone: Math.min(1, origTone + 0.05) });
  await status('2a. edited TestRig1 (Anxiety OD tone +5%)');
  console.log('loadRigConfirm ->', await load(OTHER));
  const s2 = await status('2b. switch requested while edited');
  if (s2.d.displayDialog) {
    console.log('cancel ->', await hr.call(D, 'cancel', []));
    await status('2c. after cancel');

    console.log('loadRigConfirm ->', await load(OTHER));
    await status('3a. switch requested again');
    console.log('discard ->', await hr.call(D, 'discard', []));
    await status('3b. after discard');
  }
} finally {
  const cur = await hr.get(R);
  if (cur.loadedName !== 'TestRig1') {
    await load(TEST);
    const d = await hr.get(D);
    if (d.displayDialog) await hr.call(D, 'discard', []);
  }
  const fin = await status('4. final');
  const tone = (await hr.get(OD)).Tone;
  console.log(`  Anxiety OD tone: ${tone} (original ${origTone}) -> ${tone === origTone ? 'edit discarded' : 'DIFFERS'}`);
  hr.disconnect();
  process.exit(0);
}
