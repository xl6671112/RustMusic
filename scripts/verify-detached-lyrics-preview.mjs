import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { createServer } from "vite";

const { chromium } = createRequire("C:/Users/xiaolan/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/.package.json")("playwright");
let server, browser;
try {
  server = await createServer({ configFile: false, cacheDir: "outputs/detached-preview/vite-cache", optimizeDeps: { entries: ["lyrics-preview.html"] }, server: { host: "127.0.0.1", port: 1487, strictPort: true, watch: null, hmr: false } });
  await server.listen();
  browser = await chromium.launch({ channel: "msedge", headless: true });
  const page = await browser.newPage({ viewport: { width: 640, height: 360 } }), errors = [], loads = [];
  page.setDefaultTimeout(20000);
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    const listeners = new Map(); let id = 0;
    window.previewEvents = [];
    window.changePreview = settings => { for (const { event, handler } of listeners.values()) if (event === "lyrics-preview-settings") handler({ payload: settings }); };
    window.previewListenerCount = () => listeners.size;
    window.__TAURI_INTERNALS__ = {
      transformCallback: callback => callback,
      invoke: async (command, args) => {
        if (command === "plugin:event|listen") { listeners.set(++id, args); return id; }
        if (command === "plugin:event|unlisten") { listeners.delete(args.eventId); return; }
        if (command === "plugin:event|emit_to") { window.previewEvents.push(args); return; }
        if (command === "get_lyrics_preview_settings") return { preset: "folia-nebbia", canvasOrientation: "landscape", color: "#ff0000" };
        throw Error(command);
      },
    };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  });
  await page.route("http://127.0.0.1:17842/**", route => {
    loads.push(route.request().url());
    return route.fulfill({ contentType: "text/html", body: '<!doctype html><script>window.received=[];addEventListener("message",e=>{if(e.data.type==="obs-preview-settings")window.received.push(e.data.settings)});parent.postMessage({type:"folia-tuning-defaults",defaults:{nebbia:{speed:1}}},"*");</script>' });
  });
  await page.goto("http://127.0.0.1:1487/lyrics-preview.html", { waitUntil: "domcontentloaded", timeout: 120000 });
  const iframe = page.locator("iframe");
  await page.waitForFunction(() => document.querySelector("iframe")?.src.endsWith("/folia"));
  const frame = page.frames().find(item => item.url().endsWith("/folia"));
  await frame.waitForFunction(() => window.received?.length);
  assert.equal(await frame.evaluate(() => window.received.at(-1).color), "#ff0000", "initial unsaved values reach the actual renderer after iframe load");
  const updates = await page.evaluate(() => window.previewEvents);
  assert.equal(updates[0].target.label, "main");
  assert.equal(updates[0].event, "lyrics-preview-defaults", "Folia defaults return to the settings editor across window boundaries");
  await page.evaluate(() => window.changePreview({ preset: "folia-nebbia", canvasOrientation: "landscape", color: "#00ff00" }));
  await frame.waitForFunction(() => window.received.at(-1).color === "#00ff00");
  assert.equal(loads.length, 1, "editing a setting must update the original renderer without navigating/recreating its canvas");
  await page.evaluate(() => window.changePreview({ preset: "folia-nebbia", canvasOrientation: "portrait", color: "#00ff00" }));
  let bounds = await iframe.boundingBox();
  assert.ok(Math.abs(bounds.width / bounds.height - 9 / 16) < 0.002, "portrait previews preserve the canvas ratio inside the independent window");
  await page.setViewportSize({ width: 320, height: 600 });
  bounds = await iframe.boundingBox();
  assert.ok(bounds.width <= 320 && bounds.height <= 600);
  await page.evaluate(() => window.changePreview({ preset: "jizura", canvasOrientation: "landscape" }));
  await page.waitForFunction(() => document.querySelector("iframe")?.src.endsWith("/jizura"));
  await page.evaluate(() => window.changePreview({ preset: "folia-nebbia", workshopFile: "a".repeat(64) + ".html", canvasOrientation: "landscape" }));
  await page.waitForFunction(() => document.querySelector("iframe")?.src.endsWith("/workshop-preview"));
  await page.waitForTimeout(100);
  const before = loads.length;
  await page.evaluate(() => window.changePreview({ preset: "folia-nebbia", workshopFile: "b".repeat(64) + ".html", canvasOrientation: "landscape" }));
  await page.waitForFunction(count => performance.getEntriesByType("resource").filter(item => item.name.endsWith("/workshop-preview")).length >= count, 2);
  assert.equal(loads.length, before + 1, "switching imported effect documents reloads their isolated code host even when the URL path is shared");
  await mkdir("outputs/detached-preview", { recursive: true });
  await page.screenshot({ path: "outputs/detached-preview/portrait-window.png" });
  await page.evaluate(() => dispatchEvent(new Event("pagehide")));
  await page.waitForFunction(() => window.previewListenerCount() === 0);
  assert.equal(await iframe.count(), 0, "window disposal removes the renderer and native listener");
  assert.deepEqual(errors, []);
  console.log("PASS: detached preview forwards unsaved settings, uses original engine URLs, preserves aspect ratios, reloads changed workshops, and disposes its renderer/listener.");
} finally { await browser?.close(); await server?.close(); }
