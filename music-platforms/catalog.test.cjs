const test = require('node:test');
const assert = require('node:assert/strict');
const { createCatalogAdapter, song } = require('./catalog.cjs');

function fixture(provider, reply, initial = {}) {
  let storage = initial;
  let options;
  const calls = [];
  const adapter = createCatalogAdapter(provider, {
    getStorage: () => storage, setStorage: value => { storage = value; },
    apiFactory: value => {
      options = value;
      return { request: async (operation, params) => {
        calls.push({ operation, params });
        return { ok: true, data: await reply(operation, params, value) };
      } };
    },
  });
  return { adapter, calls, storage: () => storage, options: () => options };
}
test('sparse Bodian results advance by the upstream cursor so unavailable tracks cannot repeat a page', async () => {
  const value = fixture('bodian', () => ({ resultList: [{ id: '12', name: 'Song', duration: 10 }], total: 90,
    bodianPagination: { nextOffset: 30, hasMore: true } }));
  const result = await value.adapter('search', { keyword: 'song', page: 1 });
  assert.equal(result.nextPage, 2);
  assert.equal(result.hasMore, true);
  assert.equal(result.songs[0].durationMs, 10_000);
});
test('car track identifiers remain strings instead of rounding beyond JavaScript safe integers', () => {
  const id = '9999999999999999999';
  assert.equal(song('qishui', { base_info: { id, name: 'Song', duration_ms: 1000 } }).id, id);
});
test('a generated device survives adapter recreation together with the exact upstream account session', async () => {
  const first = fixture('qishui', (_operation, _params, options) => {
    options.sessions.set({ userId: 'account', ticket: 'ticket', user: { id: 'account', nickname: 'Name' } });
    return { state: 'confirmed' };
  });
  assert.equal((await first.adapter('qr_check', { key: 'key' })).status, 'confirmed');
  const saved = JSON.parse(JSON.stringify(first.storage()));
  const restored = fixture('qishui', (_operation, _params, options) => options.sessions.get()?.user, saved);
  assert.equal(restored.options().deviceId, first.options().deviceId);
  assert.deepEqual(await restored.adapter('status'), { loggedIn: true, nickname: 'Name' });
});
test('a Bodian audition keeps its exact clip range so the host cannot mistake it for the full song', async () => {
  const preview = { startTime: 60000, endTime: 90000 };
  const value = fixture('bodian', operation => operation === 'song_detail' ? { id: '1', freeSign: 'context' }
    : { url: 'https://example.invalid/a.mp3', quality: 'standard', preview });
  assert.deepEqual((await value.adapter('audio', { id: '1', quality: 'high' })).preview, preview);
  assert.equal(value.calls[1].params.freeSign, 'context');
});
test('Qishui playback uses one official web source without retrying the broken car player operation', async () => {
  let storage = {};
  const adapter = createCatalogAdapter('qishui', {
    getStorage: () => storage, setStorage: value => { storage = value; },
    apiFactory: () => ({ request: async () => { assert.fail('Playback must not retry the car catalogue'); } }),
    fetch: async url => {
      assert.equal(new URL(url).hostname, 'beta-luna.douyin.com');
      return new Response(JSON.stringify({ seo_track: { track: { id: '1', duration: 100000, preview: {} } },
        track_player: { video_model: JSON.stringify({ video_duration: 100, video_list: [
          { main_url: 'https://v5-ex-luna.douyinvod.com/audio', video_meta: { quality: 'medium', vtype: 'm4a' } },
        ] }) } }));
    },
  });
  const result = await adapter('audio', { id: '1' });
  assert.equal(result.preview, false);
  assert.equal(result.ext, 'm4a');
});
test('Bodian owned playlist source and Qishui opaque owner survive round trips through saved IDs', async () => {
  const bodian = fixture('bodian', () => ({ list: [], bodianPagination: { nextOffset: 0, hasMore: false } }));
  await bodian.adapter('playlist', { id: '5:12' });
  assert.equal(bodian.calls[0].params.source, 5);
  assert.equal(bodian.calls[0].params.id, '12');
  const qishui = fixture('qishui', () => ({ items: [], hasMore: false, nextOffset: 0 }));
  await qishui.adapter('playlist', { id: '12@owner%2Bopaque' });
  assert.equal(qishui.calls[0].params.ownerId, 'owner+opaque');
});
test('Folia AWLRC parsing preserves word timing when translated into the player millisecond contract', async () => {
  const value = fixture('bodian', () => ({ mainText: '[00:01.000]Hello world',
    wordByWordText: '[00:01.000]<0,500>Hello <500,500>world' }));
  const result = await value.adapter('lyrics', { id: '1' });
  const line = result.lines.find(row => row.text === 'Hello world');
  assert.ok(line);
  assert.equal(line.timeMs, 1000);
  assert.equal(line.words[1].startMs, 1500);
  assert.equal(line.words[1].endMs, 2000);
});
test('Folia car KRC parsing retains the time-matched Chinese translation and word progress', async () => {
  const value = fixture('qishui', () => ({ lyric_entity: { type: 'krc', content: '[1000,1000]<0,500,0>Hello <500,500,0>world' },
    lang_translations: { 'zh-CN': { type: 'lrc', content: '[00:01.000]你好世界' } } }));
  const result = await value.adapter('lyrics', { id: '1' });
  const line = result.lines.find(row => row.text === 'Hello world');
  assert.ok(line);
  assert.equal(line.timeMs, 1000);
  assert.equal(line.trans, '你好世界');
  assert.equal(line.words[1].startMs, 1500);
});
test('the real pinned packages report an unsigned account without requiring any local user credentials', async () => {
  for (const provider of ['bodian', 'qishui']) {
    let storage = {};
    const adapter = createCatalogAdapter(provider, { getStorage: () => storage, setStorage: value => { storage = value; } });
    assert.deepEqual(await adapter('status'), { loggedIn: false, nickname: '' });
  }
});

