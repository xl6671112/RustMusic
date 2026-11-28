import { useEffect, useState } from "react";
import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";

export type LyricsOutput = { id: string; windowOpen: boolean; visible: boolean; spoutEnabled: boolean; spoutName: string; running: boolean };
export const spoutName = (id: string) => `RustMusic-Lyrics-${id}`;

export function useLyricsOutputs(onError: (message: string) => void) {
  const [outputs, setOutputs] = useState<LyricsOutput[]>([]);
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    let disposed = false, unlisten: (() => void) | undefined;
    void (async () => {
      try {
        const remove = await listen<LyricsOutput & { error?: string }>("obs-lyrics-output-state", ({ payload }) => {
          if (!disposed) {
            setOutputs(previous => [...previous.filter(output => output.id !== payload.id), payload]);
            if (payload.error) onError(`歌词输出失败：${payload.error}`);
          }
        });
        if (disposed) { remove(); return; }
        unlisten = remove;
        const value = await invoke<LyricsOutput[]>("get_obs_lyrics_outputs");
        if (!disposed) { setOutputs(value); setLoaded(true); }
      } catch (error) { if (!disposed) onError(`读取歌词输出失败：${String(error)}`); }
    })();
    return () => { disposed = true; unlisten?.(); };
  }, []);
  return { outputs, loaded };
}
