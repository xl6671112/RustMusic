import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useStore } from "../store";
import { foliaExtensionCall, type FoliaExtensionMod, type FoliaExtensionStatus } from "../foliaCommunity";
import { createHostActions, currentSong, extensionTheme, playbackState, queueOutline, queueWriter, releaseHostState } from "./actions";
import { createEqualizerSource } from "./equalizer";
import { createStageSource } from "./stage";

export type ExtensionSurface = { kind: string; id: string; modId: string; label: string };
export type ExtensionIssue = { modId: string; where: string; message: string; count: number };
type ExtensionMod = FoliaExtensionMod;
type HostStatus = FoliaExtensionStatus;
type Runtime = {
  init(options: object): void;
  reconcile(mods: ExtensionMod[]): Promise<void>;
  dispose(): Promise<void>;
  listSurfaces(): ExtensionSurface[];
  listSlots(): string[];
  getIssues(): ExtensionIssue[];
  subscribe(listener: () => void): () => void;
  emit(name: string, payload: unknown): void;
  emitQueueChanged(payload: object, writer: string | null): void;
  projectLines(lines: object[]): unknown[];
  mountSurface(container: HTMLElement, kind: string, id: string): () => void;
  mountSlot(container: HTMLElement, slot: string): () => void;
};
export type ExtensionSnapshot = HostStatus & { busy: boolean; mods: ExtensionMod[]; surfaces: ExtensionSurface[]; slots: string[]; issues: ExtensionIssue[]; selected: ExtensionSurface | null };
let snapshot: ExtensionSnapshot = { available: false, enabled: false, running: false, busy: false, mods: [], surfaces: [], slots: [], issues: [], selected: null };
let runtime: Runtime | null = null;
let runtimeOff: (() => void) | undefined;
let css: HTMLLinkElement | undefined;
let serial: Promise<void> = Promise.resolve();
let running = false;
let users = 0;
let stopLifecycle: (() => void) | undefined;
let stopStore: (() => void) | undefined;
let snapshotTimer: ReturnType<typeof setTimeout> | undefined;
const observers = new Set<() => void>();
const themeObservers = new Set<() => void>();
const nativeListeners = new Map<string, Set<(payload: unknown) => void>>();
const getState = useStore.getState;
let lineSource: unknown;
let lineDuration = 0;
let lines: unknown[] = [];
let reportedSnapshotError = false;
let snapshotRequest: symbol | undefined;
let hostGeneration = 0;
let hostDisconnected = false;
let stoppingNative = false;
let equalizerSource: ReturnType<typeof createEqualizerSource> | undefined;

function update(patch: Partial<ExtensionSnapshot>) {
  snapshot = { ...snapshot, ...patch };
  observers.forEach(listener => listener());
}
export const getExtensionSnapshot = () => snapshot;
export const subscribeExtensions = (listener: () => void) => { observers.add(listener); return () => { observers.delete(listener); }; };

export function selectExtensionSurface(kind: string, id: string) {
  const selected = snapshot.surfaces.find(surface => surface.kind === kind && surface.id === id);
  if (!selected) throw new Error("扩展入口未注册或已被关闭");
  update({ selected });
  getState().setNowPlayingOpen(false);
  getState().setView("community");
}
export function closeExtensionSurface() {
  const hadSurface = !!snapshot.selected;
  if (hadSurface) update({ selected: null });
  return hadSurface;
}
export function mountExtensionSurface(container: HTMLElement, surface: ExtensionSurface) {
  if (!runtime) throw new Error("社区扩展尚未启用");
  return runtime.mountSurface(container, surface.kind, surface.id);
}
export function mountExtensionSlot(container: HTMLElement, slot: string) {
  if (!runtime) throw new Error("社区扩展尚未启用");
  return runtime.mountSlot(container, slot);
}

const progressContext = Object.freeze({
  playbackTime: Object.freeze({
    get: () => getState().pos / 1000,
    on: (listener: (seconds: number) => void) => useStore.subscribe((state, previous) => { if (state.pos !== previous.pos) listener(state.pos / 1000); }),
  }),
  getDuration: () => getState().dur / 1000,
  timeToRatio: (seconds: number) => { const duration = getState().dur / 1000; return duration > 0 && Number.isFinite(seconds) ? Math.min(1, Math.max(0, seconds / duration)) : 0; },
  seek: (seconds: number) => { const state = getState(); if (state.current && Number.isFinite(seconds)) state.seek(Math.max(0, state.dur > 0 ? Math.min(state.dur, seconds * 1000) : seconds * 1000)); },
  getColors: () => { const theme = extensionTheme(); return { fill: theme.accentColor, track: theme.secondaryColor, text: theme.primaryColor }; },
  subscribe: (listener: () => void) => useStore.subscribe((state, previous) => { if (state.dur !== previous.dur || state.theme !== previous.theme || state.accent !== previous.accent) listener(); }),
});
const call = (method: string, params: unknown[] = []) => foliaExtensionCall<unknown>(method, params);

