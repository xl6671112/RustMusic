import { templates } from "../upstream/src/templates";

export const templateIds = ["blueBold", "kineticSplit", "bluePlane", "cyberGrunge", "geometric", "rainCity", "cyberpunkHud", "emotionCinema", "hystericNight", "spiderWeb", "staggeredText", "calmVillain", "girlyClouds", "sweetPink", "flyMeToTheMoon", "kawaiPixel", "crimeScene", "springAfterglow"];
export const catalog = templates.map((template, index) => ({
  id: templateIds[index],
  label: template.name,
  palette: template.palette,
  speed: template.animationSpeed ?? 2,
}));
export function resolveTemplate(id?: string) {
  const index = templateIds.indexOf(id ?? "");
  return templates[index < 0 ? 0 : index];
}
