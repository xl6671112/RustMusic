import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { createServer as createNetServer } from "node:net";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createServer } from "vite";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const output = path.join(root, "outputs/folia-community-tests");
const { chromium } = createRequire(process.env.RUSTMUSIC_TEST_RUNTIME || import.meta.url)("playwright");
const catalog = JSON.parse(await readFile(path.join(root, "folia-overlay/community-catalog.json"), "utf8"));
assert.ok(catalog.modes?.length, "the catalog must list registered visualizer entries, not just downloaded packages");
const requested = process.argv.slice(2).filter(value => !value.startsWith("--"));
const modes = catalog.modes.filter(item => !requested.length || requested.includes(item.mode) || requested.includes(item.packageId));
assert.ok(modes.length, "the requested community style must exist in the verified catalog");
await mkdir(output, { recursive: true });
const report = { commit: catalog.commit, startedAt: new Date().toISOString(), results: [], workshop: [], failures: [] };
const pageHtml = '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/folia.css"><div id="root"></div><script type="module" src="/folia.js"></script>';
const hostHtml = await readFile(path.join(root, "src/lyrics-workshop-host.html"), "utf8");
const documents = new Map();
let hostedState = {}, runtime;
const policy = /const POLICY: &str = "([^"]+)"/.exec(await readFile(path.join(root, "src-tauri/src/lyrics_workshop.rs"), "utf8"))[1];
const testPort = await new Promise((resolve, reject) => {
  const probe = createNetServer();
  probe.on("error", reject);
  probe.listen(0, "127.0.0.1", () => { const port = probe.address().port; probe.close(() => resolve(port)); });
});
const server = await createServer({ root, appType: "custom", server: { host: "127.0.0.1", port: testPort,
  hmr: false,
  watch: { ignored: ["**/src-tauri/target/**", "**/outputs/**", "**/_release/**"] } } });
server.middlewares.use(async (req, res, next) => {
  const pathname = new URL(req.url, "http://127.0.0.1").pathname;
  const send = (type, body) => { res.setHeader("Content-Type", type); res.end(body); };
  if (pathname === "/favicon.ico") { res.statusCode = 204; return res.end(); }
  if (pathname === "/folia") return send("text/html", pageHtml);
  if (pathname === "/folia-community/catalog") return send("application/json", JSON.stringify({ packages: [], modes: [] }));
  if (pathname === "/state") return send("application/json", JSON.stringify(hostedState));
  if (pathname === "/__community-controller") return send("text/html", '<!doctype html><script type="module">import * as workshop from "/src/lyricsWorkshop.ts";import * as templates from "/src/obsLyricsTemplates.ts";import{initial}from"/src/obsLyricsPresets.ts";window.communityTest={workshop,templates,initial};</script>');
  if (pathname === "/__community-runtime") return send("application/json", JSON.stringify(runtime));
  if (pathname === "/lyrics" || pathname === "/workshop-preview") return send("text/html", hostHtml);
  if (pathname.startsWith("/workshop-files/")) {
    const html = documents.get(pathname.split("/").pop());
    res.statusCode = html ? 200 : 404;
    res.setHeader("Content-Security-Policy", policy);
    return send("text/html", html || "Missing workshop document");
  }
  if (pathname === "/folia.js" || pathname === "/folia.css" || pathname.startsWith("/assets/")) {
    const file = path.resolve(root, "folia-overlay/dist", `.${pathname}`);
    if (!file.startsWith(path.join(root, "folia-overlay/dist") + path.sep)) { res.statusCode = 400; return res.end(); }
    try { return send(file.endsWith(".css") ? "text/css" : "text/javascript", await readFile(file)); }
    catch { res.statusCode = 404; return res.end("Missing Folia build resource"); }
  }
  next();
});

function fixture(mode, song = "song-a") {
  return { canvasEnabled: true, trackKey: song, title: `Community ${song}`, artist: "Regression", playing: false,
    durationMs: 36000, positionMs: 900, audioSpectrum: { bands: Array.from({ length: 36 }, (_, i) => 0.2 + (i % 5) * 0.12), level: 0.6, beat: true, ageMs: 0 },
    lyrics: { synced: true, lines: Array.from({ length: 12 }, (_, index) => ({ timeMs: index * 3000,
      text: `${song} Lyric ${index} changing words`, trans: `Translation ${index}`, roman: `Roman ${index}` })) },
    settings: { preset: `folia-${mode}`, motion: true, foliaAppearance: { hideTranslationSubtitle: true, showHarmonySubtitle: false } } };
}