function getLines() {
  const state = getState();
  if (!runtime || !state.lyrics?.synced) return [];
  if (lineSource === state.lyrics && lineDuration === state.dur) return lines;
  lineSource = state.lyrics; lineDuration = state.dur;
  const source = state.lyrics.lines.filter(line => line.timeMs !== null);
  lines = runtime.projectLines(source.map((line, index) => {
    const startTime = line.timeMs! / 1000;
    const words = line.words?.map(word => ({ text: word.text, startTime: word.startMs / 1000, endTime: word.endMs / 1000 }));
    const nextStart = source[index + 1]?.timeMs;
    const endTime = Math.max(startTime, words?.[words.length - 1]?.endTime ?? (nextStart === null || nextStart === undefined ? state.dur / 1000 || startTime : nextStart / 1000));
    return { startTime, endTime, fullText: line.text, words: words?.length ? words : [{ text: line.text, startTime, endTime }], translation: line.trans, romanization: line.roman };
  }));
  return lines;
}

function refreshSurfaces() {
  if (!runtime) return;
  const surfaces = runtime.listSurfaces();
  const selected = snapshot.selected && surfaces.find(surface => surface.id === snapshot.selected!.id && surface.kind === snapshot.selected!.kind) || null;
  update({ surfaces, slots: runtime.listSlots(), selected, issues: runtime.getIssues() });
}

function stopPlayerSubscriptions() {
  stopStore?.(); stopStore = undefined;
  if (snapshotTimer) clearTimeout(snapshotTimer);
  snapshotTimer = undefined;
}

async function stopRuntime() {
  stopPlayerSubscriptions();
  runtimeOff?.(); runtimeOff = undefined;
  try { if (runtime) await runtime.dispose(); }
  finally {
    equalizerSource?.dispose(); equalizerSource = undefined;
    runtime = null;
    css?.remove(); css = undefined;
    themeObservers.clear(); nativeListeners.clear();
    lineSource = undefined; lines = []; releaseHostState();
    snapshotRequest = undefined;
    update({ surfaces: [], slots: [], issues: [], selected: null });
  }
}

function pushSnapshot() {
  snapshotTimer = undefined;
  if (!runtime || !running || snapshotRequest) return;
  const ticket = Symbol(); snapshotRequest = ticket;
  const activeRuntime = runtime;
  const state = getState(), playback = playbackState();
  void call("pushRuntimeSnapshot", [{ capturedAt: Date.now(), public: { ...playback, lines: getLines(), theme: extensionTheme(), visualizerMode: null, volume: state.volume, muted: state.volume === 0, loopMode: state.repeat } }]).then(() => { reportedSnapshotError = false; }).catch(error => {
    if (runtime === activeRuntime && !reportedSnapshotError) update({ error: `同步播放器状态失败：${String(error)}` });
    reportedSnapshotError = true;
  }).finally(() => { if (snapshotRequest === ticket) snapshotRequest = undefined; });
}

function bindPlayer() {
  stopStore = useStore.subscribe((state, previous) => {
    if (!runtime) return;
    const emit = runtime.emit;
    if (state.playSeq !== previous.playSeq || state.current !== previous.current) emit("playback.songChanged", { song: currentSong(state) });
    if (state.playing !== previous.playing || !!state.current !== !!previous.current) emit("playback.stateChanged", { state: playbackState().state });
    if (state.lyrics !== previous.lyrics) emit("lyrics.loaded", { song: currentSong(state), lines: getLines() });
    if (state.view !== previous.view || state.nowPlayingOpen !== previous.nowPlayingOpen) emit("app.viewChanged", { view: state.nowPlayingOpen ? "player" : state.view === "community" ? "home" : state.view });
    if (state.volume !== previous.volume) emit("playback.volumeChanged", { volume: state.volume, muted: state.volume === 0 });
    if (state.repeat !== previous.repeat) emit("playback.loopModeChanged", { mode: state.repeat });
    if (state.queue !== previous.queue || state.qIndex !== previous.qIndex) runtime.emitQueueChanged(queueOutline(state), queueWriter(state));
    if (state.theme !== previous.theme || state.accent !== previous.accent) { emit("theme.changed", { theme: extensionTheme() }); themeObservers.forEach(listener => listener()); }
    const liked = playbackState(state).liked;
    if (liked !== playbackState(previous).liked) emit("playback.likeChanged", { liked });
    if (state.current === previous.current && state.playSeq === previous.playSeq && Math.abs(state.pos - previous.pos) > 1500) emit("playback.seeked", { position: state.pos / 1000 });
    if (!snapshotTimer) snapshotTimer = setTimeout(pushSnapshot, 1000);
  });
  pushSnapshot();
}

