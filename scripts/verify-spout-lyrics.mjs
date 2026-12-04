import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createInterface } from 'node:readline';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const output = path.join(root, 'outputs/spout-song-refresh');
await mkdir(output, { recursive: true });
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const preset = process.argv[2] || 'folia-lumiere';
let sequence = 0, started = performance.now(), pageLoads = 0, stateRequests = 0;
const state = {
  trackKey: 'spout-test', title: 'Spout lyrics', playing: true, durationMs: 180000,
  lyrics: { synced: true, lines: Array.from({ length: 60 }, (_, i) => ({ timeMs: i * 3000, text: `透明歌词 第${i}句 Spout output`, words: Array.from({ length: 6 }, (_, w) => ({ text: ['透明', '歌词', `第${i}句`, 'Spout', 'output', ' test'][w], startMs: i * 3000 + w * 450, endMs: i * 3000 + (w + 1) * 450 })) })) },
  settings: { preset, pv: { template: 'blueBold', palette: { text: '#ffffff' } }, motion: true, color: '#ffffff', size: 42, font: 'Arial, sans-serif' },
};
if (process.env.SPOUT_TEST_SNAPSHOT) Object.assign(state, JSON.parse(await readFile(process.env.SPOUT_TEST_SNAPSHOT, 'utf8')));
if (process.argv.includes('--force-preset')) {
  state.settings = { ...state.settings, ...(state.settings.styleSettings?.[preset] || {}), preset };
}
const server = createServer(async (request, response) => {
  try {
    const url = new URL(request.url, 'http://localhost');
    if (url.pathname === '/state') {
      stateRequests++;
      response.setHeader('Content-Type', 'application/json');
      return response.end(JSON.stringify({ ...state, positionMs: 9000 + performance.now() - started }));
    }
    if (url.pathname === '/lyrics-playback-sequence') return response.end(String(sequence));
    if (url.pathname === '/lyrics') {
      pageLoads++;
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      if (preset === 'pv-tool') {
        const html = await readFile(path.join(root, 'pv-overlay/dist/lyrics.html'), 'utf8');
        return response.end(html.replace('<head>', '<head><script src="/lyrics-song-refresh.js" defer></script>'));
      }
      const html = preset === 'static-probe'
        ? '<!doctype html><html><head><style>html,body{margin:0;background:transparent}i{position:absolute;left:0;top:0;width:100px;height:100px;background:red}</style></head><body><i></i></body></html>'
        : preset === 'navigation-probe'
        ? '<!doctype html><html><head><style>html,body{margin:0;background:white}</style><link rel="stylesheet" href="/navigation-probe.css"></head><body><i></i></body></html>'
        : preset.startsWith('folia-')
        ? '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/folia.css"></head><body><div id="root"></div><script type="module" src="/folia.js"></script></body></html>'
        : await readFile(path.join(root, 'src/obs-lyrics.html'), 'utf8');
      return response.end(html.replace('<head>', '<head><script src="/lyrics-song-refresh.js" defer></script>'));
    }
    if (url.pathname === '/pv') {
      pageLoads++;
      response.setHeader('Content-Type', 'text/html; charset=utf-8');
      const html = await readFile(path.join(root, 'pv-overlay/dist/lyrics.html'), 'utf8');
      return response.end(html.replace('<head>', '<head><script src="/lyrics-song-refresh.js" defer></script>'));
    }
    if (url.pathname === '/navigation-probe.css') {
      // Exercise the document's loading paint before its transparent stylesheet arrives.
      await delay(500);
      response.setHeader('Content-Type', 'text/css');
      return response.end('html,body{background:transparent}i{position:absolute;left:200px;top:160px;width:20px;height:20px;background:red;animation:move 1s linear infinite alternate}@keyframes move{to{transform:translateX(90px)}}');
    }
    const relative = url.pathname === '/lyrics-song-refresh.js' ? 'src/lyrics-song-refresh.js'
      : url.pathname === '/pv.js' || url.pathname === '/pv.css' ? `pv-overlay/dist${url.pathname}`
      : url.pathname.startsWith('/pv-assets/') ? `pv-overlay/dist/${url.pathname.slice('/pv-assets/'.length)}`
      : `folia-overlay/dist${url.pathname}`;
    response.setHeader('Content-Type', relative.endsWith('.css') ? 'text/css' : 'text/javascript');
    response.end(await readFile(path.join(root, relative)));
  } catch { response.statusCode = 404; response.end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const id = `test-${process.pid}`;
const name = `RustMusic-Lyrics-${id}`;
const fixture = process.env.SPOUT_TEST_EXE || path.join(output, 'lyrics-spout-check.exe');
const sourcePath = preset === 'pv-tool' ? '/pv' : '/lyrics';
const testWindow = process.argv.includes('--offscreen-window');
const geometry = { width: 640, height: 360, ...JSON.parse(process.env.SPOUT_TEST_GEOMETRY || '{}'), x: -32768, y: -32768 };
const child = spawn(fixture, ['--lyrics-capture', id, 'Isolated Spout verification', JSON.stringify(geometry), JSON.stringify({ window: testWindow, spout: true, playbackSequence: 0 })], {
  windowsHide: true, env: { ...process.env, RUSTMUSIC_CAPTURE_SOURCE_URL: `http://127.0.0.1:${server.address().port}${sourcePath}` },
});
let errors = '', replies = '';
child.stderr.on('data', data => { errors += data; });
const lines = createInterface({ input: child.stdout });
lines.on('line', line => { replies += line + '\n'; });
let receiveIndex = 0;
async function receive(seconds) {
  const framePath = path.join(output, `pixels-${preset}-${testWindow ? 'window' : 'hidden'}-${receiveIndex++}.rgba`);
  return await new Promise((resolve, reject) => {
    const receiver = spawn(path.join(root, 'outputs/spout-native-check/Release/spout_roundtrip_check.exe'), [preset === 'static-probe' ? '--receive-static' : process.env.SPOUT_TEST_CACHED_RECEIVER ? '--receive-cached' : '--receive-any', name, String(seconds)], { windowsHide: true, env: { ...process.env, RUSTMUSIC_SPOUT_TEST_FRAME: framePath } });
    let stdout = '', stderr = '';
    receiver.stdout.on('data', data => { stdout += data; });
    receiver.stderr.on('data', data => { stderr += data; });
    receiver.on('exit', async code => {
      if (code !== 0) return reject(Error(`${stdout} ${stderr}`));
      try {
        const pixels = await readFile(framePath), histogram = Array(256).fill(0);
        let darkTranslucent = 0;
        for (let i = 0; i < pixels.length; i += 4) {
          const alpha = pixels[i + 3]; histogram[alpha]++;
          if (alpha > 0 && alpha < 255 && Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) < 32) darkTranslucent++;
        }
        resolve({ ...JSON.parse(stdout), framePath, pixelCount: pixels.length / 4, darkTranslucent, alphaHistogram: histogram });
      } catch (error) { reject(error); }
    });
  });
}
try {
  for (let i = 0; i < 350 && !replies.includes('spoutEnabled') && child.exitCode === null; i++) await delay(100);
  assert.ok(replies.includes('"spoutEnabled":true'), replies + errors);
  await delay(4000);
  const before = await receive(4);
  const continuous = receive(12);
  await delay(2000);
  for (sequence = 1; sequence <= 3; sequence++) {
    started = performance.now();
    child.stdin.write(JSON.stringify({ command: 'spout-refresh', sequence }) + '\n');
    await delay(2200);
  }
  const during = await continuous;
  const after = await receive(4);
  const report = { preset, testWindow, geometry, before, during, after, pageLoads, stateRequests, replies, errors };
  await writeFile(path.join(output, `lyrics-${preset}${testWindow ? '-window' : ''}.json`), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
  if (process.argv.includes('--expect-transparent-background')) {
    for (const [stage, frame] of Object.entries({ before, during, after })) {
      assert.ok(frame.rgba[0][3] <= 32,
        `${stage}: transparent lyrics must not add a dark canvas behind the receiver's scene (${frame.rgba[0]})`);
      assert.equal(frame.whiteCanvasSamples, 0, `${stage}: song navigation must not send a full white canvas`);
      assert.equal(frame.darkCanvasSamples, 0, `${stage}: transparent output must not send a full dark canvas`);
    }
  }
  if (process.argv.includes('--expect-rgba-fixture')) {
    const expected = [[0, 0, 0, 0], [255, 255, 255, 255], [50, 220, 100, 115], [224, 64, 224, 89]];
    for (const [stage, frame] of Object.entries({ before, during, after })) {
      for (let i = 0; i < expected.length; i++) {
        for (let c = 0; c < 4; c++) assert.ok(Math.abs(frame.rgba[i][c] - expected[i][c]) <= 3,
          `${stage}: straight alpha must preserve transparent, opaque and translucent colors (${frame.rgba[i]})`);
      }
      assert.ok(frame.alphaHistogram[0] > frame.pixelCount * 0.8,
        `${stage}: the whole canvas must remain transparent outside the fixture, not just its corners`);
    }
  }
  if (preset === 'static-probe') {
    for (const frame of [before, after]) assert.ok(frame.rgba[0][0] >= 250 && frame.rgba[0][3] >= 250,
      'A static document must publish its completed first frame without requiring animation');
  } else assert.ok(before.distinctImages > 1 && after.distinctImages > 1, 'Actual lyric frames must contain changing content before and after refresh');
  assert.ok(pageLoads >= 4, 'Each song, including replay, must reload the lyric document');
  assert.equal(during.missingSamples, 0, 'A song refresh must not remove the selected output from an existing receiver');
  assert.equal(during.counterResets, 0, 'Connected receivers must retain a continuous frame counter across song refreshes');
  if (preset !== 'static-probe') assert.ok(during.tailDistinctImages > 1, 'Lyrics must keep animating at the end of the connected session, after all song refreshes');
  if (process.env.SPOUT_TEST_CACHED_RECEIVER) {
    assert.equal(during.sharedHandleChanges, 0, 'Same-size song changes must keep the texture already opened by the receiver');
  }
} finally {
  child.stdin.end('{"command":"close"}\n');
  for (let i = 0; i < 100 && child.exitCode === null; i++) await delay(100);
  if (child.exitCode === null) child.kill();
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
