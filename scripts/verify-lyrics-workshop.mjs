import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createServer } from "vite";

const { chromium } = createRequire(process.env.RUSTMUSIC_TEST_RUNTIME || import.meta.url)("playwright");
const { unzipSync } = createRequire(path.resolve("folia-overlay/package.json"))("fflate");
const out = path.resolve("outputs/lyrics-workshop"), files = new Map(), documents = new Map(), results = [];
const artifactName=value=>value.replace(/[:\\/<>"|?*]/g,"-");
const catalog = JSON.parse(await readFile("folia-overlay/community-catalog.json","utf8")), community = new Map(), workPackages = new Map(), resourceRequests = [];
for(const name of ["sample-aurora-visualizer","visualizer-prompt","visualizer-kinetic","lizi-001-particles"]){
  const bytes=await readFile(`outputs/folia-mod-market-tests/${name}.zip`), unpacked=unzipSync(bytes);
  const manifestPath=Object.keys(unpacked).find(name=>/(^|\/)mod\.json$/.test(name)),prefix=manifestPath.slice(0,-8);
  const manifest=JSON.parse(Buffer.from(unpacked[manifestPath]).toString()),hash=createHash("sha256").update(bytes).digest("hex");
  const entry=catalog.modes.find(entry=>entry.packageId===manifest.id);
  assert.ok(entry,"original package must have a verified renderer descriptor");
  community.set(`folia-${entry.mode}`,{archive:bytes.toString("base64"),manifest,descriptor:{...entry,hash,moduleUrl:`/folia-community/${hash}/${manifest.client}`},
    files:new Map(Object.entries(unpacked).filter(([name])=>!name.endsWith("/")).map(([name,bytes])=>[name.slice(prefix.length),Buffer.from(bytes)]))});
}
await mkdir(out, { recursive: true });
const font = await readFile("C:/Windows/Fonts/arial.ttf");
const fontId = createHash("sha256").update(font).digest("hex") + ".ttf";
const image = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==", "base64");
const imageId = createHash("sha256").update(image).digest("hex") + ".png";
files.set(fontId, font); files.set(imageId, image);
const replacementFont = await readFile("C:/Windows/Fonts/tahoma.ttf");
const replacementFontId = createHash("sha256").update(replacementFont).digest("hex") + ".ttf";
files.set(replacementFontId, replacementFont);
let supplementalRequests = 0;
const runtime = {};
for (const engine of ["folia", "jizura"]) {
  const directory = `${engine}-overlay/dist`;
  const scripts = engine === "folia" ? ["folia.js"] : ["engine.js", "timeline.js", "runtime.js"];
  const workers = {};
  if (engine === "folia") for (const name of await readdir(`${directory}/assets`)) {
    if (name.endsWith(".js")) workers[`/assets/${name}`] = await readFile(`${directory}/assets/${name}`, "utf8");
  }
  runtime[engine] = { scripts: await Promise.all(scripts.map(name => readFile(`${directory}/${name}`, "utf8"))),
    css: await readFile(`${directory}/${engine === "folia" ? "folia.css" : "runtime.css"}`, "utf8"), workers,
    license: await readFile(engine === "folia" ? "docs/Folia-AGPL-3.0-LICENSE.txt" : "jizura-overlay/upstream/LICENSE", "utf8"), source: "https://github.com/xl6671112/RustMusic" };
}
const host = await readFile("src/lyrics-workshop-host.html", "utf8");
const policy = /const POLICY: &str = "([^"]+)"/.exec(await readFile("src-tauri/src/lyrics_workshop.rs", "utf8"))[1];
let state = {}, playingSince = 0;
const server = await createServer({ appType: "custom", server: { host: "127.0.0.1", port: 1467, strictPort: true,
  watch: { ignored: ["**/src-tauri/target/**", "**/outputs/**", "**/_release/**"] } } });
