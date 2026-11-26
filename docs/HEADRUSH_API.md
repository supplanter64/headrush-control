# HeadRush Local Web API Reference

> Auto-generated from live HeadRush unit `/api/v1/subtree` metadata via `scripts/api-snapshot.mjs`.

## 1. Wire Protocol

All HeadRush Flex Prime, Core, and Prime units expose the same HTTP + WebSocket API on port `80` when **Remote Web Control** is enabled:

| Transport | Endpoint | Purpose |
| --- | --- | --- |
| `GET` | `/api/v1/subtree[/path]` | Entire object tree (`{ path: { meta, value } }`) |
| `GET` | `/api/v1/object-meta<path>` | Schema (`properties`, `x-methods`) for one object |
| `GET` | `/api/v1/object-properties<path>` | Current property values (`{ prop: value }`) |
| `PUT` | `/api/v1/object-properties<path>` | Write JSON object `{ prop: value }` *(note: unit does not reject wrong types — always validate against `object-meta` first)* |
| `POST` | `/api/v1/object-method<path>/<name>` | RPC call with `{ "arguments": [...] }`, returns `{ "methodReturnValue": ... }` |
| `WS` | `ws://<host>/` | Real-time push notifications (`propertyValueChanged`, `objectAdded`, `objectRemoved`, `webAccessChanged`) |
| `GET` | `/files/Evil/Web/Blocks/img/<Model>.webp` | Built-in block artwork |

### Number Normalization (`normalizeAlgo`)

Floating-point parameters (`type: "number"`) are stored normalized in `0..1`, while `minimum` and `maximum` give real-unit bounds:

- **`0` / Linear** (default): `real = min + (max - min) * norm`
- **`5` / Squared** (e.g. EQ `Q1..Q4`): `real = min + (max - min) * norm²`
- **`6` / Exponential** (e.g. frequencies `HP`, `SltEQF`): `real = min * (max / min)^norm`

## 2. Unit Comparison

| Feature | HeadRush Flex Prime (`HG12`) | HeadRush Core (`HV01`) |
| --- | --- | --- |
| **Footswitches** | 6 | 10 |
| **Signal Routings** | 5 (`S`, `SPS-1`, `SPS-2`, `SPS-3`, `PS-1`) | 10 (`S`, `SPS-1`, `SPS-2`, `SPS-3`, `PS-1`, `Vocal`, `Dual`, `Dual Vox-4`, `Dual Vox-2`, `DualGuit`) |
| **Models (unique)** | 132 | 139 |
| **Categories** | 19 | 20 |
| **hasVocals** | false | true |
| **hasExtAmp** | false | true |
| **hasAltOut** | false | true |
| **hasSeperateOutput** | false | true |
| **hasExternalStorage** | false | true |
| **hasSongView** | false | false |
| **is4Inch** | true | false |

## 3. API & Engine Objects

### `/Evil/API/Blocks`

*Availability: All captured units*

**Methods**

| Method | Signature |
| --- | --- |
| `blockPresets` | `(string) -> string[]` |
| `categoryBlocks` | `(string, boolean) -> string[]` |
| `categoryBlocksFlags` | `(string, integer) -> integer[]` |
| `categoryOfBlock` | `(string) -> string` |
| `createPreset` | `(string, integer, string, boolean) -> boolean` |
| `deletePreset` | `(string, string) -> boolean` |
| `deserializeBlock` | `(string, integer, string) -> void` |
| `loadBlockPreset` | `(string, string, integer) -> boolean` |
| `renamePreset` | `(string, string, string) -> boolean` |
| `serializeBlock` | `(string, integer) -> string` |

**Properties**

| Property | Type & Options |
| --- | --- |
| `BlockSelectorCategories` | string[] |
| `BlockSelectorCategoriesForDisplay` | string[] |
| `ModuleTypes` | string[] |

### `/Evil/API/FileAccess`

*Availability: All captured units*

**Methods**

| Method | Signature |
| --- | --- |
| `ls` | `(string, integer) -> string[]` |

### `/Evil/API/RigSaveDialog`

*Availability: All captured units*

**Methods**

| Method | Signature |
| --- | --- |
| `cancel` | `() -> void` |
| `discard` | `() -> boolean` |
| `save` | `() -> boolean` |
| `saveRigAs` | `(string) -> boolean` |

**Properties**

| Property | Type & Options |
| --- | --- |
| `canSaveNewRig` | boolean |
| `displayDialog` | boolean |

### `/Evil/API/Rigs`

*Availability: All captured units*

**Methods**