async function visualEvidence(page, container) {
  const dom = await container.evaluate(element => {
    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT);
    const visible = [];
    for (let node; (node = walker.nextNode());) {
      const parent = node.parentElement;
      if (!node.textContent?.trim() || !parent) continue;
      const box = parent.getBoundingClientRect(), style = getComputedStyle(parent);
      if (box.width && box.height && style.display !== "none" && style.visibility !== "hidden" && Number(style.opacity) > 0) visible.push(node.textContent);
    }
    return { text: visible.join(""), canvases: [...element.querySelectorAll("canvas")].map(canvas => ({ width: canvas.width, height: canvas.height })),
      frames: element.querySelectorAll("iframe").length, vectorShapes: element.querySelectorAll("svg polygon,svg path,svg circle,svg ellipse").length };
  });
  const pixels = await container.screenshot({ omitBackground: true });
  const image = await page.evaluate(async data => {
    const image = await createImageBitmap(new Blob([Uint8Array.from(atob(data), char => char.charCodeAt(0))], { type: "image/png" }));
    const canvas = document.createElement("canvas"); canvas.width = image.width; canvas.height = image.height;
    const ctx = canvas.getContext("2d"); ctx.drawImage(image, 0, 0); image.close();
    const bytes = ctx.getImageData(0, 0, canvas.width, canvas.height).data;
    let drawnPixels = 0; const colors = new Set();
    for (let index = 0; index < bytes.length; index += 4) {
      if (bytes[index + 3] < 8) continue;
      drawnPixels++;
      if (colors.size < 1024) colors.add(`${bytes[index] >> 3},${bytes[index + 1] >> 3},${bytes[index + 2] >> 3},${bytes[index + 3] >> 3}`);
    }
    return { drawnPixels, colors: colors.size, width: canvas.width, height: canvas.height };
  }, pixels.toString("base64"));
  return { ...dom, image, fingerprint: createHash("sha256").update(pixels).digest("hex"), pixels };
}

function showsLyrics(evidence, text) {
  return evidence.text.replace(/\s/g, "").includes(text)
    || (evidence.frames || evidence.vectorShapes || evidence.canvases.some(canvas => canvas.width > 0 && canvas.height > 0))
      && evidence.image.drawnPixels > 30 && evidence.image.colors > 2;
}

async function waitForPicture(page, container, text) {
  let evidence;
  for (let attempt = 0; attempt < 20; attempt++) {
    evidence = await visualEvidence(page, container);
    if (showsLyrics(evidence, text)) return evidence;
    await page.waitForTimeout(250);
  }
  return evidence;
}

