#!/usr/bin/env node
// Stages the zero-dependency HeadRush Control server, UI, and API baselines into desktop/app/
// and prepares desktop/build/icon.png before electron-builder packages the standalone app.
import fs from 'node:fs/promises';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const DESKTOP_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROOT_DIR = path.resolve(DESKTOP_DIR, '..');
const APP_DIR = path.join(DESKTOP_DIR, 'app');
const BUILD_DIR = path.join(DESKTOP_DIR, 'build');

async function copyDir(src, dst, skipNames = new Set()) {
  await fs.mkdir(dst, { recursive: true });
  for (const ent of await fs.readdir(src, { withFileTypes: true })) {
    if (skipNames.has(ent.name) || ent.name === '.DS_Store') continue;
    const from = path.join(src, ent.name);
    const to = path.join(dst, ent.name);
    if (ent.isDirectory()) await copyDir(from, to, skipNames);
    else await fs.copyFile(from, to);
  }
}

async function main() {
  await fs.rm(APP_DIR, { recursive: true, force: true });
  await fs.mkdir(APP_DIR, { recursive: true });
  await fs.mkdir(BUILD_DIR, { recursive: true });

  // 1. Copy client/ (excluding test/)
  await copyDir(path.join(ROOT_DIR, 'client'), path.join(APP_DIR, 'client'), new Set(['test']));

  // 2. Copy scripts/api-snapshot.mjs (imported by client/server.mjs for live API diff)
  await fs.mkdir(path.join(APP_DIR, 'scripts'), { recursive: true });
  await fs.copyFile(
    path.join(ROOT_DIR, 'scripts', 'api-snapshot.mjs'),
    path.join(APP_DIR, 'scripts', 'api-snapshot.mjs'),
  );

  // 3. Copy docs/api-*.json baselines (used by the API & Firmware Check modal)
  const docsSrc = path.join(ROOT_DIR, 'docs');
  const docsDst = path.join(APP_DIR, 'docs');
  await fs.mkdir(docsDst, { recursive: true });
  for (const name of await fs.readdir(docsSrc)) {
    if (/^api-.*\.json$/.test(name)) {
      await fs.copyFile(path.join(docsSrc, name), path.join(docsDst, name));
    }
  }

  // 4. Prepare build/icon.png (upscale to 1024x1024 on macOS via sips if available, else copy 512x512)
  const srcIcon = path.join(ROOT_DIR, 'client', 'ui', 'icon-512.png');
  const dstIcon = path.join(BUILD_DIR, 'icon.png');
  await fs.copyFile(srcIcon, dstIcon);
  if (process.platform === 'darwin') {
    try {
      execFileSync('sips', ['-z', '1024', '1024', dstIcon, '--out', dstIcon], { stdio: 'ignore' });
    } catch {}
  }

  // Warn if root and desktop package versions drift apart
  const rootPkg = JSON.parse(await fs.readFile(path.join(ROOT_DIR, 'package.json'), 'utf8'));
  const deskPkg = JSON.parse(await fs.readFile(path.join(DESKTOP_DIR, 'package.json'), 'utf8'));
  if (rootPkg.version !== deskPkg.version) {
    console.warn(`Note: root package.json is ${rootPkg.version} while desktop/package.json is ${deskPkg.version}`);
  }

  console.log(`Staged HeadRush Control v${deskPkg.version} into ${path.relative(ROOT_DIR, APP_DIR)}/`);
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
