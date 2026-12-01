import type { ColorPalette, TemplateConfig } from "../upstream/src/types/engine";

const lyricColors: Record<string, string[]> = {
  bigOutlineText: ["color", "strokeColor"],
  centeredSquares: ["textColor"],
  cuteOutlineText: ["fillColor"],
  fallingText: ["color"],
  glowTextCards: ["textColor"],
  heartVoice: ["style1Color", "style2Color"],
  heroText: ["color"],
  layeredText: ["color"],
  pixelTypewriter: ["fillColor"],
  staggeredText: ["color"],
  textCards: ["textColor"],
  textStrip: ["textColor"],
  verticalSubText: ["color"],
  waveTextV2: ["color"],
  shardTextV2: ["shardColor"],
};

export function applyPalette(template: TemplateConfig, palette?: Partial<ColorPalette>) {
  for (const key of ["background", "primary", "secondary", "accent", "text"] as const) {
    const value = palette?.[key];
    if (!value || !/^#[0-9a-f]{6}(?:[0-9a-f]{2})?$/i.test(value)) continue;
    template.palette[key] = value;
    // Original lyric effects often use fixed colors instead of the text palette slot.
    if (key === "text") for (const effect of template.effects) {
      for (const field of lyricColors[effect.type] ?? []) effect.config[field] = value;
    }
  }
}
