const test = require('node:test');
const assert = require('node:assert/strict');
const { readQishuiAudio } = require('./qishui-audio.cjs');

function fixture({ preview = {}, duration = 120, songDuration = 120000, item = {}, id = '123' } = {}) {
  const requests = [];
  const sessions = { deviceId: '1234567890123456789', get: () => ({ ticket: 'private-account-token' }) };
  const data = { seo_track: { track: { id, duration: songDuration, preview } }, track_player: {
    expire_at: Math.floor(Date.now() / 1000) + 600,
    video_model: JSON.stringify({ video_duration: duration, video_list: [{
      main_url: 'https://v5-ex-luna.douyinvod.com/audio',
      video_meta: { quality: 'medium', vtype: 'm4a', bitrate: 64000 }, ...item,
    }] }),
  } };
  const fetch = async (url, options) => { requests.push({ url, options }); return new Response(JSON.stringify(data)); };
  return { data, requests, read: () => readQishuiAudio({ id: '123' }, { sessions, fetch }) };
}

test('a free song gets the official complete clear audio without sending the account ticket to the public web API', async () => {
  const f = fixture();
  const source = await f.read();
  assert.equal(source.preview, false);
  assert.equal(source.quality, 'standard');
  assert.equal(source.ext, 'm4a');
  assert.ok(source.expiresAt > Date.now());
  assert.equal(f.requests.length, 1);
  const { url, options } = f.requests[0];
  assert.equal(new URL(url).searchParams.get('track_id'), '123');
  assert.equal(options.headers['access-token'], undefined);
  assert.equal(options.headers.cookie, undefined);
  assert.equal(options.credentials, 'omit');
});

test('a short official clip cannot be mistaken for a full song even when its track preview field is empty', async () => {
  assert.equal((await fixture({ duration: 30 }).read()).preview, true);
});

test('preview-only metadata cannot expose a complete file merely because the public player supplied one', async () => {
  await assert.rejects(fixture({ preview: { vid: 'preview', duration: 30000 } }).read(), error => error.code === 'unsupported');
});

test('Folia still refuses protected audio and untrusted media hosts rather than introducing another decoder', async () => {
  await assert.rejects(fixture({ item: { Encrypt: 1 } }).read(), error => error.code === 'unsupported');
  await assert.rejects(fixture({ item: { main_url: 'https://attacker.invalid/audio' } }).read(), error => error.code === 'invalid-response');
});

test('a response for another track cannot be played under the selected song title', async () => {
  await assert.rejects(fixture({ id: '456' }).read(), error => error.code === 'invalid-response');
});

test('missing or malformed player data stays recoverable instead of claiming a membership or takedown problem', async () => {
  const missing = fixture();
  delete missing.data.track_player;
  await assert.rejects(missing.read(), error => error.code === 'source-unavailable');
  const malformed = fixture();
  malformed.data.track_player.video_model = 'not-json';
  await assert.rejects(malformed.read(), error => error.code === 'invalid-response');
  await assert.rejects(fixture({ duration: 0 }).read(), error => error.code === 'invalid-response');
});
