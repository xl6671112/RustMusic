import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, writeFile } from "node:fs/promises";
import { build, preview } from "vite";

const require = createRequire("C:/Users/xiaolan/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/.package.json");
const { chromium } = require("playwright");
const output = "outputs/host-console-lyrics-relay";
const outDir = `${output}/fixture`;
await build({ configFile: false, build: { outDir, emptyOutDir: true, target: "esnext", rollupOptions: { input: "scripts/fixtures/host-console-lyrics-relay.html" } } });
const server = await preview({ configFile: false, build: { outDir }, preview: { host: "127.0.0.1", port: 0, strictPort: true } });
let browser;
try {
  browser = await chromium.launch({ headless: true, channel: "msedge" });
  const page = await browser.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    const callbacks = new Map();
    const listeners = new Map();
    let next = 1;
    window.relayFrames = [];
    window.relayUnknownCommands = [];
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: (_, id) => listeners.delete(id) };
    window.__TAURI_INTERNALS__ = {
      transformCallback: callback => { const id = next++; callbacks.set(id, callback); return id; },
      invoke: async (command, args) => {
        if (command === "plugin:event|listen") { const id = next++; listeners.set(id, args); return id; }
        if (command === "plugin:event|unlisten") { listeners.delete(args.eventId); return; }
        if (command === "plugin:event|emit") {
          if (args.event === "dlyrics://push") window.relayFrames.push(structuredClone(args.payload));
          for (const [id, listener] of listeners) {
            if (listener.event === args.event) callbacks.get(listener.handler)({ id, event: args.event, payload: args.payload });
          }
          return;
        }
        if (command === "get_settings") return { volume: 0.8, speed: 1, eqGains: [], language: "zh", quality: "standard" };
        if (command.endsWith("_status")) return { loggedIn: false, nickname: "" };
        if (["list_tracks", "list_folders", "list_playlists", "list_sources", "liked_online_list", "recent_online_list"].includes(command)) return [];
        if (command === "get_manual_order") return {};
        if (command === "cache_stats") return { bytes: 0, files: 0 };
        if (["engine_preload_next", "seek", "set_speed", "taskbar_lyrics_set_display", "dlyrics_menubar_line"].includes(command)) return;
        window.relayUnknownCommands.push(command);
        throw new Error(`Unmocked native command: ${command}`);
      },
    };
  });
  const address = server.httpServer.address();
  await page.goto(`http://127.0.0.1:${address.port}/scripts/fixtures/host-console-lyrics-relay.html`);
  await page.waitForFunction(() => window.relayFixture);
  const frames = () => page.evaluate(() => window.relayFrames);
  const push = () => page.evaluate(() => window.relayFixture.push());
  const event = (name, payload) => page.evaluate(([name, payload]) => window.relayFixture.event(name, payload), [name, payload]);
  const action = (name, value) => page.evaluate(([name, value]) => window.relayFixture.action(name, value), [name, value]);
  const last = async () => (await frames()).at(-1);
  await push();
  assert.equal((await frames()).length, 0, "closed consumers must not start a continuous lyric IPC stream");
  await event("host-console://lyrics-ready");
  assert.equal((await frames()).length, 1, "the real uiSlice handshake connects the console even when desktop lyrics are off");
  assert.equal((await last()).lines[1].text, "Second line", "a new consumer must receive the complete current lyrics");
  await event("player://pos", { pos: 2250, dur: 30000 });
  assert.equal((await last()).pos, 2250);
  assert(!Object.hasOwn(await last(), "lines"), "progress frames reuse the already delivered lyric data");
  await event("player://state", { kind: "url", id: null, path: "fixture.wav", title: "Relay song", artist: "Fixture", album: "", cover: "", durationMs: 30000, playing: false, seq: 1 });
  assert.equal((await last()).playing, false, "pausing must immediately stop receiver interpolation without waiting for another position event");
  assert.equal((await last()).pos, 2250);
  await action("seek", 8500);
  assert.equal((await last()).pos, 8500, "seeking while paused must still reach lyric receivers");
  assert.equal((await last()).playing, false);
  await action("setLyricOffsetMs", 350);
  assert.equal((await last()).lyricOffsetMs, 350);
  await action("setSpeed", 1.5);
  await push();
  assert.equal((await last()).speed, 1.5, "receivers must interpolate using the current playback speed");
  await action("setLyricsAltMode", "romanization");
  assert.equal((await last()).altMode, "romanization");
  assert.equal((await frames()).filter(frame => Object.hasOwn(frame, "lines")).length, 1, "pause, seek, offset, speed and alternate-language changes must not resend the lyric array");
  await page.evaluate(() => window.relayFixture.patch({ lyrics: { synced: true, lines: [{ timeMs: 0, text: "Replacement lyrics" }] } }));
  await push();
  assert.equal((await last()).lines[0].text, "Replacement lyrics", "changed lyrics must replace the receiver cache");
  await push();
  assert(!Object.hasOwn(await last(), "lines"));
  await event("host-console://lyrics-ready");
  assert.equal((await last()).lines[0].text, "Replacement lyrics", "reopening or reloading the console forces a fresh complete frame");
  await event("host-console://lyrics-closed");
  const closedCount = (await frames()).length;
  await push();
  assert.equal((await frames()).length, closedCount, "closing the console stops its stream while desktop lyrics remain off");
  await page.evaluate(() => window.relayFixture.patch({ desktopLyricsOn: true }));
  await event("dlyrics://ready");
  assert.equal((await last()).lines[0].text, "Replacement lyrics", "desktop lyrics retain their own full-frame ready handshake");
  await event("host-console://lyrics-ready");
  await event("host-console://lyrics-closed");
  await event("player://pos", { pos: 9500, dur: 30000 });
  assert.equal((await last()).pos, 9500, "closing the console must never disconnect an open desktop lyric window");
  await event("dlyrics://closed");
  const allClosedCount = (await frames()).length;
  await push();
  assert.equal((await frames()).length, allClosedCount);
  assert.deepEqual(await page.evaluate(() => window.relayUnknownCommands), [], "unexpected native requests must not silently skip store initialization");
  assert.deepEqual(errors, [], "the real store and relay must complete without browser errors");
  await mkdir(output, { recursive: true });
  await writeFile(`${output}/report.json`, JSON.stringify({ passed: true, realStoreAndRelay: true, nativeEventBoundaryMocked: true, nativeLifecycleRuntimeTested: false, frameCount: allClosedCount, fullFrames: (await frames()).filter(frame => Object.hasOwn(frame, "lines")).length, errors }, null, 2));
  console.log("PASS: real store/relay ready and closed handshakes, console-only delivery, sparse/full frames, pause, seek, offset, speed, alternate lyrics and independent desktop lyrics.");
} finally {
  await browser?.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
