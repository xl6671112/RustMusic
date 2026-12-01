import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { createServer } from "vite";

const { chromium } = createRequire("C:/Users/xiaolan/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/.package.json")("playwright");
let server, browser;
try {
  server = await createServer({ optimizeDeps: { entries: ["scripts/fixtures/lyrics-video-export.html"] }, server: { host: "127.0.0.1", port: 1466, strictPort: true, watch: null } });
  await server.listen();
  await server.watcher.close();
  browser = await chromium.launch({ channel: "msedge", headless: true });
  const page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    window.__exportFixture = { job: null, calls: [], path: "C:/exports/test.mov", startError: "", nextId: 0 };
    window.__TAURI_INTERNALS__ = {
      transformCallback: () => 1,
      invoke: async (command, args) => {
        const fixture = window.__exportFixture;
        if (command === "lyrics_video_export_status") return fixture.job ? { ...fixture.job } : null;
        if (command === "plugin:dialog|save") { fixture.calls.push({ command, args }); return fixture.path; }
        if (command === "start_lyrics_video_export") {
          fixture.calls.push({ command, args });
          if (fixture.startError) throw Error(fixture.startError);
          const id = `job-${++fixture.nextId}`;
          fixture.job = { id, phase: "preparing", progress: 0, path: args.path, error: null };
          return { id };
        }
        if (command === "cancel_lyrics_video_export") { fixture.calls.push({ command, args }); return null; }
        return null;
      },
    };
  });
  await page.goto("http://127.0.0.1:1466/scripts/fixtures/lyrics-video-export.html", { waitUntil: "domcontentloaded", timeout: 120000 });
  const start = page.getByRole("button", { name: "导出视频", exact: true });
  await start.waitFor();
  await page.waitForFunction(() => !document.querySelector('[aria-label="视频画幅"]').disabled);
  assert.equal(await page.getByLabel("包含歌曲音频").isChecked(), false, "silent export is the default and must not unexpectedly include a song");
  await page.evaluate(() => { window.__exportFixture.path = null; });
  await start.click();
  await page.waitForFunction(() => window.__exportFixture.calls.some(call => call.command === "plugin:dialog|save"));
  assert.equal(await page.evaluate(() => window.__exportFixture.calls.filter(call => call.command === "start_lyrics_video_export").length), 0, "dismissing the save chooser must not launch a render");
  await page.evaluate(() => { window.__exportFixture.path = "C:/exports/test.mov"; });
  await page.getByRole("button", { name: "编辑未保存风格" }).click();
  await start.click();
  await page.getByRole("status").filter({ hasText: "正在准备导出" }).waitFor();
  const first = await page.evaluate(() => window.__exportFixture.calls.find(call => call.command === "start_lyrics_video_export").args);
  assert.equal(first.settings.preset, "pv-tool", "the export must use the current unsaved style, not the last saved player configuration");
  assert.equal(first.settings.pv.palette.text, "#c12345");
  assert.equal(first.settings.mode, "current-next", "the entire OBS config must reach native validation");
  assert.deepEqual([first.width, first.height, first.includeAudio], [1280, 720, false]);
  const dialog = await page.evaluate(() => window.__exportFixture.calls.find(call => call.command === "plugin:dialog|save").args);
  assert.equal(dialog.options.defaultPath, "测试_歌曲-歌词.mov", "song titles must not introduce invalid filename characters");
  assert.equal(await start.isDisabled(), true, "an active export must block duplicate jobs");
  await page.evaluate(() => { Object.assign(window.__exportFixture.job, { phase: "exporting", progress: 0.42 }); });
  await page.getByRole("status").filter({ hasText: "42%" }).waitFor();
  assert.equal(await page.getByRole("progressbar", { name: "视频导出进度" }).getAttribute("value"), "42");
  await page.getByRole("button", { name: "离开设置" }).click();
  await page.getByRole("button", { name: "返回设置" }).click();
  await page.getByRole("status").filter({ hasText: "42%" }).waitFor();
  await page.getByRole("button", { name: "取消视频导出" }).click();
  await page.getByRole("status").filter({ hasText: "正在取消" }).waitFor();
  const cancel = await page.evaluate(() => window.__exportFixture.calls.find(call => call.command === "cancel_lyrics_video_export"));
  assert.equal(cancel.args.id, "job-1", "cancellation must target the restored job");
  assert.equal(await page.getByRole("button", { name: "取消视频导出" }).isDisabled(), true);
  await page.evaluate(() => { window.__exportFixture.job.phase = "cancelled"; });
  await page.getByRole("status").filter({ hasText: "已取消导出" }).waitFor();

  for (const [ratio, size, width, height] of [["9:16", "1080", 1080, 1920], ["1:1", "720", 720, 720], ["1:1", "1080", 1080, 1080], ["9:16", "720", 720, 1280], ["16:9", "1080", 1920, 1080]]) {
    await page.getByLabel("视频画幅").selectOption(ratio);
    await page.getByLabel("视频清晰度").selectOption(size);
    await page.getByLabel("包含歌曲音频").check();
    await start.click();
    await page.getByRole("status").filter({ hasText: "正在准备导出" }).waitFor();
    const options = await page.evaluate(() => window.__exportFixture.calls.filter(call => call.command === "start_lyrics_video_export").at(-1).args);
    assert.deepEqual([options.width, options.height, options.includeAudio], [width, height, true], "each aspect ratio and quality must preserve the selected audio option");
    await page.evaluate(() => { Object.assign(window.__exportFixture.job, { phase: "completed", progress: 1 }); });
    await page.getByRole("status").filter({ hasText: "导出完成" }).waitFor();
  }
  await page.getByText("C:/exports/test.mov", { exact: true }).waitFor();
  await page.evaluate(() => { window.__exportFixture.startError = "当前歌曲的歌词尚未加载完成"; });
  await start.click();
  await page.getByRole("alert").filter({ hasText: "歌词尚未加载完成" }).waitFor();
  assert.equal(await start.isEnabled(), true, "a validation failure must leave export available to retry");
  await page.evaluate(() => { window.__exportFixture.startError = ""; });
  await start.click();
  await page.getByRole("status").filter({ hasText: "正在准备导出" }).waitFor();
  await page.evaluate(() => { Object.assign(window.__exportFixture.job, { phase: "failed", error: "磁盘空间不足" }); });
  await page.getByRole("alert").filter({ hasText: "磁盘空间不足" }).waitFor();
  await mkdir("outputs/lyrics-video-export", { recursive: true });
  await page.screenshot({ path: "outputs/lyrics-video-export/desktop.png", fullPage: true });
  await page.setViewportSize({ width: 390, height: 800 });
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, "the export controls must remain usable in a narrow settings panel");
  await page.screenshot({ path: "outputs/lyrics-video-export/narrow.png", fullPage: true });
  assert.deepEqual(errors, []);
  console.log("PASS: save cancellation, unsaved full config, 6 output sizes, opt-in audio, progress, duplicate prevention, remount recovery, cancellation, completion, error recovery, and narrow layout.");
} finally { await browser?.close(); await server?.close(); }