async function refresh() {
  if (!running) { await stopRuntime(); return; }
  const generation = hostGeneration;
  const isCurrent = () => running && generation === hostGeneration;
  update({ busy: true });
  try {
    const status = await invoke<HostStatus>("folia_extension_status");
    if (!isCurrent()) return;
    update({ ...status, error: status.error });
    if (!status.enabled) { await stopRuntime(); update({ mods: [] }); return; }
    const result = await call("listMods") as { mods: ExtensionMod[] };
    if (!isCurrent()) return;
    if (!runtime) {
      const url = new URL("/folia-extensions/runtime.js", window.location.href).href;
      const loaded = await import(/* @vite-ignore */ url) as Runtime;
      if (!isCurrent()) return;
      css = document.createElement("link"); css.rel = "stylesheet"; css.href = new URL("/folia-extensions/runtime.css", window.location.href).href; document.head.appendChild(css);
      runtime = loaded;
      equalizerSource = createEqualizerSource(payload => runtime?.emit("equalizer.changed", payload));
      runtime.init({ call, subscribe(channel: string, listener: (payload: unknown) => void) {
        const listeners = nativeListeners.get(channel) ?? new Set();
        nativeListeners.set(channel, listeners); listeners.add(listener);
        return () => { listeners.delete(listener); if (!listeners.size) nativeListeners.delete(channel); };
      }, actions: createHostActions({ lines: getLines, openSurface: selectExtensionSurface, closeSurface: closeExtensionSurface }), equalizerSource, stage: createStageSource(getLines), progress: progressContext, context: { locale: "zh-CN", getTheme: extensionTheme, subscribe(listener: () => void) { themeObservers.add(listener); return () => { themeObservers.delete(listener); }; } }, openSurface: selectExtensionSurface, closeSurface: closeExtensionSurface });
      runtimeOff = runtime.subscribe(refreshSurfaces);
      bindPlayer();
    }
    equalizerSource?.syncMods(result.mods);
    await runtime.reconcile(result.mods);
    if (!isCurrent()) return;
    update({ running: true, mods: result.mods });
    refreshSurfaces();
  } catch (error) { if (isCurrent()) update({ error: String(error) }); }
  finally { update({ busy: false }); }
}

export function refreshExtensions() {
  hostDisconnected = false;
  serial = serial.then(refresh, refresh);
  return serial;
}

export function stopFoliaExtensions() {
  const stop = async () => {
    stoppingNative = true;
    update({ busy: true, error: undefined });
    try {
      const mods = [...snapshot.mods];
      await stopRuntime();
      for (const mod of mods.filter(mod => mod.enabled)) await call("setModEnabled", [mod.id, false]);
      await invoke("folia_extension_stop");
      update({ enabled: false, running: false, mods: mods.map(mod => ({ ...mod, enabled: false })) });
    } catch (error) { update({ error: `关闭社区扩展失败：${String(error)}` }); }
    finally { stoppingNative = false; update({ busy: false }); }
  };
  serial = serial.then(stop, stop);
  return serial;
}

export function startFoliaExtensions() {
  users++;
  if (users === 1) {
    running = true;
    let disposed = false;
    let unlisten: (() => void) | undefined;
    const changed = () => { if (!hostDisconnected) void refreshExtensions(); };
    window.addEventListener("folia-extensions-changed", changed);
    void listen<{ channel: string; payload: unknown }>("folia-extension-event", event => {
      if (disposed) return;
      const { channel, payload } = event.payload;
      if (channel === "host.disconnected") {
        if (stoppingNative || !snapshot.enabled || !running) return;
        hostDisconnected = true; hostGeneration++;
        stopPlayerSubscriptions();
        nativeListeners.clear();
        update({ running: false, busy: false, selected: null, surfaces: [], slots: [], error: "社区扩展宿主已退出，请手动刷新后重试" });
        serial = serial.then(stopRuntime, stopRuntime);
        return;
      }
      nativeListeners.get(channel)?.forEach(listener => listener(payload));
      if (channel === "folia-mods:state-changed") changed();
    }).then(off => { if (disposed) off(); else unlisten = off; }).catch(error => { if (!disposed) update({ error: String(error) }); });
    stopLifecycle = () => {
      disposed = true; running = false;
      window.removeEventListener("folia-extensions-changed", changed); unlisten?.();
      serial = serial.then(stopRuntime, stopRuntime);
    };
    changed();
  }
  let released = false;
  return () => {
    if (released) return;
    released = true;
    users--;
    if (users > 0) return;
    stopLifecycle?.(); stopLifecycle = undefined;
  };
}
