import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { build, preview } from "vite";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { readFile, writeFile, unlink } from "node:fs/promises";

const runtimeRequire = createRequire("C:/Users/xiaolan/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/.package.json");
const { chromium } = runtimeRequire("playwright");

const root = fileURLToPath(new URL("../", import.meta.url));
const htmlFile = new URL("../_playerbar-layout-test.html", import.meta.url);
const entryFile = new URL("../_playerbar-layout-test.tsx", import.meta.url);
const appSource = await readFile(new URL("../src/App.tsx", import.meta.url), "utf8");
assert(appSource.includes('paddingBottom: fullscreen ? 0 : "var(--player-dock-height, 120px)"'), "settings and other main views must reserve the measured dock height");
await writeFile(htmlFile, (await readFile(new URL("./fixtures/ui.html", import.meta.url), "utf8")).replace("/_ui-test.tsx", "/_playerbar-layout-test.tsx"));
await writeFile(entryFile, `${(await readFile(new URL("./fixtures/ui.tsx", import.meta.url), "utf8")).replace(/\r?\nrender\(\);\r?\n/, '\nwindow.__renderLayoutOnly(false, "standard");\n')}
useStore.setState({ lyrics: { synced: true, lines: [{ timeMs: 0, text: "正在播放的歌词与歌曲名称并排显示，长句仍应保持在自己的区域内" }] } });
useStore.setState({ current: { ...useStore.getState().current, quality: "320kbps" } });
window.__setDockQuality = quality => useStore.setState({ current: { ...useStore.getState().current, quality } });
`);
await build({ root, build: { outDir: "outputs/playerbar-layout-fixture", rollupOptions: { input: "_playerbar-layout-test.html" } } });
const vite = await preview({ root, build: { outDir: "outputs/playerbar-layout-fixture" }, preview: { host: "127.0.0.1", port: 1437, strictPort: true } });
const url = "http://127.0.0.1:1437/_playerbar-layout-test.html";
const executablePath = process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE;
const browser = await chromium.launch({
  headless: true,
  ...(executablePath ? { executablePath } : { channel: "msedge" }),
});
const page = await browser.newPage();
const pageErrors = [];
page.on("pageerror", (error) => { pageErrors.push(error.message); console.log("PAGE_ERROR", error.stack); });
page.on("console", (message) => { if (message.type() === "error") console.log("PAGE_CONSOLE_ERROR", message.text()); });
await page.addInitScript(() => {
  window.__settings = null;
  window.__failExtract = false;
  window.__deferExtract = false;
  window.__extractPending = [];
  window.__eventHandlers = [];
  window.__eventCounter = 0;
  window.__clipboardText = null;
  window.__devicePreference = null;
  window.__failDeviceSwitch = false;
  window.__pitchShift = -3;
  window.__failPitchShift = false;
  window.__deferPitchSet = false;
  window.__pitchPending = [];
  window.__deferPitchGet = false;
  window.__pitchGetPending = [];
  window.__accompaniments = [{ path: "C:/fixture/saved.wav", device: "GPU", model: "fixture", uploadStatus: "uploaded", title: "Saved Song", artist: "Saved Artist", album: "Saved Album", cover: "C:/fixture/saved.png", durationMs: 123000, sourceKind: "netease", sourceId: "998877", originalSource: "C:/fixture/saved-source.wav" }];
  window.__TAURI_INTERNALS__ = {
    invoke: async (cmd, args) => {
      window.__uiCalls.push({ cmd, args });
      if (cmd === "vocal_removal_status") return { installed: true, supportedPlatform: true };
      if (cmd === "get_pitch_shift") {
        if (window.__deferPitchGet) return new Promise((resolve) => {
          const value = window.__pitchShift;
          window.__pitchGetPending.push({ value, resolve: () => resolve(value) });
        });
        return window.__pitchShift;
      }
      if (cmd === "list_accompaniments") return window.__accompaniments;
      if (cmd === "set_pitch_shift") {
        if (window.__failPitchShift) throw new Error("fixture pitch shift failure");
        if (window.__deferPitchSet) return new Promise((resolve) => window.__pitchPending.push({ semitones: args.semitones, resolve: () => { window.__pitchShift = args.semitones; resolve(null); } }));
        window.__pitchShift = args.semitones;
        return null;
      }
      if (cmd === "import_reference_account") {
        if (window.__failAccountImport) throw new Error("fixture different-account import rejected");
        return { uid: 123, favorites: 4, playlists: 2, addedTracks: 7, warnings: ["fixture playlist unavailable"] };
      }
      if (cmd === "get_obs_lyrics_settings") return window.__settings;
      if (cmd === "set_obs_lyrics_settings") { window.__settings = args.settings; return null; }
      if (cmd === "list_output_devices") return {
        devices: [{ name: "Fixture DAC", isDefault: false }, { name: "Fixture Speakers", isDefault: true }],
        current: window.__devicePreference || "Fixture Speakers",
        preference: window.__devicePreference,
      };
      if (cmd === "set_output_device") {
        if (window.__failDeviceSwitch) throw new Error("fixture device switch failure");
        window.__devicePreference = args.name;
        return null;
      }
      if (cmd === "plugin:event|listen") {
        window.__eventHandlers.push({ event: args.event, eventId: ++window.__eventCounter, handler: args.handler });
        return window.__eventCounter;
      }
      if (cmd === "plugin:event|unlisten") return null;
      if (cmd === "extract_accompaniment") {
        if (window.__deferExtract) return new Promise((resolve, reject) => window.__extractPending.push({ args, resolve, reject }));
        if (window.__failExtract) throw new Error("fixture extraction failure");
        return { path: "C:/fixture/Instrumental.wav", device: "CPU", model: "fixture", uploadStatus: "skipped", title: args?.title || "Fixture Track", artist: args?.artist || "Fixture Artist", album: args?.album || "Fixture Album", cover: "C:/fixture/cover.png", durationMs: 180000, sourceKind: args?.sourceKind || "track", sourceId: args?.sourceId || "876543", originalSource: args?.source || undefined, online: args?.online || undefined };
      }
      if (cmd === "retry_accompaniment_upload") return { path: args.path, device: "CPU", model: "fixture", uploadStatus: "uploaded", title: "Fixture Track", artist: "Fixture Artist", album: "Fixture Album", cover: "C:/fixture/cover.png", durationMs: 180000, sourceKind: "track", sourceId: "876543", originalSource: "C:/fixture/test.wav" };
      if (cmd === "regenerate_accompaniment") return { path: "C:/fixture/Regenerated.wav", device: "CPU", model: "fixture", uploadStatus: "uploaded", title: "Saved Song", artist: "Saved Artist", album: "Saved Album", cover: "C:/fixture/saved.png", durationMs: 123000, sourceKind: "netease", sourceId: "998877", originalSource: "C:/fixture/saved-source.wav" };
      return null;
    },
    convertFileSrc: (path) => path,
    transformCallback: (callback) => callback,
  };
  window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener() {} };
  Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText: async (text) => { window.__clipboardText = text; } } });
  window.__uiCalls = [];
});
try {
  const glassResults = new Map();
  await page.goto(url, { waitUntil: "load" });
  await page.waitForFunction(() => typeof window.__renderLayoutOnly === "function", undefined, { timeout: 30000 });
  await page.evaluate(() => {
    const main = document.createElement("main");
    main.dataset.test = "content-clearance";
    main.style.cssText = "position:absolute;inset:0;box-sizing:border-box;display:flex;flex-direction:column;padding-bottom:var(--player-dock-height, 120px);pointer-events:none";
    const content = document.createElement("div");
    content.style.cssText = "flex:1;min-height:0";
    main.append(content);
    document.body.append(main);
  });
  for (const theme of ["standard", "skeuo", "liquid"]) {
    for (const width of [1000, 1101, 1280, 1440, 1920]) {
      await page.setViewportSize({ width, height: 880 });
      await page.evaluate((theme) => window.__renderLayoutOnly(false, theme), theme);
      await delay(500);
      const layout = await page.evaluate(() => {
        const bar = document.querySelector('[data-layout="bar"]');
        const box = (el) => { const r = el.getBoundingClientRect(); return { left:r.left, right:r.right, top:r.top, bottom:r.bottom }; };
        const center = bar.querySelector('[data-layout="center"]');
        const caption = bar.querySelector('.player-dock-caption');
        const favorite = bar.querySelector('[data-layout="favorite"]');
        return { bar:box(bar), wrap:box(bar.closest('.player-dock-wrap')), cover:box(bar.querySelector('[data-layout="track"]')), center:box(center), transport:box(center.children[0]), progress:box(center.children[1]), right:box(bar.querySelector('[data-layout="right"]')), caption:box(caption), title:box(caption.children[0]), lyric:box(caption.children[1]), lyricText:caption.children[1].textContent, favorite:box(favorite), previousControl:box(favorite.previousElementSibling), content:box(document.querySelector('[data-test="content-clearance"] > div')), reserved:parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--player-dock-height')), blur:getComputedStyle(bar).backdropFilter };
      });
      const overlap = (a,b) => Math.min(a.right,b.right)-Math.max(a.left,b.left)>1 && Math.min(a.bottom,b.bottom)-Math.max(a.top,b.top)>1;
      assert(!overlap(layout.cover,layout.center) && !overlap(layout.center,layout.right), `${theme}/${width}: cover, transport and utility controls must remain separate`);
      assert(layout.cover.left < layout.center.left && layout.cover.left < layout.right.left, `${theme}/${width}: cover remains at the far left`);
      assert(layout.caption.top >= layout.center.bottom-1 && layout.caption.top >= layout.right.bottom-1, `${theme}/${width}: title and lyrics remain below controls`);
      assert(!overlap(layout.title,layout.lyric) && Math.abs(layout.title.top-layout.lyric.top) < 2, `${theme}/${width}: title and active lyric stay side by side`);
      assert(layout.lyric.left-layout.title.right >= 8 && layout.lyric.left-layout.title.right <= 12, `${theme}/${width}: lyrics follow the quality metadata without a centered empty column`);
      assert(layout.lyricText.includes("正在播放的歌词"), `${theme}/${width}: an active lyric is actually rendered`);
      assert(layout.favorite.left >= layout.center.left && layout.favorite.right <= layout.center.right+1, `${theme}/${width}: favorite stays beside repeat in transport area`);
      assert(layout.favorite.left >= layout.previousControl.right-1 && layout.favorite.left-layout.previousControl.right <= 8, `${theme}/${width}: favorite stays immediately after repeat`);
      assert(!overlap(layout.transport,layout.progress) && layout.progress.right-layout.progress.left > 100, `${theme}/${width}: progress remains usable and clear of transport buttons`);
      for (const key of ["cover","center","right","caption","progress","title","lyric"]) {
        assert(layout[key].left >= layout.bar.left-1 && layout[key].right <= layout.bar.right+1 && layout[key].top >= layout.bar.top-1 && layout[key].bottom <= layout.bar.bottom+1, `${theme}/${width}: ${key} stays within the dock`);
      }
      assert(layout.bar.right <= width && layout.bar.bottom <= 880, `${theme}/${width}: dock stays within the window`);
      assert(layout.reserved >= layout.wrap.bottom-layout.wrap.top && layout.content.bottom <= layout.wrap.top, `${theme}/${width}: measured content clearance keeps settings above the dock`);
      glassResults.set(theme, layout.blur);
    }
  }
  console.log("PASS player dock: 3 themes x 5 widths; cover, active lyrics, favorite, progress and measured content clearance");
  const volumeButton = page.locator('[data-player-popover="vol"] > button');
  await volumeButton.hover();
  await page.mouse.wheel(0, -120);
  await page.waitForFunction(() => document.querySelector('[data-player-popover="vol"] > button').title.endsWith("71%"));
  await page.mouse.wheel(0, 120);
  await page.waitForFunction(() => document.querySelector('[data-player-popover="vol"] > button').title.endsWith("70%"));
  await volumeButton.click();
  const volumePercent = page.getByRole("spinbutton", { name: "音量百分比", exact: true });
  assert.equal(await volumePercent.inputValue(), "70", "The volume popover shows the current percentage");
  await volumePercent.fill("42");
  assert((await volumeButton.getAttribute("title")).endsWith("42%"), "Typing a percentage updates the player volume");
  await volumePercent.press("ArrowUp");
  assert.equal(await volumePercent.inputValue(), "43", "The percentage input changes in one-percent steps");
  await volumePercent.fill("100");
  await volumeButton.hover();
  await page.mouse.wheel(0, -120);
  assert.equal(await volumePercent.inputValue(), "100", "Volume cannot exceed 100 percent");
  await volumePercent.fill("0");
  await volumeButton.hover();
  await page.mouse.wheel(0, 120);
  assert.equal(await volumePercent.inputValue(), "0", "Volume cannot fall below zero");
  await volumePercent.fill("50");
  await page.screenshot({ path: "outputs/playerbar-layout-fixture/volume-percentage.png" });
  await volumeButton.click();
  console.log("PASS player volume: editable percentage, one-percent wheel and keyboard steps, 0/100 limits");
  await page.evaluate(() => window.__setCurrentTrack("C:/fixture/test.wav", "很长的歌曲名称".repeat(30)));
  await delay(200);
  const longCaption = await page.locator(".player-dock-caption").evaluate(el => {
    const title = el.children[0].getBoundingClientRect(), lyric = el.children[1].getBoundingClientRect(), caption = el.getBoundingClientRect();
    return { titleRight: title.right, lyricLeft: lyric.left, lyricRight: lyric.right, right: caption.right };
  });
  assert(longCaption.titleRight <= longCaption.lyricLeft && longCaption.lyricRight <= longCaption.right+1, "long metadata leaves a separate bounded lyric area");
  assert(await page.locator(".player-dock-caption").textContent().then(text => text.includes("320kbps")), "a known quality label remains beside the title and before lyrics");
  await page.evaluate(() => window.__setDockQuality("0kbps"));
  await delay(100);
  assert(!(await page.locator(".player-dock-caption").textContent()).includes("0kbps"), "an old or unavailable zero bitrate is never presented as measured audio quality");
  assert([...glassResults.values()].every(value => value.includes("blur(42px)")), `frosted glass must remain applied: ${JSON.stringify(Object.fromEntries(glassResults))}`);
  assert.deepEqual(pageErrors, [], "Player dock and volume controls render without script errors");
} finally {
  await browser.close();
  await new Promise(resolve => vite.httpServer.close(resolve));
  await Promise.all([unlink(htmlFile), unlink(entryFile)]);
}