| Method | Signature |
| --- | --- |
| `canSaveNewRig` | `() -> boolean` |
| `deleteRig` | `(string) -> boolean` |
| `getSortIsAscending` | `() -> boolean` |
| `getSortMode` | `() -> integer` |
| `loadRig` | `(string, string) -> boolean` |
| `loadRigConfirm` | `(string, string) -> boolean` |
| `makeNewRig` | `(integer) -> boolean` |
| `makeNewRigConfirm` | `(integer) -> boolean` |
| `renameLoadedRig` | `(string) -> boolean` |
| `renameRig` | `(string, string) -> boolean` |
| `saveRig` | `() -> boolean` |
| `saveRigAs` | `(string, integer) -> boolean` |
| `setNameFilter` | `(string) -> boolean` |
| `sortColor` | `(boolean) -> boolean` |
| `sortDate` | `(boolean) -> boolean` |
| `sortName` | `(boolean) -> boolean` |
| `sortOrder` | `(boolean) -> boolean` |

**Properties**

| Property | Type & Options |
| --- | --- |
| `AllRigColors` | integer[] · read-only |
| `AllRigIds` | string[] · read-only |
| `AllRigNames` | string[] · read-only |
| `RigColors` | integer[] · read-only |
| `RigIds` | string[] · read-only |
| `RigNames` | string[] · read-only |
| `RigSrIds` | string[] · read-only |
| `availableProgMIDICC` | integer[] · read-only |
| `dirty` | boolean |
| `hasAltOut` | boolean · read-only |
| `hasExtAmp` | boolean · read-only |
| `hasExternalStorage` | boolean · read-only |
| `hasSeperateOutput` | boolean · read-only |
| `hasSongView` | boolean · read-only |
| `hasVocals` | boolean · read-only |
| `is4Inch` | boolean · read-only |
| `loadedColor` | integer · -2147483648..2147483647 |
| `loadedID` | string · read-only |
| `loadedName` | string · read-only |
| `loadedProgMIDICC` | integer · -2147483648..2147483647 |
| `loadedSrID` | string · read-only |
| `product` | string · read-only |
| `usesCloudStagingEnv` | boolean · read-only |

### `/Evil/API/Setlists`

*Availability: All captured units*

**Methods**

| Method | Signature |
| --- | --- |
| `deleteRigFromCloudSetlist` | `(string) -> boolean` |
| `deleteSetlist` | `(string) -> boolean` |
| `deleteSetlistRig` | `(string) -> boolean` |
| `getSetlist` | `(string) -> string` |
| `loadSetlist` | `(string, boolean) -> boolean` |
| `numSetlistsContainingRig` | `(string) -> integer` |
| `renameSetlist` | `(string, string) -> boolean` |
| `saveSetlist` | `(string, string) -> string` |

**Properties**

| Property | Type & Options |
| --- | --- |
| `SetlistCounts` | integer[] · read-only |
| `SetlistIds` | string[] · read-only |
| `SetlistNames` | string[] · read-only |
| `loadedID` | string · read-only |
| `loadedName` | string · read-only |

### `/Evil/API/Tone3000`

*Availability: All captured units*

**Methods**

| Method | Signature |
| --- | --- |
| `completeLogin` | `(string) -> string` |
| `downloadModelForDemo` | `(integer, string, string) -> string` |
| `downloadModelToDevice` | `(integer, string, string) -> string` |
| `fetchModels` | `(string) -> string` |
| `getCurrentUser` | `() -> string` |
| `logout` | `() -> boolean` |
| `searchTones` | `(string) -> string` |
| `startDemo` | `(string) -> string` |
| `startLogin` | `() -> boolean` |
| `startLoginGetAuthUrl` | `() -> string` |
| `stopDemo` | `() -> boolean` |

**Properties**

| Property | Type & Options |
| --- | --- |
| `authUrl` | string · read-only |
| `isLoggedIn` | boolean · read-only |
| `loginStep` | integer · read-only · -2147483648..2147483647 |
| `searchInProgress` | boolean · read-only |

### `/Evil/Cloud/Master`

*Availability: All captured units*

**Methods**

| Method | Signature |
| --- | --- |
| `deleteItem` | `(string) -> void` |
| `downloadClone` | `(string, string) -> boolean` |
| `downloadRig` | `(string, string) -> boolean` |
| `getAmpCloneCountByID` | `(string) -> integer` |
| `getIRCountByID` | `(string) -> integer` |
| `getRigHasPresetAttachments` | `(string) -> boolean` |
| `getRigType` | `(string) -> string` |
| `logout` | `() -> void` |
| `requestGet` | `(string, string, string[], string[]) -> string` |
| `requestPost` | `(string, string, string) -> boolean` |
| `requestUserCodeForLogin` | `() -> void` |
| `startCloneDemo` | `(string) -> void` |
| `startDemo` | `(string) -> void` |
| `stopDemo` | `() -> void` |
| `uploadClone` | `(string, string) -> boolean` |
| `uploadRig` | `(string, string) -> boolean` |

**Properties**

| Property | Type & Options |
| --- | --- |
| `demoLoaded` | string · read-only |
| `demoLoading` | string · read-only |
| `include_release_types` | string[] · read-only |
| `isloggedIn` | boolean · read-only |
| `loginInProgress` | boolean · read-only |
| `release_type` | string · read-only |
| `rigUploading` | boolean · read-only |
| `unsupported_capabilities` | string[] · read-only |
| `urlForLogin` | string · read-only |
| `urlForProfile` | string · read-only |
| `userCodeForLogin` | string · read-only |