async function verifyMode(browser, origin, entry) {
  const context = await browser.newContext({ viewport: { width: 960, height: 540 } });
  const errors = [], missing = [], failed = [], consoleErrors = [];
  await context.addInitScript(state => {
    window.communityFixture = { ...state, canvasEnabled: false };
    const original = window.fetch;
    window.fetch = (input, options) => String(input).startsWith("/state")
      ? Promise.resolve(new Response(JSON.stringify(window.communityFixture), { headers: { "Content-Type": "application/json" } }))
      : original(input, options);
    const frames = new Set(), intervals = new Set();
    const raf = window.requestAnimationFrame, cancel = window.cancelAnimationFrame;
    window.requestAnimationFrame = callback => { const id = raf.call(window, time => { frames.delete(id); callback(time); }); frames.add(id); return id; };
    window.cancelAnimationFrame = id => { frames.delete(id); cancel.call(window, id); };
    const every = window.setInterval, clear = window.clearInterval;
    window.setInterval = (callback, delay, ...args) => { const id = every.call(window, callback, delay, ...args); intervals.add(id); return id; };
    window.clearInterval = id => { intervals.delete(id); clear.call(window, id); };
    window.communityResources = () => ({ frames: frames.size, intervals: intervals.size });
  }, fixture(entry.mode));
  await context.route(/^https?:/, route => new URL(route.request().url()).origin === origin ? route.continue() : route.abort("blockedbyclient"));
  const page = await context.newPage();
  page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text().slice(0, 1000)); });
  page.on("response", response => { if (response.status() >= 400) missing.push({ status: response.status(), url: response.url() }); });
  page.on("requestfailed", request => failed.push({ url: request.url(), failure: request.failure()?.errorText }));
  const result = { mode: entry.mode, label: entry.label, errors, missing, failed, consoleErrors };
  try {
    await page.goto(`${origin}/folia`);
    await page.waitForFunction(() => document.getElementById("root") && window.communityResources);
    result.baseline = { ...await page.evaluate(() => communityResources()), browsingContexts: page.frames().length };
    await page.evaluate(() => { communityFixture.canvasEnabled = true; });
    const container = page.locator(`[data-folia-community="${entry.mode}"]`);
    await container.waitFor({ state: "attached", timeout: 30000 });
    await page.waitForFunction(mode => ["ready", "error"].includes(document.querySelector(`[data-folia-community="${mode}"]`)?.dataset.communityState), entry.mode, { timeout: 30000 });
    assert.equal(await container.getAttribute("data-community-state"), "ready", await page.getByRole("alert").allTextContents().then(values => values.join("; ")) || "the community module must initialize");
    await page.waitForTimeout(800);
    const first = await waitForPicture(page, container, "song-a");
    result.first = { ...first, pixels: undefined };
    await writeFile(path.join(output, `${entry.mode.replace(/[^a-z0-9-]/gi, "_")}.png`), first.pixels);
    assert.ok(showsLyrics(first, "song-a"),
      "a loaded community style must display lyric text or draw a nonempty canvas");
    for (const position of [3900, 6900, 9900]) {
      await page.evaluate(position => { communityFixture.positionMs = position; }, position);
      await page.waitForTimeout(250);
    }
    const afterLines = await visualEvidence(page, container);
    assert.notEqual(afterLines.fingerprint, first.fingerprint, "advancing lyric lines must change the rendered picture");
    result.afterLines = { ...afterLines, pixels: undefined };
    await page.evaluate(next => { window.communityFixture = next; }, fixture(entry.mode, "song-b"));
    await page.waitForTimeout(700);
    const second = await waitForPicture(page, container, "song-b");
    assert.ok(showsLyrics(second, "song-b"),
      "a song handover must produce the new song's lyric view instead of a blank canvas");
    result.second = { ...second, pixels: undefined };
    assert.equal(await container.getAttribute("data-community-state"), "ready", "time callbacks and song handover must keep the module healthy");
    await page.evaluate(() => { communityFixture.canvasEnabled = false; });
    await container.waitFor({ state: "detached" });
    await page.waitForTimeout(1000);
    result.retired = await page.evaluate(() => ({ ...communityResources(), children: document.querySelector("#root").childElementCount }));
    assert.equal(result.retired.children, 0, "disabling a lyric canvas must release its mounted DOM");
    assert.equal(page.frames().length, result.baseline.browsingContexts, "retired iframe styles must release their child browsing contexts");
    assert.ok(result.retired.frames <= result.baseline.frames, "retired community modes must cancel their animation frames");
    assert.ok(result.retired.intervals <= result.baseline.intervals, "retired community modes must cancel their repeating timers");
    assert.deepEqual(errors, [], "community mount, time updates and disposal must not throw");
    assert.ok(!consoleErrors.some(message => message.includes("[Folia community]")), "handled module callback failures must not be hidden behind a retained picture");
    assert.deepEqual(missing, [], "all packaged module resources must be resolvable");
    assert.deepEqual(failed, [], "a bundled lyric mode must not require missing or external resources");
    result.passed = true;
  } catch (error) { result.error = error.stack; report.failures.push(entry.mode); }
  finally { await context.close(); report.results.push(result); console.log(JSON.stringify({ mode: entry.mode, passed: !!result.passed, error: result.error?.split("\n")[0] })); }
}

