import type { Config } from "./obsLyricsPresets";

export type LyricsOrientation = "landscape" | "portrait";

export function lyricOrientationForAspect(aspect: unknown): LyricsOrientation {
  const [width, height] = String(aspect ?? "16:9").split(":").map(Number);
  return width > 0 && height > width ? "portrait" : "landscape";
}

export function withLyricsOrientation(settings: Config, orientation: LyricsOrientation): Config {
  return {
    ...settings,
    canvasOrientation: orientation,
    ...(settings.preset === "jizura" ? { jizura: {
      ...settings.jizura, transparent: settings.jizura?.transparent !== false,
      project: { ...settings.jizura?.project, aspect: orientation === "portrait" ? "9:16" : "16:9" },
    } } : {}),
  };
}

export function lyricsPreviewStyle(settings: Pick<Config, "canvasOrientation">) {
  const portrait = settings.canvasOrientation === "portrait";
  return { aspectRatio: portrait ? "9 / 16" : "16 / 9", width: portrait ? 236.25 : "100%", height: "auto", maxWidth: "100%", marginInline: "auto" };
}
