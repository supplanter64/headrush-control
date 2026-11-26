// First write test: nudge Tempo, confirm the WebSocket echo, then restore the original value.
import { HeadRush } from './hrclient.mjs';

const hr = new HeadRush();
const PATH = '/Evil/Engine/Tempo';
const echoes = [];
hr.on('change', (c) => { if (c.path === PATH) echoes.push(c); });

const rig = await hr.rigs();
if (rig.loaded.name !== 'TestRig1') { console.log('Aborting: loaded rig is', rig.loaded.name); process.exit(1); }
console.log('rig:', rig.loaded);

await hr.connect();
const before = await hr.get(PATH);
console.log('before:', before);

const target = Math.min(1, before.Tempo + 0.01);
let putResult;
try { putResult = await hr.set(PATH, { Tempo: target }); }
catch (e) { console.log('PUT failed:', e.message); }
console.log('PUT result:', putResult);
await new Promise((r) => setTimeout(r, 1000));
const after = await hr.get(PATH);
console.log('after:', after, 'echoes:', echoes.map((e) => `${e.prop}=${e.value}`));

await hr.set(PATH, { Tempo: before.Tempo }).catch((e) => console.log('restore failed:', e.message));
await new Promise((r) => setTimeout(r, 1000));
console.log('restored:', await hr.get(PATH));
console.log('rig now:', (await hr.rigs()).loaded);
hr.disconnect();
process.exit(0);
