import { useEffect, useRef } from "react";
import { emit, listen } from "@tauri-apps/api/event";
import type { LyricLine } from "../types";
import { lyricLineProgress } from "../utils";

type LyricsPush = {
  lines?: LyricLine[] | null;
  synced: boolean;
  pos: number;
  dur: number;
  playing: boolean;
  speed?: number;
  lyricOffsetMs?: number;
  title: string;
  artist: string;
};

export default function ConsoleLyrics({ onError }: { onError: (message: string) => void }) {
  const rootRef = useRef<HTMLDivElement>(null);
  const currentRef = useRef<HTMLSpanElement>(null);
  const sungRef = useRef<HTMLSpanElement>(null);
  const nextRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let data: LyricsPush = { lines: null, synced: false, pos: 0, dur: 0, playing: false, title: "", artist: "" };
    let lines: LyricLine[] = [];
    let anchorAt = performance.now();
    let frame = 0;
    let disposed = false;
    const unlisten: (() => void)[] = [];
    let listening = false;
    const registered = (stop: () => void) => {
      if (disposed) stop(); else unlisten.push(stop);
    };
    const ready = () => {
      if (!disposed && listening) void emit("host-console://lyrics-ready").catch((reason) => { if (!disposed) onError(String(reason)); });
    };
    const render = (now: number) => {
      const root = rootRef.current, current = currentRef.current, sung = sungRef.current, next = nextRef.current;
      if (!root || !current || !sung || !next) return;
      const raw = data.pos + (data.playing ? Math.max(0, now - anchorAt) * (data.speed ?? 1) : 0);
      const position = data.dur > 0 ? Math.min(raw, data.dur) : raw;
      const lyricPosition = Math.max(0, position + (data.lyricOffsetMs ?? 0));
      let activeIndex = -1;
      if (data.synced) {
        for (let i = 0; i < lines.length; i++) {
          if ((lines[i].timeMs ?? 0) > lyricPosition) break;
          activeIndex = i;
        }
      }
      const active = data.synced ? lines[activeIndex] : lines[0];
      const following = data.synced ? lines[activeIndex + 1] : lines[1];
      const text = active?.text ?? (lines.length && data.synced ? "前奏" : "暂无歌词");
      const nextText = following?.text ?? "";
      if (current.textContent !== text) {
        current.textContent = text;
        sung.textContent = text;
        root.title = text;
      }
      if (next.textContent !== nextText) next.textContent = nextText;
      const start = active?.timeMs ?? 0;
      const wordEnd = active?.words?.[active.words.length - 1]?.endMs ?? 0;
      const end = following?.timeMs ?? (data.dur > start ? data.dur : wordEnd > start ? wordEnd : start + 8000);
      const progress = active && data.synced ? lyricLineProgress(active, lyricPosition, end) : 0;
      sung.style.clipPath = `inset(0 ${(100 - progress * 100).toFixed(2)}% 0 0)`;
      root.dataset.activeIndex = String(activeIndex);
      if (data.playing && data.synced && lines.length && (data.dur <= 0 || position < data.dur)) {
        frame = requestAnimationFrame(render);
      }
    };
    void Promise.all([listen<LyricsPush>("dlyrics://push", ({ payload }) => {
      if (disposed) return;
      if (payload.lines !== undefined) {
        lines = (payload.lines ?? []).filter((line) => line.text.trim() && (!payload.synced || line.timeMs != null));
        if (payload.synced) lines.sort((a, b) => (a.timeMs ?? 0) - (b.timeMs ?? 0));
      }
      data = { ...data, ...payload, lines: payload.lines === undefined ? data.lines : payload.lines };
      anchorAt = performance.now();
      cancelAnimationFrame(frame);
      render(anchorAt);
    }, { target: "host-console" }).then(registered),
    listen("webview://resumed", ready).then(registered)]).then(() => {
      listening = true;
      ready();
    }).catch((reason) => { if (!disposed) onError(String(reason)); });
    return () => {
      disposed = true;
      cancelAnimationFrame(frame);
      unlisten.forEach((stop) => stop());
    };
  }, [onError]);

  return <div ref={rootRef} data-tauri-drag-region className="host-console-lyrics" aria-label="实时歌词">
    <div data-tauri-drag-region className="host-console-lyric-current">
      <span ref={currentRef} data-tauri-drag-region>暂无歌词</span>
      <span ref={sungRef} data-tauri-drag-region className="host-console-lyric-sung" aria-hidden />
    </div>
    <div ref={nextRef} data-tauri-drag-region className="host-console-lyric-next" />
  </div>;
}