test('missing Qishui player data stops the unsupported attempt without declaring a track removed', async () => {
  for (const [data, expectedCode] of [
    [{ seo_track: { track: { id: '123' } } }, 'source-unavailable'],
    [{ status_code: 1 }, 'source-unavailable'],
  ]) {
    let storage = {};
    const adapter = createCatalogAdapter('qishui', {
      getStorage: () => storage, setStorage: value => { storage = value; },
      fetch: async () => new Response(JSON.stringify(data)),
    });
    await assert.rejects(adapter('audio', { id: '123' }), error => error.code === expectedCode);
  }
});
test('the bundled Node proxy flag covers fetch and native HTTPS without bypassing a configured proxy', async () => {
  const http = require('node:http');
  const { spawn } = require('node:child_process');
  const seen = [];
  const server = http.createServer((request, response) => {
    seen.push(request.url);
    response.end('proxied');
  });
  server.on('connect', (request, socket) => {
    socket.on('error', () => {});
    seen.push(`CONNECT ${request.url}`);
    if (request.url.endsWith(':80')) {
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      socket.once('data', () => socket.end('HTTP/1.1 200 OK\r\nContent-Length: 7\r\nConnection: close\r\n\r\nproxied'));
    } else socket.end('HTTP/1.1 502 Test Proxy Rejection\r\nContent-Length: 0\r\n\r\n');
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const proxy = `http://127.0.0.1:${server.address().port}`;
    const source = `const https=require('node:https');(async()=>{const text=await(await fetch('http://platform-proxy-test.invalid/test')).text();if(text!=='proxied')process.exit(2);const req=https.get('https://platform-proxy-test.invalid/test');req.on('error',()=>process.exit(0));req.on('response',()=>process.exit(3));})();`;
    const child = spawn(process.execPath, ['--use-env-proxy', '-e', source], {
      windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, HTTP_PROXY: proxy, HTTPS_PROXY: proxy,
        http_proxy: proxy, https_proxy: proxy, NO_PROXY: '', no_proxy: '' },
    });
    let diagnostic = '';
    child.stderr.on('data', chunk => { diagnostic += chunk; });
    const timer = setTimeout(() => child.kill(), 10000);
    const code = await new Promise((resolve, reject) => { child.on('error', reject); child.on('exit', resolve); });
    clearTimeout(timer);
    assert.equal(code, 0, diagnostic);
    assert.ok(seen.includes('http://platform-proxy-test.invalid/test') || seen.includes('CONNECT platform-proxy-test.invalid:80'));
    assert.ok(seen.includes('CONNECT platform-proxy-test.invalid:443'));
  } finally { await new Promise(resolve => server.close(resolve)); }
});
