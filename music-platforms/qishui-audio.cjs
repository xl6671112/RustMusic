const { createClient, QishuiError } = require('./node_modules/qishui-music-api/src/client.cjs');
const { resolveAudio } = require('./node_modules/qishui-music-api/src/playback.cjs');

// The car catalogue no longer includes player_info. Read the official public web player,
// then let Folia's package select its plaintext source instead of implementing another resolver.
async function readQishuiAudio({ id, quality = 'standard' }, { sessions, fetch: fetcher = globalThis.fetch }) {
  if (typeof id !== 'string' || !/^\d{1,30}$/.test(id)) throw new QishuiError('invalid-response', 'Invalid Qishui media ID');
  const client = createClient({ sessions, fetch: (url, options) => fetcher(url, { ...options, credentials: 'omit' }) });
  const url = new URL('https://beta-luna.douyin.com/luna/h5/seo_track');
  url.searchParams.set('track_id', id);
  url.searchParams.set('device_platform', 'web');
  const { data } = await client.http(url.href);
  const track = data.seo_track?.track;
  if (Number(data.status_code || 0) || !track) throw new QishuiError('source-unavailable', 'Qishui did not provide playback information');
  if (String(track.id) !== id) throw new QishuiError('invalid-response', 'Qishui returned a different track');
  const player = data.track_player;
  if (!player?.video_model) throw new QishuiError('source-unavailable', 'Qishui did not provide playback information');
  let model;
  try { model = typeof player.video_model === 'string' ? JSON.parse(player.video_model) : player.video_model; }
  catch { throw new QishuiError('invalid-response', 'Invalid Qishui player model'); }
  const duration = Number(model?.video_duration);
  const total = Number(track.duration) / 1000;
  if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(total) || total <= 0) {
    throw new QishuiError('invalid-response', 'Qishui audio duration is missing');
  }
  const restricted = Boolean(track.preview?.vid) || Number(track.preview?.duration) > 0;
  const shortened = duration + 1 < total;
  // Do not expose a whole file when the official track describes it as preview-only.
  if (restricted && !shortened) throw new QishuiError('unsupported', 'Qishui did not provide an unprotected preview');
  const variant = restricted || shortened ? 'preview' : 'full';
  const source = await resolveAudio(client, { player_info: {
    [variant]: { video_model_info: { ...player, video_model: model } },
  } }, quality);
  const selected = model.video_list?.find(item => item.main_url === source.url);
  const ext = selected?.video_meta?.vtype;
  return { ...source, ext: ['mp3', 'm4a', 'aac', 'flac', 'ogg', 'wav', 'mp4'].includes(ext) ? ext : 'm4a' };
}

module.exports = { readQishuiAudio };