### `/Evil/Engine/AudioCtrl/Input`

*Availability: All captured units*

**Properties**

| Property | Type & Options |
| --- | --- |
| `TunerOn` | boolean |

### `/Evil/Engine/AudioCtrl/Tuner`

*Availability: All captured units*

**Properties**

| Property | Type & Options |
| --- | --- |
| `TunerInput` | boolean · [Tune GT1, Tune GT2] |
| `TunerMuting` | boolean |
| `TunerMutingVox` | boolean |
| `TunerVoxDry` | boolean |
| `labels` | string[] · read-only |
| `order` | string[] · read-only |

### `/Evil/Engine/CPUMeter`

*Availability: All captured units*

**Properties**

| Property | Type & Options |
| --- | --- |
| `CPUTimeSmoothed` | number · 0..200 · `%.0f %%` |

### `/Evil/Engine/DrumsCtrl`

*Availability: All captured units*

**Methods**

| Method | Signature |
| --- | --- |
| `createPreset` | `(string) -> boolean` |
| `deletePreset` | `(string) -> boolean` |
| `drumsPageClosed` | `() -> void` |
| `drumsPageOpened` | `() -> void` |
| `extractImg` | `(string) -> string` |
| `loadPreset` | `(string) -> boolean` |
| `playAccent` | `() -> void` |
| `playBridge` | `() -> void` |
| `playFill` | `() -> void` |
| `playOutro` | `() -> void` |
| `presets` | `() -> string[]` |
| `renamePreset` | `(string, string) -> boolean` |
| `restart` | `() -> void` |
| `saveCurrentPreset` | `() -> boolean` |
| `stopAccent` | `() -> void` |
| `toggleMute` | `() -> void` |
| `togglePlay` | `() -> void` |

**Properties**

| Property | Type & Options |
| --- | --- |
| `AccQuantise` | boolean |
| `AccentLevel` | number · 0..100 · `%.0f %%` |
| `AccentOneshot` | boolean |
| `AccentSel` | integer · 0..6 · [Crash 1, Crash 2, Crash 1+2, Splash, Kick & C1, … (7)] |
| `AutoFill` | boolean |
| `AutoFillRate` | integer · 0..14 · [2, 3, 4, 5, 6, … (15)] |
| `AutoPedal` | boolean |
| `AutoTempo` | boolean |
| `Colour` | integer · 0..13 |
| `CountIn` | boolean |
| `CymbVol` | number · 0..100 · `%.0f %%` |
| `Drive` | number · 0..100 · `%.0f %%` |
| `Fill1Alwd` | boolean |
| `Fill2Alwd` | boolean |
| `Fill3Alwd` | boolean |
| `Fill4Alwd` | boolean |
| `Fill5Alwd` | boolean |
| `Fill6Alwd` | boolean |
| `Fill7Alwd` | boolean |
| `Fill8Alwd` | boolean |
| `FillMode` | integer · 0..9 · [Rnd-Rob, Random, 1, 2, 3, … (10)] |
| `FillModeList` | string[] · read-only |
| `Groove` | integer · 0..3 · [1/16 Swing, 1/8 Swing, 1/4 Swing, Unsteady] |
| `GrooveDepth` | number · 0..100 · `%.0f %%` |
| `Intensity` | number · -100..100 · `%.0f %%` |
| `KickVol` | number · 0..100 · `%.0f %%` |
| `Kit` | string |
| `KitList` | string[] · read-only |
| `Length` | number · 0..100 · `%.0f %%` |
| `LoadedPreset` | string · fileType=14 (`Drum Machine/Presets`) |
| `LooperFSIndex` | integer · 0..5 · [0, 1, 2, 3, 4, 5] |
| `MissingKit` | string |
| `Mode` | integer · 0..2 · [Bridge, Fill, Fill Hold] |
| `PartInfo` | string |
| `Reverb` | number · 0..100 · `%.0f %%` |
| `SnareVol` | number · 0..100 · `%.0f %%` |
| `StyleList` | integer · 0..14 · [Blues, Country, Dance, Funk, Jazz, … (15)] |
| `StyleVari` | string |
| `StyleVariList` | string[] · read-only |
| `Tempo` | number · 30..240 · `%.2f BPM` |
| `Timbre` | number · -100..100 · `%.0f %%` |
| `TomVol` | number · 0..100 · `%.0f %%` |
| `Tune` | number · -100..100 · `%.0f %%` |
| `Vol` | number · 0..100 · `%.0f %%` |
| `barCount` | integer · read-only · -2147483648..2147483647 |
| `beatCount` | integer · read-only · -2147483648..2147483647 |
| `currentBar` | integer · read-only · -2147483648..2147483647 |
| `currentBeat` | integer · read-only · -2147483648..2147483647 |
| `isFillEngaged` | integer · read-only · -2147483648..2147483647 |
| `isMuted` | integer · read-only · -2147483648..2147483647 |
| `isPlaying` | integer · read-only · -2147483648..2147483647 |

