# HeadRush Control

[![Tests](https://github.com/supplanter64/headrush-control/actions/workflows/test.yml/badge.svg)](https://github.com/supplanter64/headrush-control/actions/workflows/test.yml)
[![Latest Release](https://img.shields.io/github/v/release/supplanter64/headrush-control?label=download&color=3ddc97)](https://github.com/supplanter64/headrush-control/releases/latest)
![Node.js 22+](https://img.shields.io/badge/node-%3E%3D22-3ddc97)
![License: MIT](https://img.shields.io/badge/license-MIT-blue)

Standalone desktop app (macOS, Windows, Linux) and zero-dependency Node.js (22+) local LAN bridge, CLI, and custom web UI for **HeadRush Flex Prime**, **HeadRush Core**, and **HeadRush Prime** guitar processors over Wi-Fi/LAN.

> **Download Standalone App:** Grab prebuilt **macOS** (Apple Silicon & Intel `.dmg`), **Windows** (`.exe` installer & portable), and **Linux** (`.AppImage`) binaries from **[GitHub Releases](https://github.com/supplanter64/headrush-control/releases/latest)** — no Node.js installation required.

## Screenshots

| Studio Editor (Advanced) | HeadRush Classic Mode (`/classic`) |
| --- | --- |
| ![HeadRush Control Desktop Editor](docs/screenshots/editor-desktop.png) | ![HeadRush Classic Mode](docs/screenshots/classic-desktop.png) |

| Studio Editor (Basic Mode) | Performance Mode (`/perform`) |
| --- | --- |
| ![HeadRush Control Basic Mode](docs/screenshots/editor-basic.png) | ![HeadRush Control Performance Mode](docs/screenshots/perform-desktop.png) |

<details>
<summary>Mobile Editor (Scrollable Signal Chain &amp; Touch Sliders)</summary>

<p align="center">
  <img src="docs/screenshots/editor-mobile.png" alt="HeadRush Control Mobile Editor" width="320">
</p>

</details>

<details>
<summary>Sunlight Stage Theme (Outdoor Daylight Mode)</summary>

| Editor (Sunlight) | Performance Mode (Sunlight) |
| --- | --- |
| ![HeadRush Control Editor in Sunlight Theme](docs/screenshots/editor-sunlight.png) | ![HeadRush Control Performance Mode in Sunlight Theme](docs/screenshots/perform-sunlight.png) |

</details>

## Requirements

- HeadRush unit connected to the same Wi-Fi/LAN with **Remote Web Control** enabled on the unit
- **Standalone Desktop App**: macOS, Windows, or Linux (no Node.js required — download from **[GitHub Releases](https://github.com/supplanter64/headrush-control/releases/latest)**)
- **Headless Bridge / CLI / Raspberry Pi**: **Node.js 22+** (uses built-in `fetch` and `WebSocket`, no `npm install` needed)

## Quick Start

### Option A: Standalone Desktop App (macOS / Windows / Linux)

For a double-click native window with built-in **Web MIDI** support, menu bar / system tray controls, and no Node.js installation required:

#### macOS via Homebrew Cask (Recommended)

```sh
brew install --cask supplanter64/tap/headrush-control
```

To upgrade later:

```sh
brew upgrade --cask supplanter64/tap/headrush-control
```

> **macOS Gatekeeper Notice**: This project is built for macOS **without an Apple Developer Program subscription** (unsigned / ad-hoc signed), so **macOS Gatekeeper** will warn you on first launch when installing manually from a `.dmg`. Installing via the Homebrew Cask above automatically clears the quarantine flag (`xattr -cr`) during installation.

#### Manual Installer Download (macOS / Windows / Linux)

1. Download the latest installer for your OS from **[GitHub Releases](https://github.com/supplanter64/headrush-control/releases/latest)**:
   - **macOS (Apple Silicon)**: `HeadRush.Control-*-arm64.dmg`
   - **macOS (Intel)**: `HeadRush.Control-*.dmg`
   - **Windows**: `HeadRush.Control.Setup.*.exe` (installer) or `HeadRush.Control.*.exe` (portable)
   - **Linux**: `HeadRush.Control-*.AppImage`
2. **First-launch note (unsigned community builds)**:
   - **macOS**: Because the app is not notarized with a paid Apple Developer subscription, **Gatekeeper** will display a warning (*"cannot be verified"* / *"unidentified developer"*). Drag **HeadRush Control.app** into `~/Applications` (or `/Applications`), then either clear the quarantine attribute in Terminal:
     ```sh
     xattr -cr "$HOME/Applications/HeadRush Control.app"
     ```
     *(replace `$HOME/Applications` with `/Applications` if you installed it system-wide)* — or open **System Settings → Privacy & Security → Open Anyway**.
   - **Windows**: On Windows SmartScreen, click **More info → Run anyway**.

Or build and install the desktop app locally to `~/Applications` from the isolated `desktop/` wrapper (the core repo stays zero-dependency):

```sh
npm run install:mac    # build for your Mac and install to ~/Applications/HeadRush Control.app

# Or run / package manually from desktop/:
cd desktop
npm install
npm start              # run the desktop app in dev mode
npm run dist:mac       # build macOS .dmg & .zip (or dist:win / dist:linux)
```

> **Note**: While the desktop app is open, it still exposes the local bridge on `0.0.0.0:8787`, so your **iPad, iPhone, or Android tablet** on the same Wi-Fi can connect directly to `/perform` (use **File → Copy LAN Perform URL** or scan the QR code in the **Live** popover). If a background bridge is already running on port `8787`, the desktop app automatically shares it.

### Option B: Zero-Dependency Headless Bridge (Mac, Windows, Linux, Raspberry Pi, Mini PC)

Requires **Node.js 22+** with **no `npm install` needed** — ideal for running on a **Raspberry Pi**, mini PC, or background server and accessing from an **iPad, Android tablet, or any browser** on the same Wi-Fi:

```sh
npm start
# or directly: node client/server.mjs
```

On startup, the bridge:
1. Auto-discovers your HeadRush unit over mDNS (`headrushflexprime.local`, `headrushcore.local`, `headrushprime.local`).
2. Listens on `0.0.0.0:8787` so both your computer and any phone/iPad/Android tablet on the same Wi-Fi can connect.
3. Prints the local URL (`http://localhost:8787`), LAN URLs, and a scannable terminal QR code for Performance Mode (`/perform`).

> **Install as a Tablet / Dock PWA**: Once the bridge is running, open it in Safari on iPad/iPhone (**Share → Add to Home Screen**), Chrome on Android (**Add to Home screen**), or Safari on macOS (**File → Add to Dock…**) to run it full-screen like a native app.

### Environment Variables

| Variable | Default | Description |
| --- | --- | --- |
| `HR_HOST` | *(auto-discover)* | Pin a specific unit hostname or IP (e.g. `192.168.4.74` or `headrushcore.local`). When unset, probes mDNS candidates and automatically re-discovers after DHCP changes. |
| `PORT` | `8787` | Local HTTP port for the bridge server and web UI. |
| `BIND` | `0.0.0.0` | Network interface to bind. Set `BIND=127.0.0.1` to restrict access to localhost only. |

Example:

```sh
HR_HOST=headrushflexprime.local PORT=8787 node client/server.mjs
```

## Web UI Features

### Editor (`/`)
- **Responsive PC / Tablet / Mobile Layout, Basic / Advanced UI Profiles, Stage Themes & PWA**: Adapts smoothly from desktop monitors to iPads and phones with a horizontally scrollable signal chain (with touch-safe press-and-hold drag reordering), an **`Auto | Knobs | Sliders`** control toggle (automatically switching to full-width touch sliders on narrow screens), a **Basic / Advanced** UI mode switcher with customizable visibility profiles (`⚙`), **Dark / High Contrast / Sunlight** display themes synced across Editor and Performance Mode, bottom-sheet popovers on mobile, and a **PWA manifest & home-screen icon** so you can install HeadRush Control to your iPad/iPhone/Android home screen as a full-screen standalone app.
- **Signal Chain Diagram & Cross-Rig Block Clipboard**: All 14 slots and dynamic signal routings — 5 guitar routings (`Straight Path`, `Middle Split 3-4-3 / 5-3-3 / 7-2-3`, `Immediate Split`) plus 5 Vocal & Dual-Instrument routings (`Vocal Straight`, `Dual Path 7-7 / 4-10 / 2-12`, `Dual Guitar`) automatically unlocked on vocal-capable units (Core / Prime) — with custom SVG category icons (including Vocal), stacked dual-block silhouettes (`A|B`), Toggle/Hold/Scene footswitch badges (`FS#` / `S#`), optional unit artwork, click/double-click bypass, drag-and-drop reordering, right-click slot context menu, and **Cross-Rig Block Copy / Paste / Duplicate** (`⌘C` / `⌘V` / `⌘D`) preserving parameters, Slot EQ, and loaded NAM/IR/clone files.
- **Block Parameter Editor, Dedicated Slot EQ & Mix Dialog, Single/Double Controls & Keyboard Shortcuts**: Rotary SVG knobs (drag, Shift-drag for fine control, scroll wheel, double-click to reset), toggles, dropdowns, **`Instances: Single | Double`** & **`Routing: Stereo | Switch`** controls on all 10 dual-capable blocks (with Width/Balance, Active A/B switching, and independent Side A/B presets), a dedicated **`Slot EQ…`** studio modal dialog (interactive draggable Low Cut / Mid Peak / High Cut curve, `-3 dB` diamond Q handles, click-to-type frequency/gain/Q boxes, `±12`/`±18`/`±24 dB` scale toggle, Block Mix slider, and stereo/L/R Phase Φ invert), full-screen **Chromatic Tuner** (`T` button & hotkey), Editor shortcuts (`[`/`]` step slots, `Space` bypass, `⌘C`/`⌘V`/`⌘D` copy/paste/duplicate, `⌘Z`/`⇧⌘Z` undo/redo), plus live **Unit File Browser** (`Browse | ★ Favorites | Recent`) for NAM models, Amp Clones, SuperClones, IRs, and Reverbs.
- **Model & Preset Management**: 3-column model/preset browser with **`All | ★ Favorites | Recent`** tabs and clickable star icons (respecting the unit's DSP & 2-instance availability flags), plus inline **Preset** switcher and **`⋯`** menu to **Save**, **Rename**, and **Delete** custom user presets (factory `+` presets are protected).
- **Undo / Redo, A/B Compare & Edit History**: Server-backed 50-step Undo/Redo stack (`↶` / `↷`, `⌘Z` / `⇧⌘Z` / `Ctrl+Y`) with automatic knob/slider drag coalescing, a 1-click **`A/B`** Compare toggle (`A/B` ↔ `Orig`) to audition your edited tone instantaneously against the original saved rig, a clickable **Edit History** popover (`▾`) to jump straight to any earlier state, and full coverage across block parameters, bypass, presets, files, signal chain moves/routings, rig colors/imports, and Hardware Assignments (footswitches, scenes, pedals, Ext Amp, MIDI Out).
- **Rig Management, Snapshots, Cross-Unit Copy & Batch Unit Sync**: Rig drawer with search, color tags, `+ New rig`, inline `Rename` / `Delete`, header color-tag picker, `Save` / `Save as…` with unsaved-edit protection, **Export rig (`.hr-rig.json`)**, **Import rig snapshot**, **Send rig to other unit…**, **Compare & sync rigs between units…** (side-by-side **Rigs**, **Setlists**, and **Files (`NAM / IR / Clones`)** tabs across Core & Flex Prime with single/batch rig copy, whole-setlist sync with automatic reuse/copy of missing rigs, automatic missing `.nam` / `.wav` / `.sc` / clone detection, and macOS USB Transfer copy scripts), and **Full Unit Backup (`.json`)**.
- **Setlist Manager** (*Rig Drawer → Manage*): Create, rename, delete, add/remove rigs, and reorder rigs in setlists (with read-only protection for `HeadRush Cloud`).
- **Hardware Assignments & Virtual HeadRush Control (`HC`) Switches** (*Assign*): Automatically detects unit switch count — **6** on Flex Prime, **8** on Prime, **10** on Core (grouped into **Bank A 1–5** and **Bank B 6–10** with an All/Bank A/Bank B filter) — with drag-and-drop footswitch swapping (within or across banks), Toggle / Hold / Scene modes, custom labels, target blocks & operations, State 1 / State 2 scene editing, LED colors, per-slot On/Off/No change & presets, **Expression Pedals** (`Pedal 1` A/B & `Pedal 2` external), **External Amp Switching** (live TRS Tip/Ring/Both relays + rig-load state on Core/Prime), **MIDI Out** (5-message editor, presets, Test Send, rig-load MIDI preset, and global MIDI settings), plus up to **12 virtual HeadRush Control (`HC 1`–`HC 12`) switches per rig** (Toggle, momentary Hold, or 1-/2-state Scene with per-slot bypass & preset recall), stored locally by Rig name and triggerable from Performance Mode, Keyboard, or Web MIDI.
- **Mic / Vocal Dry Out** (*Mic*, shown automatically on units with `hasVocals`): Controls `/Evil/Engine/Mic` and `/Evil/Engine/MicDryOut` (Active toggle, Dry Out presets, Volume, Gate Thresh, High Pass, Comp Thresh, Comp Make-Up, and 4-band Channel EQ).
- **Global Settings** (*Settings*): Hardware-wide **Audio I/O** (including the Core's Output Routing Matrix for XLR / 1/4" / Phones, Mic +48V, FX-Loop, and Ground Lift), **General**, **Expression Pedal**, and **MIDI** settings, plus an onboard storage usage bar.
- **Interactive Studio Global EQ & Venue Presets** (*EQ*, available in both Editor and Performance Mode): Full-screen parametric EQ studio modal for Main Out and Amp Out with draggable colored band nodes, exact `-3 dB` diamond Q side-handles, hover crosshair frequency/pitch-note/dB readout, `±12`/`±18`/`±24 dB` scale switcher, right-click Shelf/Cut toggle on bands 1 & 4, scroll-wheel & Shift-drag Q, Alt fine drag, click-to-type numeric values, A/B compare, Master Gain, Reset, and persistent **Venue Presets** (`Save…` / `Load` / `Delete`) stored locally on the bridge for 1-click switching between FOH, FRFR, and studio rooms.
- **Drum Machine** (*Drums*): Play/Stop, Mute, Fill, Bridge, Outro, Accent, Style/Pattern/Kit selectors, Volume & Intensity sliders, Auto tempo / Count-in / Auto fill, and live bar/beat readout.
- **Tempo & Tap Tempo** (*Tempo*): BPM-synced pulsing visual beat LED, rolling-average Tap Tempo pad, `−1`/`+1` nudges, and direct BPM entry (`30–240 BPM`).
- **Connection, 1-Click Unit Switcher, LAN QR, Standalone Wi-Fi AP & API Check** (*Live* indicator): Displays resolved unit hostname/IP, device model, live DSP CPU %, a **1-click header Unit Switcher** (`Core | Flex Prime`) shown automatically whenever 2+ units are online on Wi-Fi, manual host switcher, `Auto-discover`, `Scan LAN`, an in-browser **API Check** modal that diffs your live unit against the saved baseline after firmware updates, a scannable SVG QR code for opening `/perform` or `/` on an iPad or phone, and a **Standalone Wi-Fi…** modal for optional Linux offline AP fallback (`10.42.0.1:8787`, live `📡 AP` badge, and scannable `WIFI:` Join QR).

### HeadRush Classic (`/classic`)
- **Familiar Hardware-Style Layout with Undo History & Mobile Support**: Clean-room recreation of the familiar HeadRush Remote Web Control workspace — featuring a left icon sidebar (`Edit Rig`, `Setlist`, `Drums`, `Tuner`, `Global EQ`, `Mic`, `Settings`), a zoomable 10-routing signal chain (`45%`–`225%` with `Fit`, pinch-zoom, and scrollbars), a split right-hand horizontal-slider Block Editor, dedicated **Model Selector**, **Effect EQ & Mix**, and layered **Hardware Assign & Scene Editor** dialogs — upgraded with **50-step Undo / Redo / A-B Compare History**, **Default Landing Page** switching (`Studio`, `Classic`, or `Performance`), and a phone/tablet responsive layout.

### Performance Mode (`/perform`)
- Stage-ready layout with large rig title, next-rig preview, prev/next stepping (`←`/`→`), adaptive **6 / 8 / 10** hardware footswitch/scene pads (with a **Bank A / Bank B / All** switcher on 10-switch Core units; keyboard shortcuts `1`–`9`, `0` for FS 10, `b` to cycle banks), virtual **HeadRush Control (`HC 1`–`HC 12`)** pads (Toggle, momentary Hold, and 1-/2-state Scenes stored per rig), automatic **Dual A / B** switcher bar (`A` key / MIDI) when a rig contains a Double/Switch block, customizable **Keys / Bluetooth Pedal & Web MIDI** foot-controller bindings (*Keys*, including Tap Tempo `Space`, AirTurn `PageUp`/`PageDown` preset, and MIDI Learn for CC/Note/PC controllers including momentary Hold release on CC `< 64` / Note-Off for `HC` switches), pulsing BPM beat LED, full-screen chromatic **Tuner** (`t`), **Mic** (on Core/Prime), **Global EQ & Venue Presets**, **Drums**, **Tap Tempo**, Connection/QR/API Check popover, and Screen Wake Lock.

## Read-Only CLI (`client/hr.mjs`)

```sh
node client/hr.mjs discover                  # Discover HeadRush unit via mDNS
node client/hr.mjs rigs                      # List loaded rig and all rigs
node client/hr.mjs ls [dir] [--files]        # List folders or files on the unit
node client/hr.mjs get /Evil/Engine/Tempo    # Read object properties
node client/hr.mjs meta /Evil/Engine/Tempo   # Read object schema & methods
node client/hr.mjs paths [prefix]            # List all API object paths
node client/hr.mjs watch [seconds]           # Stream live WebSocket notifications
```

## Project Layout

```text
client/
  hrclient.mjs     # HeadRush REST + WebSocket client with mDNS discovery & typed validation
  server.mjs       # Local HTTP/SSE bridge server (all browser traffic goes through here)
  hotspot.mjs      # Optional Linux NetworkManager standalone Wi-Fi AP fallback (10.42.0.1)
  history.mjs      # Bounded 50-step coalescing Undo/Redo & A/B Compare engine
  hr.mjs           # Read-only CLI explorer
  test/            # Zero-dependency Node.js offline unit & integration test suite
  ui/
    index.html     # Studio Editor view (/ and /studio)
    classic.html   # HeadRush Classic view (/classic)
    perform.html   # Stage / tablet Performance view (/perform)
    app.js         # Studio Editor logic, block controls, file browser, undo/redo, rig actions
    classic.js     # HeadRush Classic UI controller, zoomable 10-routing chain & split inspector
    classic-assign.js # Classic layered Hardware Assign, Scene Editor & MIDI Out dialogs
    chain.js       # 14-slot SVG signal chain & touch-safe drag-and-drop
    assign.js      # Studio Footswitches, Scenes, Expression Pedals, Ext Amp & MIDI Out editor
    eq-graph.js    # Interactive biquad EQ curve & frequency/Q math
    eq-modals.js   # Studio Global EQ & Per-Slot EQ/Mix modal dialogs
    setlists.js    # 3-column Setlist Manager
    settings.js    # Global Settings (Audio I/O matrix, General, Pedal, MIDI, Storage)
    sync.js        # Multi-unit Rig, Setlist & Resource (NAM/IR/Clones) Compare & Sync
    tools.js       # Themes, Unit Switcher, LAN QR, API Check, Tempo, Drums, EQ & Mic
    perform.js     # Performance view logic
    controls-modal.js # Keyboard, Bluetooth pedal & Web MIDI foot-controller bindings
    qr.js          # Zero-dependency ISO/IEC 18004 QR generator (SVG + terminal)
    style.css      # Responsive Dark / High-Contrast / Sunlight theme styles
    perform.css    # Stage layout styles
scripts/
  api-snapshot.mjs       # Privacy-safe JSON API schema snapshot, firmware diff & doc generator
  headrush-bridge.sh     # macOS LaunchAgent wrapper
  install-launchagent.sh # macOS LaunchAgent installer/manager
  install-systemd.sh     # Raspberry Pi / Linux systemd service installer/manager
docs/
  HEADRUSH_API.md        # Complete Flex Prime & Core HTTP/WebSocket API reference
  api-core.json          # HeadRush Core (HV01) JSON API schema baseline
  api-flexprime.json     # HeadRush Flex Prime (HG12) JSON API schema baseline
desktop/
  main.mjs               # Standalone Electron desktop wrapper (window, tray, Web MIDI, LAN bridge)
  package.json           # Isolated Electron & electron-builder config (core repo stays 0-dep)
  scripts/stage.mjs      # Stages client/, api-snapshot.mjs & docs/api-*.json before packaging
```

## Background Service (macOS LaunchAgent & Raspberry Pi / Linux `systemd`)

### macOS (`launchd`)

To run the bridge automatically at login and keep it alive in the background:

```sh
./scripts/install-launchagent.sh install    # install & start (defaults: PORT=8787 BIND=0.0.0.0)
./scripts/install-launchagent.sh status     # check running state
./scripts/install-launchagent.sh logs       # tail ~/Library/Logs/headrush-bridge.log
./scripts/install-launchagent.sh restart    # restart after updates
./scripts/install-launchagent.sh uninstall  # stop & remove LaunchAgent
```

### Raspberry Pi / Linux Mini PC (`systemd`)

Run with `sudo` for a headless boot-time system service (ideal for a Raspberry Pi connected to your studio/stage Wi-Fi so any iPad, Android tablet, or laptop can open `http://<pi-ip>:8787/perform`):

```sh
sudo ./scripts/install-systemd.sh install   # install & start on boot (defaults: PORT=8787 BIND=0.0.0.0)
sudo ./scripts/install-systemd.sh status    # check running state
sudo ./scripts/install-systemd.sh logs      # tail journalctl logs
sudo ./scripts/install-systemd.sh restart   # restart after updates
sudo ./scripts/install-systemd.sh uninstall # stop & remove service
```

*(Omit `sudo` to install as a per-user `systemd --user` service. Supports optional `PORT`, `BIND`, `HR_HOST`, and `NODE_BIN` environment variables at install time.)*

#### Optional Standalone Wi-Fi Hotspot Fallback (Linux Offline Venues)

On Linux hosts running **NetworkManager** (`nmcli`) with an AP-capable Wi-Fi adapter (Raspberry Pi, Intel/AMD mini PCs), HeadRush Control can optionally broadcast its own standalone Wi-Fi Access Point so your iPad, phone, and HeadRush unit can connect directly at gigs with no venue Wi-Fi:

- **Strict Fallback Guard**: Off by default. Even when enabled, the hotspot (`headrush-hotspot`, `10.42.0.1/24`, `connection.autoconnect no`) activates **if and only if** no regular client Wi-Fi network is connected (or connecting) for the configured wait delay (default `20s`). While connected to your normal studio/venue Wi-Fi, the hotspot stays completely off in **Standby**.
- **Configure in the UI**: Click the **Live / Unit** status button in Editor, Classic, or Performance Mode → **Standalone Wi-Fi…** to enable/disable fallback, set the SSID (default `HeadRush`), WPA2 password (default `headrush`, or blank for open), offline wait delay (`10–60s`), and 2.4 GHz channel (`1 / 6 / 11`), scan the built-in **Stage Join QR (`WIFI:`)**, or click **Stop Hotspot & Retry Wi-Fi** while active.
- **Permissions for non-root `systemd` services**: If your bridge runs under a non-root user and Polkit blocks non-interactive `nmcli` changes, run the bundled helper (validates with `visudo` and writes `/etc/sudoers.d/headrush-nmcli`):
  ```sh
  sudo ./scripts/install-systemd.sh hotspot-perms
  # or pass HOTSPOT_PERMS=1 during install:
  HOTSPOT_PERMS=1 sudo ./scripts/install-systemd.sh install
  ```

#### Safe Headless Restart & Power Off (Linux Hosts)

On Linux hosts (Raspberry Pi OS, Ubuntu Studio, mini PCs), clicking the **Live / Unit** status pill in Studio, Classic, or Performance Mode exposes **↻ Restart Host** and **⏻ Power Off Host** controls (automatically hidden on macOS and Windows). Before signaling `systemctl`, the bridge runs `sync` to flush filesystem buffers and protect the SD card/SSD.

- **Raspberry Pi OS**: Works out of the box with passwordless `sudo`.
- **Non-root Linux hosts without passwordless `sudo`**: Run the bundled helper (validates with `visudo` and writes `/etc/sudoers.d/headrush-power`):
  ```sh
  sudo ./scripts/install-systemd.sh power-perms
  # or pass POWER_PERMS=1 during install:
  POWER_PERMS=1 sudo ./scripts/install-systemd.sh install
  ```

## API Documentation & Firmware Update Checks

The full HeadRush HTTP/WebSocket API reference — comparing **Flex Prime (`HG12`)** and **Core (`HV01`)** — is saved in **[docs/HEADRUSH_API.md](docs/HEADRUSH_API.md)** alongside machine-readable JSON schemas (`docs/api-flexprime.json`, `docs/api-core.json`).

After a HeadRush firmware update, check for API changes against the matching saved baseline (auto-selected from the live unit's model):

```sh
npm run api:diff          # compare live unit vs its saved baseline (add :strict for non-zero exit on drift)
npm run api:capture       # refresh docs/api-<model>.json from the live unit
npm run api:docs          # regenerate docs/HEADRUSH_API.md from docs/api-*.json
npm run api:update        # capture live unit + regenerate docs/HEADRUSH_API.md
```

## Automated Tests

Runs offline with zero external dependencies using Node's built-in test runner:

```sh
npm test
```

## Architecture & Safety Notes

- **Validated Writes**: The unit's raw HTTP API accepts arbitrary types without rejecting invalid payloads. The bridge validates every write against the unit's `/api/v1/object-meta` schema and restricts browser writes to explicit allowlisted endpoints.
- **Unsaved Edit Protection**: API parameter edits do not always flip the unit's internal `dirty` flag, so the bridge tracks its own `edited` state and prompts to Save or Discard before switching rigs.
- **macOS Local Network Note**: On macOS Sequoia/Tahoe, ensure your terminal or app has **System Settings → Privacy & Security → Local Network** permission (and disable VPN LAN isolation if active) so Node can reach `192.168.x.x` / `.local` addresses.

## Contributors

- **James Cornett** ([@supplanter64](https://github.com/supplanter64)) — Hardware testing, architecture direction, and project owner
- **Google Gemini** ([@gemini-code-assist](https://github.com/gemini-code-assist)) — API reverse-engineering, bridge server, web UI, documentation, and test suite (built with Antigravity)

## Disclaimer & Trademarks

**HeadRush®** is a registered trademark of **inMusic Brands, Inc.**

This is an independent, unofficial open-source project and is not affiliated with, endorsed by, or sponsored by inMusic Brands, Inc. or HeadRush. **No inMusic or HeadRush source code, firmware, presets, audio/IR/clone files, or artwork are included in this repository.** All code, icons, and documentation in this repository are original; the optional *Unit artwork* toggle (off by default) fetches block images live from your own HeadRush hardware over your local network.


