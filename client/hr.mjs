#!/usr/bin/env node
// Read-only CLI for exploring the unit.
//   node hr.mjs discover             # find a unit on the LAN via mDNS
//   node hr.mjs rigs
//   node hr.mjs ls [dir] [--files]
//   node hr.mjs get /Evil/Engine/Tempo
//   node hr.mjs meta /Evil/Engine/Tempo
//   node hr.mjs paths [prefix]
//   node hr.mjs watch [seconds]      # print raw WebSocket notifications (turn a knob on the unit!)
import { HeadRush } from './hrclient.mjs';

const hr = new HeadRush({ host: process.env.HR_HOST || undefined });
const [cmd, ...args] = process.argv.slice(2);
const out = (v) => console.log(JSON.stringify(v, null, 2));

switch (cmd) {
  case 'discover': {
    await hr.resolveHost();
    out({ host: hr.host, hostName: hr.hostName });
    break;
  }
  case 'rigs': {
    const { loaded, all } = await hr.rigs();
    console.log('loaded:', loaded);
    all.forEach((r, i) => console.log(String(i).padStart(2), r.name));
    break;
  }
  case 'ls': out(await hr.ls(args.find((a) => !a.startsWith('--')) ?? '', args.includes('--files'))); break;
  case 'get': out(await hr.get(args[0])); break;
  case 'meta': out(await hr.meta(args[0])); break;
  case 'paths': {
    const t = await hr.subtree();
    Object.keys(t).filter((p) => p.startsWith(args[0] ?? '')).forEach((p) => console.log(p));
    break;
  }
  case 'watch': {
    const secs = Number(args[0] ?? 30);
    hr.on('notification', (m) => console.log(new Date().toISOString(), JSON.stringify(m).slice(0, 400)));
    hr.on('close', () => console.log('(socket closed)'));
    await hr.connect();
    console.log(`listening ${secs}s...`);
    setTimeout(() => { hr.disconnect(); process.exit(0); }, secs * 1000);
    break;
  }
  default:
    console.log('usage: node hr.mjs discover | rigs | ls [dir] [--files] | get <path> | meta <path> | paths [prefix] | watch [secs]');
}
if (cmd !== 'watch') process.exit(0);
