const crypto = require('node:crypto');
const { createBodianApi } = require('bodian-music-api');
const { createQishuiApi, createQishuiDeviceId, isQishuiDeviceId } = require('qishui-music-api');
const { QishuiError } = require('./node_modules/qishui-music-api/src/client.cjs');
const { lyricsPayload } = require('./lyrics.ts');
const { readQishuiAudio } = require('./qishui-audio.cjs');

// The pinned Folia packages own account renewal, catalogues and plaintext audio selection.
const PAGE_SIZE = 30;
const text = value => value == null ? '' : String(value);
const array = value => Array.isArray(value) ? value : [];
function image(value) {
  if (typeof value === 'string') return value;
  const url = array(value?.urls).find(item => typeof item === 'string' && item.startsWith('https://'));
  return url && value.uri && url.endsWith('/') ? `${url}${value.uri}${value.template_prefix ? `~${value.template_prefix}-image.image` : ''}` : url || '';
}
function song(provider, item) {
  if (provider === 'bodian') return {
    id: text(item.id), name: text(item.songName || item.name),
    artist: array(item.artists).map(row => row.name).filter(Boolean).join(' / ') || text(item.artist),
    album: text(item.album), cover: text(item.albumPic), durationMs: Math.max(0, Number(item.duration) || 0) * 1000,
    vip: false,
  };
  const base = item.base_info || {};
  const related = item.related_info || {};
  return {
    id: text(base.id || item.id), name: text(base.name),
    artist: array(related.artist_links || base.song_maker_team?.composers).map(row => row.name).filter(Boolean).join(' / '),
    album: text(related.album_link?.name), cover: image(item.display_info?.cover_url),
    durationMs: Math.max(0, Number(base.duration_ms) || 0), vip: false,
  };
}
function pageResult(provider, data, field, page) {
  if (!Array.isArray(data?.[field])) throw new Error('Platform returned an invalid song list');
  const rows = data[field];
  const offset = (page - 1) * PAGE_SIZE;
  const cursor = data.bodianPagination || data;
  const nextOffset = Number.isSafeInteger(cursor.nextOffset) ? cursor.nextOffset : offset + PAGE_SIZE;
  const hasMore = typeof cursor.hasMore === 'boolean' ? cursor.hasMore
    : rows.length > 0 && (Number.isFinite(Number(data.total)) ? nextOffset < Number(data.total) : rows.length === PAGE_SIZE);
  return { songs: rows.map(row => song(provider, row)), hasMore, nextPage: Math.floor(nextOffset / PAGE_SIZE) + 1 };
}
function collection(provider, raw, source) {
  if (provider === 'bodian') return { id: `${source ?? raw.sourceType ?? 4}:${raw.id}`, name: text(raw.name), cover: text(raw.pic), trackCount: Number(raw.musicCount ?? raw.musicCnt) || 0 };
  const base = raw.base_info || {};
  const owner = raw.relation_info?.owner?.id || base.owner_id || '';
  return { id: `${base.id}${owner ? `@${encodeURIComponent(owner)}` : ''}`, name: text(base.title || base.name),
    cover: image(raw.display_info?.url_cover), trackCount: Number(raw.resource_cnt?.track_cnt) || 0 };
}
function createCatalogAdapter(provider, { getStorage, setStorage, fetch, apiFactory } = {}) {
  if (!['bodian', 'qishui'].includes(provider)) throw new Error('Unsupported music platform');
  const saved = getStorage();
  const validDevice = provider === 'bodian' ? /^[a-f0-9]{32}$/.test(saved.deviceId || '') : isQishuiDeviceId(saved.deviceId);
  const deviceId = validDevice ? saved.deviceId : provider === 'bodian' ? crypto.randomBytes(16).toString('hex') : createQishuiDeviceId();
  if (!validDevice) setStorage({ ...saved, deviceId });
  let revision = 0;
  const sessions = {
    deviceId,
    get revision() { return revision; },
    get() { return getStorage().session || null; },
    set(session) { revision++; setStorage({ ...getStorage(), session }); },
    clear() { revision++; const { session, ...rest } = getStorage(); setStorage(rest); },
  };
  const factory = apiFactory || (provider === 'bodian' ? createBodianApi : createQishuiApi);
  const api = factory({ deviceId, sessions, fetch, log: () => {} });
  async function call(operation, params = {}) {
    const result = await api.request(operation, params);
    if (!result.ok) {
      const error = new Error(result.error.message);
      error.code = result.error.code;
      error.publicMessage = result.error.message;
      throw error;
    }
    return result.data;
  }
  return async (operation, params = {}) => {
    const page = Math.max(1, Math.min(1600, Number.isSafeInteger(params.page) ? params.page : 1));
    const paging = { limit: PAGE_SIZE, offset: (page - 1) * PAGE_SIZE };
    switch (operation) {
      case 'search': {
        const data = await call('search', { query: text(params.keyword).trim(), ...paging });
        return pageResult(provider, data, provider === 'bodian' ? 'resultList' : 'items', page);
      }
      case 'status': {
        const user = await call('login_status');
        return { loggedIn: Boolean(user), nickname: text(user?.nickname) };
      }
      case 'qr_create': {
        const { key } = await call('login_qr_key');
        const { imageUrl } = await call('login_qr_create', { key });
        return { key, qr: imageUrl };
      }
      case 'qr_check': {
        const result = await call('login_qr_check', { key: text(params.key) });
        const status = ['confirmed', 'waiting', 'scanned', 'expired', 'error'].includes(result.state) ? result.state : 'waiting';
        return { status, ...(status === 'confirmed' ? { nickname: text(sessions.get()?.user?.nickname) } : {}) };
      }
      case 'qr_cancel': return call('login_qr_cancel', { key: text(params.key) });
      case 'logout': return call('logout');
      case 'audio': {
        const id = text(params.id);
        if (provider === 'qishui') {
          try { return await readQishuiAudio({ id, quality: 'standard' }, { sessions, fetch }); }
          catch (error) { if (error instanceof QishuiError) error.publicMessage = error.message; throw error; }
        }
        const detail = await call('song_detail', { id });
        const audio = await call('audio', { id, quality: text(params.quality || 'high'),
          ...(detail ? { freeSign: text(detail.freeSign || detail.fsig) } : {}) });
        return { ...audio, ext: audio.quality === 'lossless' || audio.quality === 'hires' ? 'flac' : 'mp3' };
      }
      case 'lyrics': {
        const raw = await call('lyrics', { id: text(params.id) });
        return lyricsPayload(provider, raw);
      }
      case 'playlists': {
        const data = await call('user_playlists', paging);
        if (provider === 'qishui') return { playlists: array(data.items).map(row => collection(provider, row)), hasMore: Boolean(data.hasMore), nextPage: page + 1 };
        const rows = page === 1 ? [ ...(data.liked?.id ? [collection(provider, data.liked, 5)] : []),
          ...array(data.owned?.playLists || data.owned).map(row => collection(provider, row, 5)) ] : [];
        rows.push(...array(data.collected?.playLists).map(row => collection(provider, row)));
        return { playlists: rows, hasMore: Boolean(data.collected?.bodianPagination?.hasMore), nextPage: page + 1 };
      }
      case 'playlist': {
        let id = text(params.id), context = {};
        if (provider === 'bodian') {
          const match = /^([1-6]):(\d+)$/.exec(id);
          if (match) { context.source = Number(match[1]); id = match[2]; }
        } else {
          const split = id.indexOf('@');
          if (split >= 0) { context.ownerId = decodeURIComponent(id.slice(split + 1)); id = id.slice(0, split); }
        }
        const data = await call('playlist_tracks', { id, ...context, ...paging });
        return pageResult(provider, data, provider === 'bodian' ? 'list' : 'items', page);
      }
      default: throw new Error('Unsupported platform operation');
    }
  };
}
module.exports = { createCatalogAdapter, song, pageResult, collection };
