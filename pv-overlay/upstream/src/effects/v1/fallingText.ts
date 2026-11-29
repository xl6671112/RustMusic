// Modified by RustMusic on 2026-11-30: synchronize falling characters with player lyrics.
// Modified by VTB-LIVE on 2026-03-29
// Copyright (c) 2026 VTB-LIVE (Modifications)
//
// Original Work:
// PV Tool — Copyright (c) 2026 DanteAlighieri13210914
// Licensed under AGPL-3.0. For commercial use, see COMMERCIAL.md

import * as PIXI from 'pixi.js';
import { BaseEffect } from './base';
import type { UpdateContext } from '../../types/engine';
import { resolveColor } from '../../types/engine';

interface FallingChar {
  text: PIXI.Text;
  x: number;
  y: number;
  speed: number;
  rotSpeed: number;
  flipSpeed: number;
  flipPhase: number;
  rotation: number;
  size: number;
}

export class FallingText extends BaseEffect {
  readonly name = 'fallingText';
  private chars: FallingChar[] = [];
  private initialized = false;
  private currentText: string | null = null;

  protected setup(): void {}

  private spawn(sw: number, sh: number, text: string): void {
    if (this.initialized) return;
    this.initialized = true;

    const pool = Array.from(text || this.config.chars || '夜を越えて踊れ');
    const count = this.config.count ?? 30;
    const color = resolveColor(this.config.color ?? '$accent', this.palette);
    const fontFamily = this.config.fontFamily ?? '"Noto Sans JP", "Hiragino Kaku Gothic Pro", sans-serif';
    const minSize = this.config.minSize ?? 28;
    const maxSize = this.config.maxSize ?? 72;

    for (let i = 0; i < count; i++) {
      const ch = pool[Math.floor(Math.random() * pool.length)];
      const size = minSize + Math.random() * (maxSize - minSize);

      const style = new PIXI.TextStyle({
        fontFamily,
        fontSize: size,
        fill: color,
        fontWeight: 'bold',
        stroke: { color: '#000000', width: Math.max(2, size * 0.06) },
        dropShadow: {
          color: color,
          blur: size * 0.3,
          alpha: 0.5,
          distance: 0,
        },
      });
      const text = new PIXI.Text({ text: ch, style });
      text.anchor.set(0.5);

      const x = Math.random() * sw;
      const y = -size + Math.random() * (sh + size * 2) * -0.1 - Math.random() * sh;

      text.x = x;
      text.y = y;

      const fc: FallingChar = {
        text,
        x,
        y,
        speed: 60 + Math.random() * 120,
        rotSpeed: (Math.random() - 0.5) * 3,
        flipSpeed: 1.5 + Math.random() * 3,
        flipPhase: Math.random() * Math.PI * 2,
        rotation: (Math.random() - 0.5) * 0.5,
        size,
      };

      this.chars.push(fc);
      this.container.addChild(text);
    }
  }

  update(ctx: UpdateContext): void {
    const text = ctx.lyricsActive ? ctx.currentText || ' ' : this.config._userText || '';
    this.spawn(ctx.screenWidth, ctx.screenHeight, text);
    if (text !== this.currentText) {
      this.currentText = text;
      const pool = Array.from(text || this.config.chars || '夜を越えて踊れ');
      for (const c of this.chars) c.text.text = pool[Math.floor(Math.random() * pool.length)];
    }

    const spd = ctx.animationSpeed;
    const intensity = ctx.motionIntensity;

    for (const c of this.chars) {
      c.y += c.speed * spd * (1 + ctx.beatIntensity * 0.6) * ctx.deltaTime;

      if (c.y > ctx.screenHeight + c.size) {
        c.y = -c.size * 2;
        c.x = Math.random() * ctx.screenWidth;
      }

      c.rotation += c.rotSpeed * spd * ctx.deltaTime * intensity;
      c.text.x = c.x;
      c.text.y = c.y;
      c.text.rotation = c.rotation;

      const flip = Math.cos(ctx.time * c.flipSpeed + c.flipPhase);
      c.text.scale.x = flip;
    }
  }
}
