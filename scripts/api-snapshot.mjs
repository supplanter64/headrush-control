#!/usr/bin/env node
// HeadRush API schema snapshot, Markdown doc generator, and firmware-update diff tool.
// Zero dependencies; Node 22+.
//
// Usage:
//   node scripts/api-snapshot.mjs capture [out.json] [--from subtree.json]
//   node scripts/api-snapshot.mjs diff <old.json> [<new.json> | --live]
//   node scripts/api-snapshot.mjs docs [schema1.json schema2.json ...] [--out docs/HEADRUSH_API.md]

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { HeadRush } from '../client/hrclient.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DOCS_DIR = path.join(ROOT, 'docs');

const PRODUCT_NAMES = {
  HG12: 'HeadRush Flex Prime',
  HV01: 'HeadRush Core',
  HG11: 'HeadRush Prime',
};

const PRODUCT_SLUGS = {
  HG12: 'flexprime',
  HV01: 'core',
  HG11: 'prime',
};

// Recursively sort object keys so diffs between firmware versions are clean and deterministic.
function sortKeys(v) {
  if (Array.isArray(v)) return v.map(sortKeys);
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v).sort()) out[k] = sortKeys(v[k]);
    return out;
  }
  return v;
}

function cleanMethod(m) {
  if (!m) return null;
  const fmtType = (t) => {
    if (!t) return 'void';
    if (t.type === 'array') return `${fmtType(t.items)}[]`;
    return t.type ?? 'any';
  };
  return {
    args: (m.argumentsMeta ?? []).map(fmtType),
    returns: fmtType(m.resultMeta),
  };
}

function cleanProperty(pm) {
  if (!pm || typeof pm !== 'object') return null;
  const out = { type: pm.type ?? 'any' };
  if (pm.readOnly) out.readOnly = true;
  if (pm.items?.type) out.items = pm.items.type;
  if (pm.minimum !== undefined) out.min = pm.minimum;
  if (pm.maximum !== undefined) out.max = pm.maximum;
  const o = pm['x-options'];
  if (o && typeof o === 'object') {
    if (o.format !== undefined) out.format = o.format;
    if (o.normalizeAlgo !== undefined) out.normalizeAlgo = o.normalizeAlgo;
    if (o.grid !== undefined) out.grid = o.grid;
    if (o.default !== undefined) out.default = o.default;
    if (Array.isArray(o.strings)) out.strings = o.strings;
    if (o.fileType !== undefined) out.fileType = o.fileType;
    if (o.startPath !== undefined) out.startPath = o.startPath;
  }
  return out;
}