### `/Evil/Engine/FFTCtrl`

*Availability: All captured units*

**Properties**

| Property | Type & Options |
| --- | --- |
| `TunerCents` | number · -100..100 · `%.1f Cents` |
| `TunerLow` | boolean · [Guitar, Bass] |
| `TunerRef` | integer · 410..480 |
| `TunerString` | string |

### `/Evil/Engine/FootSwitch`

*Availability: All captured units*

**Methods**

| Method | Signature |
| --- | --- |
| `createNewSceneState` | `(integer, integer) -> void` |
| `moveAssignment` | `(integer, integer) -> boolean` |
| `operationEnableList` | `(integer, string) -> boolean[]` |
| `operationList` | `(integer, string) -> string[]` |

**Properties**

| Property | Type & Options |
| --- | --- |
| `AnySwitchDoubling` | boolean · [N, Y] |
| `ExtAmpBoth` | boolean |
| `ExtAmpColour` | string[] · read-only |
| `ExtAmpRing` | boolean |
| `ExtAmpTip` | boolean |
| `FootSwitchColour<n> (10×)` | integer · -1..13 |
| `FootSwitchOn<n> (10×)` | boolean |
| `FootSwitchText<n> (10×)` | string |
| `FootSwitchTextEditable<n> (10×)` | boolean |
| `FootswitchHeld<n> (10×)` | boolean · [Released, Held] |
| `LastScene` | integer · -1..9 |
| `LastSceneState` | integer · 0..1 |
| `MacroColour<n> (10×)` | integer · 0..13 |
| `MetronomeColour` | string[] · read-only |
| `MicOutColour` | string[] · read-only |
| `ModeNew<n> (10×)` | integer · 0..2 · [Toggle, Hold, Scene] |
| `ModeSkipHold<n> (10×)` | boolean |
| `Module<n> (10×)` | string |
| `ModuleList<n> (10×)` | string[] · read-only |
| `Operation<n> (10×)` | string |
| `Scene<n>Slot<slot>Preset (140×)` | string |
| `Scene<n>_<slot>_Effect (140×)` | string |
| `Scene<n>_<slot>_Mode (140×)` | integer · 0..2 |
| `SceneActive<n> (10×)` | boolean |
| `SceneDoubleSwitch<n> (10×)` | integer · 0..2 · [No Change, A, B] |
| `SceneExtAmp<n> (10×)` | integer · 0..4 · [No Change, None, Tip, Ring, Both] |
| `SceneMIDIOut<n> (10×)` | string |
| `SceneNumberOfStates<n> (10×)` | integer · 1..2 |
| `ScenePathSwitch<n> (10×)` | integer · 0..2 · [No Change, A, B] |
| `SceneState<n> (10×)` | integer · 0..1 |
| `State2MacroColour<n> (10×)` | integer · 0..13 |
| `State2Scene<n>Slot<slot>Preset (140×)` | string |
| `State2Scene<n>_<slot>_Effect (140×)` | string |
| `State2Scene<n>_<slot>_Mode (140×)` | integer · 0..2 |
| `State2SceneDoubleSwitch<n> (10×)` | integer · 0..2 · [No Change, A, B] |
| `State2SceneExtAmp<n> (10×)` | integer · 0..4 · [No Change, None, Tip, Ring, Both] |
| `State2SceneMIDIOut<n> (10×)` | string |
| `State2ScenePathSwitch<n> (10×)` | integer · 0..2 · [No Change, A, B] |
| `UserFootSwitchText<n> (10×)` | string |

### `/Evil/Engine/GlobalEQAmp`

*Availability: All captured units*

**Properties**

| Property | Type & Options |
| --- | --- |
| `Curve` | number[] · read-only |
| `Freq1` | number · 20..500 · `%.0f Hz` |
| `Freq2` | number · 100..1000 · `%.0f Hz` |
| `Freq3` | number · 500..5000 · `%.0f Hz` |
| `Freq4` | number · 500..20000 · `%.0f Hz` |
| `Gain<n> (4×)` | number · -12..12 · `%.1f dB` |
| `MasterGain` | number · -24..12 · `%.1f dB` |
| `On` | boolean |
| `Q1` | number · 0.10000000149011612..10 · `%.1f` · algo=5 |
| `Q2` | number · 0.10000000149011612..10 · `%.1f` · algo=5 |
| `Q3` | number · 0.10000000149011612..10 · `%.1f` · algo=5 |
| `Q4` | number · 0.10000000149011612..10 · `%.1f` · algo=5 |
| `Type1, Type4` | boolean · [Shelf, Cut] |

### `/Evil/Engine/GlobalEQMain`

*Availability: All captured units*

**Methods**

| Method | Signature |
| --- | --- |
| `reset` | `() -> void` |

**Properties**

