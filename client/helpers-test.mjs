import { HeadRush } from './hrclient.mjs';
const hr = new HeadRush();
const P = HeadRush.blockPath('B2 Drive');
if ((await hr.rigs()).loaded.name !== 'TestRig1') { console.log('Aborting: not TestRig1'); process.exit(1); }
console.log((await hr.chain()).filter(s => s.path).map(s => `${s.slot}:${s.name}`).join('  '));
const before = await hr.get(P);
const p = await hr.readParams(P);
console.log('Level', p.Level, '\nSltEQF', p.SltEQF, '\nSltEQG', p.SltEQG);
const ser = await hr.serializeBlock('B2 Drive');
const kids = ser.data['B2 Drive'].children;
console.log('serialize check -> Level', kids.Level.value, 'SltEQF', kids.SltEQF.value, 'SltEQG', kids.SltEQG.value);
for (const bad of [{ Tone: 'abc' }, { On: 1 }, { Nope: 1 }]) {
  try { await hr.setParams(P, bad); console.log('NOT rejected', bad); } catch (e) { console.log('rejected:', e.message); }
}
await hr.setParams(P, { Tone: 50 }, { real: true });
console.log('Tone after real 50% ->', (await hr.get(P)).Tone);
await hr.set(P, { Tone: before.Tone });
console.log('restored Tone', (await hr.get(P)).Tone === before.Tone);
process.exit(0);
