import React from '../../folia-overlay/node_modules/react/index.js';
import { createRoot } from '../../folia-overlay/node_modules/react-dom/client.js';
import '../../folia-overlay/src/i18n.ts';
import { reconcileFoliumClients, onFoliumClientStarted, getFoliumClientStart } from '../../_third_party/folia-web/src/mods/runtime/clientLoader.ts';
import { listFoliumHostRegistries } from '../../_third_party/folia-web/src/mods/folium/api.ts';
import { registerFoliumHostActions } from '../../_third_party/folia-web/src/mods/folium/services.ts';
import { registerFoliumEqualizerSource } from '../../_third_party/folia-web/src/mods/folium/equalizer/service.ts';
import { homeTabsRegistry, useFoliumHomeTabStore } from '../../_third_party/folia-web/src/mods/folium/registries/homeTabs.ts';
import { playerPanelTabsRegistry } from '../../_third_party/folia-web/src/mods/folium/registries/playerPanelTabs.tsx';
import { commandsRegistry } from '../../_third_party/folia-web/src/mods/folium/registries/commands.ts';
import { settingsSectionsRegistry } from '../../_third_party/folia-web/src/mods/folium/registries/settingsSections.tsx';
import { progressButtonsRegistry, progressLayersRegistry, FoliumProgressButtons, FoliumProgressLayers } from '../../_third_party/folia-web/src/mods/folium/registries/progress.tsx';
import { stageLayersRegistry } from '../../_third_party/folia-web/src/mods/folium/registries/stageLayers.tsx';
import { useFoliumStageContext } from '../../_third_party/folia-web/src/mods/folium/registries/stageContext.ts';
import { motionValue } from '../../folia-overlay/node_modules/framer-motion/dist/es/index.mjs';
import { FoliumSettingsCard } from '../../_third_party/folia-web/src/mods/params/FoliumSettingsCard.tsx';
import FoliumCommandSurfaceView from '../../_third_party/folia-web/src/mods/folium/registries/FoliumCommandSurfaceView.tsx';
import { FoliumMountHost } from '../../_third_party/folia-web/src/mods/runtime/FoliumMountHost.tsx';
import { useFoliumStatusStore } from '../../_third_party/folia-web/src/mods/runtime/status.ts';
import { emitFoliumEvent, emitFoliumEventPerMod } from '../../_third_party/folia-web/src/mods/folium/events.ts';
import { toFoliumLines } from '../../_third_party/folia-web/src/mods/folium/dto.ts';
import { foliumMountName } from '../../_third_party/folia-web/src/mods/folium/kinds.ts';
import { visualSurfaceRegistries, renderVisualSurface } from './visual-surfaces.mjs';
import './runtime.css';