// Convert a raw /api/v1/subtree response into a clean, privacy-safe API schema JSON.
export function extractSchema(subtree, { capturedAt = new Date().toISOString() } = {}) {
  const rigs = subtree['/Evil/API/Rigs']?.value ?? {};
  const blocks = subtree['/Evil/API/Blocks']?.value ?? {};
  const chainMeta = subtree['/Evil/Engine/Patch/Chain']?.meta ?? {};
  const fsMeta = subtree['/Evil/Engine/FootSwitch']?.meta ?? {};

  const fsNums = Object.keys(fsMeta.properties ?? {})
    .map((k) => /^FootSwitchOn(\d+)$/.exec(k))
    .filter(Boolean)
    .map((m) => Number(m[1]));

  const objects = {};
  const patchFileBlocks = {};
  for (const p of Object.keys(subtree).sort()) {
    const meta = subtree[p]?.meta;
    if (!meta) continue;
    const props = {};
    for (const k of Object.keys(meta.properties ?? {}).sort()) {
      const cp = cleanProperty(meta.properties[k]);
      if (cp) props[k] = cp;
    }
    const methods = {};
    for (const k of Object.keys(meta['x-methods'] ?? {}).sort()) {
      const cm = cleanMethod(meta['x-methods'][k]);
      if (cm) methods[k] = cm;
    }

    if (p.startsWith('/Evil/Engine/Patch/')) {
      // Keep core patch container objects (Chain, Input, Output, Mix, Rig, Input_Vocal, Output_Vocal)
      // in `objects`, and record file-backed block schemas separately to keep the spec concise.
      const base = p.slice('/Evil/Engine/Patch/'.length);
      if (['Chain', 'Input', 'Output', 'Mix', 'Rig', 'Input_Vocal', 'Output_Vocal'].includes(base)) {
        objects[p] = sortKeys({ properties: props, methods });
      } else {
        const fileProps = Object.entries(props).filter(([, v]) => v.fileType !== undefined);
        if (fileProps.length && !base.endsWith('_2')) {
          patchFileBlocks[base.replace(/_/g, ' ')] = {
            path: p,
            fileProperties: Object.fromEntries(fileProps.map(([k, v]) => [k, { fileType: v.fileType, startPath: v.startPath }])),
          };
        }
      }
      continue;
    }
    objects[p] = sortKeys({ properties: props, methods });
  }

  const product = rigs.product ?? 'UNKNOWN';
  const moduleTypes = (blocks.ModuleTypes ?? []).map(String).filter((m) => m && m !== 'Empty Slot');
  const uniqueModels = [...new Set(moduleTypes.map((m) => m.replace(/ 2$/, '')))].sort();

  return {
    format: 'headrush-api-schema/v1',
    capturedAt,
    unit: {
      product,
      modelName: PRODUCT_NAMES[product] ?? product,
      footswitches: fsNums.length ? Math.max(...fsNums) : 0,
      routings: chainMeta.properties?.Routing?.['x-options']?.strings ?? [],
      categories: (blocks.BlockSelectorCategories ?? []).filter((c) => c !== 'Unreleased'),
      modelCount: uniqueModels.length,
      capabilities: {
        is4Inch: !!rigs.is4Inch,
        hasVocals: !!rigs.hasVocals,
        hasAltOut: !!rigs.hasAltOut,
        hasExtAmp: !!rigs.hasExtAmp,
        hasExternalStorage: !!rigs.hasExternalStorage,
        hasSeperateOutput: !!rigs.hasSeperateOutput,
        hasSongView: !!rigs.hasSongView,
      },
    },
    objects,
    fileBackedBlocks: sortKeys(patchFileBlocks),
    models: uniqueModels,
  };
}

// Compare two extracted API schemas (e.g., pre-update vs post-update firmware, or Flex Prime vs Core).
export function diffSchemas(oldSchema, newSchema) {
  const diff = {
    unitChanges: [],
    pathsAdded: [],
    pathsRemoved: [],
    objectChanges: {},
    modelsAdded: [],
    modelsRemoved: [],
  };

  for (const k of ['product', 'modelName', 'footswitches', 'routings', 'categories', 'capabilities']) {
    const a = JSON.stringify(oldSchema.unit?.[k]);
    const b = JSON.stringify(newSchema.unit?.[k]);
    if (a !== b) diff.unitChanges.push({ field: k, from: oldSchema.unit?.[k], to: newSchema.unit?.[k] });
  }

  const oldPaths = new Set(Object.keys(oldSchema.objects ?? {}));
  const newPaths = new Set(Object.keys(newSchema.objects ?? {}));
  for (const p of [...newPaths].sort()) if (!oldPaths.has(p)) diff.pathsAdded.push(p);
  for (const p of [...oldPaths].sort()) if (!newPaths.has(p)) diff.pathsRemoved.push(p);

  for (const p of [...oldPaths].filter((x) => newPaths.has(x)).sort()) {
    const oObj = oldSchema.objects[p];
    const nObj = newSchema.objects[p];
    const oProps = oObj.properties ?? {};
    const nProps = nObj.properties ?? {};
    const oMeths = oObj.methods ?? {};
    const nMeths = nObj.methods ?? {};

    const propsAdded = Object.keys(nProps).filter((k) => !(k in oProps)).sort();
    const propsRemoved = Object.keys(oProps).filter((k) => !(k in nProps)).sort();
    const propsChanged = [];
    for (const k of Object.keys(oProps).filter((x) => x in nProps).sort()) {
      if (JSON.stringify(oProps[k]) !== JSON.stringify(nProps[k])) {
        propsChanged.push({ name: k, from: oProps[k], to: nProps[k] });
      }
    }

    const methodsAdded = Object.keys(nMeths).filter((k) => !(k in oMeths)).sort();
    const methodsRemoved = Object.keys(oMeths).filter((k) => !(k in nMeths)).sort();
    const methodsChanged = [];
    for (const k of Object.keys(oMeths).filter((x) => x in nMeths).sort()) {
      if (JSON.stringify(oMeths[k]) !== JSON.stringify(nMeths[k])) {
        methodsChanged.push({ name: k, from: oMeths[k], to: nMeths[k] });
      }
    }

    if (propsAdded.length || propsRemoved.length || propsChanged.length || methodsAdded.length || methodsRemoved.length || methodsChanged.length) {
      diff.objectChanges[p] = { propsAdded, propsRemoved, propsChanged, methodsAdded, methodsRemoved, methodsChanged };
    }
  }

  const oldModels = new Set(oldSchema.models ?? []);
  const newModels = new Set(newSchema.models ?? []);
  for (const m of [...newModels].sort()) if (!oldModels.has(m)) diff.modelsAdded.push(m);
  for (const m of [...oldModels].sort()) if (!newModels.has(m)) diff.modelsRemoved.push(m);

  diff.hasChanges = Boolean(
    diff.unitChanges.length || diff.pathsAdded.length || diff.pathsRemoved.length
    || Object.keys(diff.objectChanges).length || diff.modelsAdded.length || diff.modelsRemoved.length,
  );
  return diff;
}