async function verifyPackages(browser, origin) {
  const scripts = [await readFile(path.join(root, "folia-overlay/dist/folia.js"), "utf8")];
  const workers = {};
  for (const name of await readdir(path.join(root, "folia-overlay/dist/assets"))) {
    if (name.endsWith(".js")) workers[`/assets/${name}`] = await readFile(path.join(root, "folia-overlay/dist/assets", name), "utf8");
  }
  runtime = { scripts, workers, css: await readFile(path.join(root, "folia-overlay/dist/folia.css"), "utf8"),
    license: await readFile(path.join(root, "docs/Folia-AGPL-3.0-LICENSE.txt"), "utf8"), source: "https://github.com/xl6671112/RustMusic" };
  const controller = await browser.newPage();
  await controller.addInitScript(() => {
    window.savedTemplates = [], window.savedDocuments = new Map();
    window.__TAURI_INTERNALS__ = { invoke: async (command, args) => {
      if (command === "validate_obs_lyrics_template") return null;
      if (command === "get_obs_lyrics_templates") return JSON.stringify(savedTemplates);
      if (command === "set_obs_lyrics_templates") { savedTemplates = JSON.parse(args.templates); return; }
      if (command === "get_lyrics_workshop_runtime") return (await fetch("/__community-runtime")).json();
      if (command === "read_lyrics_workshop_html") return savedDocuments.get(args.id);
      if (command === "import_lyrics_workshop_html") {
        const bytes = new TextEncoder().encode(args.html);
        const id = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map(value => value.toString(16).padStart(2, "0")).join("") + ".html";
        savedDocuments.set(id, args.html); return id;
      }
      throw Error(`Unexpected community test command: ${command}`);
    } };
  });
  await controller.goto(`${origin}/__community-controller`);
  await controller.waitForFunction(() => !!window.communityTest);
  const examples = [
    { packageId: "visualizer52hz", values: { reach: 1.35, opacity: 0.65 } },
    { packageId: "lizi-001-particles", values: { opacity: 0.75, accentColor: "#66ccff" } },
  ];
  for (const example of examples) {
    const entry = catalog.modes.find(item => item.packageId === example.packageId);
    assert.ok(entry, `the representative ${example.packageId} module must remain in the complete catalog`);
    const exported = await controller.evaluate(async ({ mode, values }) => {
      const { initial, templates, workshop } = communityTest;
      const settings = { ...initial, preset: `folia-${mode}`, foliaTunings: { [mode]: values },
        foliaAppearance: { primaryColor: "#67ddff", lyricsFontScale: 1.1, hideTranslationSubtitle: true } };
      const original = { id: crypto.randomUUID(), name: `${mode} original`, settings };
      await templates.updateLyricsTemplates(existing => [...existing, original]);
      const copy = { ...original, id: crypto.randomUUID(), name: `${mode} saved copy`, settings: structuredClone(settings) };
      copy.settings.foliaAppearance.primaryColor = "#ff6655";
      await templates.updateLyricsTemplates(existing => [...existing, copy]);
      const saved = await templates.readLyricsTemplates();
      const json = await templates.exportLyricsTemplate(copy);
      const imported = await templates.importLyricsTemplate(json);
      const html = await (await workshop.exportLyricsHtml(copy)).text();
      const htmlTemplate = await workshop.importLyricsHtml(new Blob([html]));
      return { original, copy, saved, imported, html, htmlTemplate };
    }, { mode: entry.mode, values: example.values });
    assert.deepEqual(exported.saved.find(item => item.id === exported.original.id), exported.original,
      "saving an edited community copy must preserve the existing style's parameters");
    assert.deepEqual(exported.imported.settings.foliaTunings[entry.mode], example.values,
      "a shared template must retain the actual community module's parameters");
    assert.equal(exported.imported.settings.preset, `folia-${entry.mode}`, "template import must not fall back to classic lyrics");
    assert.equal(exported.htmlTemplate.settings.preset, exported.copy.settings.preset);
    assert.deepEqual(exported.htmlTemplate.settings.foliaTunings[entry.mode], example.values);
    assert.ok(exported.html.includes(example.packageId) && exported.html.includes('id="rustmusic-effect-0"'),
      "HTML distribution must contain the selected module's executable code as well as its metadata");
    const file = path.join(output, `${example.packageId}-workshop.html`);
    await writeFile(file, exported.html);
    documents.set(exported.htmlTemplate.settings.workshopFile, exported.html);
    const standalone = await browser.newContext();
    const external = [], errors = [];
    await standalone.route(/^https?:/, route => { external.push(route.request().url()); return route.abort(); });
    const info = await standalone.newPage();
    info.on("pageerror", error => errors.push(error.message));
    await info.goto(pathToFileURL(file).href);
    await info.getByRole("heading", { name: exported.copy.name, exact: true }).waitFor();
    assert.equal(await info.evaluate(() => !!window.RustMusicLyrics), false, "opening a workshop file must display its author information without launching lyric output");
    assert.deepEqual(external, [], "opening a self-contained file must not download any module code");
    assert.deepEqual(errors, []);
    await standalone.close();
    const live = await browser.newContext({ viewport: { width: 960, height: 540 } });
    const outputPage = await live.newPage();
    const liveErrors = [], resourceRequests = [];
    outputPage.on("pageerror", error => liveErrors.push(error.message));
    await live.route(/^https?:/, route => {
      const url = new URL(route.request().url());
      if (url.origin === origin && ["/lyrics", "/state"].includes(url.pathname) || url.origin === origin && url.pathname.startsWith("/workshop-files/")) return route.continue();
      resourceRequests.push(url.href); return route.abort("blockedbyclient");
    });
    hostedState = { ...fixture(entry.mode), settings: exported.htmlTemplate.settings };
    await outputPage.goto(`${origin}/lyrics`);
    await outputPage.waitForFunction(() => document.documentElement.dataset.workshopReady === "true", undefined, { timeout: 30000 });
    const effectFrame = outputPage.frames().find(frame => frame.url().includes("/workshop-files/"));
    assert.ok(effectFrame, "an imported module must run inside the existing workshop isolation boundary");
    const container = effectFrame.locator(`[data-folia-community="${entry.mode}"]`);
    await container.waitFor({ state: "attached" });
    await effectFrame.waitForFunction(mode => document.querySelector(`[data-folia-community="${mode}"]`)?.dataset.communityState === "ready", entry.mode);
    await outputPage.waitForTimeout(1000);
    const evidence = await visualEvidence(outputPage, container);
    assert.ok(evidence.image.drawnPixels > 30 && evidence.image.colors > 2,
      "an imported single-file module must actually draw its original effect when external module resources are blocked");
    assert.deepEqual(resourceRequests, [], "community code and assets must travel inside the HTML package");
    assert.deepEqual(liveErrors, [], "the imported community module must work under the workshop security policy");
    await writeFile(path.join(output, `${example.packageId}-workshop.png`), evidence.pixels);
    await live.close();
    report.workshop.push({ mode: entry.mode, passed: true, htmlBytes: Buffer.byteLength(exported.html), values: example.values,
      image: evidence.image, externalRequests: resourceRequests });
  }
  await controller.close();
}

