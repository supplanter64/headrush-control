import { HeadRush } from './hrclient.mjs';
const hr = new HeadRush(); const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const R = '/Evil/API/Rigs';
const ref = async (n) => { const r = await hr.get(R); const i = r.RigNames.indexOf(n); return [r.RigIds[i], r.RigSrIds[i]]; };
await hr.call(R, 'loadRigConfirm', await ref('TestRig1')); await sleep(1500);
const t1 = (await hr.get('/Evil/Engine/Patch/Anxiety_OD')).Tone;
await hr.call(R, 'loadRigConfirm', await ref('API Test Rig')); await sleep(1500);
console.log('API Test Rig tone after reload:', (await hr.get('/Evil/Engine/Patch/Anxiety_OD')).Tone, '| TestRig1 tone:', t1);
process.exit(0);