// Collapse repetitive indexed property families like FootSwitchOn1..10 or Scene1..10_1..14_Mode
// so the Markdown reference stays concise and readable while keeping full type details.
function collapseProperties(props) {
  const groups = new Map();
  const order = [];
  for (const [k, v] of Object.entries(props)) {
    const pattern = k
      .replace(/^(State2)?Scene(\d+)_(\d+)_(Effect|Mode)$/, '$1Scene<n>_<slot>_$4')
      .replace(/^(State2)?Scene(\d+)Slot(\d+)Preset$/, '$1Scene<n>Slot<slot>Preset')
      .replace(/^(.*?)(\d+)$/, (m, prefix, num) => (Number(num) >= 1 && prefix.length >= 2 ? `${prefix}<n>` : m));
    const sig = `${pattern}::${JSON.stringify(v)}`;
    if (!groups.has(sig)) {
      const entry = { pattern, keys: [k], spec: v };
      groups.set(sig, entry);
      order.push(entry);
    } else {
      groups.get(sig).keys.push(k);
    }
  }
  return order.map((g) => ({
    name: g.keys.length > 2 ? `${g.pattern} (${g.keys.length}×)` : g.keys.join(', '),
    spec: g.spec,
  }));
}

function formatSpec(s) {
  const parts = [s.type === 'array' && s.items ? `${s.items}[]` : s.type];
  if (s.readOnly) parts.push('read-only');
  if (s.min !== undefined || s.max !== undefined) parts.push(`${s.min ?? ''}..${s.max ?? ''}`);
  if (s.format) parts.push(`\`${s.format}\``);
  if (s.normalizeAlgo !== undefined) parts.push(`algo=${s.normalizeAlgo}`);
  if (s.fileType !== undefined) parts.push(`fileType=${s.fileType} (\`${s.startPath ?? ''}\`)`);
  if (Array.isArray(s.strings)) {
    const preview = s.strings.length <= 6 ? s.strings.join(', ') : `${s.strings.slice(0, 5).join(', ')}, … (${s.strings.length})`;
    parts.push(`[${preview}]`);
  }
  return parts.join(' · ');
}

