import { invoke } from "@tauri-apps/api/core";
import { presets } from "./obsLyricsPresets";
const bundledPresets = new Set(presets.map(([id]) => id));

export type FoliaCommunityMode = {
  mode: string; id: string; packageId: string; label: string; version: string;
  moduleUrl: string; hash: string; defaults: Record<string, unknown>;
};
export type FoliaCommunityPackage = {
  packageId: string; name: string; version: string; moduleUrl: string; hash: string;
  modes: FoliaCommunityMode[];
};
export type FoliaMarketMod = {
  id: string; name: string; version: string; description: string;
  author?: string | { name?: string }; license?: string | null; source?: string;
  size: number; sha256: string;
  category?: string; runtime?: "visualizer" | "extension";
  hasClient?: boolean; hasMain?: boolean; folium?: number;
};
export type FoliaMarketCatalog = { mods: FoliaMarketMod[]; syncedAt?: string | number; lastError?: string };
export type FoliaExtensionStatus = { available: boolean; enabled: boolean; running: boolean; error?: string; installedMods?: FoliaExtensionMod[] };
export type FoliaExtensionMod = {
  id: string; name: string; version: string; author?: string | { name?: string }; description?: string;
  permissions?: string[]; experimental?: string[]; embedOrigins?: string[]; folia?: unknown;
  hasMain?: boolean; clientUrl?: string | null; status?: string; error?: string | null;
  enabled: boolean; trustStale?: boolean; signature?: unknown; devSource?: boolean;
  loadOrder?: number | null; warnings?: string[];
};

export async function foliaExtensionCall<T>(method: string, params: unknown[] = []): Promise<T> {
  const result = await invoke<T>("folia_extension_call", { method, params });
  if (result && typeof result === "object" && "ok" in result && result.ok === false) {
    throw new Error("error" in result ? String(result.error) : "社区扩展操作失败");
  }
  return result;
}

export async function readFoliaExtensionState(): Promise<{ status: FoliaExtensionStatus; mods: FoliaExtensionMod[] }> {
  const status = await invoke<FoliaExtensionStatus>("folia_extension_status");
  if (!status.running) return { status, mods: status.installedMods ?? [] };
  const result = await foliaExtensionCall<{ mods: FoliaExtensionMod[] }>("listMods");
  if (!Array.isArray(result.mods)) throw new Error("社区扩展列表响应无效");
  return { status, mods: result.mods };
}

export function registerFoliaCommunityPresets(packages: FoliaCommunityPackage[]) {
  const installed = new Set(packages.flatMap(pack => pack.modes.map(entry => `folia-${entry.mode}`)));
  for (let index = presets.length - 1; index >= 0; index--) {
    const id = presets[index][0];
    if (id.startsWith("folia-mod:") && !bundledPresets.has(id) && !installed.has(id)) presets.splice(index, 1);
  }
  for (const entry of packages.flatMap(pack => pack.modes)) {
    const preset = `folia-${entry.mode}`;
    const existing = presets.find(([id]) => id === preset);
    if (existing) existing[1] = `Folia 社区 · ${entry.label}`;
    else presets.push([preset, `Folia 社区 · ${entry.label}`]);
  }
}

export async function readFoliaCommunityPackages() {
  const packages = await invoke<FoliaCommunityPackage[]>("list_folia_community_packages");
  registerFoliaCommunityPresets(packages);
  return packages;
}
