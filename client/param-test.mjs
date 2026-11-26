// Block parameter write tests on TestRig1's B2 Drive (slot 2). Restores every value at the end.
import { HeadRush } from './hrclient.mjs';

const hr = new HeadRush();
const P = '/Evil/Engine/Patch/B2_Drive';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let echoes = [];
hr.on('change', (c) => { if (c.path === P) echoes.push({ ...c, t: performance.now() }); });

const rig = await hr.rigs();
if (rig.loaded.name !== 'TestRig1') { console.log('Aborting: loaded rig is', rig.loaded.name); process.exit(1); }
await hr.connect();
const orig = await hr.get(P);
const keep = { Tone: orig.Tone, Gain: orig.Gain, On: orig.On };
console.log('original:', keep);

async function step(name, props, wait = 600) {
  echoes = [];
  const t0 = performance.now();
  let err = null;
  try { await hr.set(P, props); } catch (e) { err = e.message; }
  await sleep(wait);
  const now = await hr.get(P);
  const first = echoes[0] ? Math.round(echoes[0].t - t0) + 'ms' : 'none';
  console.log(`\n# ${name}`, JSON.stringify(props));
  console.log('  error:', err);
  console.log('  echoes:', echoes.map((e) => `${e.prop}=${JSON.stringify(e.value)}`).join(', ') || 'none', '| first echo', first);
  console.log('  read back:', JSON.stringify({ Tone: now.Tone, Gain: now.Gain, On: now.On }));
}

try {
  await step('single param', { Tone: 0.5 });
  await step('bypass off', { On: false });
  await step('bypass on', { On: true });
  await step('two params in one PUT', { Tone: 0.7, Gain: 0.1 });
  await step('above range', { Tone: 1.5 });
  await step('below range', { Tone: -0.5 });
  await step('wrong type', { Tone: 'abc' });
  await step('unknown property', { NotAParam: 0.5 });

  // Throughput: 20 sequential writes, like a fast knob sweep.
  echoes = [];
  const t0 = performance.now();
  for (let i = 0; i < 20; i++) await hr.set(P, { Tone: i / 19 });
  const dt = performance.now() - t0;
  await sleep(600);
  console.log(`\n# sweep: 20 writes in ${Math.round(dt)}ms (${Math.round(dt / 20)}ms each), echoes received: ${echoes.length}`);
} finally {
  await hr.set(P, keep);
  await sleep(600);
  const back = await hr.get(P);
  console.log('\nrestored:', JSON.stringify({ Tone: back.Tone, Gain: back.Gain, On: back.On }),
    'matches original:', back.Tone === keep.Tone && back.Gain === keep.Gain && back.On === keep.On);
  hr.disconnect();
  process.exit(0);
}