| Property | Type & Options |
| --- | --- |
| `Curve` | number[] · read-only |
| `Freq1` | number · 20..500 · `%.0f Hz` |
| `Freq2` | number · 100..1000 · `%.0f Hz` |
| `Freq3` | number · 500..5000 · `%.0f Hz` |
| `Freq4` | number · 500..20000 · `%.0f Hz` |
| `Gain<n> (4×)` | number · -12..12 · `%.1f dB` |
| `MasterGain` | number · -24..12 · `%.1f dB` |
| `On` | boolean |
| `Q1` | number · 0.10000000149011612..10 · `%.1f` · algo=5 |
| `Q2` | number · 0.10000000149011612..10 · `%.1f` · algo=5 |
| `Q3` | number · 0.10000000149011612..10 · `%.1f` · algo=5 |
| `Q4` | number · 0.10000000149011612..10 · `%.1f` · algo=5 |
| `Type1, Type4` | boolean · [Shelf, Cut] |

### `/Evil/Engine/MIDIOutCtrl`

*Availability: All captured units*

**Methods**

| Method | Signature |
| --- | --- |
| `createPreset` | `(string) -> boolean` |
| `deletePreset` | `(string) -> boolean` |
| `hasChanges` | `() -> boolean` |
| `loadPreset` | `(string, boolean) -> boolean` |
| `presets` | `() -> string[]` |
| `renamePreset` | `(string, string) -> boolean` |
| `saveCurrentPreset` | `() -> boolean` |
| `test` | `() -> void` |

**Properties**

| Property | Type & Options |
| --- | --- |
| `Chan<n> (5×)` | integer · 1..16 |
| `ChanAlt<n> (5×)` | integer · 1..16 |
| `HasAlt` | boolean |
| `LSB<n> (5×)` | integer · -1..127 |
| `LSBAlt<n> (5×)` | integer · -1..127 |
| `LoadedPreset` | string · fileType=13 (`Settings/MIDI Out Messages`) |
| `MSB<n> (5×)` | integer · -1..127 |
| `MSBAlt<n> (5×)` | integer · -1..127 |
| `ShowAlt` | boolean |
| `ShowGroup` | integer · 0..4 · [1, 2, 3, 4, 5] |
| `Type<n> (5×)` | integer · 0..4 · [None, Program Change, Control Change, Note-On, Note-Off] |
| `TypeAlt<n> (5×)` | integer · 0..4 · [None, Program Change, Control Change, Note-On, Note-Off] |
| `Val<n> (10×)` | integer · 0..127 |
| `Val1Alt<n> (5×)` | integer · 0..127 |
| `Val2Alt<n> (5×)` | integer · 0..127 |
| `disabled` | string[] · read-only |
| `labels` | string[] · read-only |
| `order` | string[] · read-only |

### `/Evil/Engine/Mic`

*Availability: HeadRush Core only*

**Properties**

| Property | Type & Options |
| --- | --- |
| `CompMakeUp` | number · 0..40 · `%.1f dB` |
| `CompThresh` | number · -60..0 · `%.1f dB` |
| `EQHigh` | number · -12..12 · `%.1f dB` |
| `EQHighMid` | number · -12..12 · `%.1f dB` |
| `EQLow` | number · -12..12 · `%.1f dB` |
| `EQLowMid` | number · -12..12 · `%.1f dB` |
| `EQOn` | boolean |
| `GateThresh` | number · -120..0 · `%.1f dB` |
| `HP` | number · 5..1000 · `%.0f Hz` · algo=6 |
| `Level` | number · -60..12 · `%.1f dB` |
| `On` | boolean |

### `/Evil/Engine/MicDryOut`

*Availability: HeadRush Core only*

**Methods**

| Method | Signature |
| --- | --- |
| `createPreset` | `(string) -> boolean` |
| `deletePreset` | `(string) -> boolean` |
| `loadPreset` | `(string) -> boolean` |
| `presets` | `() -> string[]` |
| `renamePreset` | `(string, string) -> boolean` |
| `saveCurrentPreset` | `() -> boolean` |

**Properties**

| Property | Type & Options |
| --- | --- |
| `CompMakeUp` | number · 0..40 · `%.1f dB` |
| `CompThresh` | number · -60..0 · `%.1f dB` |
| `EQHigh` | number · -12..12 · `%.1f dB` |
| `EQHighMid` | number · -12..12 · `%.1f dB` |
| `EQLow` | number · -12..12 · `%.1f dB` |
| `EQLowMid` | number · -12..12 · `%.1f dB` |
| `EQOn` | boolean |
| `GateThresh` | number · -120..0 · `%.1f dB` |
| `HP` | number · 5..1000 · `%.0f Hz` · algo=6 |
| `Level` | number · -60..12 · `%.1f dB` |
| `LoadedPreset` | string · fileType=11 (`Settings/Mic Dry Out`) |
| `On` | boolean |
| `disabled` | string[] · read-only |
| `labels` | string[] · read-only |
| `order` | string[] · read-only |

