import React, { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import catalog from "../../community-catalog.json";
import type { VisualizerSharedProps } from "../../../_third_party/folia-web/src/components/visualizer/definition";
import { useFoliumStageContext } from "../../../_third_party/folia-web/src/mods/folium/registries/stageContext";
import { FOLIUM_LYRICS_HELPERS, FOLIUM_THEME_HELPERS } from "../../../_third_party/folia-web/src/mods/folium/sharedHelpers";
import { toFoliumTheme } from "../../../_third_party/folia-web/src/mods/folium/dto";
import type { FoliumLine, FoliumSong } from "../../../_third_party/folia-web/src/mods/folium/contract";
import type { Theme } from "../../../_third_party/folia-web/src/types";

type Values = Record<string, unknown>;
type Dispose = () => void;
type Field = { key: string; type: string; label?: unknown; description?: unknown; defaultValue?: unknown; min?: number; max?: number; step?: number; options?: { value: string; label: unknown }[] };
type Definition = { id: string; label?: unknown; settings?: Field[]; hostLayers?: CommunityEntry["hostLayers"]; mount: (element: HTMLElement, context: any) => void | Dispose | Promise<void | Dispose>; settingsPanel?: (element: HTMLElement, context: any) => void | Dispose | Promise<void | Dispose> };
export type CommunityEntry = { mode: string; label: string; packageId: string; id: string; version: string; origin?: string; hash?: string; defaults: Values; fields: readonly Field[]; hostLayers: { background?: boolean; subtitles?: boolean }; moduleUrl?: string };
const loaders = import.meta.glob("../../community/*/client.mjs") as Record<string, () => Promise<{ default: (api: any) => unknown }>>;
const entries = new Map<string, CommunityEntry>(catalog.modes.map(entry => [entry.mode, entry as CommunityEntry]));
const noop = () => {};
const text = (value: unknown): string => typeof value === "string" ? value : (value as Record<string, string> | null)?.["zh-CN"] || (value as Record<string, string> | null)?.en || "";
const workshopRuntime = () => (window as Window & { RustMusicLyrics?: {community?: CommunityEntry} }).RustMusicLyrics;

export const getCommunityEntry = (mode: string) => entries.get(mode);
export const getCommunityDefaults = (mode: string): Values => getCommunityEntry(mode)?.defaults ?? {};
export const getCommunityTuningDefaults = () => Object.fromEntries([...entries.values()].map(entry => [entry.mode, entry.defaults]));
function packageModuleUrl(value: string) {
  const url = new URL(value, location.href);
  const workshop = workshopRuntime()?.community;
  if (url.origin !== location.origin || (!/^\/folia-community\/[a-f0-9]{64}\/(?:[a-z0-9_.-]+\/)*[a-z0-9_.-]+\.m?js$/i.test(url.pathname) && url.href !== workshop?.moduleUrl)) throw new Error("Folia package runtime must use a verified local package path");
  return url.href;
}

/** Imported packages use the same runtime contract as the verified bundled styles. */
export function registerCommunityEntries(imported: CommunityEntry[]) {
  for (const entry of imported) {
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(entry.packageId) || !/^[a-z0-9][a-z0-9._-]*$/i.test(entry.id) || entry.mode !== `mod:${entry.packageId}:${entry.id}` || !entry.moduleUrl) throw new Error("Invalid Folia package descriptor");
    entries.set(entry.mode, { ...entry, moduleUrl: packageModuleUrl(entry.moduleUrl) });
  }
}

export async function loadCommunityCatalog() {
  // Portable HTML already contains its rendering modules and has no local
  // package server. Its workshop bridge supplies playback and embedded assets.
  const workshop = workshopRuntime();
  if (workshop) { if (workshop.community) registerCommunityEntries([workshop.community]); return; }
  const response = await fetch("/folia-community/catalog", { cache: "no-store" });
  if (response.status === 404) return;
  if (!response.ok) throw new Error(`读取社区模组目录失败（${response.status}）`);
  const value = await response.json();
  if (!Array.isArray(value.modes) || !Array.isArray(value.packages)) throw new Error("社区模组目录格式错误");
  registerCommunityEntries(value.modes);
}

