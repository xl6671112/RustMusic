import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile } from "node:fs/promises";
import { transformWithEsbuild } from "vite";

const { chromium } = createRequire("C:/Users/xiaolan/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/.package.json")("playwright");
const origin = "http://127.0.0.1:17842", output = "outputs/lyrics-orientation";
await mkdir(output, { recursive: true });
async function typescriptModule(file) {
  const { code } = await transformWithEsbuild(await readFile(file, "utf8"), file, { loader: "ts" });
  return import("data:text/javascript;base64," + Buffer.from(code).toString("base64"));
}
const { initial, loadLyricsSettings } = await typescriptModule("src/obsLyricsPresets.ts");
const { withLyricsOrientation, lyricOrientationForAspect } = await typescriptModule("src/lyricsOrientation.ts");
assert.equal(loadLyricsSettings({}).canvasOrientation, "landscape", "older settings start with the existing horizontal layout");
assert.equal(loadLyricsSettings({ preset: "jizura", jizura: { transparent: true, project: { aspect: "9:16" } } }).canvasOrientation, "portrait", "existing portrait JIZURA projects are preserved");
const original = { ...initial, preset: "jizura", jizura: { transparent: false, project: { aspect: "4:3", seed: 357 } } };
const portrait = withLyricsOrientation(original, "portrait");
assert.equal(portrait.jizura.project.aspect, "9:16");
assert.equal(portrait.jizura.project.seed, 357);
assert.equal(portrait.jizura.transparent, false);
assert.equal(original.jizura.project.aspect, "4:3", "orientation changes cannot mutate an original style");
assert.equal(loadLyricsSettings(JSON.parse(JSON.stringify(portrait))).canvasOrientation, "portrait", "saved scene/template snapshots retain output direction");
assert.equal(lyricOrientationForAspect("3:4"), "portrait");
assert.equal(lyricOrientationForAspect("1:1"), "landscape");