const registries = { homeTabs: homeTabsRegistry, playerPanelTabs: playerPanelTabsRegistry, commands: commandsRegistry, settingsSections: settingsSectionsRegistry, ...visualSurfaceRegistries };
const methods = ['listMods', 'setModEnabled', 'reloadMods', 'invokeModRpc', 'invokeModStorage', 'invokeModSecrets', 'invokeModNetFetch', 'invokeModPickFile', 'invokeModRestoreFile', 'invokeModReleaseFile', 'pushRuntimeSnapshot', 'cancelExport', 'getFfmpegStatus', 'openModsDirectory', 'installModFromZip', 'getModStorageUsage', 'clearModCache', 'getModCallStats', 'reportModsStartSettled', 'reportModsStartAlive'];
const notifications = { onModsStateChanged: 'folia-mods:state-changed', onExportProgress: 'folia-mods:export-progress', onModLog: 'folia-mods:log', onModRpcMessage: 'folia-mods:rpc-message', onModSecretChanged: 'folia-mods:secret-changed' };
let host = null;
let lyricClock;
let previousElectron;
const releases = [];
const mounts = new Set();
const audio = { audioPower: motionValue(0), audioBands: Object.fromEntries(['bass', 'lowMid', 'mid', 'vocal', 'treble'].map(name => [name, motionValue(0)])) };
audio.audioBands.spectrum = motionValue(new Uint8Array(36));
let audioUsers = 0;
let releaseAudio;
function acquireAudio() {
  audioUsers++;
  if (audioUsers === 1) {
    const ranges = [[20, 150], [150, 400], [400, 1200], [1000, 3500], [3500, Infinity]];
    const spectra = [new Uint8Array(36), new Uint8Array(36)];
    let spectrumIndex = 0;
    const apply = frame => {
      audio.audioPower.set(frame.level);
      Object.keys(audio.audioBands).filter(key => key !== 'spectrum').forEach((key, index) => {
        let sum = 0, count = 0;
        for (let bin = 0; bin < frame.bands.length; bin++) {
          const hz = 40 * (15000 / 40) ** ((bin + .5) / 36);
          if (hz >= ranges[index][0] && hz < ranges[index][1]) { sum += frame.bands[bin]; count++; }
        }
        audio.audioBands[key].set(count ? sum / count : 0);
      });
      const spectrum = spectra[spectrumIndex ^= 1];
      for (let index = 0; index < spectrum.length; index++) spectrum[index] = Math.round(Math.min(1, Math.max(0, frame.bands[index] || 0)) * 255);
      audio.audioBands.spectrum.set(spectrum);
    };
    const releaseWanted = host.stage.acquire(), off = host.stage.subscribeAudio(apply);
    const latest = host.stage.getAudio();
    apply(latest.age < 500 ? latest.frame : { level: 0, bands: [] });
    releaseAudio = () => { off(); releaseWanted(); apply({ level: 0, bands: [] }); };
  }
  let active = true;
  return () => { if (!active) return; active = false; if (--audioUsers === 0) { releaseAudio?.(); releaseAudio = undefined; } };
}
const label = (value, fallback) => typeof value === 'string' ? value : value?.['zh-CN'] || value?.zh || value?.en || Object.values(value || {}).find(v => typeof v === 'string') || fallback;

export function init(options) {
  if (host) throw new Error('Folia extension runtime already initialized');
  host = options;
  previousElectron = window.electron;
  const mods = Object.fromEntries(methods.map(method => [method, (...params) => options.call(method, params)]));
  Object.assign(mods, Object.fromEntries(Object.entries(notifications).map(([name, channel]) => [name, listener => options.subscribe(channel, listener)])));
  window.electron = { ...previousElectron, mods: Object.freeze(mods) };
  registerFoliumHostActions(options.actions);
  registerFoliumEqualizerSource(options.equalizerSource);
  lyricClock = motionValue(options.stage.currentTime.get());
  releases.push(options.stage.currentTime.on('change', value => lyricClock.set(value)));
  releases.push(useFoliumHomeTabStore.subscribe((state, previous) => {
    if (state.activeId && state.activeId !== previous.activeId) options.openSurface('homeTabs', state.activeId);
  }));
}

export const reconcile = mods => reconcileFoliumClients(mods.filter(mod => mod.enabled && mod.status === 'loaded'), 'main');
export const emit = (name, value) => emitFoliumEvent(name, value);
export const emitQueueChanged = (value, writer) => emitFoliumEventPerMod('playback.queueChanged', modId => ({ ...value, byThisMod: modId === writer }));

export function listSurfaces() {
  return Object.entries(registries).flatMap(([kind, registry]) => registry.list().map(entry => ({
    kind, id: entry.id, modId: entry.modId, label: label(entry.def.def?.label || entry.def.label, entry.name),
  })));
}

export function listSlots() {
  return [...new Set([...progressButtonsRegistry.list().map(entry => entry.def.slot), ...stageLayersRegistry.list().map(entry => entry.def.slot)]), ...(progressLayersRegistry.list().length ? ['progress.track'] : [])];
}

function StageLayer({ entry }) {
  const props = host.stage.getSnapshot();
  const ctx = useFoliumStageContext({ ...props, currentTime: lyricClock, isPreview: false, display: props, surface: { transparent: false, hostBackground: true }, audio, settings: null });
  return React.createElement(FoliumMountHost, { modId: entry.modId, where: `stage layer ${entry.id}`, entryKind: foliumMountName('stageLayers', 'stageLayer'), entryId: entry.id, mount: entry.def.mount, ctx, shadow: true, theme: props.theme, className: 'absolute inset-0', pointerEvents: entry.def.interactive ? 'auto' : 'none' });
}

