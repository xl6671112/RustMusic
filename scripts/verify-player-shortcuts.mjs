import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir } from "node:fs/promises";
import { build, preview } from "vite";

const require = createRequire("C:/Users/xiaolan/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/.package.json");
const { chromium } = require("playwright");
const outDir = "outputs/player-shortcuts/fixture";
await build({ build: { outDir, emptyOutDir: true, rollupOptions: { input: "scripts/fixtures/player-shortcuts.html" } } });
const server = await preview({ build: { outDir }, preview: { host: "127.0.0.1", port: 0, strictPort: true } });
let browser;
try {
  browser = await chromium.launch({ headless: true, channel: "msedge" });
  const page = await browser.newPage({ viewport: { width: 760, height: 480 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem("rustmusic.lang", "zh");
    window.__attempts = [];
    const saved = JSON.parse(localStorage.getItem("fixture.shortcuts") || "{}");
    const snapshot = () => ["toggle", "prev", "next"].map(action => ({ action, binding: saved[action] || null, active: !!saved[action], error: null }));
    window.__TAURI_INTERNALS__ = { invoke: async (cmd, args) => {
      if (cmd === "player_shortcuts_get") return snapshot();
      if (cmd === "player_shortcut_set") {
        window.__attempts.push(args);
        if (args.binding === "Ctrl+Alt+F9") throw new Error("该快捷键已被其他应用或系统占用，请更换组合键。");
        if (args.binding) saved[args.action] = args.binding;
        else delete saved[args.action];
        localStorage.setItem("fixture.shortcuts", JSON.stringify(saved));
        return snapshot();
      }
      return null;
    } };
  });
  const address = server.httpServer.address();
  await page.goto(`http://127.0.0.1:${address.port}/scripts/fixtures/player-shortcuts.html`);
  const toggle = page.getByLabel("播放 / 暂停", { exact: true });
  const next = page.getByLabel("下一首", { exact: true });
  const prev = page.getByLabel("上一首", { exact: true });
  await toggle.waitFor({ state: "visible" });
  assert.deepEqual(await page.locator("input").evaluateAll(elements => elements.map(el => el.value)), ["未设置", "未设置", "未设置"], "global keys remain opt-in");
  await toggle.click();
  await toggle.press("p");
  await page.getByRole("alert").filter({ hasText: "请同时按住" }).waitFor();
  assert.equal(await page.evaluate(() => window.__attempts.length), 0, "ordinary typing never registers a global media trigger");
  await toggle.press("Control+Alt+p");
  await page.waitForFunction(() => document.querySelector("#player-shortcut-toggle").value === "Ctrl+Alt+P");
  await next.click();
  await next.press("Control+Alt+p");
  await page.getByRole("alert").filter({ hasText: "该组合键已分配给其他播放器操作" }).waitFor();
  assert.equal(await page.evaluate(() => window.__attempts.length), 1, "internal duplicates are rejected without overwriting another action");
  await toggle.click();
  await toggle.press("Control+Alt+F9");
  await page.getByRole("alert").filter({ hasText: "已被其他应用或系统占用" }).waitFor();
  await toggle.press("Escape");
  assert.equal(await toggle.inputValue(), "Ctrl+Alt+P", "a native conflict preserves the previous working binding");
  await prev.click();
  await prev.press("Control+Shift+ArrowLeft");
  await page.waitForFunction(() => document.querySelector("#player-shortcut-prev").value === "Ctrl+Shift+ArrowLeft");
  await page.reload();
  await page.waitForFunction(() => document.querySelector("#player-shortcut-toggle").value === "Ctrl+Alt+P");
  assert.equal(await prev.inputValue(), "Ctrl+Shift+ArrowLeft", "settings display restored native preferences");
  await page.getByRole("button", { name: "清除播放 / 暂停快捷键", exact: true }).click();
  await page.waitForFunction(() => document.querySelector("#player-shortcut-toggle").value === "未设置");
  await page.reload();
  await page.waitForFunction(() => document.querySelector("#player-shortcut-toggle").value === "未设置");
  assert.equal(await prev.inputValue(), "Ctrl+Shift+ArrowLeft", "clearing one action keeps independent shortcuts");
  await mkdir("outputs/player-shortcuts", { recursive: true });
  await page.screenshot({ path: "outputs/player-shortcuts/settings.png" });
  assert.deepEqual(errors, []);
  console.log("PASS: unassigned defaults, chord recording, duplicate rejection, native conflict feedback/old-binding preservation, restored settings and independent clearing.");
} finally {
  await browser?.close();
  await new Promise(resolve => server.httpServer.close(resolve));
}
