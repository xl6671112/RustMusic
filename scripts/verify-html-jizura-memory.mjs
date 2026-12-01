import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
const { chromium } = createRequire('C:/Users/xiaolan/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/.package.json')('playwright');
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
try {
  const page = await browser.newPage();
  const html = await readFile('src/obs-lyrics.html', 'utf8');
  await page.route('http://lyrics.test/**', route => route.request().url().endsWith('/state') ? route.fulfill({ json: {} }) : route.fulfill({ contentType: 'text/html', body: html }));
  await page.goto('http://lyrics.test/lyrics');
  const timers = await page.evaluate(() => {
    const pending = new Set(), nativeSet = window.setTimeout, nativeClear = window.clearTimeout;
    window.setTimeout = (fn, delay) => { const id = nativeSet(() => { pending.delete(id); fn(); }, delay); pending.add(id); return id; };
    window.clearTimeout = id => { pending.delete(id); nativeClear(id); };
    applySettings({ preset: 'danmaku', motion: true, particleDissolve: false });
    const lyrics = { synced: true, lines: Array.from({ length: 300 }, (_, i) => ({ timeMs: i * 1000, text: 'Line ' + i })) };
    for (let i = 0; i < 300; i++) render({ trackKey: 'stress', playing: true, positionMs: i * 1000, lyrics });
    const before = pending.size, exiting = root.querySelectorAll('.lyric-exiting').length;
    removeExitingLines();
    return { before, after: pending.size, exiting };
  });
  assert.ok(timers.before <= 1 && timers.exiting <= 1, 'rapid skips retain only the current exit animation and its deadline');
  assert.equal(timers.after, 0, 'removing an exit must also release its timer closure');
  const fontSource = await readFile('jizura-overlay/upstream/src/02_fonts.js', 'utf8');
  await page.evaluate(source => { window.J = {}; (0, eval)(source); }, fontSource);
  const cache = await page.evaluate(() => {
    const cv = document.createElement('canvas'); cv.width = cv.height = 32;
    for (let i = 0; i < 4000; i++) J.glyphs.sprite({ id: 1, cv }, '#' + i.toString(16).padStart(6, '0'));
    const size = J.glyphs.tint.size, pixels = J.glyphs.tintPixels;
    J.glyphs.clear();
    return { size, pixels, cleared: J.glyphs.tint.size, clearedPixels: J.glyphs.tintPixels };
  });
  assert.ok(cache.size <= 512 && cache.pixels <= 4 * 1024 * 1024, 'animated colors cannot grow tinted canvases without a bound');
  assert.equal(cache.cleared, 0);
  assert.equal(cache.clearedPixels, 0);
  const rendererSource = await readFile('jizura-overlay/upstream/src/09_render.js', 'utf8');
  await page.evaluate(source => { J.TAU = Math.PI * 2; (0, eval)(source); }, rendererSource);
  const paper = await page.evaluate(() => {
    const renderer = new J.Renderer();
    for (let i = 0; i < 20; i++) renderer.paper(128 + i * 2, 72 + i * 2);
    const first = renderer.paper(166, 110);
    return { size: renderer.paperCache.size, reused: first === renderer.paper(166, 110) };
  });
  assert.equal(paper.size, 2, 'resizing must not retain every historical paper bitmap');
  assert.ok(paper.reused, 'bounded background cache still reuses the current bitmap');

  const state = {
    trackKey: 'font-0', title: 'Font lifecycle', artist: '', durationMs: 12000, positionMs: 1000, playing: false,
    lyrics: { synced: true, lines: [{ timeMs: 0, text: 'Font test' }] },
    settings: { preset: 'jizura', jizura: { fontFiles: { user_memory: 'a'.repeat(64) + '.ttf' }, project: { userFonts: [{ key: 'user_memory', family: 'MemoryFont', label: 'Memory font' }] } } },
  };
  const origin = 'http://127.0.0.1:17842';
  const fontData = await readFile('C:/Windows/Fonts/arial.ttf');
  let delayedFontRequested = false;
  const context = await browser.newContext({ serviceWorkers: 'block' });
  await context.addInitScript(() => {
    const NativeFontFace = window.FontFace;
    window.fontConstructions = 0;
    window.FontFace = new Proxy(NativeFontFace, { construct(target, args) { window.fontConstructions++; return new target(...args); } });
  });
  await context.route('**/*', async route => {
    const url = new URL(route.request().url());
    if (url.hostname === 'fonts.googleapis.com') return route.fulfill({ contentType: 'text/css', body: '' });
    if (url.origin !== origin) return route.abort();
    if (url.pathname === '/state') return route.fulfill({ json: state });
    if (url.pathname.startsWith('/fonts/')) {
      if (url.pathname.includes('c'.repeat(64))) { delayedFontRequested = true; await new Promise(resolve => setTimeout(resolve, 800)); }
      return route.fulfill({ contentType: 'font/ttf', body: fontData });
    }
    const name = url.pathname === '/jizura' ? 'lyrics.html' : url.pathname.slice('/jizura-assets/'.length);
    return route.fulfill({ contentType: name.endsWith('.js') ? 'text/javascript' : name.endsWith('.css') ? 'text/css' : 'text/html', body: await readFile('jizura-overlay/dist/' + name) });
  });
  const runtime = await context.newPage();
  const errors = [], responses = [];
  runtime.on('response', response => responses.push({ url: response.url(), status: response.status() }));
  runtime.on('pageerror', error => errors.push(error.message));
  await runtime.goto(origin + '/jizura');
  await runtime.waitForFunction(() => J.rustMusicRuntime?.ready && [...document.fonts].length === 1);
  await runtime.evaluate(() => { window.originalFace = [...document.fonts][0]; });
  for (let i = 1; i <= 12; i++) {
    state.trackKey = 'font-' + i;
    await runtime.waitForFunction(key => J.rustMusicRuntime.state.trackKey === key, state.trackKey);
  }
  const reusedFonts = await runtime.evaluate(() => ({ faces: [...document.fonts].length, constructions: fontConstructions, same: document.fonts.has(originalFace) }));
  assert.deepEqual(reusedFonts, { faces: 1, constructions: 1, same: true }, 'same font across songs must reuse its loaded FontFace');
  state.settings.jizura.fontFiles.user_memory = 'b'.repeat(64) + '.ttf';
  await runtime.waitForFunction(() => [...document.fonts].length === 1 && !document.fonts.has(originalFace));
  await runtime.evaluate(() => { window.replacementFace = [...document.fonts][0]; });
  state.settings.jizura.fontFiles.user_memory = 'c'.repeat(64) + '.ttf';
  for (let i = 0; i < 50 && !delayedFontRequested; i++) await new Promise(resolve => setTimeout(resolve, 20));
  assert.ok(delayedFontRequested, 'race fixture must actually delay an in-flight font');
  state.settings.jizura.fontFiles.user_memory = 'd'.repeat(64) + '.ttf';
  await runtime.waitForFunction(() => [...document.fonts].length === 1 && !document.fonts.has(replacementFace));
  await new Promise(resolve => setTimeout(resolve, 1000));
  const finalFonts = await runtime.evaluate(() => [...document.fonts].length);
  const fontEvidence = await runtime.evaluate(() => ({
    constructions: fontConstructions,
    families: [...document.fonts].reduce((counts, face) => { counts[face.family] = (counts[face.family] || 0) + 1; return counts; }, {}),
    stylesheets: [...document.styleSheets].map(sheet => sheet.href),
    links: [...document.querySelectorAll('link[rel="stylesheet"]')].map(link => link.href),
    runtimeError: J.rustMusicRuntime.error,
  }));
  await mkdir('outputs/lyrics-memory', { recursive: true });
  await writeFile(`outputs/lyrics-memory/html-jizura-${Date.now()}.json`, JSON.stringify({ timers, cache, paper, reusedFonts, finalFonts, fontEvidence, errors, responses }, null, 2));
  assert.equal(finalFonts, 1, 'a superseded font load cannot register itself after the replacement is active');
  assert.deepEqual(errors, []);
  await context.close();
  console.log(JSON.stringify({ timers, cache, paper, reusedFonts, finalFonts, passed: true }));
} finally { await browser.close(); }
