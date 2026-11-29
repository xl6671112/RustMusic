export const PV_STYLES = [
  ["blueBold", "蓝色冲击"], ["kineticSplit", "斩击"], ["bluePlane", "蓝色构成"],
  ["cyberGrunge", "赛博废墟"], ["geometric", "几何"], ["rainCity", "黑客帝国"],
  ["cyberpunkHud", "夜之城监控"], ["emotionCinema", "情绪电影"], ["hystericNight", "歇斯底里之夜"],
  ["spiderWeb", "蛛网"], ["staggeredText", "错落文字"], ["calmVillain", "冷静的反派"],
  ["girlyClouds", "少女云朵"], ["sweetPink", "格子花边"], ["flyMeToTheMoon", "Fly Me to the Moon"],
  ["kawaiPixel", "Kawaii 像素"], ["crimeScene", "案发现场"], ["springAfterglow", "春日残照"],
] as const;

export type PvPalette = { background: string; primary: string; secondary: string; accent: string; text: string };
export type PvSettings = { template: string; palette?: Partial<PvPalette>; font?: string; speed?: number; background?: boolean };
