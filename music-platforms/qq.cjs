'use strict';

const { createQrLoginService, createMqttListen, callMusicu } = (() => {
  const qr = require('./node_modules/@yakult-green-tea/qq-music-api/dist/src/services/auth/qrLogin.js');
  return { ...qr, ...require('./node_modules/@yakult-green-tea/qq-music-api/dist/src/services/auth/musicuProtocol.js') };
})();
const { createFetchAuthHttpClient } = require('./node_modules/@yakult-green-tea/qq-music-api/dist/src/transport/fetchAuthHttpClient.js');
const { createFetchLegacyTransport } = require('./node_modules/@yakult-green-tea/qq-music-api/dist/src/transport/fetchLegacyTransport.js');
const { setLegacyHttpTransport } = require('./node_modules/@yakult-green-tea/qq-music-api/dist/src/services/httpTransport.js');
const { routeManifest } = require('./node_modules/@yakult-green-tea/qq-music-api/dist/src/routes/manifest.js');
const WebSocket = require('ws');

// Keep Folia's pinned protocol implementation; the host only persists its opaque state and adapts UI data.
const text = value => value == null ? '' : String(value);
const clone = value => JSON.parse(JSON.stringify(value));
const positive = value => Number.isFinite(Number(value)) && Number(value) > 0;
const failure = message => Object.assign(new Error(message), { publicMessage: message });
const keepRefreshableSessions = (sessions, now = Date.now()) => sessions.map(session => {
  const credential = session?.credential;
  return typeof session?.expiresAt === 'number' && session.expiresAt <= now
    && now - session.expiresAt <= 30 * 86400000
    && typeof credential?.refresh_key === 'string' && credential.refresh_key
    && positive(credential.musickeyCreateTime) && positive(credential.keyExpiresIn)
    ? { ...session, expiresAt: now + 3600000 } : session;
});

const song = raw => {
  const id = text(raw?.mid || raw?.songmid);
  if (!id) return null;
  return {
    id, songId: Number(raw.songid || raw.id) || 0,
    name: text(raw.title || raw.name || raw.songname),
    singer: Array.isArray(raw.singer) ? raw.singer.map(item => text(item.name)).filter(Boolean).join(' / ') : '',
    album: text(raw.album?.name || raw.albumname), albumMid: text(raw.album?.mid || raw.albummid),
    mediaMid: text(raw.file?.media_mid || raw.file?.mediaMid || raw.media_mid || raw.mediaMid || raw.strMediaMid),
    durationMs: Math.max(0, Number(raw.interval || raw.duration) || 0) * 1000,
    vip: Number(raw.pay?.pay_play || raw.pay?.payplay) > 0,
  };
};
const songs = values => {
  if (!Array.isArray(values)) throw failure('QQ 音乐歌曲列表返回内容不完整');
  const result = values.map(song);
  if (result.some(item => !item)) throw failure('QQ 音乐歌曲缺少播放标识');
  return result;
};
const safeAudioUrl = value => {
  try { const url = new URL(value); return ['https:', 'http:'].includes(url.protocol) ? url.href : ''; }
  catch { return ''; }
};
const QUALITY = {
  hires: [{ api: 'flac', ext: 'flac', label: '无损' }],
  master: [{ api: 'flac', ext: 'flac', label: '无损' }],
  atmos: [{ api: 'flac', ext: 'flac', label: '无损' }],
  atmos_2: [{ api: 'flac', ext: 'flac', label: '无损' }],
  lossless: [{ api: 'flac', ext: 'flac', label: '无损' }],
  high: [{ api: '320', ext: 'mp3', label: 'HQ' }],
  standard: [{ api: '128', ext: 'mp3', label: '标准' }],
};

