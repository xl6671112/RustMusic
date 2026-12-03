import type { Config } from "./obsLyricsPresets";

export function lyricsPreviewUrl(settings: Pick<Config, "preset" | "workshopFile">) {
  const page = settings.workshopFile ? "workshop-preview" : settings.preset.startsWith("folia-") ? "folia" : settings.preset === "jizura" ? "jizura" : settings.preset === "pv-tool" ? "pv" : "lyrics-preview";
  return `http://127.0.0.1:17842/${page}`;
}
