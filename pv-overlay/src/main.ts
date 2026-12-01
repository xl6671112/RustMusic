import { PVEngine } from "../upstream/src/engine/PVEngine";
import type { ColorPalette, TemplateConfig } from "../upstream/src/types/engine";
import { catalog, resolveTemplate } from "./templates";
import { applyPalette } from "./applyPalette";
import "./style.css";

type Lyric = { timeMs: number | null; text: string; words?: { startMs: number; endMs: number; text: string }[] };
type PvSettings = { template?: string; palette?: Partial<ColorPalette>; font?: string; speed?: number; background?: boolean };
type Settings = { canvasOrientation?: "landscape" | "portrait"; preset?: string; pv?: PvSettings; font?: string; fontFile?: string; motion?: boolean; lyricTimeline?: string };
type State = { canvasEnabled?: boolean; trackKey?: string; durationMs?: number; positionMs?: number; lyricOffsetMs?: number; playbackRate?: number; playing?: boolean; lyrics?: { synced?: boolean; lines?: Lyric[] }; settings?: Settings };

const stage = document.getElementById("pv-stage")!;
const errorLabel = document.getElementById("pv-error")!;
const engine = new PVEngine();
let renderWidth = 1280, renderHeight = 720;
function fitStage() {
  stage.style.width = `${renderWidth}px`;
  stage.style.height = `${renderHeight}px`;
  stage.style.setProperty("--pv-scale", String(Math.min(innerWidth / renderWidth, innerHeight / renderHeight)));
}
const canvasId = /^\/canvas\/([a-zA-Z0-9-]+)\/?$/.exec(location.pathname)?.[1]
  ?? new URLSearchParams(location.search).get("canvas");
let state: State = {}, preview: Settings | null = null;
let settingsSignature = "", lyricsSignature = "", receivedAt = 0, stopped = false;
let loadedFont = "", fontGeneration = 0, error = "", fontError = "";
let importedFace: FontFace | null = null;

