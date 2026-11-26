import { HeadRush } from './hrclient.mjs';
const hr = new HeadRush();
const [chain, blocks] = await Promise.all([hr.get('/Evil/Engine/Patch/Chain'), hr.get('/Evil/API/Blocks')]);
const types = blocks.ModuleTypes;
console.log('ModuleTypes count', types.length, 'chain keys', Object.keys(chain).filter(k=>!/\d$/.test(k)));
for (let i = 1; i <= 14; i++) console.log(i, chain[`ModuleType${i}`], types[chain[`ModuleType${i}`]], 'eff', chain[`EffectType${i}`], 'simp', chain[`ModuleTypeSimplified${i}`]);
process.exit(0);