export function mountSlot(container, slot) {
  if (!host) throw new Error('Folia extension runtime unavailable');
  const root = createRoot(container);
  const isStage = slot === 'app.overlay' || slot.startsWith('player.stage.');
  const stopAudio = isStage ? acquireAudio() : () => {};
  const render = () => root.render(isStage ? React.createElement(React.Fragment, null, ...stageLayersRegistry.list().filter(entry => entry.def.slot === slot).sort((a, b) => (a.def.order ?? 500) - (b.def.order ?? 500)).map(entry => React.createElement(StageLayer, { key: entry.id, entry }))) : React.createElement(slot === 'progress.track' ? FoliumProgressLayers : FoliumProgressButtons, { slot, ctx: host.progress }));
  render();
  const off = [progressButtonsRegistry.subscribe(render), progressLayersRegistry.subscribe(render), stageLayersRegistry.subscribe(render), host.context.subscribe(render), ...(isStage ? [host.stage.subscribe(render)] : [])];
  let disposed = false;
  const release = () => {
    if (disposed) return;
    disposed = true;
    off.forEach(unsubscribe => unsubscribe());
    root.unmount();
    stopAudio();
    mounts.delete(release);
  };
  mounts.add(release);
  return release;
}

export function getIssues() {
  return Object.entries(useFoliumStatusStore.getState().issues).flatMap(([modId, issues]) => issues.map(issue => ({ modId, where: issue.where, message: issue.message, count: issue.count })));
}

export const getStart = getFoliumClientStart;
export const projectLines = toFoliumLines;

export function subscribe(listener) {
  const off = [...listFoliumHostRegistries().map(registry => registry.subscribe(listener)), useFoliumStatusStore.subscribe(listener), onFoliumClientStarted(listener)];
  return () => off.forEach(release => release());
}

export function mountSurface(container, kind, id) {
  if (!host) throw new Error('Folia extension runtime unavailable');
  if (!registries[kind]?.get(id)) throw new Error('Extension surface is no longer registered');
  const root = createRoot(container);
  const context = host.context;
  const isVisual = !!visualSurfaceRegistries[kind];
  const stopAudio = isVisual ? acquireAudio() : () => {};
  function View() {
    const entry = registries[kind]?.get(id);
    if (!entry) return null;
    const theme = context.getTheme();
    if (isVisual) return renderVisualSurface(kind, id, { ...host.stage.getSnapshot(), ...audio, currentTime: lyricClock });
    if (kind === 'commands') return React.createElement(FoliumCommandSurfaceView, { commandId: id, theme, isDaylight: theme.isDaylight, close: host.closeSurface });
    if (kind === 'settingsSections') return React.createElement(FoliumSettingsCard, { modId: entry.modId, where: `settings section ${id}`, entryKind: foliumMountName('settingsSections', 'settings'), entryId: id, title: entry.def.def.label, fallbackTitle: id, access: entry.def.access, customPanel: entry.def.def.settingsPanel, theme, isDaylight: theme.isDaylight });
    return React.createElement(FoliumMountHost, { modId: entry.modId, where: `${kind} ${id}`, entryKind: kind === 'homeTabs' ? 'home-tab' : 'panel-tab', entryId: id, mount: entry.def.mount, ctx: context, shadow: true, fill: true, theme, style: { minHeight: 360, height: '100%' } });
  }
  const render = () => root.render(React.createElement(View));
  render();
  const unobserve = context.subscribe(render);
  const unobserveRegistry = registries[kind].subscribe(render);
  const unobserveStage = isVisual ? host.stage.subscribe(render) : () => {};
  let disposed = false;
  const release = () => {
    if (disposed) return;
    disposed = true;
    unobserve();
    unobserveRegistry();
    unobserveStage();
    root.unmount();
    stopAudio();
    mounts.delete(release);
  };
  mounts.add(release);
  return release;
}

export async function dispose() {
  mounts.forEach(release => release());
  await reconcileFoliumClients([], 'main');
  releases.splice(0).forEach(release => release());
  registerFoliumHostActions(null);
  registerFoliumEqualizerSource(null);
  window.electron = previousElectron;
  host = null;
}
