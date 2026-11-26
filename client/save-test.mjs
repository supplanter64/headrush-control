// Saving test. Only ever writes to a NEW rig it creates ("API Test Rig"); never saves over
// an existing rig. Leaves the new rig on the unit for you to keep or delete.
//  1. From TestRig1, save-as "API Test Rig" and see what changes (loaded rig, lists, setlist, files)
//  2. Edit the new rig, saveRig(), reload it and check the edit stuck
//  3. Check TestRig1 was not changed, and finish on TestRig1
import { HeadRush } from './hrclient.mjs';

const NAME = 'API Test Rig';
const hr = new HeadRush();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const R = '/Evil/API/Rigs', S = '/Evil/API/Setlists', OD = '/Evil/Engine/Patch/Anxiety_OD';

const r0 = await hr.get(R);
if (r0.loadedName !== 'TestRig1' || r0.dirty) { console.log('Aborting: need TestRig1 loaded and clean'); process.exit(1); }
if (r0.AllRigNames.includes(NAME)) { console.log(`Aborting: a rig named "${NAME}" already exists`); process.exit(1); }
const s0 = await hr.get(S);
const files0 = await hr.ls('Rigs', true);
const testTone = (await hr.get(OD)).Tone;
const find = (r, name) => { const i = r.RigNames.indexOf(name); return i < 0 ? null : { id: r.RigIds[i], sr: r.RigSrIds[i] ?? '' }; };
const load = async (ref) => { await hr.call(R, 'loadRigConfirm', [ref.id, ref.sr]); await sleep(1500); };

console.log('canSaveNewRig ->', await hr.call(R, 'canSaveNewRig', [true]));
console.log(`saveRigAs("${NAME}", -1) ->`, await hr.call(R, 'saveRigAs', [NAME, -1]));
await sleep(2000);
const r1 = await hr.get(R), s1 = await hr.get(S);
const files1 = await hr.ls('Rigs', true);
console.log('\n# after save-as');
console.log('  loaded:', r1.loadedName, '| dirty:', r1.dirty, '| loadedSrID:', JSON.stringify(r1.loadedSrID));
console.log('  all rigs:', r0.AllRigIds.length, '->', r1.AllRigIds.length);
console.log(`  setlist "${s1.loadedName}" rigs:`, JSON.stringify(r0.RigNames), '->', JSON.stringify(r1.RigNames));
console.log('  setlist counts:', JSON.stringify(s0.SetlistCounts), '->', JSON.stringify(s1.SetlistCounts));
console.log('  new files:', files1.filter((f) => !files0.includes(f)));

const mine = find(r1, NAME) ?? { id: r1.AllRigIds[r1.AllRigNames.indexOf(NAME)], sr: '' };
if (r1.loadedName !== NAME) await load(mine);
const newTone = Math.round(Math.min(1, testTone + 0.1) * 100) / 100;
await hr.set(OD, { Tone: newTone });
await sleep(500);
console.log('\nsaveRig() ->', await hr.call(R, 'saveRig', []));
await sleep(1500);

const test = find(await hr.get(R), 'TestRig1');
await load(test);
const toneOnTestRig = (await hr.get(OD)).Tone;
await load(mine);
const toneOnNewRig = (await hr.get(OD)).Tone;
console.log('\n# after saveRig and reloading both rigs');
console.log(`  ${NAME} tone: ${toneOnNewRig} (saved ${newTone}) -> ${Math.abs(toneOnNewRig - newTone) < 1e-6 ? 'edit persisted' : 'NOT persisted'}`);
console.log(`  TestRig1 tone: ${toneOnTestRig} (was ${testTone}) -> ${toneOnTestRig === testTone ? 'unchanged' : 'CHANGED'}`);

await load(find(await hr.get(R), 'TestRig1'));
const fin = await hr.get(R);
console.log('\nfinal loaded:', fin.loadedName, '| dirty:', fin.dirty);
process.exit(0);
