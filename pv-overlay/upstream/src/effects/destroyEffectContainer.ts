import * as PIXI from 'pixi.js';

export function destroyEffectContainer(container: PIXI.Container): void {
  const textures = new Set<PIXI.Texture>();
  const collect = (node: PIXI.Container) => {
    if (node instanceof PIXI.Sprite && node.texture.source?.resource instanceof HTMLCanvasElement) {
      textures.add(node.texture);
    }
    for (const child of node.children ?? []) collect(child);
  };
  collect(container);
  container.destroy({ children: true });
  // Effect-generated canvases are private; shared default textures stay alive.
  for (const texture of textures) {
    if (!texture.destroyed) texture.destroy(true);
  }
}