async function verifyZeroSize(browser) {
  const stage = (await import(pathToFileURL(path.join(root, "folia-overlay/community/lizi-001-particles/stage.mjs")))).default;
  const page = await browser.newPage(), errors = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.setContent('<!doctype html><iframe style="width:0;height:0;border:0"></iframe>');
    await page.locator("iframe").evaluate((frame, html) => { frame.srcdoc = html; }, stage);
    const frame = await (await page.locator("iframe").elementHandle()).contentFrame();
    await frame.waitForFunction(() => typeof glyphPoints === "function");
    assert.equal(await frame.evaluate(() => innerWidth), 0, "the regression must exercise the zero-size browser viewport that occurs while entering or leaving layout");
    await frame.evaluate(() => glyphPoints("Particle viewport regression"));
    await page.locator("iframe").evaluate(frame => { frame.style.width = "960px"; frame.style.height = "540px"; });
    await frame.waitForFunction(() => innerWidth === 960 && W === 960 && H === 540);
    assert.ok(await frame.evaluate(() => glyphPoints("Visible lyric").pts.length > 0), "restoring the layout must still sample the real lyric glyphs");
    await page.locator("iframe").evaluate(frame => frame.remove());
    assert.deepEqual(errors, [], "a zero-size transition must not throw and stop the particle animation");
    report.zeroSize = { passed: true, initialViewport: 0, restoredWidth: 960 };
  } finally { await page.close(); }
}

let browser;
try {
  await server.listen();
  const origin = server.resolvedUrls.local[0].replace(/\/$/, "");
  browser = await chromium.launch({ channel: "msedge", headless: true });
  await verifyZeroSize(browser);
  for (const entry of modes) await verifyMode(browser, origin, entry);
  if (!process.argv.includes("--render-only")) await verifyPackages(browser, origin);
} catch (error) {
  report.error = error.stack;
  throw error;
} finally {
  await browser?.close();
  await server.close();
  report.completedAt = new Date().toISOString();
  await writeFile(path.join(output, "verification.json"), JSON.stringify(report, null, 2));
}
assert.deepEqual(report.failures, [], "all catalogued community lyric effects must render and release resources");
console.log(`PASS: ${report.results.length} community lyric styles, line updates, song handover, visible output and disposal`);
