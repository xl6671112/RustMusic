import type { FoliaSong, PlaylistEntryMeta } from "./types";

export function foliaEntrySong(entry: PlaylistEntryMeta): FoliaSong {
  return { id: entry.onlineId ?? "", name: entry.title, artist: entry.artist, album: entry.album, cover: entry.cover, durationMs: Math.round(entry.duration * 1000), vip: entry.vip ?? false };
}
