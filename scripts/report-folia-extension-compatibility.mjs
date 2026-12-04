import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const directory = path.join(root, 'outputs/folia-capability-audit');
const audit = JSON.parse(await readFile(path.join(directory, 'capabilities.json'), 'utf8'));
const unavailableEvents = new Set(['account.changed', 'lyrics.transform', 'playback.beforePlay', 'playback.failed', 'visualizer.modeChanged']);
const unavailableServices = new Set(['lyrics.refresh']);
const serviceUnavailable = value => /^(account|omni|visualizer)\./.test(value) || unavailableServices.has(value);
const uses = (field, predicate) => Object.fromEntries([...new Set(audit.mods.flatMap(mod => mod[field] || []))].filter(predicate).sort().map(value => [value, audit.mods.filter(mod => mod[field]?.includes(value)).map(mod => mod.id)]));
const report = {
  createdAt: new Date().toISOString(), count: audit.count,
  note: 'Static source references identify affected modules, not proof that every conditional code path fails. Original Folium 1 aliases, permissions and lifetimes remain active. Visualizer/background/tuning entries have real original previews and settings in Community; persisting them to existing lyric outputs remains a separate integration.',
  registries: { supported: ['visualizers', 'backgrounds', 'tunings', 'stageLayers', 'progressButtons', 'progressLayers', 'homeTabs', 'playerPanelTabs', 'settingsSections', 'commands', 'styles'], legacyAliases: { controlButtons: 'progressButtons' } },
  unavailableEvents: uses('events', value => unavailableEvents.has(value)),
  unavailableServices: uses('services', serviceUnavailable),
  unavailableExperimental: uses('experimental', () => true),
  newerManifest: audit.mods.filter(mod => mod.folium > 1).map(mod => ({ id: mod.id, folium: mod.folium, version: mod.version })),
  parseErrors: audit.mods.filter(mod => mod.parseErrors.length).map(mod => ({ id: mod.id, errors: mod.parseErrors })),
};
const target = path.join(directory, 'compatibility.json');
await writeFile(target, `${JSON.stringify(report, null, 2)}\n`);
console.log(JSON.stringify({ report: target, registries: report.registries.supported.length, unavailableEvents: Object.keys(report.unavailableEvents).length, unavailableServices: Object.keys(report.unavailableServices).length, newerManifest: report.newerManifest, parseErrors: report.parseErrors.length }));
