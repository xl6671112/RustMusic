import path from "node:path";
import fs from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

const here = path.dirname(fileURLToPath(import.meta.url));
const ownPixi = path.join(here, "node_modules/pixi.js/lib/index.mjs");
const pixi = fs.existsSync(ownPixi) ? ownPixi : path.join(here, "../folia-overlay/node_modules/pixi.js/lib/index.mjs");

export default defineConfig({
  root: here,
  publicDir: "public",
  resolve: { alias: [{ find: /^pixi\.js$/, replacement: pixi }] },
  plugins: [{
    name: "pv-catalog",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: "LICENSE", source: fs.readFileSync(path.join(here, "upstream/LICENSE")) });
      this.emitFile({ type: "asset", fileName: "NOTICE", source: fs.readFileSync(path.join(here, "upstream/NOTICE")) });
      for (const name of ["catalog.json", "provenance.json", "LICENSE.PixiJS", "LICENSE.jieba-wasm"]) {
        this.emitFile({ type: "asset", fileName: name, source: fs.readFileSync(path.join(here, name)) });
      }
    },
  }],
  build: {
    target: "es2021",
    outDir: "dist",
    emptyOutDir: true,
    cssCodeSplit: false,
    assetsInlineLimit: 10_000_000,
    rollupOptions: {
      input: path.join(here, "lyrics.html"),
      output: { inlineDynamicImports: true, entryFileNames: "pv.js", assetFileNames: "pv.[ext]" },
    },
  },
});
