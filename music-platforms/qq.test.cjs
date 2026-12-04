'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { createQqAdapter } = require('./qq.cjs');
const { createAndroidDevice } = require('./node_modules/@yakult-green-tea/qq-music-api/dist/src/services/auth/androidDevice.js');

const rawSong = index => ({ mid: `song${index}`, id: index, title: `Song ${index}`,
  singer: [{ name: 'Singer' }], album: { name: 'Album', mid: 'album' },
  file: { media_mid: `media${index}` }, interval: 180, pay: { pay_play: 1 } });
const storedSession = () => {
  const device = createAndroidDevice();
  return { device, token: 'opaque-test-token', sessions: [{ token: 'opaque-test-token', device,
    credential: { musicid: '10001', musickey: 'test-secret', loginType: 2, nick: 'Test account' },
    expiresAt: Date.now() + 86400000 }] };
};
const adapter = initial => {
  let state = initial;
  return { run: createQqAdapter({ getStorage: () => state, setStorage: value => { state = value; } }),
    state: () => state };
};
const mockMusicu = handler => {
  const previous = global.fetch;
  global.fetch = async (url, options) => {
    const body = JSON.parse(options?.body || new URL(url).searchParams.get('data'));
    const request = body.req_0 || body.req;
    assert.ok(request, 'Requests must use the bundled package protocol');
    const result = await handler(request, body);
    return Response.json({ code: 0, [body.req_0 ? 'req_0' : 'req']: { code: 0, data: result } });
  };
  return () => { global.fetch = previous; };
};

test('expired legacy credentials are never presented as a valid logged-in QQ account', async () => {
  const client = adapter({ musicid: '10001', musickey: 'legacy' });
  assert.deepEqual(await client.run('status'), { loggedIn: false, nickname: '', needsRelogin: true });
});

test('restored QQ sessions are checked upstream while temporary failures preserve the session', async () => {
  const client = adapter(storedSession());
  let reject = false;
  const restore = mockMusicu(request => {
    assert.equal(request.method, 'GetLoginUserInfo');
    if (reject) throw new Error('temporary network failure');
    return { info: {} };
  });
  try {
    assert.deepEqual(await client.run('status'), { loggedIn: true, nickname: 'Test account' });
    reject = true;
    await assert.rejects(client.run('status'));
    assert.equal(client.state().token, 'opaque-test-token', 'Network failures must not force users to scan again');
  } finally { restore(); }
});

test('30-row UI search pages keep their exact boundaries across 20-row upstream pages', async () => {
  const requested = [];
  const restore = mockMusicu(request => {
    assert.equal(request.method, 'DoSearchForQQMusicLite');
    const { page_num: page, num_per_page: limit } = request.param;
    requested.push(page);
    assert.equal(limit, 20);
    return { code: 0, body: { item_song: Array.from({ length: 20 }, (_, i) => rawSong((page - 1) * 20 + i)) }, meta: { sum: 200, nextpage: page + 1 } };
  });
  try {
    const found = await adapter({}).run('search', { keyword: 'test', page: 2, limit: 30 });
    assert.deepEqual(requested, [2, 3]);
    assert.equal(found.length, 30);
    assert.equal(found[0].id, 'song30');
    assert.equal(found[29].id, 'song59');
    assert.equal(found[0].mediaMid, 'media30', 'Playback needs the independent media MID');
    assert.equal(found[0].vip, true);
  } finally { restore(); }
});

test('QQ upstream rejection cannot leave a false logged-in VIP session', async () => {
  const previous = global.fetch;
  global.fetch = async () => Response.json({ code: 0, req_0: { code: 1000, data: {} } });
  const client = adapter(storedSession());
  try {
    assert.deepEqual(await client.run('status'), { loggedIn: false, nickname: '', needsRelogin: true });
    assert.equal(client.state().token, '');
  } finally { global.fetch = previous; }
});

test('persisted higher-quality preferences report actual FLAC instead of claiming unsupported Hi-Res', async () => {
  const restore = mockMusicu(request => {
    assert.equal(request.method, 'UrlGetVkey');
    assert.deepEqual(request.param.filename, ['F000song1media1.flac']);
    return { sip: ['https://audio.example/'], midurlinfo: [{ songmid: 'song1', purl: 'full.flac' }] };
  });
  try {
    const result = await adapter(storedSession()).run('audio', { id: 'song1', mediaMid: 'media1', quality: 'hires', vip: true });
    assert.deepEqual(result, { url: 'https://audio.example/full.flac', ext: 'flac', label: '无损' });
  } finally { restore(); }
});