function createQqAdapter({ getStorage, setStorage }) {
  const update = patch => setStorage({ ...getStorage(), ...patch });
  const authHttp = createFetchAuthHttpClient({ budgetMs: 25000 });
  const authSessionRepository = {
    kind: 'host-encrypted',
    // Folia preserves refreshable, recently expired sessions for the package's first resolve.
    load: () => keepRefreshableSessions(clone(getStorage().sessions || [])),
    save: sessions => update({ sessions: clone(sessions) }),
  };
  let service;
  const getService = () => {
    if (service) return service;
    setLegacyHttpTransport(createFetchLegacyTransport({ budgetMs: 25000 }));
    service = createQrLoginService({
      http: authHttp,
      createSessionHttp: () => createFetchAuthHttpClient({ budgetMs: 25000 }),
      listen: createMqttListen(WebSocket),
      deviceRepository: {
        kind: 'host-encrypted', load: () => getStorage().device || null,
        save: device => update({ device: clone(device) }),
      },
      authSessionRepository,
    });
    return service;
  };
  const call = async (path, params = {}) => {
    const route = routeManifest.find(item => item.path.split('/:')[0] === path);
    if (!route) throw new Error(`QQ adapter has no route ${path}`);
    const result = await route.handler({
      runtime: 'node', method: route.method,
      token: getStorage().token || undefined, tokenSource: 'header',
      query: name => params[name], queryRaw: name => params[name], params,
      body: async () => params, contentType: 'application/json', service: async () => getService(),
    });
    if (result.status < 200 || result.status >= 300) {
      if (result.status === 401) throw failure('QQ 音乐登录已过期，请重新扫码登录');
      throw failure(`QQ 音乐接口失败（HTTP ${result.status}）`);
    }
    return result.body;
  };
  const readStatus = async () => {
    if (!getStorage().token) return { loggedIn: false, nickname: '', needsRelogin: true };
    const response = await call('/login/status');
    const profile = response?.data?.profile;
    if (!profile) {
      update({ token: '' });
      return { loggedIn: false, nickname: '', needsRelogin: true };
    }
    const nickname = text(profile.nickname || profile.nick || profile.name);
    return { loggedIn: true, nickname };
  };
  const playlistPage = async (id, offset, limit, meta) => {
    if (String(id) === '201') {
      const result = await call('/user/liked-songs', { offset, limit });
      return { songs: result.songs || [], more: result.more === true };
    }
    if (meta?.owned && Number(meta.dirId) > 0) {
      const result = await call('/user/playlist-detail', { tid: String(id), dirid: meta.dirId, offset, limit });
      return { songs: result.songs || [], more: result.more === true };
    }
    const result = await call('/getSongListDetail', { disstid: String(id) });
    const tracks = result?.response?.cdlist?.[0]?.songlist || result?.data?.songlist;
    if (!Array.isArray(tracks)) throw failure('QQ 音乐歌单返回内容不完整');
    return { songs: tracks.slice(offset, offset + limit), more: offset + limit < tracks.length };
  };

  return async (operation, params = {}) => {
    getService();
    const sessions = getStorage().sessions || [];
    if (keepRefreshableSessions(sessions).some((session, index) => session !== sessions[index])) {
      // Reapply Folia's restore policy after sleep before upstream cleanup removes expired sessions.
      service.configureAuthSessionRepository(authSessionRepository);
    }
    switch (operation) {
      case 'status': return readStatus();
      case 'logout':
        await getService().logout(getStorage().token || undefined);
        update({ token: '', sessions: [], playlists: [] });
        return null;
      case 'qr_create': {
        const declared = await call('/login/channels');
        const channels = declared?.data?.channels || [];
        const channel = params.channel === 'wechat' ? 'wechat' : channels.includes('qqmusic') ? 'qqmusic' : 'qq';
        if (!channels.includes(channel)) throw failure('此 QQ 音乐登录方式当前不可用');
        const key = text((await call('/login/qr/key', { channel }))?.data?.unikey);
        if (!key) throw failure('QQ 音乐未返回登录标识');
        const qr = text((await call('/login/qr/create', { key }))?.data?.qrimg);
        if (!qr) throw failure('QQ 音乐未返回登录二维码');
        return { key, qr };
      }
      case 'qr_check': {
        const result = await call('/login/qr/check', { key: params.key });
        if (result.code === 803) {
          const token = /(?:^|;\s*)qqmusic_session=([^;]+)/.exec(text(result.cookie))?.[1];
          if (!token) throw failure('QQ 音乐确认登录但未返回有效会话');
          update({ token });
          const status = await readStatus();
          if (!status.loggedIn) throw failure('QQ 音乐登录凭据未生效，请重新扫码');
          return { status: 'success', nickname: status.nickname };
        }
        if (result.code === 801) return { status: 'waiting' };
        if (result.code === 802) return { status: 'scanned' };
        if (result.upstreamCode === 20279) throw failure('QQ 音乐登录设备已达上限，请先在官方客户端清理登录设备');
        return { status: 'expired' };
      }
      case 'search': {
        // The pinned package caps one search page at 20; preserve RustMusic's existing 30-row pages.
        const limit = Math.min(100, Math.max(1, Number(params.limit) || 30));
        const offset = (Math.max(1, Number(params.page) || 1) - 1) * limit;
        const first = Math.floor(offset / 20) + 1;
        const last = Math.floor((offset + limit - 1) / 20) + 1;
        const found = [];
        for (let page = first; page <= last; page++) {
          const result = await call('/search', { keyword: text(params.keyword), type: 'song', page, limit: 20 });
          if (!Array.isArray(result.items)) throw failure('QQ 音乐搜索返回内容不完整');
          found.push(...result.items);
        }
        return songs(found.slice(offset % 20, offset % 20 + limit));
      }
      case 'audio': {
        const tiers = [...(QUALITY[params.quality] || QUALITY.high)];
        if (params.quality !== 'standard') tiers.push(...QUALITY.high, ...QUALITY.standard);
        const tried = new Set();
        for (const tier of tiers) {
          if (tried.has(tier.api)) continue;
          tried.add(tier.api);
          const result = await call('/getMusicPlay', { songmid: text(params.id), mediaId: text(params.mediaMid), quality: tier.api });
          const entry = result?.data?.playUrl?.[params.id];
          const url = safeAudioUrl(entry?.url);
          if (url) return { url, ext: tier.ext, label: tier.label };
          if (!entry || typeof entry !== 'object') throw failure('QQ 音乐播放地址返回内容不完整');
        }
        throw failure(params.vip ? '该曲目暂无完整播放链接，请确认 QQ 音乐会员权益和版权' : '该歌曲暂无可播放链接');
      }
      case 'lyrics': {
        const session = getStorage().token ? await getService().resolveSession(getStorage().token) : null;
        let qrc;
        if (session) {
          try {
            qrc = await callMusicu(authHttp, session.device, 'lyrics', 'music.musichallSong.PlayLyricInfo', 'GetPlayLyricInfo',
              { songMid: text(params.id), qrc: 1, qrc_tts: 0, roma: 1, trans: 1 }, session.credential);
          } catch { /* Some songs have no QRC; the package's line lyrics remain available. */ }
        }
        if (Number(qrc?.qrc) === 1 && qrc.lyric) return { qrc };
        const result = await call('/getLyric', { songmid: text(params.id), trans: '1' });
        return { plain: result.response };
      }
      case 'playlists': {
        const list = [], offsets = new Set();
        let favoriteOffset;
        for (;;) {
          const result = await call('/user/playlist', { favoriteOffset });
          if (!Array.isArray(result.playlist)) throw failure('QQ 音乐未返回用户歌单');
          list.push(...result.playlist);
          if (!result.more) break;
          const next = Number(result.nextFavoriteOffset);
          if (!Number.isSafeInteger(next) || next <= 0 || offsets.has(next)) throw failure('QQ 音乐歌单列表未能完整读取，请稍后重试');
          offsets.add(next);
          favoriteOffset = next;
        }
        const metadata = list.map(item => ({
          id: Number(item.dirId || item.dirid) === 201 ? 201 : Number(item.tid || item.dissid || item.id),
          name: text(item.title || item.dirName || item.dissname || item.name),
          trackCount: Math.max(0, Number(item.songNum || item.song_count || item.songnum) || 0),
          dirId: Number(item.dirId || item.dirid) || 0,
          owned: typeof item.dirName === 'string',
        })).filter(item => Number.isSafeInteger(item.id) && item.id > 0 && item.name);
        update({ playlists: metadata });
        return metadata.map(({ id, name, trackCount }) => ({ id, name, trackCount }));
      }
      case 'playlist': {
        const id = String(params.id);
        const metadata = (getStorage().playlists || []).find(item => String(item.id) === id);
        const all = [], seen = new Set();
        for (let offset = 0; offset < 100000; offset += 100) {
          const page = await playlistPage(id, offset, 100, metadata);
          const normalized = songs(page.songs);
          const fresh = normalized.filter(item => !seen.has(item.id));
          for (const item of fresh) { seen.add(item.id); all.push(item); }
          if (!page.more) return all;
          if (!fresh.length) throw failure('QQ 音乐歌单分页重复，已停止导入以避免丢失歌曲');
        }
        throw failure('QQ 音乐歌单过大，请拆分后再导入');
      }
      case 'toplists': {
        const result = await call('/recommend/toplists');
        if (!Array.isArray(result.groups)) throw failure('QQ 音乐未返回排行榜');
        return result.groups.flatMap(group => group.toplists || []).map(item => ({ id: Number(item.id || item.topId), title: text(item.title || item.name),
          pic: text(item.cover || item.coverUrl || item.pic || item.headPicUrl), updateTime: text(item.updateTime) }));
      }
      case 'toplist_tracks': {
        const result = await call('/recommend/toplist', { id: params.id, offset: (Math.max(1, Number(params.page) || 1) - 1) * 100, limit: 100 });
        return songs(result.items || result.songs);
      }
      case 'random_playlist': {
        const result = await call('/recommend/playlists', { limit: 30 });
        const items = result.playlists;
        if (!Array.isArray(items) || !items.length) throw failure('QQ 音乐暂无推荐歌单');
        const item = items[Math.floor(Math.random() * items.length)];
        const id = Number(item.tid || item.id || item.dissid);
        if (!Number.isSafeInteger(id) || id <= 0) throw failure('QQ 音乐推荐歌单标识无效');
        const page = await playlistPage(id, 0, 1000);
        return { id, name: text(item.title || item.name || item.dissname), cover: text(item.cover || item.coverUrl || item.picurl),
          listenNum: Number(item.playCount || item.play_cnt || item.listennum) || 0,
          creator: text(item.creator?.nick || item.creator?.name), songs: songs(page.songs) };
      }
      default: throw new Error(`Unsupported QQ operation: ${operation}`);
    }
  };
}

module.exports = { createQqAdapter, keepRefreshableSessions, normalizeQqSong: song };
