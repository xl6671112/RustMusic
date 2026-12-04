# Community main-entry IPC audit

Catalog commit: `059e18f45ddc45e2a7768c1eaffbf07d71484d98`.

The catalog contains 93 packages, including 33 with a main entry. All 33 original
archives were checked against their catalog SHA-256 and size before static
inspection. No community code was executed. The machine-readable report is
`community-main-ipc.json`; rerun `node scripts/audit-folia-extension-ipc.mjs` from
the project root to refresh it.

The audit found no concrete missing host IPC channel. This is not an end-to-end
compatibility claim. A main entry alone is not a reason to reject a package:
most inspected Electron IPC is between windows owned by the package itself.

The scanner resolves literal strings, const aliases, const object members,
string concatenation, and simple channel-forwarding helpers. These checks remove
the following initial false positives:

| Package | Evidence in original archive | Finding |
| --- | --- | --- |
| cloud-lyric-float | `main.cjs:1352`, `preload.cjs:18`, `settings-preload.cjs:10` | Module registers its own `cloud-lyric:*` and `cloud-lyric-settings:*` request handlers. |
| desktop-lyric | `main.cjs:243`, `main.cjs:254`, `main.cjs:332`, `preload.cjs:8` | Module's `send` helper supplies the `desktop-lyric:*` events listened for by its preload. |
| folia-desktop-lyric | `main.cjs:494`, `main.cjs:503`, `main.cjs:522`, `main.cjs:964`, `preload.cjs:9` | Module's window and settings helpers supply its desktop-lyric events. |
| we-wallpaper | `desktop/input.cjs:8`, `desktop/input.cjs:117`, `textureBridge.cjs:17`, `texturePreload.cjs:8` | Module owns the input channel and the `folia-we-native:*` handlers. |

Two generic preload bridges still require manual interpretation rather than
static string resolution:

* `enhanced-remote-widget/widget-preload.cjs:5-11` explicitly allowlists its own
  `widget-*` send/receive channels. Lines 16 and 24 forward only those channels.
* `lyric-float/preload.cjs:16-29` restricts calls to the module's `lyric-float:`
  prefix. Its main entry registers the own-window handlers at lines 6134-6161.

Remaining real integration work is separate from private IPC: attach the Folia
client runtime and public/internal player snapshots, route supported player
commands, supply the original export renderer where requested, check platform
native binaries and Electron API requirements, and test the individual module's
UI workflow. The host currently reports `clientRuntimeAttached:false` and
`videoExportRendererBundled:false`; callers must not present those workflows as
fully supported merely because installation and the native main entry work.
