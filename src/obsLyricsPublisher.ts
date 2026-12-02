import type { Store } from "./store/contract";

type Source = Pick<Store, "current" | "lyrics" | "playing" | "lyricOffsetMs" | "lyricsAltMode">;
function snapshot(state: Source) {
  const track = state.current;
  return {
    trackKey: track ? `${track.kind}:${track.id ?? track.nid ?? track.qid ?? track.kgid ?? track.path}` : null,
    title: track?.title ?? "", artist: track?.artist ?? "", cover: track?.cover ?? "",
    lyrics: state.lyrics, playing: state.playing, lyricOffsetMs: state.lyricOffsetMs, altMode: state.lyricsAltMode,
  };
}
type Payload = ReturnType<typeof snapshot>;
const keys = ["trackKey", "title", "artist", "cover", "lyrics", "playing", "lyricOffsetMs", "altMode"] as const;
function same(left: Payload, right: Payload | undefined) {
  return !!right && keys.every(key => left[key] === right[key]);
}

export function startObsLyricsPublisher(store: { getState(): Source; subscribe(listener: () => void): () => void }, publish: (payload: Payload) => Promise<unknown>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let disposed = false, inFlight = false, changedInFlight = false;
  let published: Payload | undefined, sending: Payload | undefined;
  const schedule = () => {
    if (disposed) return;
    const next = snapshot(store.getState());
    if (inFlight) { if (!same(next, sending)) changedInFlight = true; return; }
    if (timer !== undefined || same(next, published)) return;
    timer = setTimeout(() => { void flush(); }, 100);
  };
  const flush = async () => {
    timer = undefined;
    if (disposed) return;
    const next = snapshot(store.getState());
    if (same(next, published)) return;
    inFlight = true;
    sending = next;
    let succeeded = false;
    try { await publish(next); published = next; succeeded = true; }
    catch { /* A subsequent store update can retry without retaining a request queue. */ }
    finally {
      inFlight = false;
      sending = undefined;
      const changed = changedInFlight;
      changedInFlight = false;
      if (succeeded || changed) schedule();
    }
  };
  const unsubscribe = store.subscribe(schedule);
  schedule();
  return () => {
    disposed = true;
    unsubscribe();
    if (timer !== undefined) clearTimeout(timer);
    published = undefined;
  };
}
