# HeadRush Control

Zero-dependency Node.js (22+) client, local LAN bridge, CLI, and custom web UI for **HeadRush Flex Prime**, **HeadRush Core**, and **HeadRush Prime** guitar processors over Wi-Fi/LAN.

## Requirements

- **Node.js 22+** (uses built-in `fetch` and `WebSocket`, no `npm install` needed)
- HeadRush unit connected to the same Wi-Fi/LAN with **Remote Web Control** enabled on the unit

## Quick Start

```sh
node client/server.mjs
```

On startup, the bridge:
1. Auto-discovers your HeadRush unit over mDNS (`headrushflexprime.local`, `headrushcore.local`, `headrushprime.local`).
2. Listens on `0.0.0.0:8787` so both your computer and any phone/iPad on the same Wi-Fi can connect.
3. Prints the local URL (`http://localhost:8787`), LAN URLs, and a scannable terminal QR code for Performance Mode (`/perform`).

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
- **Signal Chain Diagram**: All 14 slots and all 5 HeadRush signal routings (`Straight Path`, `Middle Split 3-4-3 / 5-3-3 / 7-2-3`, `Immediate Split`) with custom SVG category icons (optional toggle for unit-hosted artwork), click-to-edit, click/double-click bypass, and drag-and-drop block reordering.
- **Block Parameter Editor**: Rotary SVG knobs (drag, Shift-drag for fine control, scroll wheel, double-click to reset), toggles, dropdowns, dual A/B parameter groups, Slot EQ & mix, plus live **Unit File Browser** (`Browse`) for NAM models, Amp Clones, SuperClones, IRs, and Reverbs.
- **Model & Preset Management**: 3-column model/preset browser (respecting the unit's DSP & 2-instance availability flags), plus inline **Preset** switcher and **`⋯`** menu to **Save**, **Rename**, and **Delete** custom user presets (factory `+` presets are protected).
- **Rig Management & Snapshots**: Rig drawer with search, color tags, `+ New rig`, inline `Rename` / `Delete`, header color-tag picker, `Save` / `Save as…` with unsaved-edit protection, **Export rig (`.hr-rig.json`)**, **Import rig snapshot**, and **Full Unit Backup (`.json`)**.
- **Setlist Manager** (*Rig Drawer → Manage*): Create, rename, delete, add/remove rigs, and reorder rigs in setlists (with read-only protection for `HeadRush Cloud`).
- **Hardware Assignments** (*Assign*): Full 6-footswitch card grid (Toggle / Hold / Scene modes, custom labels, target blocks & operations, State 1 / State 2 scene editing, LED colors, per-slot On/Off/No change & presets) plus **Expression Pedals** (`Pedal 1` onboard A/B & `Pedal 2` external with 4 block/parameter/Min%/Max% slots).
- **Global EQ** (*EQ*): Main Out and Amp Out 4-band parametric EQ with live 400-point DSP frequency response curve, Master Gain, Shelf/Cut toggles, and Reset.
- **Drum Machine** (*Drums*): Play/Stop, Mute, Fill, Bridge, Outro, Accent, Style/Pattern/Kit selectors, Volume & Intensity sliders, Auto tempo / Count-in / Auto fill, and live bar/beat readout.
- **Tempo & Tap Tempo** (*Tempo*): Rolling-average Tap Tempo pad, `−1`/`+1` nudges, and direct BPM entry (`30–240 BPM`).
- **Connection & LAN QR** (*Live* indicator): Displays resolved unit hostname/IP, device ID, live DSP CPU %, manual host switcher, `Auto-discover`, `Scan LAN`, and a scannable SVG QR code for opening `/perform` or `/` on an iPad or phone.

### Performance Mode (`/perform`)
- Stage-ready layout with large rig title, next-rig preview, prev/next stepping (`←`/`→`), 6 tactile footswitch/scene pads (`1`–`6`), full-screen chromatic **Tuner** (`t`), **Global EQ**, **Drums**, **Tap Tempo**, Connection/QR popover, and Screen Wake Lock.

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
  hr.mjs           # Read-only CLI explorer
  ui/
    index.html     # Editor view
    perform.html   # Stage / tablet Performance view
    app.js         # Editor logic, block controls, file browser, rig actions
    chain.js       # 14-slot SVG signal chain & drag-and-drop
    assign.js      # Footswitches, Scenes, and Expression Pedals editor
    setlists.js    # 3-column Setlist Manager
    tools.js       # Connection/LAN QR, Tap Tempo, Drum Machine, and Global EQ popovers
    perform.js     # Performance view logic
    qr.js          # Zero-dependency ISO/IEC 18004 QR generator (SVG + terminal)
    style.css      # Main dark theme styles
    perform.css    # Stage layout styles
backup/
  dump.mjs         # Crawls FileAccess & splits subtree.json into offline reference files
```

## Architecture & Safety Notes

- **Validated Writes**: The unit's raw HTTP API accepts arbitrary types without rejecting invalid payloads. The bridge validates every write against the unit's `/api/v1/object-meta` schema and restricts browser writes to explicit allowlisted endpoints.
- **Unsaved Edit Protection**: API parameter edits do not always flip the unit's internal `dirty` flag, so the bridge tracks its own `edited` state and prompts to Save or Discard before switching rigs.
- **macOS Local Network Note**: On macOS Sequoia/Tahoe, ensure your terminal or app has **System Settings → Privacy & Security → Local Network** permission (and disable VPN LAN isolation if active) so Node can reach `192.168.x.x` / `.local` addresses.
