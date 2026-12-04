import fs from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { fileURLToPath, pathToFileURL } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const require = createRequire(path.join(root, "folia-overlay/package.json"));
const { unzipSync } = require("fflate");
const origin = "https://folium-compound.cielaniska.top";
const destination = path.join(root, "folia-overlay/community");
const response = await fetch(`${origin}/catalog.json`, { signal: AbortSignal.timeout(30000) });
if (!response.ok) throw new Error(`Community catalog HTTP ${response.status}`);
const catalog = await response.json();
if (catalog.format !== "folium-market-catalog" || !Array.isArray(catalog.mods)) throw new Error("Invalid Folia community catalog");
const candidates = catalog.mods.filter(mod => mod.category === "visualizer" || mod.id === "sample-aurora-visualizer");
const packages = [];
const modes = [];
for (const mod of candidates) {
  if (!/^[a-z0-9][a-z0-9-]*$/.test(mod.id)) throw new Error("Invalid community package id");
  const url = new URL(mod.download.url, origin);
  if (url.origin !== origin || !url.pathname.startsWith("/downloads/")) throw new Error(`Invalid download URL: ${mod.id}`);
  const result = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!result.ok) throw new Error(`${mod.id}: HTTP ${result.status}`);
  const bytes = new Uint8Array(await result.arrayBuffer());
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (digest !== mod.download.sha256 || bytes.length !== mod.download.size) throw new Error(`Community package integrity mismatch: ${mod.id}`);
  const files = unzipSync(bytes);
  const manifestPath = Object.keys(files).find(name => /(^|\/)mod\.json$/.test(name));
  if (!manifestPath) throw new Error(`Community manifest missing: ${mod.id}`);
  const prefix = manifestPath.slice(0, -"mod.json".length);
  const manifest = JSON.parse(new TextDecoder().decode(files[manifestPath]));
  if (manifest.id !== mod.id || manifest.version !== mod.version) throw new Error(`Community manifest mismatch: ${mod.id}`);
  const entry = new TextDecoder().decode(files[`${prefix}${manifest.client}`] || []);
  const registersVisualizer = /(?:visualizers|registerVisualizer)/.test(entry);
  const target = path.join(destination, mod.id);
  await fs.mkdir(target, { recursive: true });
  let expanded = 0;
  for (const [fullName, content] of Object.entries(files)) {
    if (!fullName.startsWith(prefix)) continue;
    const name = fullName.slice(prefix.length);
    if (!name || name.endsWith("/")) continue;
    if (name.includes("\\") || name.split("/").some(segment => !segment || segment === "." || segment === "..") || path.isAbsolute(name)) throw new Error(`Unsafe community archive path: ${mod.id}`);
    expanded += content.length;
    if (expanded > 96 * 1024 * 1024) throw new Error(`Community archive too large: ${mod.id}`);
    const file = path.resolve(target, name);
    if (!file.startsWith(`${target}${path.sep}`)) throw new Error(`Community archive escaped package: ${mod.id}`);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, content);
  }
  if (mod.id === "lizi-001-particles") {
    const stage = (await import(`${pathToFileURL(path.join(target, "stage.mjs"))}?sha=${digest}`)).default;
    const html = stage.replace("W = window.innerWidth; H = window.innerHeight;", "W = Math.max(1, window.innerWidth); H = Math.max(1, window.innerHeight);");
    if (html === stage) throw new Error("Particle stage resize adaptation no longer matches upstream");
    await fs.writeFile(path.join(target, "stage.mjs"), `// Guard glyph sampling while the iframe is entering or leaving layout.\nexport default ${JSON.stringify(html)};\n`);
  }
  // These two upstream pages use relative script URLs. Keep exported single-file
  // templates offline by embedding their shipped runtime, without a local route.
  if (mod.id === "visualizer-prompt" || mod.id === "visualizer-kinetic") {
    const pages = mod.id === "visualizer-prompt"
      ? [["promptPage.mjs", "stageHtml", "stage"]]
      : [["renderPage.mjs", "renderHtml", "jizura"], ["editorPageHtml.mjs", "editorHtml", "jizura"]];
    for (const [file, exported, directory] of pages) {
      const pageModule = await import(`${pathToFileURL(path.join(target, file))}?sha=${digest}`);
      let html = pageModule[exported];
      // The embedded pages have complete local font fallbacks; avoid blocking
      // first render on their optional Google Fonts stylesheet.
      html = html.replace(/<link\b[^>]*href=["']https:\/\/fonts\.(?:googleapis|gstatic)\.com\/[^"']*["'][^>]*>/g, "");
      if (mod.id === "visualizer-kinetic") {
        // Host-selected system fonts and uploaded font bytes are already local.
        html = html.replace(/\s*const linkId = `host-font-[\s\S]*?document\.head\.appendChild\(link\);\s*\}/g, "");
      }
      for (const match of [...html.matchAll(/<script\b[^>]*\bsrc=["']\.\/([^"']+)["'][^>]*>/g)]) {
        let script = await fs.readFile(path.join(target, directory, match[1]), "utf8");
        if (mod.id === "visualizer-prompt") {
          // Upstream updates the clock on seek, but a paused Pixi ticker does
          // not draw again until explicitly asked. Keep its existing renderer.
          script = script.replace('fR.set(Number(t.time)||0,!!t.playing);return', 'let playing=!!t.playing,changed=fR.playing!==playing;fR.set(Number(t.time)||0,playing);if(changed)mR?.setPaused(!playing);else if(!playing)mR?.renderOnce();return');
        } else {
          script = script.replace(/function attachFamily\(spec\) \{[\s\S]*?\n\}/, "function attachFamily() { return Promise.resolve(); }");
        }
        html = html.replace(match[0], match[0].replace(`./${match[1]}`, `data:text/javascript;base64,${Buffer.from(script).toString("base64")}`));
      }
      await fs.writeFile(path.join(target, file), `// Runtime assets embedded for portable RustMusic HTML templates.\nexport const ${exported} = ${JSON.stringify(html)};\n`);
    }
    for (const file of mod.id === "visualizer-prompt" ? ["client.mjs"] : ["client.mjs", "editorPage.mjs"]) {
      const filename = path.join(target, file);
      let content = await fs.readFile(filename, "utf8");
      content = content.replace(/new URL\('\.\/(?:stage|jizura)\/', import\.meta\.url\)\.href/g, "'about:blank'");
      if (mod.id === "visualizer-kinetic" && file === "client.mjs") {
        // The host owns the settings panel lifetime, including an open editor.
        content = content.replace("editorOverlay = handle;", "editorOverlay = { destroy: teardown };")
          .replace("const settingsPanel = (container, panelCtx) => {", "const settingsPanel = (container, panelCtx) => {\n        panelCtx.onDispose(() => editorOverlay?.destroy());");
      }
      await fs.writeFile(filename, content);
    }
  }
  const record = {
    id: mod.id, name: mod.name, version: mod.version, author: mod.author,
    description: mod.description, source: mod.source || null, sourceCommit: mod.sourceCommit || null,
    origin: mod.origin, channel: mod.channel, sha256: digest, license: mod.license || null,
    client: manifest.client || null, hasMain: Boolean(manifest.main), registersVisualizer,
    manifest,
  };
  await fs.writeFile(path.join(target, "market-provenance.json"), `${JSON.stringify(record, null, 2)}\n`);
  packages.push(record);
  console.log(`${mod.id}@${mod.version}: ${registersVisualizer ? "visualizer" : "utility"}`);
}
// Package activation only describes registrations here; no stage is mounted.
// Two packages create an unattached color-probe canvas at module evaluation.
globalThis.document ??= { createElement: () => ({ getContext: () => ({}) }) };
for (const mod of packages.filter(item => item.registersVisualizer && item.id !== "lyric-style-switcher")) {
  const settings = { get: () => ({}), onChange: () => () => {} };
  const folium = {
    host: { folium: { major: 1, minor: 10 }, folia: "0.8.2" },
    env: { context: "preview" }, log: { info() {}, warn() {}, error() {} },
    registries: {
      visualizers: { register(def) {
        modes.push({ mode: `mod:${mod.id}:${def.id}`, label: def.label?.["zh-CN"] || def.label?.en || mod.name,
          packageId: mod.id, id: def.id, version: mod.version, origin: mod.origin,
          defaults: Object.fromEntries((def.settings || []).filter(field => field.defaultValue !== undefined).map(field => [field.key, field.defaultValue])),
          fields: def.settings || [], hostLayers: def.hostLayers || { background: true, subtitles: true } });
        return { settings, unregister() {} };
      } },
      settingsSections: { register: () => ({ settings }) }, commands: { register: () => () => {} },
    },
    storage: { get: async () => null, set: async () => {} },
    secrets: { get: async () => null, subscribe: () => () => {} },
    events: { on: () => () => {} }, theme: {}, lyrics: {}, onDispose() {},
    experimental: { "ponder.targets": { register: () => () => {} } },
  };
  const module = await import(pathToFileURL(path.join(destination, mod.id, mod.client)));
  const dispose = await module.default(folium);
  if (typeof dispose === "function") dispose();
}
await fs.writeFile(path.join(root, "folia-overlay/community-catalog.json"), `${JSON.stringify({
  origin, commit: catalog.commit, modes, packages,
}, null, 2)}\n`);
console.log(`Verified ${packages.length} Folia packages; ${modes.length} lyric styles.`);