test('recently expired refreshable credentials renew through Folia before status is reported', async () => {
  const initial = storedSession();
  initial.sessions[0].expiresAt = Date.now() - 1000;
  Object.assign(initial.sessions[0].credential, { refresh_key: 'refresh-test', musickeyCreateTime: Math.floor(Date.now() / 1000) - 7200, keyExpiresIn: 3600 });
  const methods = [];
  const client = adapter(initial);
  const restore = mockMusicu(request => {
    methods.push(request.method);
    if (request.method === 'Login') return { musicid: '10001', musickey: 'renewed-secret', loginType: 2,
      nick: 'Test account', refresh_key: 'renewed-refresh', musickeyCreateTime: Math.floor(Date.now() / 1000), keyExpiresIn: 86400 };
    assert.equal(request.method, 'GetLoginUserInfo');
    return { info: {} };
  });
  try {
    assert.equal((await client.run('status')).loggedIn, true);
    assert.deepEqual(methods, ['Login', 'GetLoginUserInfo']);
    assert.equal(client.state().sessions[0].credential.musickey, 'renewed-secret');
  } finally { restore(); }
});

test('a running QQ service renews after sleep crosses the persisted session expiry', async () => {
  const originalNow = Date.now;
  let now = originalNow();
  Date.now = () => now;
  const initial = storedSession();
  Object.assign(initial.sessions[0].credential, { refresh_key: 'refresh-test',
    musickeyCreateTime: Math.floor(now / 1000), keyExpiresIn: 86400 });
  const client = adapter(initial);
  const methods = [];
  const restore = mockMusicu(request => {
    methods.push(request.method);
    if (request.method === 'Login') return { musicid: '10001', musickey: 'renewed-after-sleep', loginType: 2,
      nick: 'Test account', refresh_key: 'renewed-refresh', musickeyCreateTime: Math.floor(now / 1000), keyExpiresIn: 86400 };
    assert.equal(request.method, 'GetLoginUserInfo');
    return { info: {} };
  });
  try {
    assert.equal((await client.run('status')).loggedIn, true);
    now += 25 * 3600000;
    assert.equal((await client.run('status')).loggedIn, true, 'Sleep must not discard a renewable login before Folia can refresh it');
    assert.deepEqual(methods, ['GetLoginUserInfo', 'Login', 'GetLoginUserInfo']);
    assert.equal(client.state().sessions[0].credential.musickey, 'renewed-after-sleep');
    assert.equal(client.state().token, 'opaque-test-token');
  } finally { restore(); Date.now = originalNow; }
});

test('QQ protocol failures never silently downgrade VIP playback or claim a successful empty import', async () => {
  const previous = global.fetch;
  const filenames = [];
  global.fetch = async (_url, options) => {
    const request = JSON.parse(options.body).req_0;
    filenames.push(request.param.filename);
    return Response.json({ code: 0, req_0: { code: 1000, data: {} } });
  };
  try {
    await assert.rejects(adapter(storedSession()).run('audio', { id: 'song1', mediaMid: 'media1', quality: 'lossless', vip: true }));
    assert.deepEqual(filenames, [['F000song1media1.flac']], 'Credential rejection must not hide behind quality fallback');
  } finally { global.fetch = previous; }
  const restore = mockMusicu(() => ({ code: 0, body: { item_song: [{ title: 'Missing MID' }] }, meta: { sum: 1, nextpage: 0 } }));
  try {
    await assert.rejects(adapter({}).run('search', { keyword: 'test', page: 1, limit: 1 }), /缺少播放标识/);
  } finally { restore(); }
});

test('using QQ routes never imports the package public server entry', () => {
  const loaded = Object.keys(require.cache).filter(path => /qq-music-api/.test(path));
  assert.ok(!loaded.some(path => /[/\\](?:server|index)\.js$/.test(path)), 'QQ integration must not open a second public HTTP server');
});
