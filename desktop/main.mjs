import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  app,
  BrowserWindow,
  Menu,
  Tray,
  clipboard,
  nativeImage,
  session,
  shell,
} from 'electron';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PREFERRED_PORT = Number(process.env.PORT ?? 8787);
const BIND = process.env.BIND ?? '0.0.0.0';

let mainWindow = null;
let tray = null;
let bridge = null;
let baseUrl = `http://127.0.0.1:${PREFERRED_PORT}`;
let ownedBridge = false;
let defaultView = 'advanced';

// Ensure only a single instance of HeadRush Control runs at once.
if (!app.requestSingleInstanceLock()) {
  app.quit();
  process.exit(0);
}

app.on('second-instance', () => {
  if (!mainWindow) {
    createWindow('/');
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
});

function serverModulePath() {
  return app.isPackaged
    ? path.join(__dirname, 'app', 'client', 'server.mjs')
    : path.resolve(__dirname, '..', 'client', 'server.mjs');
}

function uiIconPath(name = 'icon-192.png') {
  return app.isPackaged
    ? path.join(__dirname, 'app', 'client', 'ui', name)
    : path.resolve(__dirname, '..', 'client', 'ui', name);
}

async function isExistingHeadRushBridge(port) {
  try {
    const r = await fetch(`http://127.0.0.1:${port}/api/status`, { signal: AbortSignal.timeout(1200) });
    if (!r.ok) return false;
    const j = await r.json();
    return Boolean(j && typeof j === 'object' && j.unit && j.bridge);
  } catch {
    return false;
  }
}

async function ensureBridge() {
  const { startServer } = await import(pathToFileURL(serverModulePath()).href);
  try {
    bridge = await startServer({ port: PREFERRED_PORT, bind: BIND, quiet: true });
    ownedBridge = true;
    baseUrl = `http://127.0.0.1:${bridge.port}`;
    return;
  } catch (err) {
    if (err?.code !== 'EADDRINUSE') throw err;
  }

  // If port 8787 already hosts a HeadRush Control bridge (e.g. background LaunchAgent), reuse it.
  if (await isExistingHeadRushBridge(PREFERRED_PORT)) {
    ownedBridge = false;
    baseUrl = `http://127.0.0.1:${PREFERRED_PORT}`;
    return;
  }

  // Otherwise fall back to an ephemeral port so the desktop app always launches cleanly.
  bridge = await startServer({ port: 0, bind: BIND, quiet: true });
  ownedBridge = true;
  baseUrl = `http://127.0.0.1:${bridge.port}`;
}

async function getLanUrl(route = '/perform') {
  const fromUrls = (urls) => (urls?.length ? `${urls[0].replace(/\/$/, '')}${route}` : null);
  if (bridge?.bridgeInfo) {
    const info = bridge.bridgeInfo();
    const u = route === '/perform' ? info.performUrls?.[0] : fromUrls(info.urls);
    if (u) return u;
  }
  try {
    const r = await fetch(`${baseUrl}/api/status`, { signal: AbortSignal.timeout(1200) });
    const j = await r.json();
    const u = route === '/perform' ? j?.bridge?.performUrls?.[0] : fromUrls(j?.bridge?.urls);
    if (u) return u;
  } catch {}
  return `${baseUrl}${route}`;
}

async function loadDefaultView() {
  try {
    const r = await fetch(`${baseUrl}/api/ui-prefs`, { signal: AbortSignal.timeout(1200) });
    if (r.ok) {
      const j = await r.json();
      const v = j?.defaultView === 'studio' ? 'advanced' : j?.defaultView;
      if (['advanced', 'basic', 'classic', 'perform'].includes(v)) defaultView = v;
    }
  } catch {}
}

async function setDefaultView(view) {
  defaultView = view;
  try {
    await fetch(`${baseUrl}/api/ui-prefs`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ defaultView: view }),
    });
  } catch {}
  buildAppMenu();
  refreshTrayMenu();
}

function navigateTo(pathname = '/') {
  if (!mainWindow) {
    createWindow(pathname);
    return;
  }
  mainWindow.show();
  mainWindow.focus();
  mainWindow.loadURL(`${baseUrl}${pathname}`);
}

function setupPermissions() {
  const isLocal = (origin) => {
    try {
      const u = new URL(origin);
      return u.hostname === '127.0.0.1' || u.hostname === 'localhost';
    } catch {
      return false;
    }
  };
  const allow = (permission, origin) => {
    if (!isLocal(origin)) return false;
    return ['midi', 'midiSysex', 'clipboard-read', 'clipboard-sanitized-write'].includes(permission);
  };
  session.defaultSession.setPermissionCheckHandler((_wc, permission, requestingOrigin) => allow(permission, requestingOrigin));
  session.defaultSession.setPermissionRequestHandler((wc, permission, callback) => {
    callback(allow(permission, wc.getURL()));
  });
}

