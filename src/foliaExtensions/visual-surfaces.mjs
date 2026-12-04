import React from '../../folia-overlay/node_modules/react/index.js';
import { visualizersRegistry } from '../../_third_party/folia-web/src/mods/folium/registries/visualizers.tsx';
import { backgroundsRegistry } from '../../_third_party/folia-web/src/mods/folium/registries/backgrounds.tsx';
import { tuningsRegistry } from '../../_third_party/folia-web/src/mods/folium/registries/tunings.tsx';
import { getVisualizerRegistryEntry } from '../../_third_party/folia-web/src/components/visualizer/registry.tsx';
import { getVisualizerBackgroundRegistryEntry } from '../../_third_party/folia-web/src/components/visualizer/backgrounds/registry.tsx';
import { FoliumSettingsCard } from '../../_third_party/folia-web/src/mods/params/FoliumSettingsCard.tsx';
import { foliumMountName } from '../../_third_party/folia-web/src/mods/folium/kinds.ts';

export const visualSurfaceRegistries = { visualizers: visualizersRegistry, backgrounds: backgroundsRegistry, tunings: tuningsRegistry };
const label = (value, fallback) => typeof value === 'string' ? value : value?.['zh-CN'] || value?.en || Object.values(value || {}).find(text => typeof text === 'string') || fallback;

export function listVisualSurfaces() {
  return Object.entries(visualSurfaceRegistries).flatMap(([kind, registry]) => registry.list().map(entry => ({
    kind, id: entry.id, modId: entry.modId, label: label(entry.def.def.label, entry.name),
  })));
}

function VisualSurface({ kind, id, props }) {
  const entry = visualSurfaceRegistries[kind]?.get(id);
  if (!entry) throw new Error('Extension visual surface is no longer registered');
  const settingsProps = { theme: props.theme, isDaylight: !!props.isDaylight, t: key => key };
  let rendered, settings;
  if (kind === 'tunings') {
    rendered = getVisualizerRegistryEntry(entry.def.target).render(props);
    settings = React.createElement(FoliumSettingsCard, {
      ...settingsProps, modId: entry.modId, where: `tuning ${id}`, entryKind: foliumMountName('tunings', 'settings'),
      entryId: id, title: entry.def.def.label, fallbackTitle: id, access: entry.def.access,
    });
  } else {
    const renderer = kind === 'visualizers' ? getVisualizerRegistryEntry(entry.def.mode) : getVisualizerBackgroundRegistryEntry(entry.def.mode);
    rendered = renderer.render(kind === 'backgrounds' ? { ...props, config: { ...props.background, mode: entry.def.mode, transparent: false } } : props);
    settings = renderer.renderSettingsPanel?.(settingsProps);
  }
  return React.createElement('div', { style: { color: props.theme.primaryColor, backgroundColor: props.theme.backgroundColor, '--text-primary': props.theme.primaryColor, '--text-secondary': props.theme.secondaryColor } },
    React.createElement('div', { 'data-extension-visual-surface': `${kind}:${id}`, style: { position: 'relative', width: '100%', aspectRatio: '16 / 9', overflow: 'hidden' } },
      React.createElement(React.Suspense, { fallback: null }, rendered)),
    React.createElement(React.Suspense, { fallback: null }, settings));
}

export function renderVisualSurface(kind, id, props) {
  return React.createElement(VisualSurface, { key: `${kind}:${id}`, kind, id, props });
}