export function renderMarkdown(schemas) {
  if (!schemas.length) throw new Error('at least one schema is required');
  const sorted = [...schemas].sort((a, b) => (a.unit.footswitches ?? 0) - (b.unit.footswitches ?? 0));
  const lines = [];
  const push = (...l) => lines.push(...l);

  push(
    '# HeadRush Local Web API Reference',
    '',
    '> Auto-generated from live HeadRush unit `/api/v1/subtree` metadata via `scripts/api-snapshot.mjs`.',
    '',
    '## 1. Wire Protocol',
    '',
    'All HeadRush Flex Prime, Core, and Prime units expose the same HTTP + WebSocket API on port `80` when **Remote Web Control** is enabled:',
    '',
    '| Transport | Endpoint | Purpose |',
    '| --- | --- | --- |',
    '| `GET` | `/api/v1/subtree[/path]` | Entire object tree (`{ path: { meta, value } }`) |',
    '| `GET` | `/api/v1/object-meta<path>` | Schema (`properties`, `x-methods`) for one object |',
    '| `GET` | `/api/v1/object-properties<path>` | Current property values (`{ prop: value }`) |',
    '| `PUT` | `/api/v1/object-properties<path>` | Write JSON object `{ prop: value }` *(note: unit does not reject wrong types — always validate against `object-meta` first)* |',
    '| `POST` | `/api/v1/object-method<path>/<name>` | RPC call with `{ "arguments": [...] }`, returns `{ "methodReturnValue": ... }` |',
    '| `WS` | `ws://<host>/` | Real-time push notifications (`propertyValueChanged`, `objectAdded`, `objectRemoved`, `webAccessChanged`) |',
    '| `GET` | `/files/Evil/Web/Blocks/img/<Model>.webp` | Built-in block artwork |',
    '',
    '### Number Normalization (`normalizeAlgo`)',
    '',
    'Floating-point parameters (`type: "number"`) are stored normalized in `0..1`, while `minimum` and `maximum` give real-unit bounds:',
    '',
    '- **`0` / Linear** (default): `real = min + (max - min) * norm`',
    '- **`5` / Squared** (e.g. EQ `Q1..Q4`): `real = min + (max - min) * norm²`',
    '- **`6` / Exponential** (e.g. frequencies `HP`, `SltEQF`): `real = min * (max / min)^norm`',
    '',
    '## 2. Unit Comparison',
    '',
    `| Feature | ${sorted.map((s) => `${s.unit.modelName} (\`${s.unit.product}\`)`).join(' | ')} |`,
    `| --- | ${sorted.map(() => '---').join(' | ')} |`,
    `| **Footswitches** | ${sorted.map((s) => String(s.unit.footswitches)).join(' | ')} |`,
    `| **Signal Routings** | ${sorted.map((s) => `${s.unit.routings.length} (\`${s.unit.routings.join('`, `')}\`)`).join(' | ')} |`,
    `| **Models (unique)** | ${sorted.map((s) => String(s.unit.modelCount)).join(' | ')} |`,
    `| **Categories** | ${sorted.map((s) => String(s.unit.categories.length)).join(' | ')} |`,
    `| **hasVocals** | ${sorted.map((s) => String(s.unit.capabilities.hasVocals)).join(' | ')} |`,
    `| **hasExtAmp** | ${sorted.map((s) => String(s.unit.capabilities.hasExtAmp)).join(' | ')} |`,
    `| **hasAltOut** | ${sorted.map((s) => String(s.unit.capabilities.hasAltOut)).join(' | ')} |`,
    `| **hasSeperateOutput** | ${sorted.map((s) => String(s.unit.capabilities.hasSeperateOutput)).join(' | ')} |`,
    `| **hasExternalStorage** | ${sorted.map((s) => String(s.unit.capabilities.hasExternalStorage)).join(' | ')} |`,
    `| **hasSongView** | ${sorted.map((s) => String(s.unit.capabilities.hasSongView)).join(' | ')} |`,
    `| **is4Inch** | ${sorted.map((s) => String(s.unit.capabilities.is4Inch)).join(' | ')} |`,
    '',
  );

  // Merge all object paths across captured units
  const allPaths = [...new Set(sorted.flatMap((s) => Object.keys(s.objects)))].sort();
  push('## 3. API & Engine Objects', '');
  for (const p of allPaths) {
    const present = sorted.filter((s) => s.objects[p]);
    const availability = present.length === sorted.length
      ? 'All captured units'
      : `${present.map((s) => s.unit.modelName).join(', ')} only`;
    // Use the richest schema (most properties) as primary reference
    const primary = [...present].sort((a, b) =>
      Object.keys(b.objects[p].properties ?? {}).length - Object.keys(a.objects[p].properties ?? {}).length)[0].objects[p];

    push(`### \`${p}\``, '', `*Availability: ${availability}*`, '');

    const methEntries = Object.entries(primary.methods ?? {});
    if (methEntries.length) {
      push('**Methods**', '', '| Method | Signature |', '| --- | --- |');
      for (const [name, m] of methEntries) {
        push(`| \`${name}\` | \`(${m.args.join(', ')}) -> ${m.returns}\` |`);
      }
      push('');
    }

    const collapsed = collapseProperties(primary.properties ?? {});
    if (collapsed.length) {
      push('**Properties**', '', '| Property | Type & Options |', '| --- | --- |');
      for (const item of collapsed) {
        push(`| \`${item.name}\` | ${formatSpec(item.spec)} |`);
      }
      push('');
    }
  }

  // File-backed blocks
  const fileBlocks = {};
  for (const s of sorted) Object.assign(fileBlocks, s.fileBackedBlocks);
  const fbKeys = Object.keys(fileBlocks).sort();
  if (fbKeys.length) {
    push('## 4. File-Backed Patch Blocks (`FileAccess/ls`)', '');
    push('Pass `fileType = 0` to `/Evil/API/FileAccess/ls` for subfolders, or the block\'s `fileType` for matching files:', '');
    push('| Block | Patch Path | Properties (`fileType` · `startPath`) |', '| --- | --- | --- |');
    for (const name of fbKeys) {
      const fb = fileBlocks[name];
      const desc = Object.entries(fb.fileProperties)
        .map(([k, v]) => `\`${k}\` (${v.fileType} · \`${v.startPath}\`)`)
        .join(', ');
      push(`| ${name} | \`${fb.path}\` | ${desc} |`);
    }
    push('');
  }

  push(
    '## 5. Handling Firmware Updates',
    '',
    'When HeadRush releases a firmware update:',
    '',
    '1. **Check for API changes against your saved baseline** (with the updated unit online):',
    '   ```sh',
    '   node scripts/api-snapshot.mjs diff docs/api-core.json --live',
    '   # or for Flex Prime:',
    '   node scripts/api-snapshot.mjs diff docs/api-flexprime.json --live',
    '   ```',
    '2. **What updates automatically without code changes**: new amp/cab/FX models, categories, presets, block parameters, and Global Settings toggles are read dynamically from live metadata at runtime.',
    '3. **What to check if `diff` flags changes**: new `Chain.Routing` layouts (update `ROUTINGS` in `client/ui/chain.js`), new `product` codes (update `PRODUCT_NAMES` in `client/server.mjs`), or changed/renamed RPC method signatures in `x-methods`.',
    '4. **Refresh the saved JSON schema & Markdown docs**:',
    '   ```sh',
    '   node scripts/api-snapshot.mjs capture',
    '   node scripts/api-snapshot.mjs docs',
    '   ```',
    '',
  );

  return lines.join('\n');
}

