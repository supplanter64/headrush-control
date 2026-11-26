import { HeadRush } from './hrclient.mjs';
const hr = new HeadRush();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const show = async (label) => { await sleep(1500); const [r, s] = await Promise.all([hr.get('/Evil/API/Rigs'), hr.get('/Evil/API/Setlists')]);
  console.log(`# ${label}: setlist="${s.loadedName}" (${s.loadedID}) loadedRig=${r.loadedName} srId=${r.loadedSrID} rigsInView=${r.RigIds.length} srIds=${JSON.stringify(r.RigSrIds.slice(0,3))}`); return { r, s }; };
const { s } = await show('start');
const user = s.loadedID;
console.log('loadSetlist("") ->', await hr.call('/Evil/API/Setlists', 'loadSetlist', ['', true]));
const all = await show('all rigs');
// load a rig from the all-rigs view, then go back
const i = all.r.RigNames.indexOf('#HR - 02 Nearly Broke');
console.log('loadRigConfirm(Nearly Broke, srId=', JSON.stringify(all.r.RigSrIds[i]), ') ->', await hr.call('/Evil/API/Rigs', 'loadRigConfirm', [all.r.RigIds[i], all.r.RigSrIds[i] ?? '']));
await show('loaded from all rigs');
console.log('loadSetlist(USER) ->', await hr.call('/Evil/API/Setlists', 'loadSetlist', [user, true]));
const back = await show('back in USER');
const t = back.r.RigNames.indexOf('TestRig1');
if (back.r.loadedName !== 'TestRig1') { await hr.call('/Evil/API/Rigs', 'loadRigConfirm', [back.r.RigIds[t], back.r.RigSrIds[t]]); }
await show('final');
process.exit(0);
