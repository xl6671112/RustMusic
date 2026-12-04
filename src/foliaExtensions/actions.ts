import { useStore } from "../store";
import type { Store } from "../store/contract";
import type { QueueItem } from "../types";
import { createExtensionQueue, findExtensionQueueCurrentIndex } from "./queue";

export type ExtensionSong = { id: string | null; title: string; artist: string; album: string | null; source: string | null; ref: string | null };
const unsupported = (name: string): never => { throw new Error(`unsupported-in-rustmusic:${name}`); };
const key = (item: QueueItem) => `${item.kind}:${item.id}`;
let queueIdentity: Store["queue"] | undefined;
let queueRevision = 0;
const refs = new Map<string, QueueItem>();
const extensionQueue = createExtensionQueue({ resolveRef: ref => refs.get(ref), queueOutline });

function song(item: QueueItem, state: Store): ExtensionSong {
  const id = String(item.id);
  const source = item.kind;
  const ref = `song-${key(item)}`;
  refs.delete(ref);
  refs.set(ref, item);
  while (refs.size > 5000) refs.delete(refs.keys().next().value!);
  let title = id, artist = "", album = "";
  if (source === "track") {
    const track = state.tracks.find(track => track.id === item.id);
    if (track) ({ title, artist, album } = track);
  } else if (source === "netease") {
    const track = state.neteaseCache[Number(item.id)];
    if (track) { title = track.name; artist = track.ar.map(artist => artist.name).join(" / "); album = track.al?.name ?? ""; }
  } else if (source === "qq" || source === "kugou") {
    const track = source === "qq" ? state.qqCache[id] : state.kugouCache[id];
    if (track) { title = track.name; artist = track.singer; album = track.album; }
  } else if (source === "qishui" || source === "bodian") {
    const track = state.folia[source].cache[id];
    if (track) { title = track.name; artist = track.artist; album = track.album; }
  } else if (source === "bilibili" || source === "navidrome") {
    const track = source === "bilibili" ? state.biliCache[id] : state.ndCache[id];
    if (track) { title = track.title; artist = track.artist; }
  } else {
    const track = state.sources.find(track => track.id === item.id);
    title = track?.title || id;
  }
  return Object.freeze({ id, source, ref, title, artist, album: album || null });
}

export function currentSong(state = useStore.getState()): ExtensionSong | null {
  const current = state.current;
  if (!current) return null;
  const item = state.queue[findExtensionQueueCurrentIndex(state)];
  const dto = item ? song(item, state) : null;
  const id = current.kind === "netease" ? current.nid : current.kind === "kugou" ? current.kgid : current.kind === "track" || current.kind === "url" ? current.id : current.qid;
  return Object.freeze({ id: dto?.id ?? (id == null ? null : String(id)), source: current.kind, ref: dto?.ref ?? null, title: current.title, artist: current.artist, album: current.album || null });
}

export function queueOutline(state = useStore.getState()) {
  if (queueIdentity !== state.queue) { queueIdentity = state.queue; queueRevision++; }
  return { length: state.queue.length, currentIndex: findExtensionQueueCurrentIndex(state), version: `rustmusic-${queueRevision}` };
}

export function queueWriter(state = useStore.getState()) { return extensionQueue.writerFor(state.queue); }

export function extensionTheme() {
  const state = useStore.getState();
  const accent = getComputedStyle(document.documentElement).getPropertyValue("--accent-strong").trim() || "#ffc470";
  return { name: state.theme, backgroundColor: state.theme === "light" ? "#ffffff" : "#121212", primaryColor: state.theme === "light" ? "#171717" : "#fafafa", secondaryColor: state.theme === "light" ? "#525252" : "#a3a3a3", accentColor: accent, fontStyle: "sans", animationIntensity: "normal", isDaylight: state.theme === "light" };
}

function favorite(state: Store) {
  const current = state.current;
  if (!current) return null;
  if (current.kind === "track" && current.id != null) return { liked: !!current.liked, toggle: () => state.toggleLike(current.id!) };
  if (current.kind === "netease" && current.nid != null) return { liked: !!state.neteaseLiked[current.nid], toggle: () => state.neteaseToggleLike(current.nid!) };
  const id = current.kind === "kugou" ? current.kgid : current.qid;
  if (id == null || !["qq", "kugou", "bilibili", "navidrome", "qishui", "bodian"].includes(current.kind)) return null;
  const entry = [...state.likedOnline, ...state.recentOnline].find(entry => entry.kind === current.kind && entry.onlineId === id);
  return { liked: !!state.savedOnline[`${current.kind}-${id}`], toggle: () => state.toggleLikeOnline({ kind: current.kind, id, name: current.title, artist: current.artist, album: current.album, cover: current.cover, durationMs: current.durationMs, mediaMid: entry?.mediaMid ?? "", vip: entry?.vip ?? false }) };
}

