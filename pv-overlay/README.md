# PV Tool Lyrics

This isolated renderer vendors the original PV Tool fork and all 18 original
templates from https://github.com/VTB-LINK/pv-tool at commit
`62b2c2beb03d201710d089a296f784e30b0ce2ca`.

Original author: DanteAlighieri13210914. Fork: VTB-LIVE. Upstream source,
AGPL-3.0 license, copyright notices, and commercial licensing notice remain in
`upstream/`. RustMusic's integration is also AGPL-3.0-only.

The adapter drives the original PixiJS 8 PVEngine with native `/state` lyrics,
position, pause, seek, offset, and playback rate. It does not capture screenshots
or create another player. The same document supports `/lyrics`, `/canvas/<id>`,
and `?canvas=<id>`. Parent previews send `obs-preview-settings` with the full
lyric settings. Empty lyrics and disabled canvases do not display example text.

Settings: `preset: "pv-tool"`, `pv: { template, palette, font, speed, background }`.
Template IDs are listed in `src/templates.ts` and `catalog.json`.
Palette uses original `background`, `primary`, `secondary`, `accent`, `text`
colors. Omitted palette/font/speed retain original template behavior; background
defaults to transparent. Imported global `fontFile` and system `font` are supported.

Build from the player root with `npx vite build --config pv-overlay/vite.config.ts`.
PixiJS is resolved from this package when installed, otherwise from the existing
Folia overlay dependency. The build outputs `dist/lyrics.html`, `dist/pv.js`,
`dist/pv.css`, and license/metadata assets for the local HTTP server.