### `/Evil/Engine/Patch/Chain`

*Availability: All captured units*

**Methods**

| Method | Signature |
| --- | --- |
| `setModuleTypeInternal` | `(integer, integer) -> void` |

**Properties**

| Property | Type & Options |
| --- | --- |
| `CanDouble<n> (14×)` | boolean · [no, yes] |
| `DoubleSwitch` | boolean · [A, B] |
| `EffectType<n> (14×)` | integer · 0..5 · [Normal, Pedal, Amp, Cab, External, Looper] |
| `Lock` | boolean · [Unlocked, Locked] |
| `LockVox` | boolean · [Unlocked, Locked] |
| `ModuleType<n> (14×)` | integer · 0..277 |
| `ModuleTypeSimplified<n> (14×)` | integer · 0..140 |
| `RigIsStereo` | boolean · [Mono, Stereo] |
| `Routing` | integer · 0..9 · [S, SPS-1, SPS-2, SPS-3, PS-1, … (10)] |
| `Tails` | boolean · [no, yes] |
| `VoxIsStereo` | boolean · [Mono, Stereo] |

### `/Evil/Engine/Patch/Input`

*Availability: All captured units*

**Properties**

| Property | Type & Options |
| --- | --- |
| `FilterThreshold` | number · -120..-60 · `%.1f dB` |
| `GateRelease` | number · 1..3000 · `%.0f ms` · algo=6 |
| `GateThresh` | number · -120..0 · `%.1f dB` |
| `InputGain` | number · -60..12 · `%.1f dB` |
| `Lock` | boolean · [Unlocked, Locked] |
| `PPTEndThresh` | number · 0..100 · `%.0f %%` |
| `PPTInGain` | number · -18..18 · `%.1f dB` |
| `PPTMono` | boolean · [Poly, Mono] |
| `PPTRange` | integer · 0..2 · [Low (Slow), Normal, High (Fast)] |
| `PPTRetrigger` | boolean |
| `PPTTrigThresh` | number · 0..100 · `%.0f %%` |
| `PresetName` | string |
| `RigInput` | boolean · [Guitar, FX Ret L] |
| `disabled` | string[] · read-only |
| `labels` | string[] · read-only |
| `order` | string[] · read-only |

### `/Evil/Engine/Patch/Input_Vocal`

*Availability: HeadRush Core only*

**Properties**

| Property | Type & Options |
| --- | --- |
| `EQHigh` | number · -12..12 · `%.1f dB` |
| `EQHighF` | number · 2000..16000 · `%.0f Hz` · algo=6 |
| `EQLow` | number · -12..12 · `%.1f dB` |
| `EQLowF` | number · 20..500 · `%.0f Hz` · algo=6 |
| `EQMid` | number · -12..12 · `%.1f dB` |
| `EQMidF` | number · 200..4000 · `%.0f Hz` · algo=6 |
| `FilterThreshold` | number · -120..-60 · `%.1f dB` |
| `GateRelease` | number · 1..3000 · `%.0f ms` · algo=6 |
| `GateThresh` | number · -120..0 · `%.1f dB` |
| `HP` | number · 5..1000 · `%.0f Hz` · algo=6 |
| `LockVox` | boolean · [Unlocked, Locked] |
| `PresetName` | string |
| `disabled` | string[] · read-only |
| `labels` | string[] · read-only |
| `order` | string[] · read-only |

### `/Evil/Engine/Patch/Mix`

*Availability: All captured units*

**Properties**

| Property | Type & Options |
| --- | --- |
| `Para1Level` | number · -60..12 · `%.1f dB` |
| `Para1Pan` | number · -100..100 · `%.0f %%` |
| `Para2Level` | number · -60..12 · `%.1f dB` |
| `Para2Pan` | number · -100..100 · `%.0f %%` |
| `ParaDelay` | number · -30000..30000 · `%.0f µs` |
| `ParaXFade` | number · -100..100 · `%.0f %%` |
| `PresetName` | string |
| `disabled` | string[] · read-only |
| `labels` | string[] · read-only |
| `order` | string[] · read-only |

### `/Evil/Engine/Patch/Output`

*Availability: All captured units*

**Properties**

| Property | Type & Options |
| --- | --- |
| `PresetName` | string |
| `RigVolume` | number · -60..36 · `%.1f dB` |
| `RigWidth` | number · 0..100 · `%.0f %%` |
| `ToAmpGain` | number · -60..12 · `%.1f dB` |
| `disabled` | string[] · read-only |
| `labels` | string[] · read-only |
| `order` | string[] · read-only |

### `/Evil/Engine/Patch/Output_Vocal`

*Availability: HeadRush Core only*

**Properties**

| Property | Type & Options |
| --- | --- |
| `PresetName` | string |
| `RigVolume` | number · -60..36 · `%.1f dB` |
| `RigWidth` | number · 0..100 · `%.0f %%` |
| `disabled` | string[] · read-only |
| `labels` | string[] · read-only |
| `order` | string[] · read-only |