export function playbackState(state = useStore.getState()) {
  const selected = favorite(state);
  return { song: currentSong(state), state: state.current ? state.playing ? "playing" : "paused" : "stopped", position: state.pos / 1000, duration: state.dur / 1000, liked: selected?.liked ?? false, canLike: selected !== null };
}

export function releaseHostState() { refs.clear(); queueIdentity = undefined; extensionQueue.dispose(); }

export function createHostActions(options: { lines: () => unknown[]; openSurface: (kind: string, id: string) => void; closeSurface: () => boolean }) {
  let lastVolume = useStore.getState().volume || 0.5;
  const playRef = async (ref: string) => {
    const item = refs.get(ref), state = useStore.getState();
    if (!item) return false;
    const index = state.queue.findIndex(candidate => key(candidate) === key(item));
    if (index < 0) return false;
    state.jumpTo(index);
    return true;
  };
  return {
    getPlaybackState: playbackState,
    play: () => { const state = useStore.getState(); if (!state.playing) state.togglePlay(); },
    pause: () => { const state = useStore.getState(); if (state.playing) state.togglePlay(); },
    toggle: () => useStore.getState().togglePlay(),
    next: () => useStore.getState().next(),
    previous: () => useStore.getState().prev(),
    seek: (seconds: number) => useStore.getState().seek(seconds * 1000),
    seekToLyricTime: (seconds: number) => { const state = useStore.getState(); state.seek(Math.max(0, seconds * 1000 - state.lyricOffsetMs)); },
    playSongRef: playRef,
    enqueueSongRef: (ref: string) => { const item = refs.get(ref); if (!item) return false; useStore.getState().addToQueue(item); return true; },
    shuffleQueue: extensionQueue.shuffleQueue,
    toggleLike: () => { const selected = favorite(useStore.getState()); if (!selected) return false; void selected.toggle(); return true; },
    getVolume: () => { const volume = useStore.getState().volume; return { volume, muted: volume === 0 }; },
    setVolume: (value: number) => useStore.getState().setVolume(value),
    setMuted: (muted: boolean) => {
      const state = useStore.getState();
      if (muted && state.volume > 0) { lastVolume = state.volume; state.setVolume(0); }
      else if (!muted && state.volume === 0) state.setVolume(lastVolume);
    },
    getLoopMode: () => useStore.getState().repeat,
    setLoopMode: (mode: Store["repeat"]) => useStore.getState().setRepeat(mode),
    getQueue: (offset: number | undefined, limit: number) => {
      const state = useStore.getState(), outline = queueOutline(state);
      const start = Math.min(state.queue.length, Math.max(0, offset ?? Math.min(outline.currentIndex - Math.floor(limit / 2), state.queue.length - limit)));
      return { ...outline, kind: "queue", items: state.queue.slice(start, start + limit).map((item, index) => ({ index: start + index, song: song(item, state) })) };
    },
    playQueueItem: async (index: number, expectedRef?: string) => {
      const state = useStore.getState(), item = state.queue[index];
      if (!item || expectedRef && song(item, state).ref !== expectedRef) return false;
      state.jumpTo(index); return true;
    },
    replaceQueue: extensionQueue.replaceQueue,
    toast: (message: string, type: "info" | "success" | "error") => useStore.getState().toast(message, type),
    openPlayerPanel: (id: string | null) => {
      if (id?.startsWith("folium:")) options.openSurface("playerPanelTabs", id.slice("folium:".length));
      else useStore.getState().setNowPlayingOpen(true);
    },
    navigate: (view: "home" | "player") => { if (view === "player") useStore.getState().setNowPlayingOpen(true); else { useStore.getState().setNowPlayingOpen(false); useStore.getState().setView("community"); } },
    openVolume: () => window.dispatchEvent(new CustomEvent("playerbar:popover", { detail: "vol" })),
    back: () => { const state = useStore.getState(); if (state.nowPlayingOpen) { state.setNowPlayingOpen(false); return true; } return options.closeSurface(); },
    getLyricLines: options.lines,
    refreshLyrics: () => unsupported("lyrics.refresh"),
  };
}
