import { useEffect, useRef, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { FileVideo, X } from "lucide-react";
import type { Config } from "../obsLyricsPresets";
import { useStore } from "../store";

type ExportStatus = {
  id: string;
  phase: "preparing" | "exporting" | "completed" | "failed" | "cancelled";
  progress: number;
  path: string;
  error: string | null;
};

const ctl = "h-9 min-w-0 rounded-lg border border-[var(--line)] bg-[var(--shade)] px-2.5 text-[12px] text-[var(--ink)] outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] disabled:opacity-50";

export default function LyricsVideoExport({ settings, disabled = false }: { settings: Config; disabled?: boolean }) {
  const title = useStore(state => state.current?.title);
  const [ratio, setRatio] = useState("16:9");
  const [size, setSize] = useState("720");
  const [includeAudio, setIncludeAudio] = useState(false);
  const [job, setJob] = useState<ExportStatus | null>(null);
  const [checked, setChecked] = useState(false);
  const [pending, setPending] = useState(false);
  const [cancelling, setCancelling] = useState(false);
  const [error, setError] = useState("");
  const [pollError, setPollError] = useState("");
  const pendingRef = useRef(false);
  const active = job?.phase === "preparing" || job?.phase === "exporting";

  useEffect(() => {
    let disposed = false;
    invoke<ExportStatus | null>("lyrics_video_export_status").then(value => {
      if (!disposed) setJob(value);
    }).catch(reason => {
      if (!disposed) setPollError(`无法读取导出进度：${String(reason)}`);
    }).finally(() => { if (!disposed) setChecked(true); });
    return () => { disposed = true; };
  }, []);

  useEffect(() => {
    if (!active) { setCancelling(false); return; }
    let disposed = false;
    let timer: ReturnType<typeof setTimeout>;
    async function refresh() {
      try {
        const value = await invoke<ExportStatus | null>("lyrics_video_export_status");
        if (disposed) return;
        setJob(value);
        setPollError("");
      } catch (reason) {
        if (!disposed) setPollError(`无法读取导出进度：${String(reason)}`);
      }
      if (!disposed) timer = setTimeout(() => void refresh(), 750);
    }
    timer = setTimeout(() => void refresh(), 250);
    return () => { disposed = true; clearTimeout(timer); };
  }, [active, job?.id]);

  async function start() {
    if (pendingRef.current || active || !checked || disabled) return;
    pendingRef.current = true;
    setPending(true);
    setError("");
    try {
      const { save } = await import("@tauri-apps/plugin-dialog");
      const filename = (title || "歌词").replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_").replace(/[. ]+$/, "");
      const path = await save({ title: "导出透明歌词视频", defaultPath: `${filename || "歌词"}-歌词.mov`, filters: [{ name: "透明 MOV 视频", extensions: ["mov"] }] });
      if (!path) return;
      const short = Number(size), long = size === "720" ? 1280 : 1920;
      const [width, height] = ratio === "9:16" ? [short, long] : ratio === "1:1" ? [short, short] : [long, short];
      const result = await invoke<{ id: string }>("start_lyrics_video_export", { path, settings, width, height, includeAudio });
      setJob({ id: result.id, phase: "preparing", progress: 0, path, error: null });
      setPollError("");
    } catch (reason) { setError(String(reason)); }
    finally { pendingRef.current = false; setPending(false); }
  }

  async function cancel() {
    if (!job || !active || cancelling) return;
    setCancelling(true);
    setError("");
    try { await invoke("cancel_lyrics_video_export", { id: job.id }); }
    catch (reason) { setError(String(reason)); setCancelling(false); }
  }

  const percent = Math.round(Math.min(1, Math.max(0, job?.progress ?? 0)) * 100);
  const message = cancelling && active ? "正在取消…" : job?.phase === "preparing" ? "正在准备导出…" : job?.phase === "exporting" ? `正在导出 · ${percent}%` : job?.phase === "completed" ? "导出完成" : job?.phase === "cancelled" ? "已取消导出" : job?.phase === "failed" ? "导出失败" : "";

  return <div className="mt-5 min-w-0 border-t border-[var(--line)] pt-4" aria-label="透明歌词视频导出">
    <h4 className="text-[12px] font-semibold text-[var(--ink)]">透明歌词视频</h4>
    <p className="mt-1 text-[11px] leading-5 text-[var(--ink-3)]">当前歌曲与当前歌词风格 · 透明 MOV · 30 fps · 导出耗时约为歌曲时长</p>
    <div className="mt-3 flex min-w-0 flex-wrap items-end gap-3">
      <label className="min-w-0 space-y-1.5 text-[11px] text-[var(--ink-2)]">画幅<select aria-label="视频画幅" className={ctl + " block w-28"} disabled={active || pending} value={ratio} onChange={event => setRatio(event.target.value)}><option value="16:9">16:9 横屏</option><option value="9:16">9:16 竖屏</option><option value="1:1">1:1 方形</option></select></label>
      <label className="min-w-0 space-y-1.5 text-[11px] text-[var(--ink-2)]">清晰度<select aria-label="视频清晰度" className={ctl + " block w-24"} disabled={active || pending} value={size} onChange={event => setSize(event.target.value)}><option value="720">720p</option><option value="1080">1080p</option></select></label>
      <label className="flex h-9 items-center gap-2 text-[12px] text-[var(--ink-2)]"><input aria-label="包含歌曲音频" type="checkbox" className="accent-[var(--accent)]" checked={includeAudio} disabled={active || pending} onChange={event => setIncludeAudio(event.currentTarget.checked)}/>包含歌曲音频</label>
      <button type="button" className={ctl + " inline-flex shrink-0 items-center gap-1.5"} disabled={disabled || !checked || active || pending} onClick={() => void start()}><FileVideo size={15}/>{pending ? "正在开始…" : "导出视频"}</button>
      {active && <button type="button" className={ctl + " inline-flex w-9 shrink-0 items-center justify-center !px-0"} title="取消视频导出" aria-label="取消视频导出" disabled={cancelling} onClick={() => void cancel()}><X size={15}/></button>}
    </div>
    {job && <div className="mt-3 min-w-0 text-[11px] text-[var(--ink-2)]">
      <p role="status">{message}</p>
      {active && <progress aria-label="视频导出进度" className="mt-2 block h-1.5 w-full accent-[var(--accent)]" max={100} value={percent}/>}
      <p className="mt-1 break-all text-[var(--ink-3)]">{job.path}</p>
    </div>}
    {(error || job?.error || pollError) && <p role="alert" className="mt-2 break-words text-[11px] leading-5 text-red-500">{error || job?.error || pollError}</p>}
  </div>;
}
