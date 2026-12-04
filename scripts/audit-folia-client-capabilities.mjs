import { mkdir, readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseAst } from "rollup/parseAst";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const output = path.join(root, "outputs/folia-capability-audit");
const { unzipSync } = createRequire(path.join(root, "folia-overlay/package.json"))("fflate");
const origin = "https://folium-compound.cielaniska.top";
const response = await fetch(`${origin}/catalog.json`, { signal: AbortSignal.timeout(30000) });
if (!response.ok) throw new Error(`Catalog HTTP ${response.status}`);
const catalog = await response.json();
if (catalog.format !== "folium-market-catalog" || !Array.isArray(catalog.mods)) throw new Error("Unexpected catalog");
await mkdir(output, { recursive: true });
await writeFile(path.join(output, "catalog.json"), JSON.stringify(catalog, null, 2));
const results = [];
let cursor = 0;
async function inspect() {
  while (cursor < catalog.mods.length) {
    const mod = catalog.mods[cursor++];
    if (!/^[a-z0-9][a-z0-9-]*$/.test(mod.id)) throw new Error("Invalid mod id");
    const filename = path.join(output, `${mod.id}.zip`);
    let data;
    try { data = await readFile(filename); } catch {}
    if (!data || data.length !== mod.download.size || createHash("sha256").update(data).digest("hex") !== mod.download.sha256) {
      const url = new URL(mod.download.url, origin);
      if (url.origin !== origin || !url.pathname.startsWith("/downloads/")) throw new Error("Invalid package origin");
      const response = await fetch(url, { signal: AbortSignal.timeout(60000) });
      if (!response.ok) throw new Error(`${mod.id} HTTP ${response.status}`);
      data = Buffer.from(await response.arrayBuffer());
      if (data.length !== mod.download.size || createHash("sha256").update(data).digest("hex") !== mod.download.sha256) throw new Error(`${mod.id} integrity mismatch`);
      await writeFile(filename, data);
    }
    const files = unzipSync(data);
    const manifestName = Object.keys(files).find(name => /(^|\/)mod\.json$/.test(name));
    if (!manifestName) throw new Error(`${mod.id} missing manifest`);
    const prefix = manifestName.slice(0, -8);
    const manifest = JSON.parse(new TextDecoder().decode(files[manifestName]));
    const clients = Object.entries(files).filter(([name]) => /\.(?:m?js|tsx?)$/.test(name) && !name.includes("node_modules/") && name !== `${prefix}${manifest.main}`);
    const entry = files[`${prefix}${manifest.client}`];
    const texts = [entry ? new TextDecoder().decode(entry) : "", ...clients.map(([,data]) => new TextDecoder().decode(data))];
    const registries = new Set(), services = new Set(), events = new Set(), parseErrors = [];
    const memberPath = expression => {
      if (expression?.type === "ChainExpression") return memberPath(expression.expression);
      if (expression?.type === "Identifier") return [expression.name];
      if (expression?.type !== "MemberExpression") return [];
      const property = expression.computed ? expression.property.value : expression.property.name;
      return typeof property === "string" ? [...memberPath(expression.object), property] : [];
    };
    for (const text of texts) {
      let ast;
      try { ast = parseAst(text); } catch (error) { parseErrors.push(error.message); continue; }
      const pending = [ast];
      while (pending.length) {
        const node = pending.pop();
        if (!node || typeof node !== "object") continue;
        if (node.type === "CallExpression") {
          const members = memberPath(node.callee);
          const registry = members.indexOf("registries");
          if (registry > 0 && members[registry + 1]) registries.add(members[registry + 1]);
          for (const name of ["playback", "ui", "omni", "account", "equalizer", "visualizer", "experimental"]) {
            const index = members.indexOf(name);
            if (index > 0 && members[index + 1]) services.add(`${name}.${members[index + 1]}`);
          }
          if (members.slice(-2).join(".") === "events.on" && typeof node.arguments[0]?.value === "string") events.add(node.arguments[0].value);
        }
        for (const value of Object.values(node)) {
          if (Array.isArray(value)) pending.push(...value.filter(item => item && typeof item === "object"));
          else if (value && typeof value === "object") pending.push(value);
        }
      }
    }
    results.push({ id: mod.id, category: mod.category, version: mod.version, hasClient: !!manifest.client, hasMain: !!manifest.main, folium: manifest.folium, permissions: manifest.permissions, experimental: manifest.experimental, registries: [...registries].sort(), services: [...services].sort(), events: [...events].sort(), parseErrors });
  }
}
await Promise.all([inspect(), inspect(), inspect(), inspect()]);
results.sort((a,b) => a.id.localeCompare(b.id));
await writeFile(path.join(output, "capabilities.json"), JSON.stringify({ createdAt: new Date().toISOString(), source: origin, count: results.length, note: "Static source scan; property aliases and dynamic access may require manual review. No mod code was executed.", mods: results }, null, 2));
console.log(JSON.stringify({ packages: results.length, report: path.join(output,"capabilities.json"), registries: Object.fromEntries([...new Set(results.flatMap(mod => mod.registries))].map(registry => [registry,results.filter(mod=>mod.registries.includes(registry)).map(mod=>mod.id)])) }));
