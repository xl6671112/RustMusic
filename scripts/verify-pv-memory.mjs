import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const { chromium } = createRequire('C:/Users/xiaolan/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/.package.json')('playwright');
const browser = await chromium.launch({ headless: true, channel: 'msedge' });
try {
  const page = await browser.newPage();
  const errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.route('http://127.0.0.1:17842/**', async route => {
    const name = new URL(route.request().url()).pathname;
    if (name === '/state') return route.fulfill({ json: {
      trackKey: 'memory-test', playing: false, positionMs: 1, durationMs: 10000,
      lyrics: { synced: true, lines: [{ timeMs: 0, text: 'memory test' }] },
      settings: { preset: 'pv-tool', pv: { template: 'blueBold' } },
    } });
    if (!['/pv', '/pv.js', '/pv.css'].includes(name)) return route.fulfill({ status: 404 });
    return route.fulfill({ contentType: name === '/pv' ? 'text/html' : name.endsWith('.js') ? 'text/javascript' : 'text/css', body: await readFile(path.join(root, 'pv-overlay/dist', name === '/pv' ? 'lyrics.html' : name.slice(1))) });
  });
  await page.route('https://**', route => route.abort());
  await page.goto('http://127.0.0.1:17842/pv');
  await page.waitForFunction(() => window.rustMusicPv?.ready);
  const result = await page.evaluate(() => {
    const engine = rustMusicPv.engine;
    const template = structuredClone(engine.currentTemplate);
    template.effects = [
      { type: 'gradientOverlay', layer: 'background', config: {} },
      { type: 'bigOutlineText', layer: 'text', config: {} },
    ];
    const retired = [];
    let shared;
    for (let i = 0; i < 100; i++) {
      engine.loadTemplate(template);
      engine.setSrtTimeline([{ startMs: 0, endMs: 1000, text: `line ${i}` }]);
      engine.seek(0.1);
      engine.update(0.1, 0.016);
      const effect = engine.activeEffects.find(item => item?.name === 'gradientOverlay');
      const texture = effect.sprite.texture;
      retired.push({ texture, source: texture.source });
      // A default Sprite uses the shared WHITE texture; destruction must preserve it.
      const Sprite = effect.sprite.constructor;
      const sprite = new Sprite();
      shared = sprite.texture;
      effect.container.addChild(sprite);
    }
    engine.loadTemplate({ ...template, effects: [] });
    return {
      cycles: retired.length,
      destroyed: retired.filter(item => item.texture.destroyed && item.source.destroyed).length,
      sharedAlive: !shared.destroyed && !shared.source.destroyed,
      remainingEffects: engine.activeEffects.length,
    };
  });
  assert.equal(result.destroyed, result.cycles, 'Every replaced effect must release its private canvas texture and GPU source');
  assert.equal(result.sharedAlive, true, 'Shared default textures must survive effect teardown');
  assert.equal(result.remainingEffects, 0);
  assert.deepEqual(errors, []);
  await mkdir(path.join(root, 'outputs/pv-memory'), { recursive: true });
  await writeFile(path.join(root, 'outputs/pv-memory/result.json'), JSON.stringify({ ...result, errors }, null, 2));
  console.log(JSON.stringify(result));
} finally {
  await browser.close();
}
