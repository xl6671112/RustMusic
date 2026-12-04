import { createFoliumClientApi as createOriginalApi } from '../../_third_party/folia-web/src/mods/folium/api.ts';
export * from '../../_third_party/folia-web/src/mods/folium/api.ts';

const supportedRegistries = new Set(['homeTabs', 'playerPanelTabs', 'commands', 'settingsSections', 'styles', 'progressButtons', 'progressLayers', 'stageLayers', 'visualizers', 'backgrounds', 'tunings']);
const supportedEvents = new Set(['playback.songChanged', 'playback.stateChanged', 'playback.seeked', 'lyrics.loaded', 'app.viewChanged', 'theme.changed', 'playback.likeChanged', 'playback.volumeChanged', 'playback.loopModeChanged', 'playback.queueChanged', 'equalizer.changed']);

export function createFoliumClientApi(mod, options) {
  const original = createOriginalApi(mod, options);
  const registries = Object.fromEntries(Object.entries(original.registries).map(([name, registry]) => [name,
    supportedRegistries.has(name) ? registry : Object.freeze({ register() { throw new Error(`unsupported-in-rustmusic:registries.${name}`); } }),
  ]));
  return Object.freeze({ ...original, registries: Object.freeze(registries), events: Object.freeze({
    on(type, ...args) {
      if (!supportedEvents.has(type)) throw new Error(`unsupported-in-rustmusic:events.${type}`);
      return original.events.on(type, ...args);
    },
  }) });
}
