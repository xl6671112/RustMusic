export type StudioOneChannel = {
  token: string;
  id: string | null;
  name: string | null;
  channelType: number | null;
  index: number | null;
  volume: number | null;
  maxVolume: number | null;
  mute: boolean | null;
  monitor: boolean | null;
  plugin: string | null;
  pluginEnabled: boolean | null;
};

type PresetTrack = {
  id: string | null;
  identity: string | null;
  name: string | null;
  channelType: number | null;
  index: number | null;
  volume: number | null;
  mute: boolean | null;
  monitor: boolean | null;
  plugins: { name: string; occurrence: number; slot: string | null; instance: string | null; enabled: boolean }[];
};

export type StudioOnePreset = { id: string; name: string; tracks: PresetTrack[] };
export const STUDIO_ONE_PRESETS_KEY = "studioOne.trackPresets";
export const presetShortcutKey = (id: string) => `preset:${id}`;

export function studioOneGroupKey(channel: StudioOneChannel) {
  if (channel.id) return `id:${channel.id}`;
  if (channel.name && channel.index != null) return `track:${channel.channelType}:${channel.index}:${channel.name}`;
  return `token:${channel.token}`;
}

function groups(channels: StudioOneChannel[]) {
  const result = new Map<string, StudioOneChannel[]>();
  for (const channel of channels) {
    const key = studioOneGroupKey(channel);
    const group = result.get(key);
    if (group) group.push(channel);
    else result.set(key, [channel]);
  }
  return Array.from(result.values());
}

function remoteIdentity(group: StudioOneChannel[]) {
  const channel = group.find((item) => !item.plugin) ?? group[0];
  if (!channel.token.startsWith("ucnet:")) return null;
  const separator = channel.token.indexOf("#");
  if (separator < 0) return null;
  let identity = channel.token.slice(separator + 1);
  if (channel.plugin && identity.endsWith(`/${channel.plugin}`)) identity = identity.slice(0, -channel.plugin.length - 1);
  return `${channel.token.split("/")[0]}#${identity}`;
}

function pluginSlot(channel: StudioOneChannel) {
  return channel.token.startsWith("ucnet:") ? channel.token.match(/\/inserts\/([^#]+)#/)?.[1] ?? null : null;
}

export function captureStudioOneTracks(channels: StudioOneChannel[]): PresetTrack[] {
  return groups(channels).map((group) => {
    const identity = group[0];
    if (!identity.id && (!identity.name || identity.index == null)) {
      throw new Error("有音轨尚未取得稳定标识，请等待 Studio One 同步后再保存。");
    }
    const volume = group.find((channel) => channel.volume != null);
    const occurrences = new Map<string, number>();
    return {
      id: identity.id, identity: remoteIdentity(group), name: identity.name, channelType: identity.channelType, index: identity.index,
      volume: volume ? volume.volume! / (volume.maxVolume || 1) : null,
      mute: group.find((channel) => channel.mute != null)?.mute ?? null,
      monitor: group.find((channel) => channel.monitor != null)?.monitor ?? null,
      plugins: group.flatMap((channel) => {
        if (!channel.plugin) return [];
        const occurrence = occurrences.get(channel.plugin) ?? 0;
        occurrences.set(channel.plugin, occurrence + 1);
        const slot = pluginSlot(channel);
        const instance = slot == null && group.filter((item) => item.plugin === channel.plugin).length > 1 ? channel.token : null;
        return channel.pluginEnabled == null ? [] : [{ name: channel.plugin, occurrence, slot, instance, enabled: channel.pluginEnabled }];
      }),
    };
  });
}

export function readStudioOnePresets(): StudioOnePreset[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(STUDIO_ONE_PRESETS_KEY) || "[]");
    const textOrNull = (value: unknown) => value === null || typeof value === "string";
    const numberOrNull = (value: unknown) => value === null || (typeof value === "number" && Number.isFinite(value));
    const boolOrNull = (value: unknown) => value === null || typeof value === "boolean";
    if (!Array.isArray(saved)) return [];
    return saved.filter((preset): preset is StudioOnePreset => preset && typeof preset.id === "string" &&
      typeof preset.name === "string" && preset.name.trim() && Array.isArray(preset.tracks) && preset.tracks.length &&
      preset.tracks.every((track: PresetTrack) => track && textOrNull(track.id) && textOrNull(track.identity) && textOrNull(track.name) &&
        numberOrNull(track.channelType) && numberOrNull(track.index) && numberOrNull(track.volume) &&
        (track.volume === null || (track.volume >= 0 && track.volume <= 1)) &&
        boolOrNull(track.mute) && boolOrNull(track.monitor) && Array.isArray(track.plugins) &&
        track.plugins.every((plugin) => plugin && typeof plugin.name === "string" &&
          Number.isInteger(plugin.occurrence) && plugin.occurrence >= 0 && textOrNull(plugin.slot) && textOrNull(plugin.instance) && typeof plugin.enabled === "boolean")));
  } catch {
    return [];
  }
}

export function planStudioOnePreset(preset: StudioOnePreset, channels: StudioOneChannel[]) {
  const current = groups(channels);
  const writes: { token: string; field: "volume" | "mute" | "monitor" | "pluginEnabled"; value: number }[] = [];
  const missing: string[] = [];
  const used = new Set<StudioOneChannel[]>();
  for (const track of preset.tracks) {
    let matches = track.identity != null ? current.filter((group) => remoteIdentity(group) === track.identity)
      : track.id ? current.filter((group) => group[0].id === track.id && group[0].name === track.name && group[0].channelType === track.channelType) : [];
    if (track.identity == null && !matches.length && track.name) {
      matches = current.filter((group) => group[0].name === track.name && group[0].channelType === track.channelType);
      if (matches.length > 1) matches = matches.filter((group) => group[0].index === track.index);
    }
    const group = matches.length === 1 ? matches[0] : undefined;
    const label = track.name || `音轨 ${track.index ?? "未知"}`;
    if (!group || used.has(group)) { missing.push(label); continue; }
    used.add(group);
    for (const field of ["volume", "mute", "monitor"] as const) {
      const saved = track[field];
      if (saved == null) continue;
      const target = group.find((channel) => channel[field] != null);
      if (!target) { missing.push(`${label}（${field === "volume" ? "音量" : field === "mute" ? "静音" : "监听"}）`); continue; }
      const value = field === "volume" ? Number(saved) * (target.maxVolume || 1) : Number(saved);
      if (Math.abs(Number(target[field]) - value) > 0.000001) writes.push({ token: target.token, field, value });
    }
    for (const plugin of track.plugins) {
      const target = plugin.slot != null
        ? group.find((channel) => channel.plugin === plugin.name && pluginSlot(channel) === plugin.slot)
        : plugin.instance != null ? group.find((channel) => channel.plugin === plugin.name && channel.token === plugin.instance)
        : group.filter((channel) => channel.plugin === plugin.name)[plugin.occurrence];
      if (!target || target.pluginEnabled == null) { missing.push(`${label} / ${plugin.name}`); continue; }
      if (target.pluginEnabled !== plugin.enabled) writes.push({ token: target.token, field: "pluginEnabled", value: Number(plugin.enabled) });
    }
  }
  // Disable listeners before enabling the saved listener on mutually exclusive inputs.
  writes.sort((a, b) => Number(a.field === "monitor" && a.value === 1) - Number(b.field === "monitor" && b.value === 1));
  return { writes, missing };
}
