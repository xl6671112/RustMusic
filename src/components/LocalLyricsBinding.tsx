import { Check, ChevronLeft, ChevronRight, Link2, Search, Unlink } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api } from "../api";
import { useStore } from "../store";
import type { LocalLyricsBindingSource, TrackMeta } from "../types";
import { fmtTime, trackTitle } from "../utils";
import Modal from "./Modal";

type Result = LocalLyricsBindingSource & { album: string; durationMs: number };
const platforms = [["netease", "网易云音乐"], ["qq", "QQ 音乐"], ["kugou", "酷狗音乐"]] as const;

export default function LocalLyricsBinding({ track, onClose }: { track: TrackMeta; onClose: () => void }) {
  const [keyword, setKeyword] = useState(trackTitle(track)), [platform, setPlatform] = useState<LocalLyricsBindingSource["kind"]>("netease");
  const [results, setResults] = useState<Result[]>([]), [page, setPage] = useState(1), [hasMore, setHasMore] = useState(false);
  const [binding, setBinding] = useState<LocalLyricsBindingSource | null>(null), [loaded, setLoaded] = useState(false);
  const [searching, setSearching] = useState(false), [saving, setSaving] = useState(false), [status, setStatus] = useState("");
  const request = useRef(0), mounted = useRef(true), pending = useRef(false), lastSearch = useRef("");
  useEffect(() => {
    let disposed = false;
    mounted.current = true;
    void api.getLocalLyricsBinding(track.id).then(value => { if (!disposed) { setBinding(value); setLoaded(true); } }).catch(error => { if (!disposed) setStatus(`读取绑定失败：${String(error)}`); });
    return () => { disposed = true; mounted.current = false; request.current++; };
  }, [track.id]);
  function invalidate() { request.current++; setResults([]); setPage(1); setHasMore(false); setSearching(false); setStatus(""); }
  async function search(nextPage = 1) {
    const query = keyword.trim();
    if (!query || saving) return;
    const id = ++request.current;
    lastSearch.current = query; setSearching(true); setResults([]); setStatus("");
    try {
      let songs: Result[], more: boolean;
      if (platform === "netease") {
        const response = await api.neteaseSearch(query, (nextPage - 1) * 30);
        songs = response.songs.map(song => ({ kind: "netease", id: String(song.id), title: song.name, artist: song.ar.map(value => value.name).join(" / "), album: song.al.name, durationMs: song.dt }));
        more = nextPage * 30 < response.total;
      } else if (platform === "qq") {
        const response = await api.qqSearch(query, nextPage);
        songs = response.songs.map(song => ({ kind: "qq", id: song.id, title: song.name, artist: song.singer, album: song.album, durationMs: song.durationMs }));
        more = songs.length >= 30;
      } else {
        const response = await api.kugouSearch(query, nextPage);
        songs = response.songs.map(song => ({ kind: "kugou", id: song.id, title: song.name, artist: song.singer, album: song.album, durationMs: song.durationMs }));
        more = songs.length >= 30;
      }
      if (mounted.current && request.current === id) { setResults(songs); setPage(nextPage); setHasMore(more); if (!songs.length) setStatus("没有找到歌曲"); }
    } catch (error) { if (mounted.current && request.current === id) setStatus(`搜索失败：${String(error)}`); }
    finally { if (mounted.current && request.current === id) setSearching(false); }
  }
  async function save(source: LocalLyricsBindingSource | null) {
    if (pending.current || !loaded) return;
    pending.current = true; setSaving(true); setStatus(source ? "正在获取并绑定歌词…" : "正在恢复原有歌词…");
    try {
      if (source) await api.bindLocalLyrics(track.id, { kind: source.kind, id: source.id, title: source.title, artist: source.artist });
      else await api.clearLocalLyricsBinding(track.id);
      const current = useStore.getState().current;
      if (current?.kind === "track" && current.id === track.id) {
        useStore.setState({ lyricsFor: null });
        await useStore.getState().loadLyrics(track.id);
      }
      useStore.getState().toast(source ? "歌词已绑定，下次播放继续使用" : "已恢复原有歌词", "success");
      if (mounted.current) onClose();
    } catch (error) { if (mounted.current) setStatus(`操作失败：${String(error)}`); }
    finally { pending.current = false; if (mounted.current) setSaving(false); }
  }
  return <Modal open onClose={() => { if (!saving) onClose(); }} title="绑定平台歌词" width={Math.min(620, window.innerWidth - 24)}>
    <p className="mb-3 truncate text-[12px] text-[var(--ink-2)]" title={trackTitle(track)}>{trackTitle(track)}{track.artist ? ` · ${track.artist}` : ""}</p>
    {binding && <div className="mb-3 flex items-center justify-between gap-3 border-b border-[var(--line)] pb-3 text-[12px]">
      <span className="min-w-0 truncate text-[var(--ink-2)]" title={`${binding.title} · ${binding.artist}`}><Check className="mr-1 inline" size={13}/>{platforms.find(([key]) => key === binding.kind)?.[1]} · {binding.title}</span>
      <button type="button" disabled={saving} className="btn-secondary shrink-0 !px-2 !text-[11px]" onClick={() => void save(null)}><Unlink size={13}/>恢复原有歌词</button>
    </div>}
    <form className="flex flex-wrap gap-2" onSubmit={event => { event.preventDefault(); void search(); }}>
      <select aria-label="歌词搜索平台" value={platform} disabled={saving} className="h-9 rounded-lg border border-[var(--line)] bg-[var(--shade)] px-2 text-[12px] text-[var(--ink)]" onChange={event => { setPlatform(event.target.value as LocalLyricsBindingSource["kind"]); invalidate(); }}>
        {platforms.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
      </select>
      <input aria-label="搜索歌词歌名" autoFocus value={keyword} disabled={saving} className="h-9 min-w-0 flex-1 rounded-lg border border-[var(--line)] bg-[var(--shade)] px-3 text-[13px] text-[var(--ink)] outline-none" placeholder="歌名或歌手" onChange={event => { setKeyword(event.target.value); invalidate(); }}/>
      <button type="submit" title="搜索歌曲" aria-label="搜索歌曲" disabled={saving || searching || !keyword.trim()} className="btn-secondary h-9 w-9 shrink-0 !px-0"><Search size={16}/></button>
    </form>
    <div className="mt-3 max-h-[min(46vh,340px)] overflow-y-auto" aria-busy={searching}>
      {results.map(song => <button type="button" key={`${song.kind}:${song.id}`} disabled={!loaded || saving || searching} aria-label={`绑定歌词：${song.title} · ${song.artist}`} className="flex w-full items-center gap-3 border-b border-[var(--line)] px-2 py-2.5 text-left hover:bg-[var(--shade)] disabled:opacity-50" onClick={() => void save(song)}>
        <span className="min-w-0 flex-1"><span className="block truncate text-[13px] text-[var(--ink)]">{song.title}</span><span className="mt-1 block truncate text-[11px] text-[var(--ink-2)]">{song.artist}{song.album ? ` · ${song.album}` : ""}</span></span>
        <span className="shrink-0 text-[11px] tabular-nums text-[var(--ink-3)]">{fmtTime(song.durationMs)}</span><Link2 size={15} className="shrink-0 text-[var(--ink-2)]"/>
      </button>)}
    </div>
    {(page > 1 || hasMore) && <div className="mt-3 flex items-center justify-end gap-3 text-[11px] text-[var(--ink-2)]">
      <button type="button" title="上一页" aria-label="上一页歌词搜索结果" className="btn-secondary !h-7 !w-7 !p-0" disabled={saving || searching || page <= 1 || lastSearch.current !== keyword.trim()} onClick={() => void search(page - 1)}><ChevronLeft size={14}/></button>
      <span>{page}</span>
      <button type="button" title="下一页" aria-label="下一页歌词搜索结果" className="btn-secondary !h-7 !w-7 !p-0" disabled={saving || searching || !hasMore || lastSearch.current !== keyword.trim()} onClick={() => void search(page + 1)}><ChevronRight size={14}/></button>
    </div>}
    <div role="status" className="mt-3 min-h-4 break-words text-[11px] text-[var(--ink-2)]">{searching ? "正在搜索…" : status}</div>
  </Modal>;
}