type CommunityPlayback = { song: FoliumSong | null; state: string; position: number; duration: number; volume: number; lines: FoliumLine[] };
let hostOrigin: string | undefined;
let playbackSnapshot: CommunityPlayback = { song: null, state: "paused", position: 0, duration: 0, volume: 1, lines: [] };
export function receiveCommunityHostMessage(event: MessageEvent) {
  if (event.source !== parent) return;
  if (event.data?.type === "folia-settings-init") {
    if (hostOrigin !== undefined && event.origin !== hostOrigin) return;
    hostOrigin = event.origin;
  } else if (event.data?.type !== "folia-community-playback-state" || hostOrigin === undefined || event.origin !== hostOrigin) return;
  const value = event.data.communityPlayback;
  if (!value || !Array.isArray(value.lines) || !Number.isFinite(value.position)) return;
  playbackSnapshot = value;
}
const controlPlayback = (action: "toggle" | "seek" | "volume", value?: number) => {
  if (hostOrigin === undefined) throw new Error("Folia settings are not connected to the player");
  if (action !== "toggle" && !Number.isFinite(value)) return;
  parent.postMessage({ type: "folia-community-playback-control", action, ...(value === undefined ? {} : { value }) }, hostOrigin);
};

function settingAccess(fields: readonly Field[], read: () => Values, write: (patch: Values) => void, listeners: Set<Dispose>) {
  const defaults = Object.fromEntries(fields.filter(field => field.defaultValue !== undefined).map(field => [field.key, field.defaultValue]));
  let previous: Values | undefined;
  let combined: Values = defaults;
  return {
    schema: fields,
    get() {
      const value = read();
      if (previous !== value) { previous = value; combined = { ...defaults, ...value }; }
      return combined;
    },
    set(patch: Values) {
      const checked: Values = {};
      for (const field of fields) {
        if (!(field.key in patch)) continue;
        const value = patch[field.key];
        if (field.type === "number" && typeof value === "number" && Number.isFinite(value)) checked[field.key] = Math.min(field.max ?? Infinity, Math.max(field.min ?? -Infinity, value));
        else if (field.type === "boolean" && typeof value === "boolean") checked[field.key] = value;
        else if (field.type === "select" && field.options?.some(option => option.value === value)) checked[field.key] = value;
        else if (field.type === "color" && typeof value === "string" && /^#[0-9a-f]{6}$/i.test(value)) checked[field.key] = value;
        else if (field.type === "text" && typeof value === "string") checked[field.key] = value;
      }
      if (Object.keys(checked).length) write(checked);
    },
    reset: () => write(defaults),
    onChange(listener: Dispose) { listeners.add(listener); return () => listeners.delete(listener); },
  };
}

async function activatePackage(entry: { packageId: string; id?: string; moduleUrl?: string }, read: () => Values, write: (patch: Values) => void) {
  const load = entry.moduleUrl ? () => import(/* @vite-ignore */ entry.moduleUrl!) : loaders[`../../community/${entry.packageId}/client.mjs`];
  if (!load) throw new Error(`Folia community package is missing: ${entry.packageId}`);
  const module = await load();
  let definition: Definition | undefined;
  const definitions: Definition[] = [];
  const changes = new Set<Dispose>();
  const disposers = new Set<Dispose>();
  const disposeRuntime = () => {
    changes.clear();
    for (const stop of disposers) { try { stop(); } catch (error) { console.warn("[Folia community] Dispose failed", error); } }
    disposers.clear();
  };
  const section = settingAccess([], () => ({ ai: false, prefetch: false }), noop, changes);
  const runtime = {
    host: { folium: { major: 1, minor: 10 }, folia: "0.8.2" },
    env: { context: "preview" },
    log: { info: console.info, warn: console.warn, error: console.error },
    theme: FOLIUM_THEME_HELPERS,
    lyrics: { ...FOLIUM_LYRICS_HELPERS, getLines: () => playbackSnapshot.lines },
    playback: {
      getState: () => playbackSnapshot,
      toggle: () => controlPlayback("toggle"),
      seekToLyricTime: (seconds: number) => controlPlayback("seek", Math.max(0, seconds)),
      setVolume: (volume: number) => controlPlayback("volume", Math.max(0, Math.min(1, volume))),
    },
    registries: {
      visualizers: { register(value: Definition) {
        definitions.push(value);
        if (value.id === entry.id) definition = value;
        return { id: `mod:${entry.packageId}:${value.id}`, settings: settingAccess(value.settings || [], read, write, changes), unregister: noop };
      } },
      settingsSections: { register: () => ({ settings: section, unregister: noop }) },
      commands: { register: () => ({ unregister: noop }) },
    },
    // Renderer-only styles keep their optional AI director disabled until a
    // host with an account/secret service explicitly configures that feature.
    storage: { get: async () => null, set: async () => {} },
    secrets: { get: async () => null, subscribe: () => noop },
    events: { on: () => noop },
    experimental: { "ponder.targets": { register: () => ({ unregister: noop }) } },
    onDispose(dispose: Dispose) { disposers.add(dispose); },
  };
  try {
    const dispose = await module.default(runtime);
    if (typeof dispose === "function") disposers.add(dispose as Dispose);
    if (entry.id && !definition) throw new Error(`Folia package did not register ${entry.id}`);
  } catch (error) { disposeRuntime(); throw error; }
  return {
    definition: definition!,
    definitions,
    notify: () => { for (const listener of changes) listener(); },
    dispose: disposeRuntime,
  };
}

async function activate(mode: string, read: () => Values, write: (patch: Values) => void) {
  const entry = getCommunityEntry(mode);
  if (!entry) throw new Error(`Unknown Folia community style: ${mode}`);
  return activatePackage(entry, read, write);
}

export async function inspectCommunityPackage(input: { packageId: string; name: string; version: string; moduleUrl: string; origin?: string; hash?: string }): Promise<CommunityEntry[]> {
  if (!/^[a-z0-9][a-z0-9._-]*$/i.test(input.packageId)) throw new Error("Invalid Folia package id");
  const moduleUrl = packageModuleUrl(input.moduleUrl);
  const runtime = await activatePackage({ packageId: input.packageId, moduleUrl }, () => ({}), noop);
  try {
    return runtime.definitions.map(definition => ({
      mode: `mod:${input.packageId}:${definition.id}`, label: text(definition.label) || input.name,
      packageId: input.packageId, id: definition.id, version: input.version, origin: input.origin, hash: input.hash,
      defaults: Object.fromEntries((definition.settings || []).filter(field => field.defaultValue !== undefined).map(field => [field.key, field.defaultValue])),
      fields: definition.settings || [], hostLayers: definition.hostLayers || { background: true, subtitles: true }, moduleUrl: input.moduleUrl,
    }));
  } finally { runtime.dispose(); }
}

function mountScope(element: HTMLElement, base: any, report: (error: unknown) => void) {
  let active = true;
  let frame = 0;
  const owned = new Set<Dispose>();
  const frames = new Set<(timestamp: number) => void>();
  const changes = new Set<Dispose>();
  const safely = (callback: (...args: any[]) => void) => (...args: any[]) => { if (active) { try { callback(...args); } catch (error) { report(error); } } };
  const own = (stop: Dispose) => { owned.add(stop); return () => { if (owned.delete(stop)) stop(); }; };
  const subscribe = (listener: Dispose) => {
    if (!active) return noop;
    const checked = safely(listener);
    changes.add(checked);
    const unsubscribe = base.subscribe(checked);
    return own(() => { changes.delete(checked); unsubscribe(); });
  };
  const timeOn = (eventOrListener: string | ((seconds: number) => void), listener?: (seconds: number) => void) => {
    const callback = typeof eventOrListener === "function" ? eventOrListener : listener;
    return active && callback && base.lyricTime ? own(base.lyricTime.on(safely(callback))) : noop;
  };
  const tick = (timestamp: number) => {
    frame = 0;
    if (!active) return;
    for (const listener of [...frames]) if (frames.has(listener)) safely(listener)(timestamp);
    if (frames.size && active) frame = requestAnimationFrame(tick);
  };
  const context = {
    ...base,
    onChange: subscribe,
    subscribe,
    ...(base.lyricTime ? { lyricTime: { get: base.lyricTime.get, on: timeOn }, currentTime: { get: base.lyricTime.get, on: timeOn } } : {}),
    onLyricTime: (listener: (seconds: number) => void) => timeOn(listener),
    onFrame(listener: (timestamp: number) => void) {
      if (!active) return noop;
      frames.add(listener);
      if (!frame) frame = requestAnimationFrame(tick);
      return own(() => { frames.delete(listener); if (!frames.size && frame) { cancelAnimationFrame(frame); frame = 0; } });
    },
    onResize(listener: (size: { width: number; height: number }) => void) {
      if (!active) return noop;
      const update = safely(() => listener({ width: element.clientWidth, height: element.clientHeight }));
      const observer = new ResizeObserver(update);
      observer.observe(element);
      queueMicrotask(update);
      return own(() => observer.disconnect());
    },
    every(ms: number, listener: Dispose) {
      if (!active) return noop;
      const timer = setInterval(safely(listener), Math.min(2147483647, Math.max(16, ms)));
      return own(() => clearInterval(timer));
    },
    onDispose(dispose: Dispose) { if (active) owned.add(dispose); else dispose(); },
  };
  return { context, notify() { for (const listener of [...changes]) if (changes.has(listener)) listener(); }, dispose() {
    if (!active) return;
    active = false;
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    frames.clear();
    changes.clear();
    for (const stop of [...owned]) { try { stop(); } catch (error) { console.warn("[Folia community] Subscription cleanup failed", error); } }
    owned.clear();
  } };
}

export function CommunityVisualizer({ mode, props, tuning }: { mode: string; props: VisualizerSharedProps; tuning?: Values }) {
  const moduleUrl = getCommunityEntry(mode)?.moduleUrl;
  const element = useRef<HTMLDivElement>(null);
  const values = useRef<Values>(tuning || getCommunityDefaults(mode));
  values.current = tuning || getCommunityDefaults(mode);
  const updateTuning = useRef(props.onVisualizerTuningChange);
  updateTuning.current = props.onVisualizerTuningChange;
  const notify = useRef<Dispose>(noop);
  const [error, setError] = useState("");
  const base = useFoliumStageContext({
    lines: props.lines, currentTime: props.currentTime, duration: props.duration ?? 0,
    currentLineIndex: props.currentLineIndex, paused: Boolean(props.paused), theme: props.theme,
    isDaylight: Boolean(props.isDaylight), songTitle: props.songTitle ?? null,
    songArtist: props.songArtist ?? null, songAlbum: props.songAlbum ?? null,
    staticMode: Boolean(props.staticMode), seed: props.seed, isPreview: Boolean(props.isPreviewMode),
    coverUrl: props.coverUrl ?? null, subtitleTheme: props.subtitleTheme,
    display: props, surface: { transparent: Boolean(props.background?.transparent), hostBackground: !props.background?.transparent },
    settings: null, audio: { audioPower: props.audioPower, audioBands: props.audioBands },
  });
  const settings = useMemo(() => settingAccess(getCommunityEntry(mode)?.fields || [], () => values.current,
    patch => updateTuning.current?.(patch), new Set()), [mode]);
  const context = useMemo(() => ({ ...base, getSettings: settings.get }), [base, settings]);
  useLayoutEffect(() => {
    const target = element.current!;
    let cancelled = false;
    let scope: ReturnType<typeof mountScope> | undefined;
    let runtime: Awaited<ReturnType<typeof activate>> | undefined;
    let unmount: void | Dispose;
    let failed = false;
    const cleanup = () => {
      notify.current = noop;
      const stop = unmount;
      unmount = undefined;
      try { if (typeof stop === "function") stop(); } catch (problem) { console.warn("[Folia community] Stage cleanup failed", problem); }
      scope?.dispose();
      runtime?.dispose();
      target.replaceChildren();
    };
    setError("");
    target.dataset.communityState = "loading";
    const fail = (problem: unknown) => {
      if (cancelled || failed) return;
      failed = true;
      cleanup();
      const message = problem instanceof Error ? problem.message : String(problem);
      console.error(`[Folia community] ${mode}`, problem);
      target.dataset.communityState = "error";
      setError(message);
    };
    void activate(mode, () => values.current, patch => updateTuning.current?.(patch)).then(async loaded => {
      if (cancelled) { loaded.dispose(); return; }
      runtime = loaded;
      scope = mountScope(target, context, fail);
      notify.current = () => { loaded.notify(); scope?.notify(); };
      const mounting = loaded.definition.mount(target, scope.context);
      // Establish nested iframe dimensions before its original script samples glyphs.
      target.getBoundingClientRect();
      const result = await mounting;
      if (cancelled || failed) { if (typeof result === "function") result(); return; }
      unmount = result;
      target.dataset.communityState = "ready";
    }).catch(fail);
    return () => {
      cancelled = true;
      cleanup();
    };
  }, [mode, context, moduleUrl]);
  useEffect(() => { notify.current(); }, [tuning]);
  return <><div ref={element} className="absolute inset-0" style={{ minWidth: 1, minHeight: 1 }} data-folia-community={mode} />{error && <div role="alert" style={{ position: "absolute", left: 12, bottom: 12, color: "#fda4af", fontSize: 13 }}>{error}</div>}</>;
}

export function CommunitySettings({ mode, value, onChange, theme }: { mode: string; value?: Values; onChange: (value: Values) => void; theme?: Theme; [key: string]: unknown }) {
  const entry = getCommunityEntry(mode);
  const values = { ...getCommunityDefaults(mode), ...value };
  const current = useRef({ values, onChange, theme });
  current.current = { values, onChange, theme };
  const element = useRef<HTMLDivElement>(null);
  const notify = useRef<Dispose>(noop);
  const [nativePanel, setNativePanel] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    const target = element.current;
    if (!target || !getCommunityEntry(mode)) return;
    let cancelled = false;
    let scope: ReturnType<typeof mountScope> | undefined;
    let runtime: Awaited<ReturnType<typeof activate>> | undefined;
    let unmount: void | Dispose;
    let failed = false;
    const cleanup = () => {
      notify.current = noop;
      const stop = unmount;
      unmount = undefined;
      try { if (typeof stop === "function") stop(); } catch (problem) { console.warn("[Folia community] Settings cleanup failed", problem); }
      scope?.dispose();
      runtime?.dispose();
      target.replaceChildren();
    };
    const fail = (problem: unknown) => {
      if (cancelled || failed) return;
      failed = true;
      cleanup();
      setError(problem instanceof Error ? problem.message : String(problem));
    };
    setNativePanel(false);
    setError("");
    void activate(mode, () => current.current.values, patch => current.current.onChange({ ...current.current.values, ...patch })).then(async loaded => {
      if (cancelled) { loaded.dispose(); return; }
      runtime = loaded;
      if (!loaded.definition.settingsPanel) return;
      const changes = new Set<Dispose>();
      const settings = settingAccess(loaded.definition.settings || [], () => current.current.values,
        patch => current.current.onChange({ ...current.current.values, ...patch }), changes);
      scope = mountScope(target, { locale: "zh-CN", settings, getTheme: () => toFoliumTheme(current.current.theme, false), subscribe: () => noop }, fail);
      notify.current = () => { loaded.notify(); scope?.notify(); for (const listener of changes) listener(); };
      const result = await loaded.definition.settingsPanel(target, scope.context);
      if (cancelled || failed) { if (typeof result === "function") result(); return; }
      unmount = result;
      setNativePanel(true);
    }).catch(fail);
    return () => { cancelled = true; cleanup(); };
  }, [mode, entry?.moduleUrl]);
  useEffect(() => { notify.current(); }, [value, theme]);
  if (!entry) return null;
  const change = (key: string, next: unknown) => onChange({ ...values, [key]: next });
  return <div data-folia-community-settings={mode} style={{ display: "grid", gap: 12 }}>
    <div ref={element} />
    {error && <p role="alert" style={{ color: "#fda4af" }}>{error}</p>}
    {!nativePanel && entry.fields.filter(field => field.key !== "editorHint").map(raw => {
      const field = raw as Field;
      const label = text(field.label) || field.key;
      const current = values[field.key];
      return <label key={field.key} style={{ display: "grid", gap: 5, fontSize: 13 }} title={text(field.description)}>
        <span>{label}{field.type === "number" ? `: ${Number(current ?? field.min ?? 0)}` : ""}</span>
        {field.type === "boolean" ? <input type="checkbox" checked={current === true} onChange={event => change(field.key, event.target.checked)} />
          : field.type === "select" ? <select value={String(current ?? "")} onChange={event => change(field.key, event.target.value)}>{field.options?.map(option => <option key={option.value} value={option.value}>{text(option.label) || option.value}</option>)}</select>
          : field.type === "number" ? <input type="range" min={field.min} max={field.max} step={field.step ?? 0.01} value={Number(current ?? field.min ?? 0)} onChange={event => change(field.key, Number(event.target.value))} />
          : <input type={field.type === "color" ? "color" : "text"} value={String(current ?? "")} onChange={event => change(field.key, event.target.value)} />}
      </label>;
    })}
    <small style={{ opacity: 0.6 }}>{entry.packageId} · {entry.version}</small>
  </div>;
}
