import { useEffect, useRef, useState } from "react";
import { Download, Heart, ListMusic, ListPlus, Loader2, LogOut, Play, Plus, QrCode, RefreshCw, Search } from "lucide-react";
import { api } from "../api";
import { useStore } from "../store";
import { useI18n } from "../i18n";
import type { FoliaPlaylist, FoliaProvider, FoliaSong } from "../types";
import { fmtTime } from "../utils";
import { useVirtualWindow } from "../hooks/useVirtualWindow";
import Modal from "../components/Modal";
import ViewShell from "../components/ViewShell";
import CoverImg from "../components/CoverImg";
import { PlaylistPickerModal } from "./online/PlaylistPickerModal";

// The two providers share player actions but retain their own accounts and search results.
export default function FoliaMusicView({ provider }: { provider: FoliaProvider }) {
  const { tr } = useI18n();
  const source = useStore((s) => s.folia[provider]);
  const theme = useStore((s) => s.uiTheme);
  const current = useStore((s) => s.current);
  const saved = useStore((s) => s.savedOnline);
  const unavailable = useStore((s) => s.unavailable);
  const play = useStore((s) => s.playFolia);
  const search = useStore((s) => s.foliaSearch);
  const toast = useStore((s) => s.toast);
  const [keyword, setKeyword] = useState(source.keyword);
  const [login, setLogin] = useState(false);
  const [qr, setQr] = useState<{ key: string; qr: string } | null>(null);
  const [qrLoading, setQrLoading] = useState(false);
  const [qrStatus, setQrStatus] = useState("");
  const [qrAttempt, setQrAttempt] = useState(0);
  const [playlistOpen, setPlaylistOpen] = useState(false);
  const [playlists, setPlaylists] = useState<FoliaPlaylist[]>([]);
  const [loadingPlaylists, setLoadingPlaylists] = useState(false);
  const [importing, setImporting] = useState<string | null>(null);
  const [collect, setCollect] = useState<FoliaSong | null>(null);
  const searchRef = useRef<HTMLInputElement>(null);
  const list = useVirtualWindow(source.results.length, 60);
  const name = provider === "qishui" ? tr("汽水音乐", "Qishui Music") : tr("波点音乐", "Bodian Music");

  useEffect(() => { void useStore.getState().foliaRefreshStatus(provider); }, [provider]);
  useEffect(() => {
    const focus = () => searchRef.current?.focus();
    window.addEventListener("rm:focus-search", focus);
    return () => window.removeEventListener("rm:focus-search", focus);
  }, []);

  useEffect(() => {
    if (!login) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    setQr(null);
    setQrLoading(true);
    setQrStatus(tr("正在获取二维码…", "Loading QR code…"));
    const poll = async (key: string) => {
      try {
        const response = await api.foliaQrCheck(provider, key);
        if (!active) return;
        if (response.status === "confirmed") {
          useStore.getState().foliaSetLogin(provider, true, response.nickname ?? "");
          setLogin(false);
          toast(tr("登录成功", "Signed in"), "success");
          return;
        }
        if (response.status === "expired") {
          setQrStatus(tr("二维码已失效，请刷新", "QR code expired. Refresh to continue."));
          return;
        }
        if (response.status === "error") {
          setQr(null);
          setQrStatus(tr("登录未完成，请刷新二维码重试", "Sign-in did not complete. Refresh the QR code to retry."));
          return;
        }
        setQrStatus(response.status === "scanned" ? tr("请在手机上确认", "Confirm on your phone") : tr("请使用对应平台手机应用扫码", "Scan with the platform's mobile app"));
        timer = setTimeout(() => { void poll(key); }, 2000);
      } catch (error) { if (active) setQrStatus(String(error)); }
    };
    void api.foliaQrCreate(provider).then((response) => {
      if (!active) return;
      setQr(response);
      setQrStatus(tr("请使用对应平台手机应用扫码", "Scan with the platform's mobile app"));
      void poll(response.key);
    }).catch((error) => { if (active) setQrStatus(String(error)); })
      .finally(() => { if (active) setQrLoading(false); });
    return () => { active = false; clearTimeout(timer); };
  }, [login, qrAttempt, provider, toast, tr]);

  useEffect(() => {
    if (!playlistOpen) return;
    let active = true;
    setLoadingPlaylists(true);
    setPlaylists([]);
    void api.foliaUserPlaylists(provider).then((rows) => { if (active) setPlaylists(rows); })
      .catch((error) => { if (active) toast(String(error), "error"); })
      .finally(() => { if (active) setLoadingPlaylists(false); });
    return () => { active = false; };
  }, [playlistOpen, provider, toast]);

  const row = (song: FoliaSong) => ({ ...song, kind: provider, mediaMid: "" });
  const queue = (song: FoliaSong, next: boolean) => {
    // Cache first without replacing the current queue.
    useStore.setState((s) => ({ folia: { ...s.folia, [provider]: { ...s.folia[provider], cache: { ...s.folia[provider].cache, [song.id]: song } } } }));
    if (next) useStore.getState().playNext({ kind: provider, id: song.id });
    else useStore.getState().addToQueue({ kind: provider, id: song.id });
  };
  const importPlaylist = async (playlist: FoliaPlaylist) => {
    if (importing) return;
    setImporting(playlist.id);
    try {
      const [, added] = await api.foliaImportPlaylist(provider, playlist.id, playlist.name);
      await useStore.getState().refreshPlaylists();
      toast(tr(`「${playlist.name}」已同步，新增 ${added} 首`, `Synced "${playlist.name}": ${added} added`), "success");
    } catch (error) { toast(String(error), "error"); }
    finally { setImporting(null); }
  };

  return <ViewShell uiTheme={theme} header={<>
    <div className="flex items-center justify-between gap-4 flex-wrap">
      <h1 className="text-[24px] font-semibold">{name}</h1>
      <div className="flex items-center gap-2">
        {source.loggedIn ? <>
          <span className="text-[12px] text-[var(--ink-2)] max-w-[140px] truncate">{source.nickname || name}</span>
          <button className="btn-secondary inline-flex items-center gap-2" onClick={() => setPlaylistOpen(true)}><ListMusic size={15} />{tr("我的歌单", "My Playlists")}</button>
          <button className="btn-ghost w-9 h-9" title={tr("退出登录", "Sign Out")} onClick={() => void useStore.getState().foliaLogout(provider)}><LogOut size={16} /></button>
        </> : <button className="btn-secondary inline-flex items-center gap-2" onClick={() => setLogin(true)}><QrCode size={16} />{tr("扫码登录", "Sign In")}</button>}
      </div>
    </div>
    <form className="flex gap-2 mt-4" onSubmit={(event) => { event.preventDefault(); list.containerRef.current?.scrollTo(0, 0); void search(provider, keyword); }}>
      <input ref={searchRef} aria-label={tr("搜索歌曲", "Search songs")} className="min-w-0 flex-1 h-10 px-3 rounded-lg bg-[var(--shade)] border border-[var(--line)] outline-none" value={keyword} onChange={(event) => setKeyword(event.target.value)} placeholder={tr("搜索歌曲、歌手", "Search songs or artists")} />
      <button className="btn-primary inline-flex items-center gap-2" type="submit" disabled={!keyword.trim()}><Search size={16} />{tr("搜索", "Search")}</button>
      <button className="btn-secondary inline-flex items-center gap-2" type="button" disabled={!source.results.length} onClick={() => play(provider, source.results, 0)}><Play size={16} />{tr("播放全部", "Play All")}</button>
    </form>
  </>} extra={<>
    <Modal open={login} onClose={() => setLogin(false)} title={`${name} ${tr("扫码登录", "Sign In")}`} width={360}>
      <div className="flex flex-col items-center gap-4">
        <div aria-busy={qrLoading} className="w-[220px] h-[220px] flex items-center justify-center bg-white rounded-lg overflow-hidden">
          {qr ? <img alt={tr("登录二维码", "Sign-in QR code")} src={qr.qr} className="w-full h-full object-contain" /> : qrLoading ? <Loader2 className="animate-spin text-gray-600" size={24} /> : <QrCode className="text-gray-600" size={32} />}
        </div>
        <div role="status" className="text-[13px] text-[var(--ink-2)] text-center break-words w-full">{qrStatus}</div>
        <button className="btn-secondary inline-flex items-center gap-2" disabled={qrLoading} onClick={() => setQrAttempt((n) => n + 1)}><RefreshCw size={14} />{tr("刷新二维码", "Refresh QR Code")}</button>
      </div>
    </Modal>
    <Modal open={playlistOpen} onClose={() => { if (!importing) setPlaylistOpen(false); }} title={tr("导入我的歌单", "Import My Playlists")} width={450}>
      <div className="max-h-[360px] overflow-y-auto flex flex-col gap-2">
        {loadingPlaylists && <Loader2 size={20} className="animate-spin mx-auto my-4" />}
        {!loadingPlaylists && !playlists.length && <p className="text-[13px] text-[var(--ink-2)]">{tr("暂无歌单", "No playlists")}</p>}
        {playlists.map((playlist) => <div key={playlist.id} className="flex items-center gap-3 py-2 border-b border-[var(--line)]">
          <div className="flex-1 min-w-0"><div className="truncate text-[13px]">{playlist.name}</div><div className="text-[11px] text-[var(--ink-3)]">{tr(`${playlist.trackCount} 首`, `${playlist.trackCount} tracks`)}</div></div>
          <button disabled={importing !== null} className="btn-secondary inline-flex items-center gap-2" onClick={() => void importPlaylist(playlist)}>{importing === playlist.id ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}{tr("导入", "Import")}</button>
        </div>)}
      </div>
    </Modal>
    <PlaylistPickerModal rows={collect ? [row(collect)] : null} onClose={() => setCollect(null)} />
  </>}>
    <div ref={list.containerRef} onScroll={list.onScroll} className="flex-1 min-h-0 overflow-auto px-3 py-2">
      {!source.searched && <div className="py-14 text-center text-[13px] text-[var(--ink-3)]">{tr("搜索歌曲", "Search songs")}</div>}
      {source.searched && !source.searching && !source.results.length && <div className="py-14 text-center text-[13px] text-[var(--ink-3)]">{tr("没有找到歌曲", "No songs found")}</div>}
      <div style={{ height: list.start * 60 }} />
      {source.results.slice(list.start, list.end).map((song, offset) => {
        const active = current?.kind === provider && current.qid === song.id;
        const liked = !!saved[`${provider}-${song.id}`];
        return <div key={song.id} onDoubleClick={() => play(provider, source.results, list.start + offset)} className={`group h-[60px] grid grid-cols-[40px_minmax(120px,1fr)_minmax(80px,160px)_56px_180px] gap-3 items-center px-2 rounded-lg ${active ? "bg-[var(--accent-weak)]" : "hover:bg-[var(--shade-hover)]"} ${unavailable[`${provider}:${song.id}`] ? "opacity-50" : ""}`}>
          <button className="btn-ghost w-9 h-9" title={tr("播放", "Play")} onClick={() => play(provider, source.results, list.start + offset)}><Play size={15} /></button>
          <div className="min-w-0 flex items-center gap-3"><CoverImg src={song.cover} seed={`${provider}:${song.id}`} className="w-10 h-10 rounded shrink-0 object-cover" /><div className="min-w-0"><div className="truncate text-[13px]">{song.name}{song.vip && <span className="ml-2 text-[10px] text-[var(--accent)]">VIP</span>}{song.preview && <span className="ml-2 text-[10px]">{tr("试听", "Preview")}</span>}</div><div className="truncate text-[11px] text-[var(--ink-3)]">{song.artist}</div></div></div>
          <div className="truncate text-[12px] text-[var(--ink-3)]">{song.album}</div>
          <div className="text-[11px] text-right tabular-nums text-[var(--ink-3)]">{fmtTime(song.durationMs)}</div>
          <div className="flex items-center justify-end gap-1">
            <button className="btn-ghost w-8 h-8" title={tr("下一首播放", "Play Next")} onClick={() => queue(song, true)}><ListPlus size={15} /></button>
            <button className="btn-ghost w-8 h-8" title={tr("加入队列", "Add to Queue")} onClick={() => queue(song, false)}><Plus size={15} /></button>
            <button className="btn-ghost w-8 h-8" title={liked ? tr("取消喜欢", "Unlike") : tr("我喜欢", "Like")} onClick={() => void useStore.getState().toggleLikeOnline(row(song))}><Heart size={15} className={liked ? "fill-current text-[var(--accent)]" : ""} /></button>
            <button className="btn-ghost w-8 h-8" title={tr("收藏到歌单", "Save to Playlist")} onClick={() => setCollect(song)}><ListMusic size={15} /></button>
            <button className="btn-ghost w-8 h-8" title={tr("下载到本地", "Download to Library")} disabled={song.preview} onClick={() => void useStore.getState().downloadOnline(row(song))}><Download size={15} /></button>
          </div>
        </div>;
      })}
      <div style={{ height: (source.results.length - list.end) * 60 }} />
      {source.searching && <div className="py-6 flex justify-center"><Loader2 size={20} className="animate-spin" /></div>}
      {source.hasMore && !source.searching && <div className="py-4 text-center"><button className="btn-secondary" onClick={() => void search(provider, source.keyword, true)}>{tr("加载更多", "Load More")}</button></div>}
    </div>
  </ViewShell>;
}