function printDiff(diff, oldLabel, newLabel) {
  console.log(`Comparing ${oldLabel} -> ${newLabel}`);
  if (!diff.hasChanges) {
    console.log('No API schema differences detected.');
    return;
  }
  if (diff.unitChanges.length) {
    console.log('\nUnit capabilities / summary changes:');
    for (const c of diff.unitChanges) console.log(`  ~ ${c.field}: ${JSON.stringify(c.from)} -> ${JSON.stringify(c.to)}`);
  }
  if (diff.pathsAdded.length) {
    console.log('\nAdded object paths:');
    diff.pathsAdded.forEach((p) => console.log(`  + ${p}`));
  }
  if (diff.pathsRemoved.length) {
    console.log('\nRemoved object paths:');
    diff.pathsRemoved.forEach((p) => console.log(`  - ${p}`));
  }
  for (const [p, ch] of Object.entries(diff.objectChanges)) {
    console.log(`\nChanged object: ${p}`);
    ch.propsAdded.forEach((k) => console.log(`  + prop ${k}`));
    ch.propsRemoved.forEach((k) => console.log(`  - prop ${k}`));
    ch.propsChanged.forEach((c) => console.log(`  ~ prop ${c.name}: ${JSON.stringify(c.from)} -> ${JSON.stringify(c.to)}`));
    ch.methodsAdded.forEach((k) => console.log(`  + method ${k}`));
    ch.methodsRemoved.forEach((k) => console.log(`  - method ${k}`));
    ch.methodsChanged.forEach((c) => console.log(`  ~ method ${c.name}: ${JSON.stringify(c.from)} -> ${JSON.stringify(c.to)}`));
  }
  if (diff.modelsAdded.length || diff.modelsRemoved.length) {
    console.log(`\nPatch models: +${diff.modelsAdded.length} / -${diff.modelsRemoved.length}`);
    if (diff.modelsAdded.length) console.log(`  + ${diff.modelsAdded.join(', ')}`);
    if (diff.modelsRemoved.length) console.log(`  - ${diff.modelsRemoved.join(', ')}`);
  }
}

