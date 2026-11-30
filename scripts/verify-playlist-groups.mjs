import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { build, preview } from "vite";

const require = createRequire("C:/Users/xiaolan/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/.package.json");
const { chromium } = require("playwright");
const outDir = "outputs/playlist-groups/fixture";
await build({ build: { outDir, emptyOutDir: true, rollupOptions: { input: "scripts/fixtures/playlist-groups.html" } } });
const server = await preview({ build: { outDir }, preview: { host: "127.0.0.1", port: 1493, strictPort: true } });
let browser;
try {
  browser = await chromium.launch({ headless: true, channel: "msedge" });
  const page = await browser.newPage({ viewport: { width: 1000, height: 960 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem("rustmusic.lang", "zh");
    window.__calls = [];
    window.__TAURI_INTERNALS__ = { invoke: async (cmd, args) => {
      window.__calls.push({ cmd, args });
      if (cmd === "delete_playlists") window.__playlistStore.setState(state => ({ playlists: state.playlists.filter(p => !args.ids.includes(p.id)) }));
      if (cmd === "list_playlists") return window.__playlistStore.getState().playlists;
      return null;
    } };
  });
  const url = "http://127.0.0.1:1493/scripts/fixtures/playlist-groups.html";
  await page.goto(url);
  const group = key => page.locator(`button[aria-controls="playlist-group-${key}"]`);
  assert.equal(await page.locator("button[aria-expanded=false]").count(), 5, "populated platforms start collapsed so imported lists do not fill the sidebar");
  assert.equal(await page.getByText("Renamed remote list", { exact: true }).count(), 0);
  assert.equal(await group("bilibili").count(), 0, "empty platforms do not add clutter");
  await group("netease").click();
  const netease = page.locator("#playlist-group-netease");
  assert.deepEqual(await netease.locator('[role=button] > span.truncate').allTextContents(), ["Renamed remote list", "NetEase second"], "classification follows the source even after renaming");
  await page.getByText("Renamed remote list", { exact: true }).click();
  assert.deepEqual(await page.evaluate(() => { const s = window.__playlistStore.getState(); return [s.view, s.viewParam]; }), ["playlist", 1], "expanding a group preserves normal playlist navigation");
  const row = netease.locator('[role=button]').first();
  const nextRow = netease.locator('[role=button]').nth(1);
  const from = await row.boundingBox();
  const to = await nextRow.boundingBox();
  await page.mouse.move(from.x + 70, from.y + from.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(330);
  await page.mouse.move(to.x + 70, to.y + to.height / 2, { steps: 8 });
  await page.mouse.up();
  await page.waitForFunction(() => window.__calls.some(call => call.cmd === "reorder_playlists"));
  assert.deepEqual(await page.evaluate(() => window.__calls.find(call => call.cmd === "reorder_playlists").args.ids), [3, 2, 1, 4, 5, 6], "dragging within a group reorders its IDs without moving or dropping playlists from collapsed platforms");
  await page.waitForTimeout(450);
  await page.reload();
  assert.equal(await group("netease").getAttribute("aria-expanded"), "true", "expansion survives restart");
  assert.equal(await group("qq").getAttribute("aria-expanded"), "false", "each platform remembers its own state");
  await group("netease").click();
  await page.reload();
  assert.equal(await group("netease").getAttribute("aria-expanded"), "false", "collapsing is also persisted");
  await page.getByTitle("批量删除歌单", { exact: true }).click();
  await page.getByTitle("全选", { exact: true }).click();
  assert.equal(await page.getByText("已选 6 个", { exact: true }).count(), 1, "select all still includes collapsed playlists");
  await group("qq").click();
  await page.getByText("QQ first", { exact: true }).click();
  assert.equal(await page.getByText("已选 5 个", { exact: true }).count(), 1);
  await page.getByTitle("删除所选歌单", { exact: true }).click();
  await page.getByRole("button", { name: "确认删除 (5 个)", exact: true }).click();
  await page.waitForFunction(() => window.__calls.some(call => call.cmd === "delete_playlists"));
  assert.deepEqual(await page.evaluate(() => window.__calls.find(call => call.cmd === "delete_playlists").args.ids), [1, 3, 4, 5, 6], "batch deletion removes only selected IDs even across collapsed groups");
  assert.equal(await group("netease").count(), 0);
  await page.reload();
  await mkdir("outputs/playlist-groups", { recursive: true });
  for (const theme of ["standard", "liquid", "skeuo"]) {
    await page.evaluate(theme => window.__renderSidebar(theme), theme);
    if (await group("netease").getAttribute("aria-expanded") === "false") await group("netease").click();
    const overflow = await page.locator("aside button[aria-controls], #playlist-group-netease [role=button]").evaluateAll(elements => elements.some(el => el.scrollWidth > el.clientWidth + 1));
    assert.equal(overflow, false, `${theme}: labels and counts fit the sidebar`);
    await page.screenshot({ path: `outputs/playlist-groups/${theme}.png` });
  }
  await page.evaluate(() => localStorage.setItem("rustmusic.playlistExpandedGroups", "invalid JSON"));
  await page.reload();
  assert.equal(await group("netease").getAttribute("aria-expanded"), "false", "old or corrupt settings do not prevent playlist access");
  assert.deepEqual(errors, []);
  console.log("PASS: platform grouping, default collapse, persistence, navigation, group sorting, hidden batch selection/deletion and three-theme layout.");
} finally {
  await browser?.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
