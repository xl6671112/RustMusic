import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, writeFile } from "node:fs/promises";
import { preview } from "vite";

const runtimeRequire = createRequire("C:/Users/xiaolan/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/.package.json");
const { chromium } = runtimeRequire("playwright");
const server = await preview({
  build: { outDir: process.env.RUSTMUSIC_TEST_DIST || "dist" },
  preview: { host: "127.0.0.1", port: 0, strictPort: true },
});
let browser;
const errors = [];
const warnings = [];
const output = "outputs/studio-one-wheel";
await mkdir(output, { recursive: true });

try {
  browser = await chromium.launch({ channel: "msedge", headless: true });
  const page = await browser.newPage({ viewport: { width: 820, height: 600 }, screen: { width: 1920, height: 1080 } });
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => {
    if (/passive|preventDefault/i.test(message.text())) warnings.push(message.text());
  });
  await page.addInitScript(() => {
    // Make the native work-area limit deterministic in headless Chromium.
    Object.defineProperty(window.screen, "availHeight", { configurable: true, value: 1040 });
    const channel = { channelType: 0, index: 1, volume: 0.5, maxVolume: 1, pan: -1, mute: false, monitor: true, solo: false, pluginEnabled: true };
    const channels = [
      { ...channel, id: "a", name: "人声", token: "1", plugin: "EQ", monitor: null, mute: null },
      { ...channel, id: "a", name: "人声", token: "2", plugin: "压缩器" },
      { ...channel, id: "b", name: "人声", token: "3", plugin: "混响", monitor: false, index: 2 },
      { ...channel, id: "c", name: "乐器", token: "4", plugin: "T-RackS Classic Vintage Compressor Extended Edition", index: 3, maxVolume: 2 },
    ];
    window.currentStudioOneChannels = () => structuredClone(channels);
    const setItem = Storage.prototype.setItem;
    Storage.prototype.setItem = function (key, value) {
      if (window.failPresetStorage && key === "studioOne.trackPresets") throw new Error("预设存储空间不足");
      return setItem.call(this, key, value);
    };
    window.writes = [];
    window.sizes = [];
    window.resizeStates = [];
    window.hotkeys = {};
    window.shortcutAttempts = [];
    window.wheelEvents = [];
    window.nativeEvents = [];
    window.accompanimentGainWrites = [];
    window.masterVolumeWrites = [];
    window.studioOneHosts = [{ pid: 10, thread: 1, title: "Studio One" }];
    window.connectAttempts = [];
    window.snapshotAttempts = 0;
    const listeners = new Map();
    window.pushConsoleEvent = (event, payload) => listeners.get(event)?.({ payload });
    window.addEventListener("wheel", (event) => window.wheelEvents.push({ prevented: event.defaultPrevented, ctrl: event.ctrlKey, y: event.deltaY }));
    let onShortcut;
    let callbackId = 0;
    const callbacks = new Map();
    window.fireHotkey = (binding) => {
      const effect = Object.keys(window.hotkeys).find((key) => window.hotkeys[key] === binding);
      if (effect) onShortcut?.({ payload: effect });
    };
    window.__TAURI_INTERNALS__ = {
      metadata: { currentWindow: { label: "host-console" } },
      transformCallback: (callback) => { callbacks.set(++callbackId, callback); return callbackId; },
      invoke: async (cmd, args) => {
        if (cmd === "plugin:event|listen") listeners.set(args.event, callbacks.get(args.handler));
        if (cmd === "plugin:event|emit") window.nativeEvents.push({ event: args.event, payload: args.payload, lyricsListening: listeners.has("dlyrics://push") });
        if (cmd === "plugin:event|listen" && args.event === "studio-one://shortcut") {
          if (args.target.label !== "host-console") throw new Error("目标未指向主播控制台");
          onShortcut = callbacks.get(args.handler);
        }
        if (cmd === "studio_one_shortcut_set") {
          window.shortcutAttempts.push(args);
          if (args.binding === "F9") throw new Error("该快捷键已被其他应用或系统占用，请换一个按键。");
          if (args.binding) window.hotkeys[args.effect] = args.binding;
          else delete window.hotkeys[args.effect];
        }
        if (cmd === "studio_one_shortcuts_clear") window.hotkeys = {};
        if (cmd === "plugin:window|set_size") window.sizes.push(args.value.toJSON().Logical.height);
        if (cmd === "plugin:window|set_resizable") {
          if (window.failResize) throw new Error("调整窗口大小失败");
          window.resizeStates.push(args.value);
        }
        if (cmd === "studio_one_hosts") return structuredClone(window.studioOneHosts);
        if (cmd === "studio_one_connect") {
          window.connectAttempts.push(args);
          if (window.failStudioOneConnect) throw new Error("连接未完成");
        }
        if (cmd === "studio_one_snapshot") {
          window.snapshotAttempts++;
          if (window.failSnapshotOnce) {
            window.failSnapshotOnce = false;
            throw new Error("Studio One 连接已断开");
          }
          return window.emptyStudioOne ? [] : structuredClone(channels.filter(({ token }) => token !== window.removedToken));
        }
        if (cmd === "studio_one_set") {
          window.writes.push(args);
          if (args.field === "volume" && window.volumeWriteDelay) {
            window.pendingVolumeWrites = (window.pendingVolumeWrites || 0) + 1;
            await new Promise(resolve => setTimeout(resolve, window.volumeWriteDelay));
            window.pendingVolumeWrites--;
          }
          if (window.rejectedToken === args.token) throw new Error("宿主未确认写入");
          const selected = channels.find(({ token }) => token === args.token);
          for (const item of channels) {
            const matches = args.field === "pluginEnabled" ? item === selected : item.id === selected.id;
            if (matches && item[args.field] != null) item[args.field] = args.field === "volume" ? args.value : args.value !== 0;
          }
        }
        if (cmd === "list_output_devices") return { devices: [], current: "", preference: null };
        if (cmd === "get_settings") return { volume: 0.75 };
        if (cmd === "get_accompaniment_gain") return Number(localStorage.getItem("test.accompanimentGain") ?? 0);
        if (cmd === "set_accompaniment_gain") {
          if (!Number.isInteger(args.gain) || args.gain < -50 || args.gain > 50) throw new Error("伴奏增益超出范围");
          window.accompanimentGainWrites.push(args.gain);
          localStorage.setItem("test.accompanimentGain", String(args.gain));
          window.pushConsoleEvent("player://accompaniment-gain", args.gain);
        }
        if (cmd === "set_volume") window.masterVolumeWrites.push(args.v);
        if (cmd === "vocal_removal_status") return { installed: false, supportedPlatform: true };
        return 0;
      },
    };
  });

  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/host-console.html`);
  await page.waitForFunction(() => window.sizes.at(-1) === 336);
  const allowResize = page.getByRole("checkbox", { name: "允许缩放", exact: true });
  await allowResize.waitFor();
  assert.equal(await allowResize.isChecked(), true, "Window resizing remains allowed by default");
  await page.waitForFunction(() => window.resizeStates.at(-1) === true);
  await page.waitForFunction(() => window.nativeEvents.some(({ event, lyricsListening }) => event === "host-console://lyrics-ready" && lyricsListening));
  const detectionMode = page.getByLabel("电音调性识别范围", { exact: true });
  assert.equal(await detectionMode.inputValue(), "whole", "The console shares the main panel's whole-song default");
  await detectionMode.selectOption("first");
  await page.waitForFunction(() => window.nativeEvents.some(item => item.event === "host-console://electric-detection-mode" && item.payload === "first"));
  await detectionMode.selectOption("vocals");
  await page.waitForFunction(() => window.nativeEvents.some(item => item.event === "host-console://electric-detection-mode" && item.payload === "vocals"));
  await page.evaluate(() => window.pushConsoleEvent("host-console://electric-state", { available: true, strength: 50, detectionMode: "vocals" }));
  assert.equal(await detectionMode.inputValue(), "vocals", "Singer-based detection state must remain synchronized with the main panel instead of reverting to full mix");
  await page.evaluate(() => window.pushConsoleEvent("host-console://electric-state", { available: true, strength: 50, detectionMode: "whole" }));
  assert.equal(await detectionMode.inputValue(), "whole", "Main-panel state updates also update the console's mode selector");
  assert.equal(await page.locator(".host-console-lyric-current > span:first-child").textContent(), "暂无歌词", "A newly opened console has a useful empty state before the main window sends lyrics");
  const accompanimentGain = page.getByRole("slider", { name: "伴奏增益", exact: true });
  const masterVolume = page.getByRole("slider", { name: "播放器音量", exact: true });
  assert.equal(await accompanimentGain.inputValue(), "0", "Accompaniment gain starts neutral so existing songs keep their volume");
  assert.equal(await accompanimentGain.getAttribute("min"), "-50");
  assert.equal(await accompanimentGain.getAttribute("max"), "50");
  await page.evaluate(() => window.pushConsoleEvent("player://volume", 0.5));
  await accompanimentGain.fill("20");
  await page.waitForFunction(() => window.accompanimentGainWrites.at(-1) === 20);
  assert.equal(await masterVolume.inputValue(), "50", "Increasing accompaniment gain never moves the master volume control");
  assert.equal(await accompanimentGain.getAttribute("aria-valuetext"), "+20 个百分点", "Positive gain is displayed with a sign and percentage-point units");
  assert.deepEqual(await page.evaluate(() => window.masterVolumeWrites), [], "Gain changes use their own command, leaving original music volume unchanged");
  await accompanimentGain.press("End");
  await page.waitForFunction(() => window.accompanimentGainWrites.at(-1) === 50);
  await accompanimentGain.press("Home");
  await page.waitForFunction(() => window.accompanimentGainWrites.at(-1) === -50);
  await page.evaluate(() => window.pushConsoleEvent("player://accompaniment-gain", 12));
  assert.equal(await accompanimentGain.inputValue(), "12", "Changes from another window synchronize the accompaniment-only control");
  await accompanimentGain.fill("20");
  await page.waitForFunction(() => window.accompanimentGainWrites.at(-1) === 20);
  const initialSizes = await page.evaluate(() => window.sizes.length);
  await allowResize.uncheck();
  await page.waitForFunction(() => window.resizeStates.at(-1) === false && localStorage.getItem("hostConsole.allowResize") === "false");
  assert.equal(await page.evaluate(() => window.sizes.length), initialSizes, "Disabling border resizing preserves the current window size");
  await page.evaluate(() => { window.failResize = true; });
  await allowResize.click();
  await page.getByRole("alert").filter({ hasText: "调整窗口大小失败" }).waitFor();
  assert.equal(await allowResize.isChecked(), false, "A rejected native resize setting does not change the displayed switch");
  assert.equal(await page.evaluate(() => localStorage.getItem("hostConsole.allowResize")), "false", "A failed setting does not overwrite the last working preference");
  await page.evaluate(() => { window.failResize = false; });
  await allowResize.check();
  await allowResize.uncheck();
  await page.waitForFunction(() => window.resizeStates.at(-1) === false);
  await page.evaluate(() => { window.emptyStudioOne = true; window.failStudioOneConnect = true; });
  await page.getByRole("checkbox", { name: /启用 Studio One/ }).check();
  await page.getByRole("alert").filter({ hasText: "连接未完成" }).waitFor();
  assert.equal(await page.getByTitle("Studio One", { exact: true }).textContent(), "Studio One",
    "host discovery remains visible even when opening the channel connection fails");
  await page.evaluate(() => { window.failStudioOneConnect = false; });
  await page.getByRole("status").filter({ hasText: "已识别到 Studio One，尚未收到混音台数据" }).waitFor();
  await page.waitForFunction(() => window.sizes.at(-1) === 744);
  await page.getByRole("button", { name: "收起控制" }).click();
  await page.waitForFunction(() => window.sizes.at(-1) === 336);
  assert.equal(await page.locator("#studio-one-controls").count(), 0);
  assert.equal(await page.getByRole("checkbox", { name: /启用 Studio One/ }).isChecked(), true);
  await page.getByRole("button", { name: "展开控制" }).click();
  await page.waitForFunction(() => window.sizes.at(-1) === 744);
  assert.equal(await page.evaluate(() => window.resizeStates.at(-1)), false, "Automatic rack collapse/expand still adjusts height while manual border resizing is locked");
  await page.setViewportSize({ width: 820, height: 744 });
  await page.evaluate(() => { window.emptyStudioOne = false; });
  await page.getByRole("slider", { name: "人声推子" }).first().waitFor();
  const beforeDisconnect = await page.evaluate(() => window.connectAttempts.length);
  await page.evaluate(() => { window.failSnapshotOnce = true; });
  await page.waitForFunction((count) => window.connectAttempts.length > count, beforeDisconnect);
  await page.getByRole("slider", { name: "人声推子" }).first().waitFor();
  assert.equal(await page.evaluate(() => window.connectAttempts.at(-1).pid), 10,
    "A lost connection reconnects even while the same Studio One process remains open");
  await page.evaluate(() => { window.studioOneHosts[0].thread = 2; });
  await page.waitForFunction(() => window.connectAttempts.at(-1)?.thread === 2);
  const beforeReorder = await page.evaluate(() => window.snapshotAttempts);
  await page.evaluate(() => { window.studioOneHosts.unshift({ pid: 99, thread: 8, title: "Other Studio One" }); });
  await page.waitForFunction((count) => window.snapshotAttempts > count + 1, beforeReorder);
  assert.equal(await page.evaluate(() => window.connectAttempts.at(-1).pid), 10,
    "Window order changes do not silently switch the controlled Studio One process");
  await page.evaluate(() => { window.studioOneHosts = []; });
  await page.getByRole("status").filter({ hasText: "正在等待 Studio One" }).waitFor();
  const beforeLateHost = await page.evaluate(() => window.connectAttempts.length);
  await page.evaluate(() => { window.studioOneHosts = [{ pid: 10, thread: 3, title: "Studio One" }]; });
  await page.waitForFunction((count) => window.connectAttempts.length > count, beforeLateHost);
  await page.getByRole("slider", { name: "人声推子" }).first().waitFor();
  assert.equal(await page.evaluate(() => window.connectAttempts.at(-1).thread), 3,
    "Opening Studio One after the player reconnects to its newly discovered thread");
  const strips = page.getByTitle("右键打开通道菜单");
  const first = strips.first();
  const eq = first.getByRole("button", { name: /^EQ / });
  const firstSlot = first.getByRole("combobox", { name: /插槽 1/ });
  const fourthSlot = first.getByRole("combobox", { name: /插槽 4/ });
  await firstSlot.waitFor();
  assert.deepEqual(await strips.locator(".studio-one-plugin-slots").evaluateAll(
    (lists) => lists.map((list) => list.children.length)), [4, 4, 4],
  "each channel reserves four equally placed slots, not just rows for the loaded plugins");
  assert.equal(await strips.getByRole("combobox").count(), 12,
    "loaded host plugins are not listed in the rack until the user chooses a slot");
  await firstSlot.selectOption({ label: "EQ" });
  await first.getByRole("combobox", { name: /插槽 2/ }).selectOption({ label: "压缩器" });
  await strips.nth(2).getByRole("combobox", { name: /插槽 1/ })
    .selectOption({ label: "T-RackS Classic Vintage Compressor Extended Edition" });
  await eq.waitFor();
  await eq.click({ button: "right" });
  await page.getByRole("menuitem", { name: "隐藏此插件" }).click();
  await eq.waitFor({ state: "hidden" });
  assert.equal(await firstSlot.getByRole("option", { name: "EQ", exact: true }).count(), 1,
    "a hidden plugin can be selected again because its host instance is still loaded");
  assert.equal(await fourthSlot.getByRole("option", { name: "压缩器", exact: true }).count(), 0,
    "a plugin already shown in another slot is not offered as a duplicate");
  await fourthSlot.selectOption({ label: "EQ" });
  assert.equal(await first.locator(".studio-one-plugin-slots > li").nth(3).getByRole("button", { name: /^EQ / }).count(), 1,
    "selecting a loaded plugin displays it in that specific slot");
  assert.deepEqual(await page.evaluate(() => window.writes), [], "displaying and hiding plugins never sends a host write");
  await eq.click({ button: "right" });
  await page.getByRole("menuitem", { name: "设置效果快捷键" }).click();
  await page.getByRole("dialog", { name: "设置效果快捷键" }).waitFor();
  const shortcutInput = page.getByRole("textbox", { name: "按下按键或组合键" });
  assert.equal(await shortcutInput.evaluate((input) => document.activeElement === input), true);
  await shortcutInput.press("Control+Shift+J");
  await first.getByTitle("EQ · Ctrl+Shift+J").waitFor();
  const fader = first.getByRole("slider", { name: "人声推子" });
  const volumeInput = first.getByRole("textbox", { name: "人声音量（dB）" });
  assert.equal(await fader.inputValue(), "0.5", "fader shows the host value instead of a placeholder");
  assert.equal(await volumeInput.inputValue(), "-11.7", "the editable field reports the host's gain in dB");
  assert.equal(await fader.getAttribute("aria-orientation"), "vertical");
  const faderShape = await fader.evaluate((slider) => [slider.className, slider.offsetHeight, getComputedStyle(slider).height, ...Array.from(document.styleSheets, (sheet) => sheet.href)]);
  assert.ok(faderShape[1] >= 180, `a tall fader allows fine volume adjustments; actual: ${JSON.stringify(faderShape)}`);
  const stripsFit = await strips.evaluateAll((cards) => {
    const faders = cards.map((card) => card.querySelector("input[type=range]").getBoundingClientRect());
    const rects = cards.map((card) => card.getBoundingClientRect());
    return {
      noScroll: ![document.querySelector(".host-console-body"), document.querySelector(".studio-one-channels"), ...cards].some((element) =>
        element.scrollHeight > element.clientHeight + 1 || element.scrollWidth > element.clientWidth + 1),
      slotsFit: cards.every((card) => [...card.querySelectorAll(".studio-one-plugin-slots > li > *")].every((control) => {
        const bounds = control.getBoundingClientRect();
        const slot = control.parentElement.getBoundingClientRect();
        const action = control.querySelector("span:last-child")?.getBoundingClientRect();
        return bounds.bottom <= slot.bottom + 1 && bounds.right <= slot.right + 1
          && slot.right <= card.getBoundingClientRect().right
          && (!action || action.right <= bounds.right);
      })),
      aligned: faders.every((rect) => rect.top === faders[0].top && rect.height === faders[0].height),
      visible: rects.every((rect) => rect.bottom < window.innerHeight),
    };
  });
  assert.deepEqual(stripsFit, { noScroll: true, slotsFit: true, aligned: true, visible: true },
    "channels with different plugin counts keep equally long, aligned faders and show all controls without scrolling");
  assert.deepEqual(await page.evaluate(() => window.writes), []);
  await page.keyboard.press("Control+Shift+J");
  await page.evaluate(() => window.fireHotkey("Ctrl+Shift+J"));
  const disabledEq = first.getByRole("button", { name: "EQ 启动", pressed: false });
  await disabledEq.waitFor();
  assert.equal(await disabledEq.evaluate((button) => getComputedStyle(button).color), "rgb(225, 66, 79)");
  await disabledEq.click({ button: "right" });
  await page.getByRole("menuitem", { name: "设置效果快捷键" }).click();
  await page.getByRole("button", { name: "手动输入" }).click();
  await shortcutInput.fill("F9");
  await page.getByRole("button", { name: "保存", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "已被其他应用或系统占用" }).waitFor();
  assert.deepEqual(await page.evaluate(() => Object.values(window.hotkeys)), ["Ctrl+Shift+J"], "an occupied OS shortcut leaves the previous shortcut registered");
  await page.getByRole("button", { name: "取消" }).click();
  await page.evaluate(() => { window.removedToken = "1"; });
  await disabledEq.waitFor({ state: "hidden" });
  await page.evaluate(() => window.fireHotkey("Ctrl+Shift+J"));
  await page.evaluate(() => { window.removedToken = null; });
  await disabledEq.waitFor();
  await first.getByRole("button", { name: "静音" }).click();
  await page.waitForFunction(() => window.writes.length === 2);
  const secondEffect = strips.nth(1).getByRole("button", { name: "切换效果" });
  await secondEffect.click({ button: "right" });
  await page.getByRole("menuitem", { name: "设置效果快捷键" }).click();
  await page.evaluate(() => window.fireHotkey("Ctrl+Shift+J"));
  await page.getByRole("alert").filter({ hasText: "快捷键已被其他效果占用" }).waitFor();
  await shortcutInput.press("F8");
  await strips.nth(1).getByTitle("切换通道监听 · F8").waitFor();
  await page.evaluate(() => window.fireHotkey("F8"));
  await page.waitForFunction(() => window.writes.length === 3);
  assert.deepEqual(await page.evaluate(() => window.writes.map(({ token, field, value }) => [token, field, value])), [
    ["1", "pluginEnabled", 0],
    ["2", "mute", 1],
    ["3", "monitor", 1],
  ]);
  await page.evaluate(() => { window.rejectedToken = "1"; });
  await disabledEq.click();
  await page.getByRole("alert").filter({ hasText: "宿主未确认写入" }).waitFor();
  await disabledEq.waitFor();
  await fader.click({ button: "right" });
  assert.equal(await strips.count(), 3, "opening the menu must not hide a track");
  const hiddenButton = page.getByRole("menuitem", { name: "隐藏通道" });
  await hiddenButton.click();
  assert.equal(await strips.count(), 2, "only the explicit menu selection hides the track");
  await page.getByRole("button", { name: "全部通道" }).click();
  const hidden = page.getByRole("checkbox", { name: "人声", exact: true }).first();
  assert.equal(await hidden.isChecked(), false);
  await hidden.check();
  await disabledEq.waitFor();
  assert.equal(await page.evaluate(() => window.writes.length), 4);
  await page.evaluate(() => { window.rejectedToken = "2"; });
  await first.getByRole("button", { name: "切换效果", pressed: true }).click();
  await page.waitForFunction(() => window.writes.length === 5);
  assert.deepEqual(await page.evaluate(() => {
    const { token, field, value } = window.writes.at(-1);
    return [token, field, value];
  }), ["2", "monitor", 0], "UI delegates the requested monitor toggle to the host");
  await fader.focus();
  await page.keyboard.press("ArrowUp");
  await page.waitForFunction(() => window.writes.length === 6);
  assert.deepEqual(await page.evaluate(() => {
    const { token, field, value } = window.writes.at(-1);
    return [token, field, value];
  }), ["1", "volume", 0.51], "Each keyboard step raises the host fader by exactly one percentage point");
  assert.equal(await first.getByRole("spinbutton", { name: "人声音量（%）" }).inputValue(), "51");
  assert.equal(await volumeInput.inputValue(), "-10.8", "the dB readout follows the fader");
  await volumeInput.fill("-4");
  await volumeInput.press("Enter");
  await page.waitForFunction(() => window.writes.length === 7);
  const { token, field, value } = await page.evaluate(() => window.writes.at(-1));
  assert.deepEqual([token, field], ["1", "volume"], "editing gain adjusts the same host fader");
  assert.ok(Math.abs(value - 0.664) < 0.0001, "-4 dB writes the position measured in Studio Pro 8");
  assert.equal(await fader.inputValue(), "0.664");
  for (const [input, display, position] of [["0", "0", "0.76"], ["+10", "+10", "1"], ["−∞", "−∞", "0"]]) {
    await volumeInput.fill(input);
    await volumeInput.press("Enter");
    assert.equal(await volumeInput.inputValue(), display, "readout distinguishes 0 dB, boost, and silence");
    assert.equal(await fader.inputValue(), position);
  }
  const percentInput = first.getByRole("spinbutton", { name: "人声音量（%）" });
  await percentInput.fill("42");
  await page.waitForFunction(() => window.writes.at(-1)?.value === 0.42);
  assert.equal(await fader.inputValue(), "0.42", "Typing a percentage adjusts the actual host fader");
  await percentInput.fill("0");
  await page.waitForFunction(() => window.writes.at(-1)?.value === 0);
  await page.evaluate(() => { window.writes = []; window.volumeWriteDelay = 350; });
  await fader.hover();
  for (let i = 0; i < 6; i++) await page.mouse.wheel(0, -120);
  await page.waitForFunction(() => window.writes.at(-1)?.value === 0.06 && window.pendingVolumeWrites === 0);
  assert.equal(await fader.inputValue(), "0.06", "Continuous wheels accumulate one percent per event while the host write is still in flight");
  const wheelWrites = await page.evaluate(() => structuredClone(window.writes));
  assert(wheelWrites.length >= 2 && wheelWrites.length < 6, "Continuous wheels reuse the existing coalesced host-write chain");
  assert(wheelWrites.every(({ token, field }) => token === "1" && field === "volume"), "Wheel changes use the same channel and write command as dragging");
  await page.evaluate(() => { window.volumeWriteDelay = 0; });
  await page.mouse.wheel(0, 120);
  await page.waitForFunction(() => window.writes.at(-1)?.value === 0.05);
  assert.equal(await fader.inputValue(), "0.05", "Scrolling down decreases the volume by one percentage point");
  assert.equal(await page.evaluate(() => window.wheelEvents.at(-1).prevented), true, "A wheel over the fader prevents page scrolling");
  for (const [key, value, delta] of [["End", "1", -120], ["Home", "0", 120]]) {
    await fader.press(key);
    assert.equal(await fader.inputValue(), value);
    await page.waitForFunction(value => window.writes.at(-1)?.value === Number(value), value);
    const count = await page.evaluate(() => window.writes.length);
    await fader.hover();
    await page.mouse.wheel(0, delta);
    await page.waitForTimeout(70);
    assert.equal(await fader.inputValue(), value, "Wheel adjustment is clamped at the fader boundary");
    assert.equal(await page.evaluate(() => window.writes.length), count, "A wheel already at the boundary does not send redundant writes");
  }
  const instrumentFader = strips.nth(2).getByRole("slider", { name: "乐器推子" });
  await instrumentFader.press("End");
  assert.equal(await instrumentFader.inputValue(), "2");
  await instrumentFader.hover();
  await page.mouse.wheel(0, 120);
  await page.waitForFunction(() => window.writes.at(-1)?.token === "4" && window.writes.at(-1)?.value === 1.98);
  assert.equal(await instrumentFader.inputValue(), "1.98", "One percentage point is relative to the channel's variable maximum");
  const beforeCtrlWheel = await page.evaluate(() => window.writes.length);
  await page.keyboard.down("Control");
  await page.mouse.wheel(0, -120);
  await page.keyboard.up("Control");
  await page.waitForFunction(() => window.wheelEvents.at(-1)?.ctrl);
  assert.equal(await instrumentFader.inputValue(), "1.98", "Ctrl-wheel is reserved for browser zoom and never changes channel volume");
  assert.equal(await page.evaluate(() => window.writes.length), beforeCtrlWheel);
  assert.equal(await page.evaluate(() => window.wheelEvents.at(-1).prevented), false, "The fader allows Ctrl-wheel to reach the existing zoom behavior");
  await page.mouse.wheel(120, 0);
  await page.waitForFunction(() => window.wheelEvents.at(-1)?.y === 0);
  assert.equal(await page.evaluate(() => window.writes.length), beforeCtrlWheel, "Horizontal-only wheels do not change volume");
  await page.evaluate(() => { window.rejectedToken = null; });
  const savedTrackState = await page.evaluate(() => window.currentStudioOneChannels());
  await page.getByRole("button", { name: "保存当前预设", exact: true }).click();
  const presetDialog = page.getByRole("dialog", { name: "保存音轨预设", exact: true });
  await presetDialog.getByLabel("预设名称").fill("直播人声与伴奏");
  await presetDialog.getByRole("button", { name: "保存", exact: true }).click();
  const savedPreset = page.getByRole("button", { name: "直播人声与伴奏", exact: true });
  await savedPreset.waitFor();
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem("studioOne.trackPresets"))[0].name), "直播人声与伴奏");
  await percentInput.fill("25");
  await first.getByRole("button", { name: "静音", exact: true }).click();
  await disabledEq.click();
  await savedPreset.click();
  await page.waitForFunction(expected => JSON.stringify(window.currentStudioOneChannels()) === JSON.stringify(expected), savedTrackState);
  await savedPreset.click({ button: "right" });
  await page.getByRole("menuitem", { name: "设置预设快捷键", exact: true }).click();
  await page.locator("#effect-shortcut-input").press("F7");
  await page.waitForFunction(() => Object.values(window.hotkeys).includes("F7"));
  await percentInput.fill("32");
  await page.waitForFunction(() => window.writes.at(-1)?.value === 0.32);
  await page.evaluate(() => window.fireHotkey("F7"));
  await page.waitForFunction(expected => JSON.stringify(window.currentStudioOneChannels()) === JSON.stringify(expected), savedTrackState);
  await page.evaluate(() => { window.removedToken = "1"; });
  await page.waitForFunction(() => !document.querySelector('[data-channel-token="1"]'));
  const beforeMissingPreset = await page.evaluate(() => window.writes.length);
  await savedPreset.click();
  await page.getByRole("alert").filter({ hasText: "当前工程缺少音轨或控制项" }).waitFor();
  assert.equal(await page.evaluate(() => window.writes.length), beforeMissingPreset, "An incomplete preset does not partially change another live mix");
  await page.evaluate(() => { window.removedToken = null; });
  await fader.waitFor();
  await page.screenshot({ path: `${output}/presets.png` });
  await page.reload();
  await page.getByRole("checkbox", { name: /启用 Studio One/ }).check();
  await savedPreset.waitFor();
  await page.waitForFunction(() => Object.values(window.hotkeys).includes("F7"));
  await savedPreset.click();
  await page.waitForFunction(expected => JSON.stringify(window.currentStudioOneChannels()) === JSON.stringify(expected), savedTrackState);
  await savedPreset.click({ button: "right" });
  await page.evaluate(() => { window.failPresetStorage = true; });
  await page.getByRole("menuitem", { name: "删除预设", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "预设存储空间不足" }).waitFor();
  assert.equal(await savedPreset.count(), 1, "A failed deletion preserves the preset button");
  assert.equal(await page.evaluate(() => Object.values(window.hotkeys).includes("F7")), true, "A failed storage write restores the preset shortcut");
  await page.evaluate(() => { window.failPresetStorage = false; });
  await savedPreset.click({ button: "right" });
  await page.getByRole("menuitem", { name: "删除预设", exact: true }).click();
  await savedPreset.waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => Object.values(window.hotkeys).includes("F7")), false, "Deleting a preset unregisters its global shortcut");
  assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem("studioOne.trackPresets"))), []);
  await page.screenshot({ path: `${output}/console.png` });
  await page.reload();
  await page.waitForFunction(() => window.resizeStates.at(-1) === false);
  await page.waitForFunction(() => document.getElementById("host-console-accompaniment-gain")?.value === "20");
  assert.equal(await masterVolume.inputValue(), "75", "Reopening restores gain separately from the master volume");
  assert.equal(await allowResize.isChecked(), false, "The window resize lock is restored when the console reopens");
  await allowResize.check();
  await page.waitForFunction(() => window.resizeStates.at(-1) === true && localStorage.getItem("hostConsole.allowResize") === "true");
  await page.reload();
  await page.waitForFunction(() => window.resizeStates.at(-1) === true);
  assert.equal(await allowResize.isChecked(), true, "Enabling manual resizing is also remembered");
  await page.waitForFunction(() => window.nativeEvents.some(({ event, lyricsListening }) => event === "host-console://lyrics-ready" && lyricsListening));
  await page.clock.install();
  const pushLyrics = payload => page.evaluate(payload => window.pushConsoleEvent("dlyrics://push", payload), payload);
  const currentLyrics = page.locator(".host-console-lyric-current > span:first-child");
  const nextLyrics = page.locator(".host-console-lyric-next");
  const lyricClip = () => page.locator(".host-console-lyric-sung").evaluate(element => element.style.clipPath);
  const lyricChecks = [];
  const lyrics = [
    { timeMs: 0, text: "前半后半", words: [{ text: "前半", startMs: 0, endMs: 1000 }, { text: "后半", startMs: 1000, endMs: 3000 }] },
    { timeMs: 10000, text: "第二句歌词" },
    { timeMs: 20000, text: "最后一句歌词" },
  ];
  const baseLyrics = { lines: lyrics, synced: true, pos: 1000, dur: 30000, playing: false, speed: 1, lyricOffsetMs: 0, title: "测试歌曲", artist: "歌手" };
  const readyBeforeResume = await page.evaluate(() => window.nativeEvents.filter(({ event }) => event === "host-console://lyrics-ready").length);
  await page.evaluate(() => window.pushConsoleEvent("webview://resumed", {}));
  await page.waitForFunction(count => window.nativeEvents.filter(({ event, lyricsListening }) => event === "host-console://lyrics-ready" && lyricsListening).length === count + 1, readyBeforeResume);
  await pushLyrics({ ...baseLyrics, pos: 15000 });
  assert.equal(await currentLyrics.textContent(), "第二句歌词", "The resumed handshake accepts a fresh complete lyric snapshot after the first handshake was lost");
  await pushLyrics(baseLyrics);
  assert.equal(await currentLyrics.textContent(), "前半后半");
  assert.equal(await nextLyrics.textContent(), "第二句歌词");
  assert((await lyricClip()).includes("50%"), "The current line follows its word timings instead of dividing the whole line evenly");
  const pausedClip = await lyricClip();
  await page.clock.runFor(500);
  assert.equal(await lyricClip(), pausedClip, "Paused lyric progress stays frozen");
  await pushLyrics({ ...baseLyrics, lines: undefined, playing: true, speed: 2 });
  await page.clock.runFor(500);
  const fastClip = await lyricClip();
  assert(Math.abs(Number(fastClip.match(/([\d.]+)%/)[1]) - 25) < 1, `Interpolated lyric progress follows playback speed within one animation frame: ${fastClip}`);
  assert.equal(await currentLyrics.textContent(), "前半后半", "Position-only pushes preserve the cached full lyric list");
  await pushLyrics({ ...baseLyrics, lines: undefined, pos: 1000, lyricOffsetMs: 1000 });
  assert((await lyricClip()).includes("25%"), "The lyric offset shifts the same word-level timeline");
  await pushLyrics({ ...baseLyrics, lines: undefined, pos: 15000 });
  assert.equal(await currentLyrics.textContent(), "第二句歌词", "Seeking forwards immediately selects the right line");
  assert((await lyricClip()).includes("50%"), "A line without word timing uses the shared line-progress fallback");
  await pushLyrics({ ...baseLyrics, lines: undefined, pos: 0 });
  assert.equal(await currentLyrics.textContent(), "前半后半", "Seeking backwards resets the active line");
  assert((await lyricClip()).includes("100%"), "Seeking backwards resets previously sung color");
  await pushLyrics({ ...baseLyrics, lines: undefined, pos: 25000 });
  assert.equal(await currentLyrics.textContent(), "最后一句歌词");
  assert.equal(await nextLyrics.textContent(), "", "The final line leaves no stale next lyric");
  await pushLyrics({ ...baseLyrics, lines: [{ timeMs: 28000, text: "不足八秒的最后一句" }], pos: 30000 });
  assert((await lyricClip()).includes("0%"), "A short final line is fully sung at the track duration instead of waiting for a fabricated eight-second tail");
  await pushLyrics({ ...baseLyrics, pos: 9900, playing: true });
  await page.clock.runFor(200);
  assert.equal(await currentLyrics.textContent(), "第二句歌词", "Continuous playback advances to the next line without needing another push");
  await pushLyrics({ ...baseLyrics, lines: [{ timeMs: 3000, text: "新歌第一句" }], title: "新歌曲", pos: 0 });
  assert.equal(await currentLyrics.textContent(), "前奏");
  assert.equal(await nextLyrics.textContent(), "新歌第一句", "A new song's introduction shows the upcoming first line");
  await pushLyrics({ ...baseLyrics, lines: null, title: "没有歌词的歌曲" });
  assert.equal(await currentLyrics.textContent(), "暂无歌词");
  assert.equal(await nextLyrics.textContent(), "", "A new song with no lyrics clears both old lines");
  await pushLyrics({ ...baseLyrics, synced: false, lines: [{ timeMs: null, text: "无时间歌词第一句" }, { timeMs: null, text: "无时间歌词第二句" }] });
  assert.equal(await currentLyrics.textContent(), "无时间歌词第一句");
  assert.equal(await nextLyrics.textContent(), "无时间歌词第二句");
  assert((await lyricClip()).includes("100%"), "Untimed lyrics never imply a fabricated progress value");
  await page.evaluate(() => window.pushConsoleEvent("host-console://state", { title: "一首非常长的歌曲名称用于确认标题栏不会挤压实时歌词和右侧的窗口控制按钮", hasTrack: true }));
  await pushLyrics({ ...baseLyrics, lines: [{ timeMs: 0, text: "很长的实时歌词在窄窗口也不能遮住窗口缩放置顶关闭按钮当前这一句需要省略显示".repeat(2) }, { timeMs: 10000, text: "下一句很长的歌词也需要固定在标题栏的第二行并保持窗口可以拖动".repeat(2) }], pos: 4000 });
  for (const theme of ["standard", "liquid", "skeuo"]) {
    for (const width of [760, 820, 1200]) {
      await page.setViewportSize({ width, height: 336 });
      await page.evaluate(theme => { document.documentElement.dataset.ui = theme; }, theme);
      const bounds = await page.locator("header").evaluate(header => {
        const lyrics = header.querySelector(".host-console-lyrics");
        const current = lyrics.querySelector(".host-console-lyric-current");
        const next = lyrics.querySelector(".host-console-lyric-next");
        const actions = header.lastElementChild;
        const rect = element => element.getBoundingClientRect().toJSON();
        return { header: rect(header), lyrics: rect(lyrics), current: rect(current), next: rect(next), actions: rect(actions), drag: [...lyrics.querySelectorAll("*")].every(element => element.hasAttribute("data-tauri-drag-region")), clipped: current.firstElementChild.scrollWidth > current.firstElementChild.clientWidth };
      });
      assert.equal(bounds.header.height, 56, "Two lyric lines preserve the fixed header height");
      assert(bounds.current.bottom <= bounds.next.top && bounds.lyrics.top >= bounds.header.top && bounds.lyrics.bottom <= bounds.header.bottom, "Lyrics occupy exactly two contained lines");
      assert(bounds.lyrics.width > 150 && bounds.lyrics.right < bounds.actions.left, "Long lyrics keep a bounded readable area clear of all window controls");
      assert(bounds.actions.right <= width && bounds.drag, "All window actions fit and passive lyric text remains draggable");
      assert(bounds.clipped, "Long lyrics truncate inside their dedicated area");
      const gainBounds = await accompanimentGain.boundingBox();
      const rackBounds = await page.locator(".studio-one-rack").boundingBox();
      assert(gainBounds.height >= 24 && gainBounds.width >= 200, `The gain slider has a comfortable drag area even in the narrowest console: ${JSON.stringify({ theme, width, gainBounds })}`);
      assert(gainBounds.y + gainBounds.height < rackBounds.y && rackBounds.y + rackBounds.height <= 336, "Adding gain keeps the collapsed rack fully visible without overlapping controls");
      await page.screenshot({ path: `${output}/lyrics-${theme}-${width}.png` });
      lyricChecks.push({ theme, width, headerHeight: bounds.header.height, lyricWidth: bounds.lyrics.width, noOverlap: true });
    }
  }
  assert.deepEqual(errors, [], "Console controls have no uncaught browser errors");
  assert.deepEqual(warnings, [], "Wheel cancellation never attempts preventDefault from a passive listener");
  await writeFile(`${output}/verification.json`, JSON.stringify({ wheelWrites, variableMaximum: 2, ctrlWheelAllowed: true, pageScrollPrevented: true, accompanimentGain: { default: 0, range: [-50, 50], signedPercentagePoints: true, preservesMasterVolume: true, externalSync: true, restored: true }, resize: { defaultAllowed: true, persistedLock: true, preservesSize: true, nativeFailurePreservesPreference: true, lockedAutoHeight: true, unlockRestored: true }, lyrics: { handshakeAfterListen: true, reloadHandshake: true, resumedHandshake: true, slimPushPreservesLines: true, wordAndLineProgress: true, pausedFrozen: true, speed: 2, offsetAndSeek: true, introAndFinalLine: true, trackReplacement: true, noLyricsAndUnsynced: true, layout: lyricChecks }, errors, warnings }, null, 2));
  console.log("Studio One console: both startup orders, same-process reconnect, thread replacement, stable host selection, editable volume percentage and 1% fader steps passed; existing controls, lyrics, shortcuts and three viewport/theme layouts passed");
} finally {
  await browser?.close();
  await new Promise((resolve) => server.httpServer.close(resolve));
}