const browser = await chromium.launch({ headless: true, channel: "msedge" });
const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
let kind = "html", state;
const errors = [], checks = [];
function settings(orientation = "landscape") {
  return { ...initial, preset: kind === "html" ? "classic" : kind === "folia" ? "folia-classic" : kind === "pv" ? "pv-tool" : "jizura", canvasOrientation: orientation,
    pv: { template: "blueBold", background: false },
    jizura: { transparent: true, project: { aspect: orientation === "portrait" ? "9:16" : "16:9", res: 720, seed: 157 } },
  };
}
const foliaPage = '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/folia.css"></head><body><div id="root"></div><script type="module" src="/folia.js"></script></body></html>';
await context.route(`${origin}/**`, async route => {
  const url = new URL(route.request().url());
  if (url.pathname === "/state") return route.fulfill({ json: state });
  let file;
  if (url.pathname === "/lyrics" || url.pathname.startsWith("/canvas/") || url.pathname.startsWith("/video-export/")) {
    if (kind === "folia") return route.fulfill({ contentType: "text/html", body: foliaPage });
    file = kind === "html" ? "src/obs-lyrics.html" : kind === "pv" ? "pv-overlay/dist/lyrics.html" : "jizura-overlay/dist/lyrics.html";
  } else if (url.pathname === "/folia.js" || url.pathname === "/folia.css") file = `folia-overlay/dist${url.pathname}`;
  else if (url.pathname.startsWith("/assets/")) file = `folia-overlay/dist${url.pathname}`;
  else if (url.pathname === "/pv.js" || url.pathname === "/pv.css") file = `pv-overlay/dist${url.pathname}`;
  else if (url.pathname.startsWith("/jizura-assets/")) file = `jizura-overlay/dist/${url.pathname.slice(15)}`;
  if (!file) return route.fulfill({ status: 404, body: "Not found" });
  try { return route.fulfill({ contentType: file.endsWith(".js") ? "text/javascript" : file.endsWith(".css") ? "text/css" : "text/html", body: await readFile(file) }); }
  catch { return route.fulfill({ status: 404, body: file }); }
});
await context.route("https://**", route => route.abort());
try {
  for (kind of ["html", "folia", "pv", "jizura"]) {
    state = { canvasEnabled: true, trackKey: "orientation", title: "画布方向", artist: "Renderer test", durationMs: 12000, positionMs: 2500, playing: true,
      lyrics: { synced: true, lines: [{ timeMs: 0, text: "横竖画布歌词 TEST" }, { timeMs: 8000, text: "第二句歌词" }] }, settings: settings(),
    };
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(`${kind}: ${error.message}`));
    await page.goto(`${origin}/lyrics`);
    const target = kind === "html" ? "body" : kind === "folia" ? "[data-canvas-orientation]" : kind === "pv" ? "#pv-stage" : "#jizura-canvas";
    await page.waitForFunction(({ kind, target }) => {
      const node = document.querySelector(target);
      return node && (kind === "html" ? document.querySelector("#current")?.textContent : kind === "folia" ? node.textContent?.includes("横") : kind === "pv" ? window.rustMusicPv?.ready : window.J?.rustMusicRuntime?.ready);
    }, { kind, target }).catch(async error => {
      await page.screenshot({ path: `${output}/${kind}-failed.png`, omitBackground: true });
      console.error(kind, errors, await page.locator("body").innerText());
      throw error;
    });
    if (kind !== "jizura") {
      const box = await page.locator(target).boundingBox();
      assert(Math.abs(box.width / box.height - 16 / 9) < .01, `${kind}: default horizontal stage is 16:9`);
    }
    state.settings = settings("portrait");
    await page.waitForTimeout(450);
    if (kind === "jizura") {
      assert.equal(await page.locator("canvas").evaluate(node => node.width / node.height), 9 / 16, "JIZURA renders portrait geometry rather than rotating a landscape image");
    } else {
      const box = await page.locator(target).boundingBox();
      assert(Math.abs(box.width / box.height - 9 / 16) < .01, `${kind}: the saved URL changes to a complete 9:16 stage`);
      assert(box.x >= -1 && box.y >= -1 && box.x + box.width <= 1281 && box.y + box.height <= 721, `${kind}: portrait content stays fully within a landscape host window`);
    }
    if (kind === "pv") assert.deepEqual(await page.locator("canvas").evaluate(node => [node.width, node.height]), [720, 1280], "PV uses actual portrait render dimensions");
    const screenshot = await page.screenshot({ path: `${output}/${kind}-portrait.png`, omitBackground: true });
    const visible = await page.evaluate(async data => {
      const image = await createImageBitmap(await (await fetch(data)).blob()), canvas = new OffscreenCanvas(image.width, image.height), context = canvas.getContext("2d");
      context.drawImage(image, 0, 0);
      const pixels = context.getImageData(0, 0, image.width, image.height).data;
      let count = 0;
      for (let index = 3; index < pixels.length; index += 4) if (pixels[index] > 0) count++;
      return count;
    }, "data:image/png;base64," + screenshot.toString("base64"));
    assert(visible > 100, `${kind}: portrait lyrics must produce visible pixels rather than an empty stage`);
    await page.reload();
    await page.locator(target).waitFor();
    await page.waitForTimeout(550);
    if (kind !== "jizura") assert(Math.abs((await page.locator(target).boundingBox()).width / (await page.locator(target).boundingBox()).height - 9 / 16) < .01, `${kind}: a reloaded source retains portrait orientation`);
    await page.setViewportSize({ width: 720, height: 720 });
    state.settings.jizura.project.aspect = "1:1";
    await page.goto(`${origin}/video-export/orientation/page`);
    await page.locator(target).waitFor();
    await page.waitForTimeout(650);
    if (kind === "jizura" || kind === "pv") assert.equal(await page.locator("canvas").evaluate(node => node.width / node.height), 1, `${kind}: square exports fill their selected output dimensions`);
    else {
      const box = await page.locator(target).boundingBox();
      assert(Math.abs(box.width - 720) < 1 && Math.abs(box.height - 720) < 1, `${kind}: export dimensions override the portrait draft without adding letterbox gaps`);
    }
    await page.screenshot({ path: `${output}/${kind}-square-export.png`, omitBackground: true });
    checks.push(kind);
    await page.close();
  }
  assert.deepEqual(errors, [], "orientation changes cannot introduce renderer errors");
  console.log(`PASS: saved orientation, legacy migration, isolated style edits, actual horizontal/portrait geometry, source reload and square export across ${checks.join(", ")}.`);
} finally { await browser.close(); }