server.middlewares.use((req, res, next) => {
  const url = new URL(req.url, "http://127.0.0.1:1467");
  const send = (type, body) => { res.setHeader("Content-Type", type); res.end(body); };
  if (url.pathname === "/__workshop-test") return send("text/html", '<!doctype html><script type="module">import * as workshop from "/src/lyricsWorkshop.ts";import{initial}from"/src/obsLyricsPresets.ts";import{startLyricsWorkshopApi}from"/src/lyricsWorkshopApi.ts";await startLyricsWorkshopApi();window.workshop=workshop;window.initial=initial;</script>');
  if (url.pathname.startsWith("/__runtime/")) {
    const fixture=community.get(url.searchParams.get("preset")), value={...runtime[url.pathname.split("/").pop()]};
    if(fixture){const{files,...portable}=fixture;value.community=portable;}
    return send("application/json", JSON.stringify(value));
  }
  if (url.pathname === "/state") return send("application/json", JSON.stringify({...state,positionMs:(state.positionMs||0)+(state.playing&&playingSince?Date.now()-playingSince:0)}));
  if (url.pathname.startsWith("/fonts/")) {
    supplementalRequests++;
    const bytes=files.get(url.pathname.split("/").pop());
    if(!bytes){res.statusCode=404;return res.end();}
    return send("font/ttf",bytes);
  }
  if (url.pathname === "/lyrics" || url.pathname === "/workshop-preview" || url.pathname.startsWith("/canvas/") || url.pathname === "/video-export/test/page") return send("text/html", host);
  if (url.pathname.startsWith("/workshop-files/")) {
    const id=url.pathname.split("/").pop(), html = documents.get(id);
    if (!html) { res.statusCode = 404; return res.end(); }
    const sources=`http://127.0.0.1:1467/workshop-resources/${id}/ http://localhost:1467/workshop-resources/${id}/`;
    res.setHeader("Content-Security-Policy",policy.replaceAll("data: blob:;",`data: blob: ${sources};`).replace("base-uri 'none'",`base-uri ${sources}`));
    return send("text/html; charset=utf-8", html);
  }
  if(url.pathname.startsWith("/workshop-resources/")){
    const match=/^\/workshop-resources\/([^/]+)\/([^/]+)\/(.+)$/.exec(url.pathname),fixture=match&&workPackages.get(match[1]);
    const bytes=fixture?.descriptor.hash===match?.[2]?fixture.files.get(decodeURIComponent(match[3])):null;
    if(!bytes){res.statusCode=404;return res.end();}
    resourceRequests.push(url.pathname);res.setHeader("Access-Control-Allow-Origin","*");
    return send(/\.m?js$/.test(match[3])?"text/javascript":/\.html?$/.test(match[3])?"text/html":/\.css$/.test(match[3])?"text/css":"application/octet-stream",bytes);
  }
  next();
});
let browser;
try {
  await server.listen();
  browser = await chromium.launch({ channel: "msedge", headless: true });
  const controller = await browser.newPage();
  await controller.addInitScript(() => {
    window.stored = new Map(); window.importedAssets = new Map(); window.workshopBindings=new Map();window.sourceInstalled=true;
    window.apiReplies = new Map();
    window.__TAURI_INTERNALS__ = { transformCallback:callback=>{window.apiHandler=callback;return 1;},invoke: async (command, args) => {
      if (command === "plugin:event|listen") return 1;
      if (command === "complete_lyrics_workshop_api") { window.apiReplies.set(args.id,args);return; }
      if (command === "validate_obs_lyrics_template") {
        if(args.settings.preset.startsWith("folia-mod:")&&!window.sourceInstalled&&window.workshopBindings.get(args.settings.workshopFile)?.descriptor.mode!==args.settings.preset.slice(6))throw Error("uninstalled mode without a verified artwork binding");
        return null;
      }
      if (command === "get_lyrics_workshop_runtime") return (await fetch(`/__runtime/${args.engine}?preset=${encodeURIComponent(args.preset)}`)).json();
      if (command === "read_lyrics_workshop_html") return window.stored.get(args.id);
      if (command === "import_lyrics_workshop_html") {
        const bytes = new TextEncoder().encode(args.html);
        const id = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map(b => b.toString(16).padStart(2, "0")).join("") + ".html";
        window.stored.set(id, args.html);if(args.community)window.workshopBindings.set(id,args.community);return id;
      }
      if (command === "import_obs_lyrics_font" || command === "import_folia_image") {
        const bytes = Uint8Array.from(atob(args.data), c => c.charCodeAt(0));
        const extension = command === "import_obs_lyrics_font" ? args.name.split(".").pop() : "png";
        const id = [...new Uint8Array(await crypto.subtle.digest("SHA-256", bytes))].map(b => b.toString(16).padStart(2, "0")).join("") + "." + extension;
        window.importedAssets.set(id, args.data);
        return command === "import_obs_lyrics_font" ? { fontFile: id } : id;
      }
      throw Error(command);
    } };
  });
  await controller.route("http://127.0.0.1:17842/**", route => {
    const bytes = files.get(new URL(route.request().url()).pathname.split("/").pop());
    return route.fulfill({ status: bytes ? 200 : 404, body: bytes || "missing" });
  });
  await controller.goto("http://127.0.0.1:1467/__workshop-test");
  await controller.waitForFunction(() => !!window.workshop);
  const exports = [];
  const cases=[["folia", "folia-nebbia"], ["jizura", "jizura"], ["folia", "folia-monet"], ["folia", "folia-lumiere"],...[...community.keys()].map(preset=>["folia",preset])];
  for (const [engine, preset] of cases.filter(([,preset])=>!process.env.WORKSHOP_PRESET||preset===process.env.WORKSHOP_PRESET)) {
    const name = `${preset}-workshop`;
    const generated = await controller.evaluate(async ({ engine, preset, fontId, imageId, name }) => {
      window.sourceInstalled=true;
      const settings = { ...window.initial, preset, ...(engine === "folia"
        ? { foliaAppearance: { fontFile: fontId, primaryColor: "#67ddff" }, foliaAssets: { [preset.startsWith("folia-mod:")?preset.slice(6):"monet"]: [{ id: "image", file: imageId, name: "Embedded image" }] } }
        : { jizura: { transparent: true, fontFiles: { custom: fontId }, project: { style: "noir", fonts: { display: "custom" }, userFonts: [{ key: "custom", label: "Arial", family: "Arial", weight: 400 }] } } }) };
      settings.workshopControls=[{id:"highlight",label:"作品高亮",type:"color",defaultValue:"#66ffcc"},{id:"spark-size",label:"作品粒子",type:"number",defaultValue:"8",min:1,max:30,step:1}];
      settings.customHtmlValues={"spark-size":12};
      const template = { id: crypto.randomUUID(), name, settings };
      return { html: await (await window.workshop.exportLyricsHtml(template)).text(), settings };
    }, { engine, preset, fontId, imageId, name });
    assert.ok(generated.html.includes('id="rustmusic-effect-0"'), "export includes executable engine code, not just preset settings");
    assert.ok(generated.html.includes(font.toString("base64")), "imported fonts travel inside the HTML");
    assert.ok(!generated.html.includes('new URL("/assets/'), "worker code must be embedded for file-only distribution");
    if (engine === "folia") assert.ok(generated.html.includes(image.toString("base64")), "image resources travel with the effect");
    const edited = await controller.evaluate(html=>{
      const doc=new DOMParser().parseFromString(html,"text/html"),node=doc.createElement("script");
      node.id="author-edit";node.type="application/x-rustmusic-effect";node.dataset.rustmusicType="text/javascript";
      node.textContent='document.documentElement.dataset.authorEdit="executed";RustMusicLyrics.subscribe(state=>{document.documentElement.dataset.testPosition=String(state.positionMs)});';
      doc.body.append(node);return "<!doctype html>\n"+doc.documentElement.outerHTML;
    },generated.html);
    await controller.evaluate(()=>{window.sourceInstalled=false;});
    const imported = await controller.evaluate(async html => window.workshop.importLyricsHtml(new Blob([html])), edited);
    assert.equal(imported.name, name);
    assert.equal(imported.settings.workshopControls.length,2,"author controls become editable player settings");
    assert.equal(imported.settings.customHtmlValues["spark-size"],12,"saved author control values survive import");
    assert.match(imported.settings.workshopFile, /^[a-f0-9]{64}\.html$/);
    documents.set(imported.settings.workshopFile, edited);
    if(community.has(preset)){
      workPackages.set(imported.settings.workshopFile,community.get(preset));
      assert.ok(edited.includes(community.get(preset).archive),"single HTML must contain the genuine package, including all original resources");
    }
    const reexported = await controller.evaluate(async imported => {
      if (imported.settings.preset === "jizura") imported.settings.jizura.project.colors = { text: "#ff6655" };
      else imported.settings.foliaAppearance = { ...imported.settings.foliaAppearance, primaryColor: "#ff6655" };
      return (await window.workshop.exportLyricsHtml(imported)).text();
    }, imported);
    assert.ok(reexported.includes('id="author-edit"'), "re-export preserves author modifications rather than replacing them with built-in runtime code");
    assert.ok(reexported.includes("#ff6655"), "settings edits are included when an imported work is exported again");
    const file = path.join(out, `${artifactName(name)}.html`);
    await writeFile(file, edited);
    exports.push({ ...imported, engine, file });
    await controller.evaluate(template=>window.apiHandler({payload:{id:"export-test",operation:"export",input:template}}),imported);
    await controller.waitForFunction(()=>window.apiReplies.has("export-test"));
    const apiExport=await controller.evaluate(()=>{const reply=window.apiReplies.get("export-test");window.apiReplies.delete("export-test");return reply;});
    assert.equal(apiExport.error,undefined,"AI export must await the actual shared package builder");
    assert.ok(apiExport.result.includes('id="author-edit"'),"AI export preserves edited engine code");
    await controller.evaluate(html=>window.apiHandler({payload:{id:"import-test",operation:"import",input:{html}}}),apiExport.result);
    await controller.waitForFunction(()=>window.apiReplies.has("import-test"));
    const apiImport=await controller.evaluate(()=>{const reply=window.apiReplies.get("import-test");window.apiReplies.delete("import-test");return reply;});
    assert.equal(apiImport.error,undefined);
    assert.deepEqual(apiImport.result.settings.workshopControls,imported.settings.workshopControls,"AI and UI import share the same control declarations");
  }
  if (process.argv[2]) {
    const legacy = await readFile(process.argv[2], "utf8");
    const imported = await controller.evaluate(async html => window.workshop.importLyricsHtml(new Blob([html])), legacy);
    documents.set(imported.settings.workshopFile, legacy);
    const repackaged = await controller.evaluate(async imported => (await window.workshop.exportLyricsHtml(imported)).text(), imported);
    const file = path.join(out,"legacy-repackaged.html");
    await writeFile(file,repackaged);
    exports.push({...imported,engine:"folia",file,legacy:true});
  }
  const validation = await controller.evaluate(async () => {
    const messages = [];
    for (const html of ["<h1>not a work</h1>", '<script id="rustmusic-workshop" type="application/json">{}</script>']) {
      try { await window.workshop.importLyricsHtml(new Blob([html])); } catch (error) { messages.push(String(error)); }
    }
    return { messages, assets: window.importedAssets.size };
  });
  assert.equal(validation.messages.length, 2, "malformed files cannot create blank saved styles");
  assert.equal(validation.assets, 2, "recipient receives both referenced font and image assets");
  const corrupted = await controller.evaluate(async html => {
    const doc = new DOMParser().parseFromString(html, "text/html"), node = doc.getElementById("rustmusic-workshop"), metadata = JSON.parse(node.textContent);
    const id = Object.keys(metadata.files)[0]; metadata.files[id] = btoa("changed asset bytes"); node.textContent = JSON.stringify(metadata);
    try { await window.workshop.importLyricsHtml(new Blob([doc.documentElement.outerHTML])); return "accepted"; } catch (error) { return String(error); }
  }, documents.values().next().value);
  assert.match(corrupted, /素材校验失败/, "modified resource bytes cannot be installed under a trusted content hash");
  for (const work of exports) {
    console.log(`Verifying ${work.settings.preset}: package information and original hosted effect${work.legacy ? " (user's existing file)" : ""}`);
    const context = await browser.newContext({ viewport: { width: 960, height: 540 } });
    const errors = [], external = [];
    await context.route(/^https?:/, route => { external.push(route.request().url()); return route.abort(); });
    const page = await context.newPage();
    page.on("pageerror", error => errors.push(error.message));
    await page.goto(pathToFileURL(work.file).href, { waitUntil: "load" });
    await page.getByRole("heading",{name:work.name,exact:true}).waitFor();
    await page.getByText("歌词作品包",{exact:true}).waitFor();
    assert.equal(await page.evaluate(()=>!!window.RustMusicLyrics),false,"opening a package must not initialize a second lyric renderer");
    assert.equal(await page.evaluate(()=>document.documentElement.dataset.authorEdit),undefined,"packaged effect scripts must remain inactive outside the player");
    assert.equal(await page.locator('#root > *').count(),0);
    await page.screenshot({ path: path.join(out, `${artifactName(work.settings.preset)}-standalone.png`), omitBackground: true });
    assert.deepEqual(errors, [], "package information must be readable without running effect code");
    assert.deepEqual(external, [], "opening the package must not fetch resources or start a player connection");
    results.push({ preset: work.settings.preset, standalone: true, externalRequests: external, errors });
    await context.close();

    const live = await browser.newContext({ viewport: { width: 960, height: 540 } });
    const output = await live.newPage();
    const liveErrors = [];
    output.on("pageerror", error => liveErrors.push(error.message));
    const consoleErrors = [];
    output.on("console", message => { if (message.type() === "error") consoleErrors.push(message.text().slice(0, 600)); });
    playingSince = 0;
    state = { settings: work.settings, trackKey: "song-a", title: "Live song", artist: "Workshop", playing: false, positionMs: 1200, durationMs: 18000, canvasEnabled: true,
      lyrics: { synced: true, lines: ["First lyric line", "Second lyric line", "Third lyric line"].map((text, index) => ({ text, timeMs: index * 6000 })) } };
    await output.goto("http://127.0.0.1:1467/lyrics");
    try {
      await output.waitForFunction(() => document.documentElement.dataset.workshopReady === "true", undefined, { timeout: 30000 });
    } catch (error) {
      console.log(JSON.stringify({ liveErrors, consoleErrors, frames: await Promise.all(output.frames().map(async frame => ({ url: frame.url(), status: await frame.evaluate(() => ({ error: document.querySelector('#error')?.textContent, root: document.querySelector('#root')?.innerText.slice(0, 200), bridge: !!window.RustMusicLyrics, settings: window.RustMusicLyrics?.getState().settings?.preset })) }))) }, null, 2));
      throw error;
    }
    const frame = output.frames().find(frame => frame.url().includes("/workshop-files/"));
    assert.equal(new URL(frame.url()).search,"?runtime=2","existing cached documents must reload with the corrected graphic-engine policy");
    if (!work.legacy) await frame.waitForFunction(() => document.documentElement.dataset.authorEdit === "executed");
    if(community.has(work.settings.preset)){
      await frame.locator('[data-community-state="ready"]').waitFor();
      const prefix=`/workshop-resources/${work.settings.workshopFile}/`;
      assert.ok(resourceRequests.some(path=>path.startsWith(prefix)&&path.endsWith("/client.mjs")),"portable works must run the exact original entry from their isolated resource directory");
      if(["visualizer-prompt","visualizer-kinetic","lizi-001-particles"].includes(community.get(work.settings.preset).manifest.id)){
        await frame.locator("iframe").waitFor();
        await output.waitForTimeout(1500);
        assert.ok(output.frames().some(child=>child.parentFrame()===frame),"original iframe renderers must remain usable inside the isolated work");
      }
    }
    if (!work.legacy) {
      assert.equal(await frame.evaluate(()=>document.documentElement.style.getPropertyValue("--rustmusic-spark-size")),"12","saved controls reach hosted effect CSS variables");
      state.settings.customHtmlValues["spark-size"]=20;
      await frame.waitForFunction(()=>document.documentElement.style.getPropertyValue("--rustmusic-spark-size")==="20");
    }
    if (work.engine==="jizura" || work.settings.preset==="folia-lumiere") {
      await frame.locator("canvas").first().waitFor();
      await frame.waitForTimeout(1500);
      const pixels=await frame.locator("canvas").first().screenshot({omitBackground:true});
      assert.ok(await controller.evaluate(async data=>{
        const bitmap=await createImageBitmap(new Blob([Uint8Array.from(atob(data),c=>c.charCodeAt(0))],{type:"image/png"}));
        const canvas=document.createElement("canvas");canvas.width=bitmap.width;canvas.height=bitmap.height;
        const context=canvas.getContext("2d");context.drawImage(bitmap,0,0);bitmap.close();
        const bytes=context.getImageData(0,0,canvas.width,canvas.height).data;
        return bytes.some((value,index)=>index%4===3 && value>0);
      },pixels.toString("base64")),"the original graphic renderer must draw visible pixels rather than falling back to plain text");
    }
    assert.equal(await frame.evaluate(() => RustMusicLyrics.getState().positionMs), 1200, "paused lyrics preserve exact player timing");
    state.positionMs = 7800;
    await frame.waitForFunction(() => RustMusicLyrics.getState().positionMs === 7800);
    if (work.engine === "jizura") await frame.waitForFunction(() => Math.abs(Number(document.querySelector("canvas").dataset.time) - 7.8) < 0.01);
    const requestsBefore = supplementalRequests;
    if (work.engine === "folia") state.settings.foliaAppearance = {...state.settings.foliaAppearance,fontFile:replacementFontId};
    else state.settings.jizura.fontFiles.custom = replacementFontId;
    await frame.waitForFunction(id => !!RustMusicLyrics.asset('/fonts/'+id), replacementFontId);
    await output.waitForTimeout(250);
    assert.equal(supplementalRequests,requestsBefore+1,"new fonts are transferred once when edited, rather than every lyric progress update");
    assert.ok(await frame.evaluate(() => {
      try { void parent.document.body; return false; } catch { return true; }
    }), "imported effects cannot access the player host document");
    assert.equal(await frame.evaluate(()=>!!window.__TAURI_INTERNALS__),false,"graphic compatibility must not expose native player commands");
    assert.equal(await frame.evaluate(async () => {
      try { await fetch("http://127.0.0.1:1467/private"); return false; } catch { return true; }
    }), true, "single-file effects cannot call private local APIs");
    state.trackKey = "song-b"; state.positionMs = 13000;
    await frame.waitForFunction(() => RustMusicLyrics.getState().trackKey === "song-b");
    playingSince = Date.now(); state.playing = true;
    await frame.waitForFunction(() => RustMusicLyrics.getState().playing);
    const before = await frame.evaluate(() => RustMusicLyrics.getState().positionMs);
    await output.waitForTimeout(250);
    assert.ok(await frame.evaluate(() => RustMusicLyrics.getState().positionMs) > before, "hosted animation follows the active player clock");
    await output.screenshot({ path: path.join(out, `${artifactName(work.settings.preset)}-hosted.png`), omitBackground: true });
    assert.deepEqual(liveErrors, [], "the sandboxed output must render without errors");
    assert.ok(!consoleErrors.some(error=>/runtime initialization failed|unsafe-eval/.test(error)),"GPU initialization failures cannot silently downgrade an imported visual style");
    results[results.length - 1].hosted = true;
    await output.goto("http://127.0.0.1:1467/video-export/test/page");
    await output.waitForFunction(() => document.documentElement.dataset.workshopReady === "true");
    const exportFrame = output.frames().find(frame => frame.url().includes("/workshop-files/"));
    assert.equal(await exportFrame.evaluate(() => RustMusicLyrics.getState().exporting), true,"export dimensions propagate through the sandbox instead of using the live preview aspect ratio");
    await live.close();
  }
  await writeFile(path.join(out, "verification.json"), JSON.stringify({ passed: true, results,resourceRequests }, null, 2));
  console.log(JSON.stringify({ passed: true, results }, null, 2));
} finally {
  await browser?.close(); await server.close();
}
