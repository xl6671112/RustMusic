import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile, readdir, writeFile, unlink } from "node:fs/promises";
import { createServer } from "vite";

const { chromium } = createRequire("C:/Users/xiaolan/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/.package.json")("playwright");
const html = "_pv-settings-test.html", entry = "_pv-settings-test.tsx", out = "outputs/pv-settings";
const catalog = JSON.parse(await readFile("pv-overlay/dist/catalog.json", "utf8"));
const cssFile = (await readdir("dist/assets")).find(name => /^index-.*\.css$/.test(name));
assert.ok(cssFile, "build the application before checking the settings layout");
const css = await readFile(`dist/assets/${cssFile}`, "utf8");
let server, browser;
try {
  await mkdir(out, { recursive: true });
  await writeFile(html, '<!doctype html><html data-ui="standard" data-theme="dark"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/pv-fixture.css"><div id="root"></div><script type="module" src="/_pv-settings-test.tsx"></script></html>');
  await writeFile(entry, `import React from "react";import{createRoot}from"react-dom/client";import{initial}from"./src/obsLyricsPresets";import ObsLyricsSettings from"./src/components/ObsLyricsSettings";if(!localStorage.getItem("settings"))localStorage.setItem("settings",JSON.stringify({...initial,preset:"pv-tool",pv:{template:"blueBold",palette:{text:"#cc2211"}}}));createRoot(document.getElementById("root")).render(<main style={{maxWidth:900,margin:"auto",padding:12}}><ObsLyricsSettings/></main>);`);
  server = await createServer({ optimizeDeps: { entries: [html] }, server: { host: "127.0.0.1", port: 1464, strictPort: true, watch: null } });
  await server.listen();
  await server.watcher.close();
  browser = await chromium.launch({ channel: "msedge", headless: true });
  const page = await browser.newPage({ viewport: { width: 1050, height: 900 } });
  page.setDefaultTimeout(30000);
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.route("http://127.0.0.1:1464/pv-fixture.css", route => route.fulfill({ contentType: "text/css", body: css + '\nhtml[data-ui="standard"],html[data-ui="standard"] body,html[data-ui="standard"] #root{height:auto;min-height:100%;overflow:visible}' }));
  await page.addInitScript(() => {
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      invoke: async (command, args) => {
        if (command === "plugin:event|listen") return 1;
        if (command === "plugin:event|unlisten" || command === "validate_obs_lyrics_template" || command === "lyrics_video_export_status") return null;
        if (command === "get_obs_lyrics_settings") return localStorage.getItem("settings") || '{}';
        if (command === "set_obs_lyrics_settings") { localStorage.setItem("settings", args.settings); return null; }
        if (command === "get_obs_lyrics_templates") return localStorage.getItem("templates") || '[]';
        if (command === "set_obs_lyrics_templates") { localStorage.setItem("templates", args.templates); return null; }
        if (command === "get_obs_lyrics_canvases") return localStorage.getItem("canvases") || '{"enabled":false,"activeId":"","presets":[]}';
        if (command === "set_obs_lyrics_canvases") { localStorage.setItem("canvases", args.canvases); return null; }
        if (command === "get_open_obs_lyrics_canvases" || command === "get_obs_lyrics_outputs") return [];
        if (command === "get_obs_lyrics_api") return { enabled: true, url: "http://127.0.0.1:17844", apiKey: "fixture" };
        if (command === "fetch_lyrics_styles") return { version: "1.1.0", styles: [] };
        throw Error(command);
      },
    };
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  });
  let failCatalog = true;
  await page.route("http://127.0.0.1:17842/**", route => {
    if (new URL(route.request().url()).pathname === "/pv-assets/catalog.json") return failCatalog ? route.fulfill({ status: 503, headers: { "Access-Control-Allow-Origin": "*" }, body: "unavailable" }) : route.fulfill({ headers: { "Access-Control-Allow-Origin": "*" }, json: catalog });
    return route.fulfill({ contentType: "text/html", body: '<!doctype html><title>Preview fixture</title><script>addEventListener("message",event=>{if(event.data?.type==="obs-preview-settings")window.previewSettings=event.data.settings})</script>' });
  });
  await page.goto(`http://127.0.0.1:1464/${html}`, { waitUntil: "domcontentloaded", timeout: 120000 });
  const styles = page.getByLabel("歌词风格", { exact: true });
  await styles.waitFor();
  assert.ok(await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue("--ink").trim()), "the fixture must load the application theme variables");
  assert.match(await page.getByRole("button", { name: "展开设置", exact: true }).evaluate(element => getComputedStyle(element).display), /^(inline-)?flex$/, "the fixture must apply the built application layout styles");
  console.log("Checking 18 PV styles and folded controls.");
  assert.equal(await styles.locator('optgroup[label="PV Tool 原版效果"] option').count(), 18);
  assert.equal(await page.getByRole("button", { name: "展开设置", exact: true }).getAttribute("aria-expanded"), "false", "PV controls must stay folded by default");
  for (const template of catalog) {
    await styles.selectOption(`pv:${template.id}`);
    assert.equal(await styles.inputValue(), `pv:${template.id}`);
    assert.equal(await page.getByTitle("PV Tool 实时歌词预览", { exact: true }).getAttribute("src"), "http://127.0.0.1:17842/pv");
  }
  await page.getByRole("button", { name: "展开设置", exact: true }).click();
  console.log("Checking catalog retry and editable colors.");
  await page.getByRole("status").filter({ hasText: "无法读取原版配色" }).waitFor();
  failCatalog = false;
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await page.getByLabel("PV 文字色", { exact: true }).waitFor();
  assert.equal(await page.getByLabel("PV 动画速度").inputValue(), String(catalog.at(-1).speed), "unmodified settings must display the actual original template speed");
  await styles.selectOption("pv:blueBold");
  const landscape = page.getByRole("radio", { name: "横屏 16:9", exact: true });
  const portrait = page.getByRole("radio", { name: "竖屏 9:16", exact: true });
  const preview = page.getByTitle("PV Tool 实时歌词预览", { exact: true });
  assert.equal(await landscape.getAttribute("aria-checked"), "true", "legacy and original lyric styles default to landscape");
  async function previewRatio(expected) {
    const ratio = await preview.evaluate(element => element.clientWidth / element.clientHeight);
    assert.ok(Math.abs(ratio - expected) < 0.01, `preview must render the selected aspect ratio, actual ${ratio}`);
  }
  await previewRatio(16 / 9);
  await portrait.click();
  await previewRatio(9 / 16);
  const previewFrame = await (await preview.elementHandle()).contentFrame();
  await previewFrame.waitForFunction(() => window.previewSettings?.canvasOrientation === "portrait");
  assert.equal(await page.getByLabel("视频画幅", { exact: true }).inputValue(), "16:9", "export dimensions remain independent from the live lyric canvas");
  await page.getByLabel("PV 动画速度").fill("1.8");
  await page.getByLabel("显示背景", { exact: true }).check();
  await page.getByLabel("PV 文字色", { exact: true }).fill("#123abc");
  await page.getByLabel("显示背景", { exact: true }).uncheck();
  await page.getByLabel("PV 背景色", { exact: true }).fill("#21ab43");
  assert.equal(await page.getByLabel("显示背景", { exact: true }).isChecked(), true, "choosing a background color makes the background visible immediately");
  await page.getByLabel("新歌词风格名称", { exact: true }).fill("我的 PV");
  const save = page.getByRole("button", { name: "保存设置", exact: true });
  await save.click();
  console.log("Checking original save-as and copy persistence.");
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("templates") || '[]').length === 1);
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem("templates"))[0]);
  assert.equal(saved.settings.pv.template, "blueBold");
  assert.equal(saved.settings.pv.palette.text, "#123abc");
  assert.equal(saved.settings.pv.palette.background, "#21ab43");
  assert.equal(saved.settings.pv.palette.primary, undefined, "editing individual colors preserves the original effect colors until explicitly changed");
  assert.equal(saved.settings.pv.speed, 1.8);
  assert.equal(saved.settings.pv.background, true);
  assert.equal(saved.settings.canvasOrientation, "portrait", "saving an original style as a copy must retain its portrait canvas");
  await page.getByLabel("PV 动画速度").fill("2.4");
  await save.click();
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("templates"))[0].settings.pv.speed === 2.4);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("templates")).length), 1, "editing a saved style must update the same reusable copy");
  await page.evaluate(() => { const settings = JSON.parse(localStorage.getItem("settings")); settings.pv.palette = { text: "#123abc" }; localStorage.setItem("settings", JSON.stringify(settings)); });
  await page.reload();
  await styles.waitFor();
  await page.getByRole("button", { name: "展开设置", exact: true }).click();
  await page.getByLabel("PV 文字色", { exact: true }).waitFor();
  assert.equal(await page.getByLabel("PV 动画速度").inputValue(), "2.4");
  assert.equal(await portrait.getAttribute("aria-checked"), "true", "the saved orientation must survive returning to settings");
  await previewRatio(9 / 16);
  await page.getByLabel("新歌词风格名称", { exact: true }).fill("竖屏歌词副本");
  await page.getByRole("button", { name: "另存为新风格", exact: true }).click();
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("templates") || '[]').length === 2);
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("templates"))[1].settings.canvasOrientation), "portrait", "save-as must carry the canvas orientation into the new style");
  assert.equal(await page.getByLabel("PV 主色", { exact: true }).inputValue(), catalog[0].palette.primary, "partial palette settings must keep all other original template colors");
  await page.waitForFunction(() => getComputedStyle(document.querySelector("main > section")).opacity === "1");
  await page.screenshot({ path: `${out}/desktop.png`, fullPage: true, animations: "disabled" });
  await page.setViewportSize({ width: 390, height: 900 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true);
  await previewRatio(9 / 16);
  await page.screenshot({ path: `${out}/narrow.png`, fullPage: true, animations: "disabled" });
  await landscape.click();
  await previewRatio(16 / 9);
  await page.getByRole("switch", { name: "启用场景模式", exact: true }).check();
  console.log("Checking PV scene canvas creation and replacement.");
  const newCanvas = page.getByLabel("新画布歌词风格", { exact: true });
  assert.equal(await newCanvas.locator('optgroup[label="PV Tool 原版效果"] option').count(), 18);
  await newCanvas.selectOption("pv:kineticSplit");
  await page.getByRole("button", { name: "添加画布", exact: true }).click();
  const scenes = () => page.evaluate(() => JSON.parse(localStorage.getItem("canvases")));
  assert.equal((await scenes()).presets[0].canvases[0].settings.pv.template, "kineticSplit");
  const canvasStyle = page.getByLabel("画布 1 歌词风格", { exact: true });
  await canvasStyle.selectOption("pv:rainCity");
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("canvases")).presets[0].canvases[0].settings.pv.template === "rainCity");
  const editor = page.getByLabel("画布 1 设置", { exact: true });
  await editor.locator("summary").click();
  const expand = editor.getByRole("button", { name: "展开设置", exact: true });
  assert.equal(await expand.getAttribute("aria-expanded"), "false");
  await expand.click();
  await editor.getByLabel("PV 动画速度").fill("1.6");
  await editor.getByRole("button", { name: "保存画布设置", exact: true }).click();
  await page.waitForFunction(() => JSON.parse(localStorage.getItem("canvases")).presets[0].canvases[0].settings.pv.speed === 1.6);
  assert.equal((await scenes()).presets[0].canvases[0].settings.pv.template, "rainCity", "canvas edits must preserve the selected original template");
  await page.screenshot({ path: `${out}/scene-narrow.png`, fullPage: true, animations: "disabled" });
  assert.deepEqual(errors, []);
  console.log("PASS: 18 PV styles, folded settings, colors, horizontal/vertical preview and messages, orientation save/save-as/persistence, independent export ratio, scene creation/replacement/editing, narrow layout.");
} finally {
  await browser?.close(); await server?.close();
  await unlink(html).catch(() => {}); await unlink(entry).catch(() => {});
}
