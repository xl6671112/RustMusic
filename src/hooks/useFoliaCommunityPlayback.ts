import { useEffect, type RefObject } from "react";
import { useStore } from "../store";
import { toFoliaLines } from "../../folia-overlay/src/lyricLines";

export function useFoliaCommunityPlayback(panel: RefObject<HTMLIFrameElement>, enabled: boolean, lyricTimeline: string) {
  useEffect(() => {
    if (!enabled) return;
    let previousLyrics: unknown, previousTrack: unknown, previousDuration: number | undefined;
    let lines: ReturnType<typeof toFoliaLines> = [];
    const publish = () => {
      const target = panel.current?.contentWindow;
      if (!target) return;
      const state = useStore.getState(), track = state.current;
      if (previousLyrics !== state.lyrics || previousTrack !== track || previousDuration !== state.dur) {
        lines = toFoliaLines({ trackKey: track ? `${track.kind}:${track.id ?? track.nid ?? track.qid ?? track.path}` : null, lyrics: state.lyrics, durationMs: state.dur, settings: { lyricTimeline } });
        previousLyrics = state.lyrics; previousTrack = track; previousDuration = state.dur;
      }
      target.postMessage({ type: "folia-community-playback-state", communityPlayback: { song: track ? { title: track.title, artist: track.artist, album: track.album, id: String(track.id ?? track.nid ?? track.qid ?? track.path), source: track.kind } : null, state: state.playing ? "playing" : "paused", position: state.pos / 1000, duration: state.dur / 1000, volume: state.volume, lines } }, "http://127.0.0.1:17842");
    };
    const receive = (event: MessageEvent) => {
      if (event.origin !== "http://127.0.0.1:17842" || !panel.current || event.source !== panel.current.contentWindow || event.data?.type !== "folia-community-playback-control") return;
      const message = event.data, state = useStore.getState();
      if (message.action === "toggle") state.togglePlay();
      else if (message.action === "seek" && Number.isFinite(message.value) && message.value >= 0) state.seek(Math.min(state.dur, Math.round(message.value * 1000)));
      else if (message.action === "volume" && Number.isFinite(message.value) && message.value >= 0 && message.value <= 1) state.setVolume(message.value);
    };
    publish();
    const timer = window.setInterval(publish, 200);
    window.addEventListener("message", receive);
    return () => { window.clearInterval(timer); window.removeEventListener("message", receive); };
  }, [panel, enabled, lyricTimeline]);
}