### `/Evil/Engine/Patch/Rig`

*Availability: All captured units*

**Properties**

| Property | Type & Options |
| --- | --- |
| `ExtAmp` | integer · 0..3 · [None, Tip, Ring, Both] |
| `MIDIOut` | string |
| `PresetName` | string |
| `RigCurPedalAB` | boolean · [A, B] |
| `Tempo` | number · 30..240 · `%.2f BPM` |
| `TempoFromMaster` | boolean · [Fixed, Current] |
| `disabled` | string[] · read-only |
| `labels` | string[] · read-only |
| `order` | string[] · read-only |

### `/Evil/Engine/Pedal1`

*Availability: All captured units*

**Methods**

| Method | Signature |
| --- | --- |
| `paramList` | `(integer, string) -> string[]` |

**Properties**

| Property | Type & Options |
| --- | --- |
| `AssignmentColour<n> (4×)` | integer · -1..13 |
| `AutoEngageDelay` | number · 0..5000 · `%.0f ms` |
| `AutoEngageMode` | integer · 0..2 · [TOE UP, TOE DOWN, STOP] |
| `ExternalPedalMode` | boolean |
| `Max<n> (4×)` | number · 0..100 · `%.0f %%` |
| `Min<n> (4×)` | number · 0..100 · `%.0f %%` |
| `Module<n> (4×)` | string |
| `ModuleList<n> (4×)` | string[] · read-only |
| `Param<n> (4×)` | string |
| `PedalAssignment` | boolean · [A, B] |
| `PedalAssignmentEdit` | integer · 0..1 · [A, B] |
| `PedalMode` | integer · 0..2 · [Classic, Advanced, Auto-Engage] |
| `SlotIsControlled<n> (14×)` | boolean |

### `/Evil/Engine/Pedal2`

*Availability: All captured units*

**Methods**

| Method | Signature |
| --- | --- |
| `paramList` | `(integer, string) -> string[]` |

**Properties**

| Property | Type & Options |
| --- | --- |
| `AssignmentColour<n> (4×)` | integer · -1..13 |
| `AutoEngageDelay` | number · 0..5000 · `%.0f ms` |
| `AutoEngageMode` | integer · 0..2 · [TOE UP, TOE DOWN, STOP] |
| `Max<n> (4×)` | number · 0..100 · `%.0f %%` |
| `Min<n> (4×)` | number · 0..100 · `%.0f %%` |
| `Module<n> (4×)` | string |
| `ModuleList<n> (4×)` | string[] · read-only |
| `Param<n> (4×)` | string |
| `SlotIsControlled<n> (14×)` | boolean |

### `/Evil/Engine/Settings/Audio`

*Availability: All captured units*

**Properties**

| Property | Type & Options |
| --- | --- |
| `Advanced` | boolean |
| `AltOutPhones` | boolean |
| `AltOutTFS` | boolean |
| `AltOutXLR` | boolean |
| `AltSignalSource` | integer · 0..22 · [Rig Input, HeadRush Amp Input, HeadRush Amp Output, HeadRush Cab Input, HeadRush Cab Output, … (23)] |
| `DrumsOutPhones` | boolean |
| `DrumsOutTFS` | boolean |
| `DrumsOutXLR` | boolean |
| `ExternalReturnStereo` | boolean |
| `ExternalSendStereo` | boolean |
| `FXReturnLevel` | boolean · [Stomp, Rack] |
| `GroundLift` | boolean |
| `Guitar2OutPhones` | boolean |
| `Guitar2OutTFS` | boolean |
| `Guitar2OutXLR` | boolean |
| `GuitarOutPhones` | boolean |
| `GuitarOutTFS` | boolean |
| `GuitarOutXLR` | boolean |
| `MainOutLevel` | boolean · [Line, Amp] |
| `PhantomPower` | boolean |
| `PracticeToolOutPhones` | boolean |
| `PracticeToolOutTFS` | boolean |
| `PracticeToolOutXLR` | boolean |
| `ReRout14` | integer · 0..4 · [Out 1, Out 2, 1/2 Split, Out 1+2, Out 3] |
| `ReRoutPhones` | integer · 0..4 · [Out 1, Out 2, 1/2 Split, Out 1+2, Out 3] |
| `ReRoutXLR` | integer · 0..4 · [Out 1, Out 2, 1/2 Split, Out 1+2, Out 3] |
| `RigInput` | integer · 0..2 · [Guitar, FX Return L, Per Rig] |
| `VocalDryOutPhones` | boolean |
| `VocalDryOutTFS` | boolean |
| `VocalDryOutXLR` | boolean |
| `VocalOutPhones` | boolean |
| `VocalOutTFS` | boolean |
| `VocalOutXLR` | boolean |
| `labels` | string[] · read-only |
| `order` | string[] · read-only |

### `/Evil/Engine/Settings/ExpressionPedal`

*Availability: All captured units*

**Properties**

