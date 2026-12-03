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
  settings: { preset, motion: true, color: '#ffffff', size: 42, font: 'Arial, sans-serif' },
};
if (process.env.SPOUT_TEST_SNAPSHOT) Object.assign(state, JSON.parse(await readFile(process.env.SPOUT_TEST_SNAPSHOT, 'utf8')));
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
      const html = preset.startsWith('folia-')
        ? '<!doctype html><html><head><meta charset="utf-8"><link rel="stylesheet" href="/folia.css"></head><body><div id="root"></div><script type="module" src="/folia.js"></script></body></html>'
        : await readFile(path.join(root, 'src/obs-lyrics.html'), 'utf8');
      return response.end(html.replace('<head>', '<head><script src="/lyrics-song-refresh.js" defer></script>'));
    }
    const relative = url.pathname === '/lyrics-song-refresh.js' ? 'src/lyrics-song-refresh.js' : `folia-overlay/dist${url.pathname}`;
    response.setHeader('Content-Type', relative.endsWith('.css') ? 'text/css' : 'text/javascript');
    response.end(await readFile(path.join(root, relative)));
  } catch { response.statusCode = 404; response.end(); }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const id = `test-${process.pid}`;
const name = `RustMusic-Lyrics-${id}`;
const fixture = process.env.SPOUT_TEST_EXE || path.join(output, 'lyrics-spout-check.exe');
const child = spawn(fixture, ['--lyrics-capture', id, 'Isolated Spout verification', '{"width":640,"height":360}', '{"window":false,"spout":true,"playbackSequence":0}'], {
  windowsHide: true, env: { ...process.env, RUSTMUSIC_CAPTURE_SOURCE_URL: `http://127.0.0.1:${server.address().port}/lyrics` },
});
let errors = '', replies = '';
child.stderr.on('data', data => { errors += data; });
const lines = createInterface({ input: child.stdout });
lines.on('line', line => { replies += line + '\n'; });
async function receive(seconds) {
  return await new Promise((resolve, reject) => {
    const receiver = spawn(path.join(root, 'outputs/spout-native-check/Release/spout_roundtrip_check.exe'), [process.env.SPOUT_TEST_CACHED_RECEIVER ? '--receive-cached' : '--receive-any', name, String(seconds)], { windowsHide: true });
    let stdout = '', stderr = '';
    receiver.stdout.on('data', data => { stdout += data; });
    receiver.stderr.on('data', data => { stderr += data; });
    receiver.on('exit', code => code === 0 ? resolve(JSON.parse(stdout)) : reject(Error(`${stdout} ${stderr}`)));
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
  const report = { preset, before, during, after, pageLoads, stateRequests, replies, errors };
  await writeFile(path.join(output, `lyrics-${preset}.json`), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
  assert.ok(before.distinctImages > 1 && after.distinctImages > 1, 'Actual lyric frames must contain changing content before and after refresh');
  assert.ok(pageLoads >= 4, 'Each song, including replay, must reload the lyric document');
  assert.equal(during.missingSamples, 0, 'A song refresh must not remove the selected output from an existing receiver');
  assert.equal(during.counterResets, 0, 'Connected receivers must retain a continuous frame counter across song refreshes');
  assert.ok(during.tailDistinctImages > 1, 'Lyrics must keep animating at the end of the connected session, after all song refreshes');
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
