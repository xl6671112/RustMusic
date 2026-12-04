import type { Folder, TrackMeta } from "./types";

export type MusicStorageLocation = { kind: "cache" | "downloads" | "accompaniment"; path: string; default: string };

function displayPath(path: string): string {
  return path.replace(/^\\\\\?\\UNC\\/i, "//").replace(/^\\\\\?\\/, "").replace(/\\/g, "/").replace(/\/+$/, "");
}

export function libraryPathKey(path: string): string {
  const value = displayPath(path);
  return /^(?:[a-z]:|\/\/)/i.test(value) ? value.toLowerCase() : value;
}

export function libraryPathContains(path: string, folder: string): boolean {
  const value = libraryPathKey(path), root = libraryPathKey(folder);
  return !!root && (value === root || value.startsWith(`${root}/`));
}

export function libraryTrackSection(track: Pick<TrackMeta, "path">, locations: MusicStorageLocation[]): "local" | "cache" | "accompaniment" {
  // Storage locations come from the native settings, including migrated paths.
  const location = locations.filter(item => libraryPathContains(track.path, item.path)).sort((a, b) => libraryPathKey(b.path).length - libraryPathKey(a.path).length)[0];
  return location?.kind === "accompaniment" ? "accompaniment" : location ? "cache" : "local";
}

export type LibraryFolder = { path: string; name: string; count: number };
function parentFolder(path: string): string { return displayPath(path).replace(/\/[^/]*$/, ""); }
function folderName(path: string): string { const parts = displayPath(path).split("/"); return parts[parts.length - 1] || path; }

export function libraryFolderContents(tracks: TrackMeta[], watched: Folder[], current: string | null): { folders: LibraryFolder[]; tracks: TrackMeta[] } {
  const paths = new Map<string, string>();
  const direct: TrackMeta[] = [];
  for (const track of tracks) {
    if (current === null) {
      const root = watched.filter(folder => libraryPathContains(track.path, folder.path)).sort((a, b) => libraryPathKey(a.path).length - libraryPathKey(b.path).length)[0]?.path ?? parentFolder(track.path);
      paths.set(libraryPathKey(root), displayPath(root));
    } else if (libraryPathContains(track.path, current)) {
      const parent = parentFolder(track.path);
      if (libraryPathKey(parent) === libraryPathKey(current)) direct.push(track);
      else {
        const relative = displayPath(track.path).slice(displayPath(current).length + 1);
        const path = `${displayPath(current)}/${relative.split("/")[0]}`;
        paths.set(libraryPathKey(path), path);
      }
    }
  }
  const roots = [...paths.values()].filter(path => current !== null || ![...paths.values()].some(other => libraryPathKey(other) !== libraryPathKey(path) && libraryPathContains(path, other)));
  const folders = roots.map(path => ({ path: /^[a-z]:$/i.test(path) ? `${path}/` : path, name: folderName(path), count: tracks.filter(track => libraryPathContains(track.path, path)).length }));
  folders.sort((a, b) => a.name.localeCompare(b.name));
  return { folders, tracks: direct };
}
