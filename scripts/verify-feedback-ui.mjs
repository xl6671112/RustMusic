import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const output = path.join(root, "outputs/feedback-ui-tests");
const { chromium } = createRequire(process.env.RUSTMUSIC_TEST_RUNTIME || import.meta.url)("playwright");
await mkdir(output, { recursive: true });
let fail = false, savePath = null;
const calls = [], results = [];
const styles = (await readdir(path.join(root,"dist/assets"))).filter(name => name.endsWith(".css")).map(name => `<link rel="stylesheet" href="/dist/assets/${name}">`).join("");
const html = `<!doctype html><html data-ui="standard" data-theme="dark"><meta charset="utf-8">${styles}<div id="root"></div><script type="module">
import React from 'react';import{createRoot}from'react-dom/client';import Feedback,{DiagnosticsRecovery}from'/src/components/FeedbackSettings.tsx';import Boundary from'/src/components/AppErrorBoundary.tsx';
const root=createRoot(document.getElementById('root'));const Broken=()=>{throw Error('isolated boundary fixture')};window.mount=(mode)=>root.render(mode==='broken'?React.createElement(Boundary,null,React.createElement(Broken)):mode==='recovery'?React.createElement(DiagnosticsRecovery):React.createElement(Feedback,{className:'max-w-xl mx-auto p-5'}));window.mount('feedback');</script></html>`;
const server = await createServer({ root, configFile: false, plugins: [react()], optimizeDeps: { noDiscovery: true, include: ["react", "react-dom/client", "lucide-react", "@tauri-apps/api/core"] }, appType: "custom", cacheDir: path.join(output, ".vite"), server: { host: "127.0.0.1", port: 0, strictPort: false, hmr: false, watch: { ignored: ["**/src-tauri/**", "**/outputs/**", "**/_release/**", "**/_third_party/**"] } } });
server.middlewares.use(async (req, res, next) => {
  if (req.url === "/__feedback") { res.setHeader("content-type", "text/html"); return res.end(await server.transformIndexHtml(req.url, html)); }
  if (req.url !== "/__commands") return next();
  const chunks = []; for await (const chunk of req) chunks.push(chunk);
  const { command, args } = JSON.parse(Buffer.concat(chunks)); calls.push({ command, args });
  let result = null, error;
  if (command === "get_diagnostics_status") result = { previousAbnormalExit: true };
  else if (command === "plugin:dialog|save") result = savePath;
  else if (command === "submit_feedback") { if (fail) error = "测试网络不可用"; else result = { id: 123, status: "received" }; }
  else if (!["export_diagnostics", "dismiss_diagnostics_recovery", "record_ui_error"].includes(command)) error = `Unexpected command ${command}`;
  res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ result, error }));
});
await server.listen();
const browser = await chromium.launch({ channel: "msedge", headless: true });
try {
  const page = await browser.newPage({ viewport: { width: 900, height: 800 } });
  await page.addInitScript(() => { window.__TAURI_INTERNALS__ = { invoke: async (command, args) => { const value = await (await fetch('/__commands', { method: 'POST', body: JSON.stringify({ command, args }) })).json(); if (value.error) throw Error(value.error); return value.result; } }; });
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/__feedback`);
  console.log("Feedback test page loaded");
  const send = page.getByRole("button", { name: "提交反馈", exact: true });
  assert.ok(await send.isDisabled());
  await page.getByLabel("详细描述").fill("切换下一首歌后歌词停止更新，播放器仍然可以操作");
  assert.ok(await send.isEnabled());
  fail = true;
  await send.click();
  await page.getByRole("alert").filter({ hasText: "测试网络不可用" }).waitFor();
  assert.ok((await page.getByLabel("详细描述").inputValue()).includes("歌词停止更新"));
  assert.equal(calls.filter(c => c.command === "submit_feedback").length, 1);
  assert.equal(calls.find(c => c.command === "submit_feedback").args.kind, "bug");
  results.push("Failed submissions retain the full description and unlock retry");
  fail = false;
  await page.getByLabel("意见建议", { exact: true }).check();
  await send.click();
  await page.getByRole("status").filter({ hasText: "123" }).waitFor();
  assert.equal(calls.filter(c => c.command === "submit_feedback").at(-1).args.kind, "suggestion");
  assert.equal(await page.getByLabel("详细描述").inputValue(), "");
  results.push("Suggestions submit a separate type and only confirmed success clears text");
  await page.getByRole("button", { name: "导出诊断", exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('button')?.disabled);
  assert.equal(calls.filter(c => c.command === "export_diagnostics").length, 0);
  savePath = "C:/isolated-fixture/diagnostics.json";
  await page.getByRole("button", { name: "导出诊断", exact: true }).click();
  await page.getByRole("status").filter({ hasText: "诊断已导出" }).waitFor();
  assert.equal(calls.filter(c => c.command === "export_diagnostics").length, 1);
  results.push("Canceling the save dialog writes nothing; a selected path exports exactly once");
  await page.evaluate(() => window.mount("recovery"));
  await page.getByText("上次播放器未正常退出", { exact: true }).waitFor();
  const before = calls.length;
  await page.getByRole("button", { name: "诊断与反馈", exact: true }).click();
  await page.getByRole("dialog").waitFor();
  assert.equal(calls.slice(before).filter(c => c.command === "submit_feedback").length, 0);
  await page.keyboard.press("Escape");
  await page.getByRole("dialog").waitFor({ state: "hidden" });
  await page.getByRole("button", { name: "关闭提示", exact: true }).click();
  await page.getByText("上次播放器未正常退出", { exact: true }).waitFor({ state: "hidden" });
  results.push("Abnormal exit notice offers feedback without automatic upload");
  await page.evaluate(() => window.mount("broken"));
  await page.getByRole("heading", { name: "播放器界面遇到错误" }).waitFor();
  await page.getByRole("button", { name: "导出诊断", exact: true }).waitFor();
  results.push("A render crash still presents diagnostic export and feedback");
  for (const theme of ["light", "dark"]) for (const width of [390, 900]) {
    await page.setViewportSize({ width, height: 820 });
    await page.evaluate(theme => { document.documentElement.dataset.theme = theme; }, theme);
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
    await page.screenshot({ path: path.join(output, `${theme}-${width}.png`), fullPage: true });
  }
  results.push("Light and dark layouts fit desktop and narrow widths");
  await writeFile(path.join(output, "verification.json"), JSON.stringify({ passed: true, results }, null, 2));
  console.log(JSON.stringify({ passed: true, checks: results.length, report: path.join(output, "verification.json") }));
} finally { await browser.close(); await server.close(); }