function fail(message: string) {
  error = message;
  errorLabel.textContent = message || fontError;
  errorLabel.hidden = !errorLabel.textContent;
}
function timeAt(now: number) {
  const rate = Number(state.playbackRate) > 0 ? Number(state.playbackRate) : 1;
  const elapsed = state.playing ? Math.min(500, Math.max(0, now - receivedAt)) * rate : 0;
  const position = (Number(state.positionMs) || 0) + elapsed;
  const bounded = Number(state.durationMs) > 0 ? Math.min(position, Number(state.durationMs)) : position;
  return Math.max(0, bounded + (Number(state.lyricOffsetMs) || 0)) / 1000;
}
function timeline(input: State, settings: Settings) {
  const lines = (input.lyrics?.lines ?? []).filter(line => line && typeof line.text === "string");
  const duration = Math.max(1, Number(input.durationMs) || 0);
  const split = settings.lyricTimeline === "split" || !input.lyrics?.synced || lines.some(line => line.timeMs == null);
  const timed = lines.map((line, index) => ({
    text: line.text,
    startMs: split ? index * duration / lines.length : Math.max(0, Number(line.timeMs) || 0),
    words: line.words,
  })).sort((a, b) => a.startMs - b.startMs);
  return timed.map((line, index) => ({
    text: line.text,
    startMs: line.startMs,
    endMs: timed[index + 1]?.startMs ?? Math.max(duration, line.startMs + 1, ...(line.words ?? []).map(word => word.endMs)),
  }));
}
async function importFont(settings: Settings) {
  const file = /^[a-f0-9]{64}\.(ttf|otf|woff2?)$/i.test(settings.fontFile ?? "") ? settings.fontFile! : "";
  if (file === loadedFont) return;
  loadedFont = file;
  const generation = ++fontGeneration;
  fontError = "";
  fail(error);
  if (importedFace) { document.fonts.delete(importedFace); importedFace = null; }
  if (!file) return;
  try {
    const font = new FontFace(`RustMusic-${file.split(".")[0]}`, `url("/fonts/${file}")`);
    await font.load();
    if (generation !== fontGeneration) return;
    document.fonts.add(font);
    importedFace = font;
    settingsSignature = "";
    apply(state);
  } catch (reason) {
    if (generation !== fontGeneration) return;
    fontError = `歌词字体加载失败：${String(reason)}`;
    fail(error);
  }
}
function apply(next: State) {
  state = next;
  const settings = preview ?? next.settings ?? {};
  const portrait = settings.canvasOrientation === "portrait", exporting = location.pathname.startsWith("/video-export/");
  const width = exporting ? innerWidth : portrait ? 720 : 1280, height = exporting ? innerHeight : portrait ? 1280 : 720;
  if (renderWidth !== width || renderHeight !== height) {
    renderWidth = width; renderHeight = height;
    engine.setViewportSize(width, height);
    fitStage();
  }
  stage.dataset.canvasOrientation = portrait ? "portrait" : "landscape";
  const pv = settings.pv ?? {};
  const hasLyrics = next.lyrics?.lines?.some(line => line.text?.trim());
  stage.hidden = next.canvasEnabled === false || !hasLyrics;
  const signature = JSON.stringify([settings.pv, settings.font, settings.fontFile, settings.motion]);
  if (settingsSignature !== signature) {
    settingsSignature = signature;
    const original = resolveTemplate(pv.template);
    const template: TemplateConfig = structuredClone(original);
    applyPalette(template, pv.palette);
    const imported = importedFace && loadedFont === settings.fontFile;
    const font = imported ? `RustMusic-${settings.fontFile!.split(".")[0]}` : pv.font || settings.font || original.fontFamily;
    engine.fontFamily = font || null;
    if (typeof pv.speed === "number") template.animationSpeed = Math.max(0.1, Math.min(4, pv.speed));
    if (settings.motion === false) { template.animationSpeed = 0; template.motionIntensity = 0; }
    engine.loadTemplate(template);
    engine.canvasColor = template.palette.background;
    engine.alphaMode = pv.background !== true;
    void importFont(settings);
  }
  const nextLyrics = JSON.stringify([next.trackKey, next.durationMs, next.lyrics, settings.lyricTimeline]);
  if (nextLyrics !== lyricsSignature) {
    lyricsSignature = nextLyrics;
    const entries = timeline(next, settings);
    engine.setSrtTimeline(entries.length ? entries : [{ startMs: 0, endMs: Number.MAX_SAFE_INTEGER, text: "" }]);
  }
  engine.seek(timeAt(performance.now()));
  engine.canvas.dataset.template = pv.template || catalog[0].id;
  engine.canvas.dataset.transparent = String(pv.background !== true);
}
async function poll() {
  if (stopped) return;
  try {
    const response = await fetch("/state" + (canvasId ? "?canvas=" + encodeURIComponent(canvasId) : ""), { cache: "no-store", signal: AbortSignal.timeout(2500) });
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    const next: State = await response.json();
    if (canvasId && (next.canvasEnabled === false || !preview && next.settings?.preset !== "pv-tool")) {
      location.replace("/canvas/" + encodeURIComponent(canvasId));
      return;
    }
    if (!preview && /^\/lyrics\/?$/.test(location.pathname) && next.settings?.preset !== "pv-tool") { location.reload(); return; }
    receivedAt = performance.now();
    apply(next);
    fail("");
  } catch (reason) { fail(`歌词连接失败：${String(reason)}`); }
  finally { if (!stopped) setTimeout(poll, 100); }
}
function frame(now: number) {
  if (stopped) return;
  const target = timeAt(now);
  const playing = state.playing && now - receivedAt <= 500 && state.canvasEnabled !== false;
  if (playing && engine.paused) engine.resume();
  if (!playing && !engine.paused) engine.pause();
  if (!playing || Math.abs(engine.playbackTime - target) > 0.025) engine.seek(target);
  engine.canvas.dataset.time = target.toFixed(3);
  requestAnimationFrame(frame);
}
async function start() {
  fitStage();
  addEventListener("resize", fitStage);
  await engine.init(stage, { fixedWidth: 1280, fixedHeight: 720 });
  engine.obsMode = true;
  engine.loopMode = false;
  engine.setPerformanceMaxDpr(1);
  engine.pause();
  addEventListener("message", event => {
    if (event.source !== parent || event.data?.type !== "obs-preview-settings" || !event.data.settings) return;
    preview = event.data.settings;
    apply(state);
  });
  addEventListener("pagehide", () => { stopped = true; removeEventListener("resize", fitStage); engine.destroy(); });
  Object.defineProperty(window, "rustMusicPv", { value: {
    catalog,
    get state() { return state; },
    get engine() { return engine; },
    get error() { return error || fontError; },
    get ready() { return !!lyricsSignature; },
  } });
  requestAnimationFrame(frame);
  void poll();
}
void start().catch(reason => fail(`歌词渲染失败：${String(reason)}`));