function buildAppMenu() {
  const isMac = process.platform === 'darwin';
  const template = [
    ...(isMac ? [{
      label: app.name,
      submenu: [
        { role: 'about' },
        { type: 'separator' },
        { role: 'services' },
        { type: 'separator' },
        { role: 'hide' },
        { role: 'hideOthers' },
        { role: 'unhide' },
        { type: 'separator' },
        { role: 'quit' },
      ],
    }] : []),
    {
      label: 'File',
      submenu: [
        { label: 'Advanced', accelerator: 'CmdOrCtrl+1', click: () => navigateTo('/advanced') },
        { label: 'Basic', accelerator: 'CmdOrCtrl+2', click: () => navigateTo('/basic') },
        { label: 'Classic', accelerator: 'CmdOrCtrl+3', click: () => navigateTo('/classic') },
        { label: 'Perform', accelerator: 'CmdOrCtrl+4', click: () => navigateTo('/perform') },
        {
          label: 'Default Startup View',
          submenu: [
            { label: 'Advanced', type: 'radio', checked: defaultView === 'advanced', click: () => setDefaultView('advanced') },
            { label: 'Basic', type: 'radio', checked: defaultView === 'basic', click: () => setDefaultView('basic') },
            { label: 'Classic', type: 'radio', checked: defaultView === 'classic', click: () => setDefaultView('classic') },
            { label: 'Perform', type: 'radio', checked: defaultView === 'perform', click: () => setDefaultView('perform') },
          ],
        },
        { type: 'separator' },
        {
          label: 'Copy LAN Classic URL (for iPad/Phone)',
          click: async () => clipboard.writeText(await getLanUrl('/classic')),
        },
        {
          label: 'Copy LAN Perform URL (for iPad/Phone)',
          click: async () => clipboard.writeText(await getLanUrl('/perform')),
        },
        {
          label: 'Open in Default Browser',
          click: () => shell.openExternal(baseUrl),
        },
        { type: 'separator' },
        isMac ? { role: 'close' } : { role: 'quit' },
      ],
    },
    {
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    },
    {
      label: 'View',
      submenu: [
        { role: 'reload' },
        { role: 'forceReload' },
        { type: 'separator' },
        { role: 'resetZoom' },
        { role: 'zoomIn' },
        { role: 'zoomOut' },
        { type: 'separator' },
        { role: 'togglefullscreen' },
        { type: 'separator' },
        { role: 'toggleDevTools' },
      ],
    },
    {
      label: 'Window',
      submenu: [
        { role: 'minimize' },
        { role: 'zoom' },
        ...(isMac ? [{ type: 'separator' }, { role: 'front' }] : [{ role: 'close' }]),
      ],
    },
  ];
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function refreshTrayMenu() {
  if (!tray) return;
  const menu = Menu.buildFromTemplate([
    { label: 'Open Advanced', click: () => navigateTo('/advanced') },
    { label: 'Open Basic', click: () => navigateTo('/basic') },
    { label: 'Open Classic', click: () => navigateTo('/classic') },
    { label: 'Open Perform', click: () => navigateTo('/perform') },
    { type: 'separator' },
    {
      label: 'Default Startup View',
      submenu: [
        { label: 'Advanced', type: 'radio', checked: defaultView === 'advanced', click: () => setDefaultView('advanced') },
        { label: 'Basic', type: 'radio', checked: defaultView === 'basic', click: () => setDefaultView('basic') },
        { label: 'Classic', type: 'radio', checked: defaultView === 'classic', click: () => setDefaultView('classic') },
        { label: 'Perform', type: 'radio', checked: defaultView === 'perform', click: () => setDefaultView('perform') },
      ],
    },
    { type: 'separator' },
    {
      label: 'Copy LAN Classic URL',
      click: async () => clipboard.writeText(await getLanUrl('/classic')),
    },
    {
      label: 'Copy LAN Perform URL',
      click: async () => clipboard.writeText(await getLanUrl('/perform')),
    },
    { label: 'Open in Browser', click: () => shell.openExternal(baseUrl) },
    { type: 'separator' },
    { label: 'Quit HeadRush Control', click: () => app.quit() },
  ]);
  tray.setContextMenu(menu);
}

function createTray() {
  try {
    const raw = nativeImage.createFromPath(uiIconPath('icon-192.png'));
    const icon = raw.resize({ width: process.platform === 'darwin' ? 18 : 16, height: process.platform === 'darwin' ? 18 : 16 });
    tray = new Tray(icon);
    tray.setToolTip('HeadRush Control');
    refreshTrayMenu();
    tray.on('double-click', () => navigateTo('/'));
  } catch (err) {
    console.warn('Tray unavailable:', err.message);
  }
}

function createWindow(pathname = '/') {
  mainWindow = new BrowserWindow({
    width: 1360,
    height: 880,
    minWidth: 420,
    minHeight: 600,
    show: false,
    title: 'HeadRush Control',
    backgroundColor: '#0e0f11',
    icon: uiIconPath('icon-512.png'),
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  mainWindow.once('ready-to-show', () => mainWindow.show());
  mainWindow.on('closed', () => { mainWindow = null; });

  // Open external links (e.g. GitHub, docs) in the user's system browser.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(baseUrl)) return { action: 'allow' };
    shell.openExternal(url);
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!url.startsWith(baseUrl)) {
      event.preventDefault();
      shell.openExternal(url);
    }
  });

  mainWindow.loadURL(`${baseUrl}${pathname}`);
}

app.whenReady().then(async () => {
  setupPermissions();
  await ensureBridge();
  await loadDefaultView();
  buildAppMenu();
  createTray();
  createWindow('/');

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow('/');
    else mainWindow?.show();
  });
}).catch((err) => {
  console.error('Failed to start HeadRush Control:', err);
  app.quit();
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

let quitting = false;
app.on('before-quit', async (event) => {
  if (quitting) return;
  quitting = true;
  if (ownedBridge && bridge) {
    event.preventDefault();
    try {
      await Promise.race([bridge.close(), new Promise((r) => setTimeout(r, 1000))]);
    } catch {}
    app.exit(0);
  }
});
