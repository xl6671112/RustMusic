import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const { chromium } = createRequire(process.env.RUSTMUSIC_TEST_RUNTIME || import.meta.url)("playwright");
const source = await readFile(path.join(root, "folia-overlay/src/main.tsx"), "utf8");
const modes = [...source.matchAll(/^  (\w+): lazy\(/gm)].map(match => match[1]);
const selected = process.argv.slice(2);
const results = [], failures = [];
const browser = await chromium.launch({ channel: "msedge", headless: true });
try {
  for (const mode of modes.filter(mode => !selected.length || selected.includes(mode))) {
    const context = await browser.newContext({ viewport: { width: 640, height: 360 } });
    await context.route("http://lyrics.test/**", async route => {
      const pathname = new URL(route.request().url()).pathname;
      if (pathname === "/folia-community/catalog") return route.fulfill({ status: 404, body: "" });
      const file = pathname === "/folia.js" ? "folia.js" : pathname === "/folia.css" ? "folia.css" : null;
      if (file) return route.fulfill({ contentType: file.endsWith("js") ? "text/javascript" : "text/css", body: await readFile(path.join(root, "folia-overlay/dist", file)) });
      return route.fulfill({ contentType: "text/html", body: '<!doctype html><link rel="stylesheet" href="/folia.css"><div id="root"></div><script type="module" src="/folia.js"></script>' });
    });
    await context.route("https://**", route => route.abort());
    await context.addInitScript(({ mode }) => {
      window.fixture = {
        trackKey: "memory-song", playing: false, durationMs: 300000, positionMs: 0,
        lyrics: { synced: true, lines: Array.from({ length: 96 }, (_, index) => ({ timeMs: index * 3000, text: `Lyric ${index} changing words`, trans: `Translation ${index}` })) },
        settings: { preset: `folia-${mode}`, motion: true },
      };
      const originalFetch = window.fetch;
      window.fetch = (input, options) => String(input).startsWith("/state")
        ? Promise.resolve(new Response(JSON.stringify(window.fixture), { headers: { "Content-Type": "application/json" } }))
        : originalFetch(input, options);
    }, { mode });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    const cdp = await context.newCDPSession(page);
    await cdp.send("Performance.enable");
    await page.goto("http://lyrics.test/folia");
    await page.waitForFunction(() => document.querySelector("#root")?.childElementCount > 0, undefined, { timeout: 30000 });
    const samples = [];
    for (let wave = 0; wave < 3; wave++) {
      // Distinct songs exercise cross-song caches as well as line transitions.
      for (let index = 0; index < 24; index++) {
        await page.evaluate(({ wave, index }) => {
          window.fixture.trackKey = `memory-song-${wave}-${Math.floor(index / 8)}`;
          window.fixture.positionMs = (wave * 24 + index) * 3000 + 800;
        }, { wave, index });
        await page.waitForTimeout(90);
      }
      await page.waitForTimeout(1800);
      await cdp.send("HeapProfiler.collectGarbage");
      const { metrics } = await cdp.send("Performance.getMetrics");
      const preparedCacheSizes = mode === "cadenza" ? await page.evaluate(() => {
        const root = document.getElementById("root");
        const containerKey = Object.keys(root).find(key => key.startsWith("__reactContainer$"));
        const sizes = [];
        const visit = fiber => {
          if (!fiber) return;
          if (typeof fiber.type === "function") {
            for (let hook = fiber.memoizedState; hook; hook = hook.next) {
              const cache = hook.memoizedState?.current;
              if (cache instanceof Map && [...cache.values()].some(value => Array.isArray(value?.placements))) sizes.push(cache.size);
            }
          }
          visit(fiber.child);
          visit(fiber.sibling);
        };
        visit(root[containerKey]?.stateNode?.current);
        return sizes;
      }) : [];
      samples.push({ heap: metrics.find(metric => metric.name === "JSHeapUsedSize").value, ...await cdp.send("Memory.getDOMCounters"), preparedCacheSizes });
    }
    const growth = samples[2].heap - samples[1].heap;
    let idle;
    if (Number(process.env.LYRICS_MEMORY_IDLE_MS) > 0) {
      await page.waitForTimeout(Number(process.env.LYRICS_MEMORY_IDLE_MS));
      await cdp.send("HeapProfiler.collectGarbage");
      const { metrics } = await cdp.send("Performance.getMetrics");
      idle = { heap: metrics.find(metric => metric.name === "JSHeapUsedSize").value, ...await cdp.send("Memory.getDOMCounters") };
    }
    const result = { mode, samples, growth, idle, errors };
    results.push(result);
    console.log(JSON.stringify(result));
    // Allow bounded renderer/font warmup, but fail sustained large retention.
    if (errors.length || growth > Math.max(12 * 1024 * 1024, samples[1].heap * 0.2)
      || samples[2].nodes > samples[1].nodes + 500
      || (mode === "cadenza" && samples.some(sample => !sample.preparedCacheSizes.length || sample.preparedCacheSizes.some(size => size > 2)))) failures.push(mode);
    await context.close();
  }
} finally {
  await browser.close();
  await mkdir(path.join(root, "outputs/lyrics-memory"), { recursive: true });
  const report = selected.length ? `folia-browser-${selected.join("-")}.json` : "folia-browser.json";
  await writeFile(path.join(root, "outputs/lyrics-memory", report), JSON.stringify({ results, failures }, null, 2));
}
assert(results.length > 0, "at least one requested Folia style must be tested");
assert.deepEqual(failures, [], "retired lyric scenes must not retain growing heaps, DOM nodes or throw errors");
console.log(`PASS: ${results.length} Folia styles, 72 line changes and 9 song identities per style`);
