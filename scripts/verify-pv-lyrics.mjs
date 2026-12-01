import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dist = path.join(root, "pv-overlay/dist");
const output = path.join(root, "outputs/pv-validation");
const { chromium } = createRequire("C:/Users/xiaolan/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/.package.json")("playwright");
const origin = "http://127.0.0.1:17842";
const checks = [], errors = [], stateRequests = [];
const fixture = {
  trackKey: "pv-validation", canvasEnabled: true, playing: false, positionMs: 2500, durationMs: 16000, playbackRate: 1, lyricOffsetMs: 0,
  lyrics: { synced: true, lines: [{ timeMs: 0, text: "第一句歌词 FIRST LINE" }, { timeMs: 4000, text: "第二句歌词 SECOND LINE" }, { timeMs: 8000, text: "第三句歌词 THIRD LINE" }, { timeMs: 12000, text: "最后一句 LAST LINE" }] },
  settings: { preset: "pv-tool", font: "Arial, sans-serif", pv: { template: "blueBold", background: false } },
};
let updated = Date.now();
function position(positionMs, playing = false, playbackRate = 1) { Object.assign(fixture, { positionMs, playing, playbackRate }); updated = Date.now(); }
function stateNow() { return { ...fixture, positionMs: fixture.positionMs + (fixture.playing ? (Date.now() - updated) * fixture.playbackRate : 0) }; }
function sceneMatches({ template, expected }) {
  if (template === "springAfterglow") {
    const shard = rustMusicPv.engine.activeEffects.find(effect => effect?.constructor.meta?.type === "shardTextV2");
    return shard?.lastText === expected && shard.pieces.length > 0 && shard.pieces.every(piece => piece.sprite.texture.width > 0 && piece.sprite.texture.height > 0);
  }
  const visit = node => [typeof node.text === "string" ? node.text : "", ...(node.children || []).flatMap(visit)];
  const texts = visit(rustMusicPv.engine.app.stage).filter(Boolean);
  return template === "rainCity"
    ? texts.length > 5 && texts.every(text => Array.from(text).every(character => expected.includes(character)))
    : texts.join("").includes(expected);
}
await mkdir(output, { recursive: true });
const browser = await chromium.launch({ headless: true, channel: "msedge" });
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  await context.route(`${origin}/**`, async route => {
    const url = new URL(route.request().url());
    if (url.pathname === "/state") { stateRequests.push(url.search); return route.fulfill({ json: stateNow() }); }
    if (url.pathname === "/fonts/" + "b".repeat(64) + ".ttf") return route.fulfill({ contentType: "font/ttf", body: await readFile(path.join(process.env.WINDIR || "C:/Windows", "Fonts/arial.ttf")) });
    if (url.pathname.startsWith("/canvas/") && fixture.canvasEnabled === false) return route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="paused-renderer">Paused</div>' });
    if (url.pathname.startsWith("/canvas/") && fixture.settings.preset !== "pv-tool") return route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="regular-renderer">Regular lyrics</div>' });
    if (url.pathname === "/lyrics" && fixture.settings.preset !== "pv-tool") return route.fulfill({ contentType: "text/html", body: '<!doctype html><div id="regular-renderer">Regular lyrics</div>' });
    if (url.pathname === "/preview-fixture") return route.fulfill({ contentType: "text/html", body: await readFile(path.join(root, "scripts/fixtures/pv-preview.html")) });
    const name = ["/pv", "/lyrics"].includes(url.pathname) || url.pathname.startsWith("/canvas/") ? "lyrics.html" : url.pathname === "/pv.js" ? "pv.js" : url.pathname === "/pv.css" ? "pv.css" : null;
    if (!name) return route.fulfill({ status: 404, body: "Not found" });
    return route.fulfill({ contentType: name.endsWith("js") ? "text/javascript" : name.endsWith("css") ? "text/css" : "text/html", body: await readFile(path.join(dist, name)) });
  });
  await context.route("https://**", route => route.abort());
  const page = await context.newPage();
  page.on("pageerror", error => errors.push(error.message));
  await page.goto(`${origin}/pv`);
  await page.waitForFunction(() => window.rustMusicPv?.ready, undefined, { timeout: 30000 });
  const runtime = () => page.evaluate(() => ({ time: Number(document.querySelector("canvas")?.dataset.time), text: rustMusicPv.engine.getDisplayText(rustMusicPv.engine.playbackTime), error: rustMusicPv.error, paused: rustMusicPv.engine.paused, font: rustMusicPv.engine.fontFamily }));
  const pixels = () => page.evaluate(() => {
    const source = document.querySelector("canvas"), copy = document.createElement("canvas");
    copy.width = source.width; copy.height = source.height;
    const context = copy.getContext("2d"); context.drawImage(source, 0, 0);
    const data = context.getImageData(0, 0, copy.width, copy.height).data;
    let visible = 0, empty = 0, opaque = 0;
    for (let index = 3; index < data.length; index += 4) { if (data[index] > 0) visible++; else empty++; if (data[index] === 255) opaque++; }
    return { visible, empty, opaque, total: data.length / 4 };
  });
  const catalog = await page.evaluate(() => rustMusicPv.catalog);
  assert.equal(catalog.length, 18, "all original template choices are available");
  for (const template of catalog) {
    fixture.settings.pv.template = template.id;
    position(2500);
    await page.waitForFunction(id => document.querySelector("canvas")?.dataset.template === id, template.id);
    await page.waitForTimeout(200);
    const stats = await pixels();
    assert(stats.visible > 100, `${template.id} must render actual lyric pixels rather than only initialize a canvas: ${JSON.stringify(stats)}`);
    assert.equal((await runtime()).error, "", `${template.id} must not leave a renderer error`);
    assert.equal((await runtime()).text, fixture.lyrics.lines[0].text, `${template.id} uses current player lyrics rather than demonstration text`);
    const textTree = await page.evaluate(() => {
      const visit = node => [typeof node.text === "string" ? node.text : "", ...(node.children || []).flatMap(visit)];
      return visit(rustMusicPv.engine.app.stage).filter(Boolean);
    });
    assert(await page.evaluate(sceneMatches, { template: template.id, expected: fixture.lyrics.lines[0].text }), `${template.id} has actual lyric text objects in its rendered scene`);
    position(9500);
    await page.waitForFunction(sceneMatches, { template: template.id, expected: fixture.lyrics.lines[2].text }, { timeout: 10000 });
    position(2500);
    await page.waitForFunction(sceneMatches, { template: template.id, expected: fixture.lyrics.lines[0].text }, { timeout: 10000 });
    checks.push({ name: template.id, pixels: stats, textTree });
  }
  await page.screenshot({ path: path.join(output, "desktop-transparent.png"), omitBackground: true });
  fixture.settings.pv.palette = { text: "#17d54b", background: "#8a1347" };
  fixture.settings.pv.background = true;
  for (const template of catalog) {
    fixture.settings.pv.template = template.id;
    position(2500);
    await page.waitForFunction(id => document.querySelector("canvas")?.dataset.template === id, template.id);
    await page.waitForTimeout(200);
    const colors = await page.evaluate(() => {
      const visit = node => [typeof node.text === "string" && node.text ? node.style?.fill : null, ...(node.children || []).flatMap(visit)];
      const engine = rustMusicPv.engine;
      return { fill: visit(engine.app.stage).filter(Boolean), background: engine.palette.background, effects: engine.currentTemplate.effects };
    });
    assert.equal(colors.background, "#8a1347", `${template.id}: background color is applied to the renderer`);
    const expected = /^(?:#17d54b|1561931)$/i;
    const shard = colors.effects.find(effect => effect.type === "shardTextV2");
    assert(colors.fill.some(color => expected.test(String(color))) || shard?.config.shardColor === "#17d54b", `${template.id}: user font color reaches actual lyric text instead of an unused palette entry: ${JSON.stringify(colors.fill)}`);
  }
  delete fixture.settings.pv.palette;
  fixture.settings.pv.background = false;
  position(2500);
  checks.push({ name: "all 18 templates apply custom lyric and background colors to rendered effects" });
  const paused = (await runtime()).time;
  await page.waitForTimeout(350);
  assert(Math.abs((await runtime()).time - paused) < 0.03, "paused lyrics stay on the native player position");
  position(9500);
  await page.waitForFunction(() => Math.abs(Number(document.querySelector("canvas").dataset.time) - 9.5) < 0.1);
  assert.equal((await runtime()).text, fixture.lyrics.lines[2].text, "forward seek changes the actual displayed lyric");
  position(500);
  await page.waitForFunction(() => Math.abs(Number(document.querySelector("canvas").dataset.time) - 0.5) < 0.1);
  assert.equal((await runtime()).text, fixture.lyrics.lines[0].text, "backward seek restores the actual first lyric");
  position(2500, true, 2);
  await page.waitForTimeout(200);
  const before = (await runtime()).time;
  await page.waitForTimeout(450);
  const advanced = (await runtime()).time - before;
  assert(advanced > 0.5 && advanced < 1.5, "animation time follows playback at double speed");
  position(2500);
  fixture.lyricOffsetMs = 300;
  await page.waitForFunction(() => Math.abs(Number(document.querySelector("canvas").dataset.time) - 2.8) < 0.1);
  fixture.lyricOffsetMs = 0;
  fixture.settings.pv.template = "blueBold";
  await page.waitForFunction(() => document.querySelector("canvas").dataset.template === "blueBold");
  const transparent = await pixels();
  assert(transparent.empty > 100 && transparent.visible > 100, "transparent mode retains actual alpha holes and lyrics");
  fixture.settings.pv.background = true;
  await page.waitForFunction(() => document.querySelector("canvas").dataset.transparent === "false");
  await page.waitForTimeout(150);
  const background = await pixels();
  assert(background.opaque > background.total * 0.99, "original template background fills the canvas when enabled");
  fixture.settings.font = '"Microsoft YaHei", sans-serif';
  await page.waitForFunction(() => rustMusicPv.engine.fontFamily.includes("Microsoft YaHei"));
  fixture.settings.fontFile = "b".repeat(64) + ".ttf";
  await page.waitForFunction(() => rustMusicPv.engine.fontFamily === "RustMusic-" + "b".repeat(64));
  fixture.settings.fontFile = "a".repeat(64) + ".ttf";
  await page.waitForFunction(() => rustMusicPv.error.includes("字体"));
  await page.waitForTimeout(350);
  assert((await runtime()).error.includes("字体"), "font loading failures remain visible across successful state polls");
  fixture.settings.fontFile = "";
  await page.waitForFunction(() => !rustMusicPv.error && rustMusicPv.engine.fontFamily.includes("Microsoft YaHei"));
  fixture.canvasEnabled = false;
  await page.waitForFunction(() => document.getElementById("pv-stage").hidden && rustMusicPv.engine.paused);
  fixture.canvasEnabled = true;
  fixture.settings.pv.background = false;
  await page.waitForFunction(() => !document.getElementById("pv-stage").hidden);
  const lyrics = fixture.lyrics;
  fixture.lyrics = { synced: true, lines: [] };
  await page.waitForFunction(() => document.getElementById("pv-stage").hidden);
  fixture.lyrics = lyrics;
  await page.waitForFunction(() => !document.getElementById("pv-stage").hidden);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForTimeout(150);
  assert((await pixels()).visible > 100, "narrow windows retain a nonempty frame");
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), "narrow windows have no horizontal overflow");
  const framing = () => page.evaluate(() => {
    const rect = document.querySelector("canvas").getBoundingClientRect();
    return { left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom, ratio: rect.width / rect.height, viewportWidth: innerWidth, viewportHeight: innerHeight };
  });
  const narrow = await framing();
  assert(Math.abs(narrow.ratio - 1280 / 720) < 0.01 && narrow.left >= -1 && narrow.top >= -1 && narrow.right <= narrow.viewportWidth + 1 && narrow.bottom <= narrow.viewportHeight + 1, "narrow portrait windows contain the entire 16:9 stage without cropping");
  await page.screenshot({ path: path.join(output, "narrow-transparent.png"), omitBackground: true });
  await page.setViewportSize({ width: 700, height: 320 });
  await page.waitForTimeout(100);
  const landscape = await framing();
  assert(Math.abs(landscape.ratio - 1280 / 720) < 0.01 && landscape.left >= -1 && landscape.top >= -1 && landscape.right <= landscape.viewportWidth + 1 && landscape.bottom <= landscape.viewportHeight + 1, "narrow landscape windows contain the entire stage");
  await page.screenshot({ path: path.join(output, "narrow-landscape.png"), omitBackground: true });
  checks.push({ name: "complete portrait and landscape framing", narrow, landscape });
  checks.push({ name: "native clock, pause, seek, playback rate, offset, transparency, system font, disabled canvas and narrow viewport", advanced, transparent, background });
  await page.goto(`${origin}/canvas/canvas-1`);
  await page.waitForFunction(() => window.rustMusicPv?.ready);
  assert(stateRequests.includes("?canvas=canvas-1"), "scene URLs read their own canvas state");
  await page.goto(`${origin}/pv?canvas=canvas-2`);
  await page.waitForFunction(() => window.rustMusicPv?.ready);
  assert(stateRequests.includes("?canvas=canvas-2"), "preview query URLs preserve canvas selection");
  fixture.canvasEnabled = false;
  await page.locator("#paused-renderer").waitFor();
  assert.equal(new URL(page.url()).pathname, "/canvas/canvas-2", "disabled query previews normalize to the canvas URL instead of repeatedly reloading PV");
  const disabledRequests = stateRequests.length;
  await page.waitForTimeout(350);
  assert.equal(stateRequests.length, disabledRequests, "the released renderer stops polling instead of looping reloads");
  fixture.canvasEnabled = true;
  await page.goto(`${origin}/pv?canvas=canvas-2`);
  await page.waitForFunction(() => window.rustMusicPv?.ready);
  fixture.settings.preset = "classic";
  await page.locator("#regular-renderer").waitFor();
  assert.equal(new URL(page.url()).pathname, "/canvas/canvas-2", "renderer changes normalize query previews to the canvas URL");
  fixture.settings.preset = "pv-tool";
  await page.goto(`${origin}/preview-fixture`);
  const frame = page.frameLocator('iframe[title="PV preview"]');
  await frame.locator("canvas").waitFor();
  await page.waitForTimeout(250);
  await page.evaluate(settings => document.querySelector("iframe").contentWindow.postMessage({ type: "obs-preview-settings", settings }, location.origin), { ...fixture.settings, pv: { template: "sweetPink", background: true } });
  await frame.locator('canvas[data-template="sweetPink"][data-transparent="false"]').waitFor();
  checks.push({ name: "per-canvas route, canvas query and live preview settings messages" });
  await page.goto(`${origin}/lyrics`);
  await page.waitForFunction(() => window.rustMusicPv?.ready);
  fixture.settings.preset = "classic";
  await page.locator("#regular-renderer").waitFor();
  checks.push({ name: "changing active renderer reloads the main lyrics URL into the replacement renderer" });
  assert.deepEqual(errors, [], "no original template throws during actual rendering");
  await writeFile(path.join(output, "result.json"), JSON.stringify({ checks, errors }, null, 2));
  console.log(`PV: ${catalog.length} templates rendered; timeline, alpha, canvas URLs, live preview and narrow layout verified.`);
} finally { await browser.close(); }