async function main() {
  const args = process.argv.slice(2);
  const cmd = args[0];

  if (cmd === 'capture') {
    const fromIdx = args.indexOf('--from');
    const outIdx = args.indexOf('--out');
    let subtree;
    if (fromIdx !== -1) {
      subtree = JSON.parse(fs.readFileSync(args[fromIdx + 1], 'utf8'));
    } else {
      const hr = new HeadRush();
      await hr.resolveHost();
      console.error(`Capturing live schema from ${hr.hostName || hr.host} (${hr.host})...`);
      subtree = await hr.subtree();
    }
    const schema = extractSchema(subtree);
    const positional = args.slice(1).filter((a, i, arr) => !a.startsWith('--') && arr[i - 1] !== '--from' && arr[i - 1] !== '--out');
    const slug = PRODUCT_SLUGS[schema.unit.product] ?? schema.unit.product.toLowerCase();
    const outFile = (outIdx !== -1 ? args[outIdx + 1] : null) ?? positional[0] ?? path.join(DOCS_DIR, `api-${slug}.json`);
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, JSON.stringify(schema, null, 2) + '\n');
    console.log(`Wrote ${outFile} (${schema.unit.modelName}, ${Object.keys(schema.objects).length} objects, ${schema.unit.modelCount} models)`);
    process.exit(0);
  }

  if (cmd === 'diff') {
    const positional = args.slice(1).filter((a) => !a.startsWith('--'));
    const liveFlag = args.includes('--live');
    let oldPath = positional[0];
    let target = positional[1];
    let newSchema, newLabel;

    if (!oldPath || liveFlag || !target) {
      const hr = new HeadRush();
      await hr.resolveHost();
      newLabel = `live:${hr.hostName || hr.host}`;
      newSchema = extractSchema(await hr.subtree());
      if (!oldPath) {
        const slug = PRODUCT_SLUGS[newSchema.unit.product] ?? newSchema.unit.product.toLowerCase();
        oldPath = path.join(DOCS_DIR, `api-${slug}.json`);
        if (!fs.existsSync(oldPath)) {
          console.error(`No baseline schema found at ${oldPath} for ${newSchema.unit.modelName}. Run "npm run api:capture" first.`);
          process.exit(2);
        }
      }
    } else {
      newLabel = target;
      newSchema = JSON.parse(fs.readFileSync(target, 'utf8'));
    }

    const oldSchema = JSON.parse(fs.readFileSync(oldPath, 'utf8'));
    const d = diffSchemas(oldSchema, newSchema);
    printDiff(d, path.relative(process.cwd(), oldPath) || oldPath, newLabel);
    process.exit(args.includes('--strict') && d.hasChanges ? 1 : 0);
  }

  if (cmd === 'docs') {
    const outIdx = args.indexOf('--out');
    const outFile = outIdx !== -1 ? args[outIdx + 1] : path.join(DOCS_DIR, 'HEADRUSH_API.md');
    const files = args.slice(1).filter((a, i, arr) => !a.startsWith('--') && arr[i - 1] !== '--out');
    const inputFiles = files.length
      ? files
      : fs.readdirSync(DOCS_DIR).filter((f) => /^api-.*\.json$/.test(f)).sort().map((f) => path.join(DOCS_DIR, f));
    const schemas = inputFiles.map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));
    const md = renderMarkdown(schemas);
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, md);
    console.log(`Wrote ${outFile} from ${inputFiles.length} schema(s) (${md.split('\n').length} lines)`);
    process.exit(0);
  }

  console.log('usage:\n  node scripts/api-snapshot.mjs capture [out.json] [--out file] [--from subtree.json]\n  node scripts/api-snapshot.mjs diff [old.json] [new.json | --live] [--strict]\n  node scripts/api-snapshot.mjs docs [schema1.json ...] [--out docs/HEADRUSH_API.md]');
  process.exit(cmd ? 2 : 0);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => { console.error(e.message); process.exit(1); });
}