| Property | Type & Options |
| --- | --- |
| `AutoPedal` | boolean |
| `EnterTunerOnZeroVolume` | boolean |
| `PedalPolarity` | boolean · [Normal, Inverted] |
| `PulseSendingSwitch` | boolean · [Latch, Momentary] |
| `labels` | string[] · read-only |
| `order` | string[] · read-only |

### `/Evil/Engine/Settings/General`

*Availability: All captured units*

**Properties**

| Property | Type & Options |
| --- | --- |
| `AutoAmpCab` | boolean |
| `AutoAssignments` | boolean |
| `ConfirmDirtyFlag` | boolean |
| `InvertTempoLED` | integer · 0..2 · [Inverted, Normal, Off] |
| `LooperFSAssignment` | integer · 0..3 · [Looper, Bank A/B, Drums, Practice] |
| `OnPressFS` | boolean · [On Release, On Press*] |
| `TunerFSAssignment` | integer · 0..3 · [Tuner, Bank A/B, Drums, Practice] |
| `labels` | string[] · read-only |
| `order` | string[] · read-only |

### `/Evil/Engine/Settings/Midi`

*Availability: All captured units*

**Properties**

| Property | Type & Options |
| --- | --- |
| `Channel` | integer · 0..16 · [Omni, 1, 2, 3, 4, … (17)] |
| `MBCIn` | boolean |
| `MIDIThrough` | boolean |
| `ReceiveProgramChange` | boolean |
| `SendProgramChange` | boolean |
| `labels` | string[] · read-only |
| `order` | string[] · read-only |

### `/Evil/Engine/Settings/StorageInfo`

*Availability: All captured units*

**Properties**

| Property | Type & Options |
| --- | --- |
| `UsedSpace` | number · 0..1 · `%.0f %%` |
| `UsedSpaceString` | string |
| `labels` | string[] · read-only |
| `order` | string[] · read-only |

### `/Evil/Engine/Tempo`

*Availability: All captured units*

**Properties**

| Property | Type & Options |
| --- | --- |
| `Tempo` | number · 30..240 · `%.2f BPM` |
| `TempoMaj` | number · 30..240 · `%.0f` |
| `TempoSub` | number · -0.10000000149011612..1 · `%.2f` |

### `/Evil/Gui`

*Availability: All captured units*

**Properties**

| Property | Type & Options |
| --- | --- |
| `AppVersion` | string · read-only |
| `DeviceName` | string · read-only |

## 4. File-Backed Patch Blocks (`FileAccess/ls`)

Pass `fileType = 0` to `/Evil/API/FileAccess/ls` for subfolders, or the block's `fileType` for matching files:

| Block | Patch Path | Properties (`fileType` · `startPath`) |
| --- | --- | --- |
| Amp Clone | `/Evil/Engine/Patch/Amp_Clone` | `LoadedClone` (7 · `Amp Clones`), `LoadedClone2` (7 · `Amp Clones`) |
| C-Verb | `/Evil/Engine/Patch/C-Verb` | `ReverbFile` (12 · `Reverbs`) |
| IR | `/Evil/Engine/Patch/IR` | `IR` (2 · `Impulse Responses`), `IR2` (2 · `Impulse Responses`) |
| IR (1024) | `/Evil/Engine/Patch/IR_(1024)` | `IR` (2 · `Impulse Responses`), `IR2` (2 · `Impulse Responses`) |
| Neural Amp Modeler | `/Evil/Engine/Patch/Neural_Amp_Modeler` | `LoadedClone` (9 · `Neural Amp Modeler`), `LoadedClone2` (9 · `Neural Amp Modeler`) |
| Pedal Clone | `/Evil/Engine/Patch/Pedal_Clone` | `LoadedClone` (7 · `Amp Clones`), `LoadedClone2` (7 · `Amp Clones`) |
| SuperClone | `/Evil/Engine/Patch/SuperClone` | `LoadedClone` (8 · `SuperClones`), `LoadedClone2` (8 · `SuperClones`) |

## 5. Handling Firmware Updates

When HeadRush releases a firmware update:

1. **Check for API changes against your saved baseline** (with the updated unit online):
   ```sh
   node scripts/api-snapshot.mjs diff docs/api-core.json --live
   # or for Flex Prime:
   node scripts/api-snapshot.mjs diff docs/api-flexprime.json --live
   ```
2. **What updates automatically without code changes**: new amp/cab/FX models, categories, presets, block parameters, and Global Settings toggles are read dynamically from live metadata at runtime.
3. **What to check if `diff` flags changes**: new `Chain.Routing` layouts (update `ROUTINGS` in `client/ui/chain.js`), new `product` codes (update `PRODUCT_NAMES` in `client/server.mjs`), or changed/renamed RPC method signatures in `x-methods`.
4. **Refresh the saved JSON schema & Markdown docs**:
   ```sh
   node scripts/api-snapshot.mjs capture
   node scripts/api-snapshot.mjs docs
   ```
