import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, unlink, writeFile } from "node:fs/promises";
import { createServer } from "vite";

const { chromium } = createRequire("C:/Users/xiaolan/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/.package.json")("playwright");
const html = "_lyrics-spout-test.html", entry = "_lyrics-spout-test.tsx", out = "outputs/lyrics-spout-ui";
let server, browser;
try {
  await mkdir(out, { recursive: true });
  await writeFile(html, '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="/_lyrics-spout-test.tsx"></script>');
  await writeFile(entry, 'import React from "react";import{createRoot}from"react-dom/client";import"./src/index.css";import ObsLyricsSettings from"./src/components/ObsLyricsSettings";createRoot(document.getElementById("root")).render(<main style={{maxWidth:900,margin:"auto",padding:12}}><ObsLyricsSettings/></main>);');
  server = await createServer({ optimizeDeps: { entries: [html] }, server: { host: "127.0.0.1", port: 1468, strictPort: true, watch: { ignored: ["**/src-tauri/**", "**/outputs/**", "**/_release/**"] } } });
  await server.listen();
  browser = await chromium.launch({ channel: "msedge", headless: true });
  const page = await browser.newPage({ viewport: { width: 1000, height: 900 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    let nextListener = 1;
    const listeners = new Map(), outputs = new Map();
    let scenes = { enabled: false, spoutRefreshMinutes: 5, activeId: "first", presets: [{ id: "first", name: "场景1", canvases: [{ id: "one", name: "白字", settings: { preset: "classic" } }, { id: "two", name: "花火", settings: { preset: "folia-hanabi" } }] }, { id: "second", name: "场景2", canvases: [] }, { id: "third", name: "场景3", canvases: [] }] };
    const emit = output => {
      outputs.set(output.id, output);
      for (const { event, handler } of listeners.values()) {
        if (event === "obs-lyrics-output-state") handler({ payload: output });
        if (event === "obs-lyrics-canvas-window") handler({ payload: { ...output, open: output.windowOpen } });
      }
    };
    window.__emitOutputError = id => emit({ ...outputs.get(id), spoutEnabled: false, error: "GPU sharing failed" });
    Object.defineProperty(navigator, "clipboard", { value: { writeText: async value => { window.__copied = value; } } });
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
    window.__TAURI_INTERNALS__ = {
      transformCallback: callback => callback,
      invoke: async (command, args) => {
        if (command === "plugin:event|listen") { const id = nextListener++; listeners.set(id, args); return id; }
        if (command === "plugin:event|unlisten") { listeners.delete(args.eventId); return null; }
        if (command === "get_obs_lyrics_settings") return '{}';
        if (command === "get_obs_lyrics_templates") return '[]';
        if (command === "get_obs_lyrics_canvases") return JSON.stringify(scenes);
        if (command === "get_obs_lyrics_api") return { enabled: true, url: "http://127.0.0.1:17844", apiKey: "fixture" };
        if (command === "fetch_lyrics_styles") return { version: "1.1.9", styles: [] };
        if (command === "get_obs_lyrics_outputs") return [...outputs.values()];
        if (command === "get_open_obs_lyrics_canvases") return [...outputs.values()].filter(output => output.windowOpen);
        if (command === "set_obs_lyrics_canvases") {
          scenes = JSON.parse(args.canvases);
          for (const output of outputs.values()) {
            const canvas = scenes.presets.find(scene => scene.id === scenes.activeId)?.canvases.find(canvas => canvas.id === output.id);
            const allowed = output.id === "primary" ? !scenes.enabled : scenes.enabled && canvas && canvas.enabled !== false;
            emit(!allowed ? { ...output, windowOpen: false, spoutEnabled: false, visible: false, running: false } : { ...output, running: canvas?.visible !== false, visible: output.windowOpen && canvas?.visible !== false });
          }
          return null;
        }
        if (["set_obs_lyrics_spout", "open_obs_lyrics_canvas", "close_obs_lyrics_canvas", "set_obs_lyrics_canvas_visibility"].includes(command)) {
          const output = { id: args.id, windowOpen: false, spoutEnabled: false, visible: false, running: false, spoutName: `RustMusic-Lyrics-${args.id}`, ...outputs.get(args.id) };
          if (command === "set_obs_lyrics_spout") output.spoutEnabled = args.enabled;
          if (command === "open_obs_lyrics_canvas") output.windowOpen = true;
          if (command === "close_obs_lyrics_canvas") output.windowOpen = false;
          output.running = output.windowOpen || output.spoutEnabled;
          output.visible = output.windowOpen;
          if (command === "set_obs_lyrics_canvas_visibility") { output.running = args.visible; output.visible = args.visible && output.windowOpen; }
          emit(output); return null;
        }
        throw Error(command);
      },
    };
  });
  await page.route("http://127.0.0.1:17842/**", route => route.fulfill({ contentType: "text/html", body: "<!doctype html><title>Fixture</title>" }));
  await page.goto(`http://127.0.0.1:1468/${html}`, { waitUntil: "domcontentloaded", timeout: 120000 });
  const single = page.getByRole("switch", { name: "启用歌词 Spout", exact: true });
  assert.equal(await page.getByRole("combobox", { name: "Spout 自动刷新间隔", exact: true }).count(), 0, "a retained legacy timer preference must not expose timed refresh controls");
  await single.check();
  assert.equal(await page.getByLabel("启用歌词窗口", { exact: true }).isChecked(), false, "Spout-only output must not create a capture window");
  assert.equal(await page.getByLabel("歌词 Spout 名称", { exact: true }).inputValue(), "RustMusic-Lyrics-primary");
  await page.getByRole("button", { name: "复制歌词 Spout 名称", exact: true }).click();
  assert.equal(await page.evaluate(() => window.__copied), "RustMusic-Lyrics-primary");
  await page.getByLabel("启用歌词窗口", { exact: true }).check();
  await page.getByLabel("启用歌词窗口", { exact: true }).uncheck();
  assert.equal(await single.isChecked(), true, "closing a capture window must preserve a separately enabled Spout sender");
  assert.ok(await page.getByText("http://127.0.0.1:17842/lyrics", { exact: true }).isVisible(), "the browser URL must remain available alongside Spout");
  await page.screenshot({ path: `${out}/single.png`, fullPage: true });
  await page.getByRole("switch", { name: "启用场景模式", exact: true }).check();
  const first = page.getByRole("switch", { name: "启用画布 1 Spout", exact: true });
  const second = page.getByRole("switch", { name: "启用画布 2 Spout", exact: true });
  await first.check(); await second.check();
  assert.notEqual(await page.getByLabel("画布 1 Spout 名称", { exact: true }).inputValue(), await page.getByLabel("画布 2 Spout 名称", { exact: true }).inputValue(), "two layers must expose independently selectable senders");
  await first.uncheck();
  assert.equal(await second.isChecked(), true, "disabling one sender must not disable another layer");
  await page.getByLabel("启用画布 2 窗口", { exact: true }).check();
  await second.uncheck();
  assert.equal(await page.getByLabel("启用画布 2 窗口", { exact: true }).isChecked(), true, "disabling Spout must preserve an enabled capture window");
  await second.check();
  await page.getByRole("button", { name: "隐藏画布 2", exact: true }).click();
  assert.equal(await second.isChecked(), true, "hibernation must retain output choices for resuming");
  await page.getByText("已暂停", { exact: true }).waitFor();
  await page.getByRole("button", { name: "显示画布 2", exact: true }).click();
  await page.getByText("输出中", { exact: true }).waitFor();
  await page.evaluate(() => window.__emitOutputError("two"));
  await page.getByRole("status").filter({ hasText: "GPU sharing failed" }).first().waitFor();
  assert.equal(await second.isChecked(), false, "an asynchronous sender failure must clear the switch and show the cause");
  await second.check();
  await page.screenshot({ path: `${out}/scene.png`, fullPage: true });
  await page.setViewportSize({ width: 390, height: 900 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "window, Spout and URL controls must fit narrow settings panels");
  await page.screenshot({ path: `${out}/narrow.png`, fullPage: true });
  await page.getByRole("tab", { name: "场景 2", exact: true }).click();
  await page.getByRole("tab", { name: "场景 1", exact: true }).click();
  assert.equal(await second.isChecked(), false, "inactive scene senders must close instead of rendering stale lyrics");
  assert.deepEqual(errors, []);
  await writeFile(`${out}/report.json`, JSON.stringify({ passed: true, singleLyrics: true, independentOutputs: true, hideResume: true, asyncErrors: true, sceneIsolation: true, narrowLayout: true }, null, 2));
  console.log("PASS: single/scene Spout controls, independent windows and URLs, copying, hibernation/resume, errors, scene isolation and narrow layout.");
} finally {
  await browser?.close(); await server?.close();
  await unlink(html).catch(() => {}); await unlink(entry).catch(() => {});
}
