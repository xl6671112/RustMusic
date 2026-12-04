import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import overlay from '../../folia-overlay/vite.config.ts';

const here = path.dirname(fileURLToPath(import.meta.url));

export default defineConfig({
  ...overlay,
  root: here,
  resolve: {
    ...overlay.resolve,
    alias: [
      { find: /^react-dom\/server$/, replacement: path.resolve(here, '../../folia-overlay/node_modules/react-dom/server.browser.js') },
      { find: /^react-dom(?=\/|$)/, replacement: path.resolve(here, '../../folia-overlay/node_modules/react-dom') },
      ...overlay.resolve.alias,
    ],
  },
  plugins: [{
    name: 'rustmusic-folium-host-adapter',
    enforce: 'pre',
    resolveId(source, importer) {
      if (importer?.replaceAll('\\', '/').includes('/mods/folium/registries/')) {
        if (source === './stageLayerView') return path.join(here, 'unsupported-render.mjs');
      }
      if (importer?.replaceAll('\\', '/').endsWith('/mods/runtime/clientLoader.ts')) {
        if (source.endsWith('/folium/api')) return path.join(here, 'adapter-api.mjs');
        if (source.endsWith('/folium/experimental')) return path.join(here, 'unsupported-experimental.mjs');
      }
      return null;
    },
  }, ...overlay.plugins],
  build: {
    ...overlay.build,
    outDir: path.resolve(here, '../../dist/folia-extensions'),
    rollupOptions: {
      input: path.join(here, 'runtime-entry.mjs'),
      preserveEntrySignatures: 'strict',
      output: { format: 'es', inlineDynamicImports: true, entryFileNames: 'runtime.js', assetFileNames: 'runtime.[ext]' },
    },
  },
});
