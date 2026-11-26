// Can footswitches and scenes be triggered over the API? Each experiment writes one property,
// records what the unit does, then reloads TestRig1 to reset everything. Nothing is saved.
import { HeadRush } from './hrclient.mjs';

const hr = new HeadRush();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const FS = '/Evil/Engine/FootSwitch', R = '/Evil/API/Rigs';
let events = [];
hr.on('change', (c) => { if (c.path !== '/Evil/Engine/CPUMeter') events.push(c); });

const r0 = await hr.get(R);
if (r0.loadedName !== 'TestRig1' || r0.dirty) { console.log('Aborting: need TestRig1 loaded and clean'); process.exit(1); }
const ti = r0.RigNames.indexOf('TestRig1');
const reload = async () => { await hr.call(R, 'loadRigConfirm', [r0.RigIds[ti], r0.RigSrIds[ti]]); await sleep(1500); };
await hr.connect();

const summarize = () => {
  const ons = events.filter((e) => e.prop === 'On').map((e) => `${e.path.split('/').pop()}=${e.value}`);
  const fs = events.filter((e) => e.path === FS && /^(SceneActive|LastScene|FootSwitchOn|SceneState)/.test(e.prop)).map((e) => `${e.prop}=${e.value}`);
  const other = new Set(events.filter((e) => e.prop !== 'On' && e.path !== FS).map((e) => `${e.path.split('/').pop()}.${e.prop}`));
  return `  block On: ${ons.join(', ') || 'none'}\n  footswitch: ${fs.join(', ') || 'none'}\n  other: ${[...other].slice(0, 12).join(', ') || 'none'}${other.size > 12 ? ` (+${other.size - 12})` : ''}`;
};

async function experiment(label, path, props) {
  events = [];
  let err = null;
  try { await hr.set(path, props); } catch (e) { err = e.message.slice(0, 120); }
  await sleep(1200);
  console.log(`\n# ${label}: ${JSON.stringify(props)}${err ? `\n  ERROR ${err}` : ''}\n${summarize()}`);
  await reload();
}

await experiment('toggle switch 3 (Eleven Reverb 2) via FootSwitchOn3', FS, { FootSwitchOn3: true });
await experiment('scene switch 1 via SceneActive1', FS, { SceneActive1: true });
await experiment('scene switch 1 via LastScene=0', FS, { LastScene: 0 });
await experiment('scene switch 1 via FootSwitchOn1=false', FS, { FootSwitchOn1: false });

// Tuner
events = [];
await hr.set('/Evil/Engine/AudioCtrl/Input', { TunerOn: true });
await sleep(1500);
const ft = await hr.get('/Evil/Engine/FFTCtrl');
const tunerEvents = events.filter((e) => e.path === '/Evil/Engine/FFTCtrl').length;
await hr.set('/Evil/Engine/AudioCtrl/Input', { TunerOn: false });
console.log('\n# tuner on for 1.5 s\n  FFTCtrl:', JSON.stringify(ft), '\n  FFTCtrl change events:', tunerEvents);
console.log('  TunerOn now:', (await hr.get('/Evil/Engine/AudioCtrl/Input')).TunerOn);

const fin = await hr.get(R);
console.log('\nfinal:', fin.loadedName, 'dirty', fin.dirty);
hr.disconnect();
process.exit(0);
