import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createRequire } from "node:module";
import { createServer as createNetServer } from "node:net";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const output = path.join(root, "outputs/folia-mod-market-tests");
const { chromium } = createRequire(process.env.RUSTMUSIC_TEST_RUNTIME || import.meta.url)("playwright");
const { unzipSync, zipSync, strToU8 } = createRequire(path.join(root, "folia-overlay/package.json"))("fflate");
const loopback = "http://127.0.0.1:17842";
const fixtures = new Map(), staged = new Map();
const report = { startedAt: new Date().toISOString(), results: [], failures: [] };
await mkdir(output, { recursive: true });

function archive(bytes) {
  const files = unzipSync(bytes);
  const manifestPath = Object.keys(files).find(name => /(^|\/)mod\.json$/.test(name));
  assert.ok(manifestPath, "a real marketplace archive must retain its original manifest");
  const manifest = JSON.parse(new TextDecoder().decode(files[manifestPath]));
  const prefix = manifestPath.slice(0, -"mod.json".length);
  const hash = createHash("sha256").update(bytes).digest("hex");
  const packageInfo = { packageId: manifest.id, name: manifest.name, version: manifest.version, hash,
    moduleUrl: `/folia-community/${hash}/${manifest.client}`, manifest, modes: [] };
  const fixture = { package: packageInfo, archive:Buffer.from(bytes).toString("base64"), files: Object.fromEntries(Object.entries(files).map(([name, data]) => [name.slice(prefix.length), data])),
    market: { id: manifest.id, name: manifest.name, version: manifest.version, description: manifest.description || "原始 ZIP 回归", author: manifest.author, size: bytes.length, sha256: hash } };
  fixtures.set(manifest.id, fixture);
  return fixture;
}

const upstream = await (await fetch("https://folium-compound.cielaniska.top/catalog.json")).json();
for (const id of ["sample-aurora-visualizer", "visualizer-prompt", "visualizer-kinetic", "lizi-001-particles"]) {
  const entry = upstream.mods.find(item => item.id === id);
  assert.ok(entry, `the authoritative marketplace must include ${id}`);
  const response = await fetch(new URL(entry.download.url, "https://folium-compound.cielaniska.top"));
  assert.equal(response.status, 200);
  const bytes = new Uint8Array(await response.arrayBuffer());
  assert.equal(createHash("sha256").update(bytes).digest("hex"), entry.download.sha256,
    "the UI test must inspect genuine, hash-verified community packages rather than regenerated lookalikes");
  assert.equal(bytes.length, entry.download.size);
  archive(bytes);
  await writeFile(path.join(output, `${id}.zip`), bytes);
}
function synthetic(id, activation) {
  return archive(zipSync({ "mod.json": strToU8(JSON.stringify({ id, name: id, version: "1.0.0", folium: 1, client: "client.mjs" })),
    "client.mjs": strToU8(`export default function(folium){window.inspectActivations=(window.inspectActivations||0)+1;${activation}}`) }));
}
const counter = synthetic("market-regression-style", `folium.registries.visualizers.register({id:"stage",label:{"zh-CN":"回归样式"},settings:[{key:"speed",type:"number",defaultValue:1,min:0,max:5}],mount(element,ctx){const p=document.createElement("p");p.textContent=ctx.lines[0]?.fullText||"test";element.append(p);return()=>p.remove();}});`);
const broken = synthetic("market-regression-error", 'throw new Error("fixture activation failure");');
const stalled = synthetic("market-regression-timeout", "return new Promise(()=>{});");
const tool = synthetic("market-regression-tool", ""); tool.market.category="tool";tool.market.runtime="extension";
const future = synthetic("market-regression-folium2", "");future.market.category="ai";future.market.runtime="extension";future.market.folium=2;
let selected = counter.package.packageId, failRegistration = false, calls = [], hostedState = {}, runtimeAvailable=false, runtimeRunning=false, failExtension=false;
const extensionMods=new Map();
const pageHtml = '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/folia.css"><div id="root"></div><script type="module" src="/folia.js"></script>';
const harness = '<!doctype html><meta charset="utf-8"><div id="root"></div><script type="module">import React from "react";import{createRoot}from"react-dom/client";import Market from"/src/components/FoliaModMarket.tsx";const root=createRoot(document.getElementById("root"));window.mountLyricSettings=async()=>{const{default:Settings}=await import("/src/components/ObsLyricsSettings.tsx");root.render(React.createElement(Settings))};window.mountMarket=()=>root.render(React.createElement(Market));mountMarket();</script>';
const canvasHarness = '<!doctype html><meta charset="utf-8"><div id="root"></div><script type="module">import React from"react";import{createRoot}from"react-dom/client";import Canvas from"/src/components/CanvasLyricsEditor.tsx";import{initial}from"/src/obsLyricsPresets.ts";window.fixtureActions=[];window.playerFixture={current:{kind:"local",path:"scene.wav",title:"Scene bridge song",artist:"Regression"},lyrics:{synced:true,lines:Array.from({length:10},(_,i)=>({timeMs:i*3000,text:`Scene lyric ${i} bridge`}))},dur:30000,pos:1200,volume:.5,playing:false,togglePlay(){fixtureActions.push(["toggle"])},seek(value){fixtureActions.push(["seek",value])},setVolume(value){fixtureActions.push(["volume",value])}};const root=createRoot(document.getElementById("root"));window.canvasTest={mount(mode){root.render(React.createElement(Canvas,{value:{...initial,preset:`folia-${mode}`},disabled:false,onSave:async()=>{}}))},unmount(){root.unmount()}};</script>';
const testPort = await new Promise((resolve, reject) => {
  const probe = createNetServer();
  probe.on("error", reject);
  probe.listen(0, "127.0.0.1", () => { const port = probe.address().port; probe.close(() => resolve(port)); });
});
const server = await createServer({ root, cacheDir: path.join(output, ".vite"), appType: "custom", plugins: [{ name: "market-test-host", enforce: "pre",
  resolveId(source, importer) {
    if ((importer?.endsWith("/src/components/FoliaModMarket.tsx") || importer?.endsWith("/src/components/ObsLyricsSettings.tsx") || importer?.endsWith("/src/hooks/useFoliaCommunityPlayback.ts")) && source === "../store") return "\0market-test-store";
    if(importer?.endsWith("/src/components/ObsLyricsSettings.tsx")){
      if(source==="../obsLyricsUpdates")return "\0market-test-updates";
      if(source==="../useDetachedLyricsPreview")return "\0market-test-detached";
      if(source==="../useLyricsOutputs")return "\0market-test-outputs";
      if(["./LyricsFontPicker","./LyricsVideoExport","./ObsLyricsApiSettings","./ObsLyricsCanvases"].includes(source))return "\0market-test-child";
    }
    if (importer?.endsWith("/src/components/FoliaModMarket.tsx") && source.endsWith("community-catalog.json")) return "\0market-test-builtins";
  },
  load(id) {
    if (id === "\0market-test-store") return 'import{useSyncExternalStore}from"react";const listeners=new Set();window.fixtureStore={view:"community",pendingFoliaCommunityMode:null,lyricsAltMode:"translation",setLyricsAltMode(){}};export function useStore(selector){return useSyncExternalStore(listener=>{listeners.add(listener);return()=>listeners.delete(listener)},()=>selector(window.fixtureStore))};useStore.setState=value=>{window.marketStorePatch=value;window.fixtureStore={...window.fixtureStore,...value};for(const listener of listeners)listener()};useStore.getState=()=>({...window.fixtureStore,...window.playerFixture});';
    if(id==="\0market-test-updates")return 'export async function fetchStyles(){return{version:"fixture",styles:[]}};export async function saveLyricsSettings(value){return value}';
    if(id==="\0market-test-detached")return 'export const useDetachedLyricsPreview=()=>({detached:false,busy:false,toggle(){}})';
    if(id==="\0market-test-outputs")return 'export const useLyricsOutputs=()=>({outputs:[],loaded:true});export const spoutName=()=>"fixture"';
    if(id==="\0market-test-child")return 'import{useEffect}from"react";export default function Fixture(props){useEffect(()=>{props.onEnabledChange?.(false)},[]);return null}';
    // Simulate a player installed before these marketplace styles existed.
    if (id === "\0market-test-builtins") return "export default {modes:[],packages:[]}";
  },
}], server: { host: "127.0.0.1", port: testPort, hmr: false, watch: { ignored: ["**/src-tauri/target/**", "**/outputs/**", "**/_release/**"] } } });
server.middlewares.use(async (req, res, next) => {
  const pathname = new URL(req.url, "http://127.0.0.1").pathname;
  if (pathname === "/__market-test") { res.setHeader("Content-Type", "text/html"); return res.end(await server.transformIndexHtml(pathname, harness)); }
  if (pathname === "/__canvas-test") { res.setHeader("Content-Type", "text/html"); return res.end(await server.transformIndexHtml(pathname, canvasHarness)); }
  if (pathname !== "/__mock-command") return next();
  try {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    const { command, args } = JSON.parse(Buffer.concat(chunks).toString());
    calls.push({ command, args });
    let result;
    if (command === "list_folia_community_packages") result = [...staged.values()];
    else if (command === "fetch_folia_community_market") result = { mods: [...fixtures.values()].map(item => item.market) };
    else if(command==="plugin:event|listen")result=1;
    else if(command==="plugin:event|unlisten")result=null;
    else if(command==="get_obs_lyrics_settings"){await new Promise(resolve=>setTimeout(resolve,200));result=JSON.stringify({preset:"classic"});}
    else if(command==="get_obs_lyrics_templates")result="[]";
    else if(command==="get_open_obs_lyrics_canvases")result=[];
    else if(command==="folia_extension_status")result={available:runtimeAvailable,enabled:[...extensionMods.values()].some(mod=>mod.enabled),running:runtimeRunning,installedMods:[...extensionMods.values()]};
    else if(command==="install_folia_extension_runtime"){runtimeAvailable=true;result={installed:true};}
    else if(command==="install_folia_extension_market_package"){
      assert.equal(runtimeAvailable,true);runtimeRunning=true;
      if(failExtension)result={ok:false,error:"fixture extension install refused"};
      else{const fixture=fixtures.get(args.id);extensionMods.set(args.id,{id:args.id,name:fixture.market.name,version:fixture.market.version,enabled:false,status:"disabled"});result={ok:true,mods:[...extensionMods.values()]};}
    }
    else if(command==="folia_extension_call"){
      assert.equal(runtimeAvailable,true);runtimeRunning=true;
      if(args.method==="listMods")result={mods:[...extensionMods.values()]};
      else if(args.method==="setModEnabled"){
        if(failExtension)result={ok:false,error:"fixture enable declined"};
        else{const mod=extensionMods.get(args.params[0]);mod.enabled=args.params[1];mod.status=mod.enabled?"loaded":"disabled";result={ok:true,mods:[...extensionMods.values()]};}
      }else throw Error(`Unexpected extension method ${args.method}`);
    }
    else if (command === "plugin:dialog|open") result = selected;
    else if (command === "validate_obs_lyrics_template") result = null;
    else if (command === "get_lyrics_workshop_runtime") {
      assert.equal(args.engine, "folia");
      assert.equal(args.preset, "folia-mod:market-regression-style:stage");
      result={scripts:["window.originalEngine=true"],css:"",workers:{},license:"fixture",source:"https://example.invalid/source",community:{archive:counter.archive,manifest:counter.package.manifest,descriptor:staged.get(counter.package.hash).modes[0]}};
    }
    else if (command === "install_folia_community_market_package" || command === "import_folia_community_package") {
      const fixture = fixtures.get(args.id || args.path);
      assert.ok(fixture, "the mocked native import must resolve an actual ZIP fixture");
      result = structuredClone(fixture.package); staged.set(result.hash, result);
    } else if (command === "register_folia_community_modes") {
      if (failRegistration) throw Error("fixture registry failure");
      const pack = staged.get(args.hash);
      assert.ok(pack && args.modes.length);
      assert.ok(args.modes.every(mode => mode.hash === pack.hash && mode.moduleUrl === pack.moduleUrl));
      pack.modes = args.modes; result = null;
    } else throw Error(`Unexpected market command: ${command}`);
    res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify({ result }));
  } catch (error) { res.setHeader("Content-Type", "application/json"); res.end(JSON.stringify({ error: error.message })); }
});

async function interceptPlayer(route) {
  const url = new URL(route.request().url());
  const send = (contentType, body, status = 200) => route.fulfill({ status, contentType, body });
  if (url.pathname === "/folia") return send("text/html", pageHtml);
  if (url.pathname === "/state") return send("application/json", JSON.stringify(hostedState));
  if (url.pathname === "/folia-community/catalog") return send("application/json", JSON.stringify({ packages: [...staged.values()], modes: [...staged.values()].flatMap(pack => pack.modes) }));
  const match = /^\/folia-community\/([a-f0-9]{64})\/(.+)$/.exec(url.pathname);
  if (match) {
    const fixture = [...fixtures.values()].find(item => item.package.hash === match[1]);
    const content = fixture?.files[match[2]];
    return send(/\.m?js$/.test(match[2]) ? "text/javascript" : match[2].endsWith(".css") ? "text/css" : "application/octet-stream", content ? Buffer.from(content) : "missing package resource", content ? 200 : 404);
  }
  if (["/folia.js", "/folia.css"].includes(url.pathname) || url.pathname.startsWith("/assets/")) {
    return send(url.pathname.endsWith(".css") ? "text/css" : "text/javascript", await readFile(path.join(root, "folia-overlay/dist", url.pathname)));
  }
  return send("text/plain", "Unexpected intercepted player request", 404);
}
const article = (page, id) => page.getByRole("article").filter({ has: page.getByRole("heading", { name: fixtures.get(id).market.name, exact: true }) });
async function waitStatus(page, text) { await page.getByRole("status").filter({ hasText: text }).waitFor({ timeout: 45000 }); }
async function check(name, run) {
  if(process.env.MARKET_WORKFLOW&&!name.includes(process.env.MARKET_WORKFLOW))return;
  try { const detail = await run(); report.results.push({ name, passed: true, ...detail }); console.log(`PASS ${name}`); }
  catch (error) { report.results.push({ name, passed: false, error: error.stack }); report.failures.push(name); console.log(`FAIL ${name}: ${error.message}`); }
}
function lyricState(mode) {
  return { canvasEnabled: true, trackKey: "market-test", title: "Market test song", artist: "Regression", playing: false, durationMs: 30000, positionMs: 1200,
    lyrics: { synced: true, lines: Array.from({ length: 10 }, (_, index) => ({ timeMs: index * 3000, text: `Market lyric ${index} regression` })) },
    settings: { preset: `folia-${mode}`, motion: true, foliaAppearance: { hideTranslationSubtitle: true } } };
}

let browser, context, page;
try {
  await server.listen();
  const origin = server.resolvedUrls.local[0].replace(/\/$/, "");
  browser = await chromium.launch({ channel: "msedge", headless: true });
  context = await browser.newContext({ viewport: { width: 1040, height: 800 } });
  // Every request to the running player's address is fulfilled from fixtures;
  // this regression suite never contacts or controls the real player.
  await context.route(`${loopback}/**`, interceptPlayer);
  await context.route("https://fonts.googleapis.com/**", route => route.fulfill({ contentType: "text/css", body: "" }));
  await context.addInitScript(() => {
    if (location.hostname !== "127.0.0.1" || location.port === "17842") return;
    const setTimer = window.setTimeout;
    window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
    window.setTimeout = (callback, delay, ...args) => setTimer(callback, delay === 30000 && window.accelerateInspectionTimeout ? 250 : delay, ...args);
    window.__TAURI_INTERNALS__ = { transformCallback:()=>1,invoke: async (command, args) => {
      const value = await (await fetch("/__mock-command", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ command, args }) })).json();
      if (value.error) throw Error(value.error); return value.result;
    } };
  });
  page = await context.newPage();
  const errors = []; report.uiErrors = errors; page.on("pageerror", error => errors.push(error.message));
  page.on("console", message => { if (message.type() === "error") console.log(`BROWSER ${message.text().slice(0, 600)}`); });
  await page.goto(`${origin}/__market-test`);
  await page.getByRole("heading", { name: "模组市场", exact: true }).waitFor();

  await check("all categories keep extension installation explicit and preserve original loader failures", async()=>{
    await article(page,future.market.id).getByText("需要 Folium 2，当前社区扩展组件暂不支持",{exact:true}).waitFor();
    assert.equal(await article(page,future.market.id).getByRole("button",{name:"安装",exact:true}).count(),0,"mirrored newer-major packages must stay visible without offering a falsely compatible installer");
    await article(page,tool.market.id).getByText("需要社区扩展组件",{exact:true}).waitFor();
    assert.equal(calls.some(call=>call.command==="folia_extension_call"),false,"opening the market must not launch the optional native runtime");
    await page.getByRole("combobox",{name:"模组分类"}).selectOption("tool");
    assert.equal(await page.getByRole("article").count(),1,"tool categories must remain searchable independently from visualizers");
    await page.getByRole("button",{name:"安装社区扩展组件",exact:true}).click();
    await waitStatus(page,"社区扩展组件已安装");
    assert.equal(runtimeRunning,false,"downloading the optional component must not launch it");
    failExtension=true;
    await article(page,tool.market.id).getByRole("button",{name:"安装",exact:true}).click();
    await waitStatus(page,"fixture extension install refused");
    assert.equal(extensionMods.size,0,"an original loader result with ok:false is a real installation failure");
    failExtension=false;
    await article(page,tool.market.id).getByRole("button",{name:"安装",exact:true}).click();
    await waitStatus(page,"已安装，请确认权限后启用");
    assert.equal(extensionMods.get(tool.market.id).enabled,false,"extensions must retain upstream's disabled-after-install behavior");
    const visualCalls=calls.filter(call=>["register_folia_community_modes","import_folia_community_package"].includes(call.command)).length;
    failExtension=true;
    await article(page,tool.market.id).getByRole("button",{name:"启用",exact:true}).click();
    await waitStatus(page,"fixture enable declined");
    assert.equal(extensionMods.get(tool.market.id).enabled,false,"a declined permission dialog cannot be reported as enabled");
    failExtension=false;
    await article(page,tool.market.id).getByRole("button",{name:"启用",exact:true}).click();
    await article(page,tool.market.id).getByRole("button",{name:"停用",exact:true}).waitFor();
    await article(page,tool.market.id).getByRole("button",{name:"停用",exact:true}).click();
    await article(page,tool.market.id).getByRole("button",{name:"启用",exact:true}).waitFor();
    assert.equal(calls.filter(call=>["register_folia_community_modes","import_folia_community_package"].includes(call.command)).length,visualCalls,"native extensions must not be run by the browser-only lyric installer");
    runtimeRunning=false;
    const nativeCalls=calls.filter(call=>call.command==="folia_extension_call").length;
    await page.getByRole("button",{name:"刷新模组市场",exact:true}).click();
    await article(page,tool.market.id).getByText("已安装 · 未启用",{exact:true}).waitFor();
    assert.equal(await article(page,tool.market.id).getByRole("button",{name:"安装",exact:true}).count(),0,"stopping the optional runtime must preserve its installed package inventory");
    assert.equal(calls.filter(call=>call.command==="folia_extension_call").length,nativeCalls,"reading installed metadata after shutdown must not start the host again");
    await page.getByRole("combobox",{name:"模组分类"}).selectOption("");
  });

  await check("local ZIP import, registration and selection", async () => {
    selected = counter.package.packageId;
    await page.getByRole("button", { name: "导入歌词包", exact: true }).click();
    await waitStatus(page, "已安装");
    const saved = staged.get(counter.package.hash);
    assert.equal(saved.modes[0].mode, `mod:${counter.package.packageId}:stage`);
    assert.equal(saved.modes[0].defaults.speed, 1, "registered style defaults must come from the original runtime schema");
    assert.equal(calls.filter(call => call.command === "register_folia_community_modes").length, 1,
      "onLoad and importer-ready duplicates must result in a single successful native registration");
    await article(page, selected).getByRole("button", { name: "使用", exact: true }).click();
    assert.equal(await page.evaluate(() => marketStorePatch.pendingFoliaCommunityMode), saved.modes[0].mode,"selection must survive while the lyric settings page is not mounted");
    assert.equal(await page.evaluate(() => marketStorePatch.view), "settings","using a style from the independent community page must navigate to settings");
    assert.equal(await page.evaluate(() => marketStorePatch.pendingSettingsSection), "settings-web-lyrics");
    assert.equal(page.frames().length, 1, "a successful inspection must destroy its temporary iframe");
    await page.evaluate(()=>mountLyricSettings());
    await page.waitForFunction(()=>document.querySelector('#lyrics-style-select')?.value==="folia-mod:market-regression-style:stage");
    assert.equal(await page.evaluate(()=>fixtureStore.pendingFoliaCommunityMode),null,"the mounted editor must consume its pending mode after saved settings finish loading");
    await page.waitForTimeout(300);
    assert.equal(await page.getByRole("combobox",{name:"歌词风格",exact:true}).inputValue(),"folia-mod:market-regression-style:stage","a late settings response must not restore the previous style over the market selection");
    await page.evaluate(()=>mountMarket());
    await page.getByRole("heading",{name:"模组市场",exact:true}).waitFor();
    return { mode: saved.modes[0].mode };
  });

  await check("download a genuine marketplace ZIP and render its original module", async () => {
    const id = "sample-aurora-visualizer";
    await article(page, id).getByRole("button", { name: "安装", exact: true }).click();
    await waitStatus(page, "已安装");
    const saved = staged.get(fixtures.get(id).package.hash);
    assert.equal(saved.modes[0].mode, "mod:sample-aurora-visualizer:aurora-text");
    hostedState = lyricState(saved.modes[0].mode);
    const live = await context.newPage();
    const requested = []; live.on("request", request => requested.push(request.url()));
    await live.goto(`${loopback}/folia`);
    const container = live.locator(`[data-folia-community="${saved.modes[0].mode}"]`);
    await container.waitFor();
    await live.waitForFunction(() => document.querySelector("[data-folia-community]")?.dataset.communityState === "ready");
    assert.ok(requested.some(url => url.endsWith(saved.moduleUrl)), "the selected style must load its installed hash-addressed source rather than silently use the bundled copy");
    await live.waitForTimeout(300);
    assert.ok((await container.textContent()).includes("Market"), "the genuine module must display the player's lyric lines");
    await live.screenshot({ path: path.join(output, "imported-aurora.png"), omitBackground: true });
    await live.close();
    return { hash: saved.hash, mode: saved.modes[0].mode };
  });

  await check("failed module activation never becomes installed", async () => {
    selected = broken.package.packageId;
    await page.getByRole("button", { name: "导入歌词包", exact: true }).click();
    await waitStatus(page, "fixture activation failure");
    assert.equal(page.frames().length, 1);
    assert.equal(staged.get(broken.package.hash).modes.length, 0);
    await page.getByRole("button", { name: "刷新模组市场", exact: true }).click();
    await article(page, selected).getByRole("button", { name: "更新", exact: true }).waitFor();
    assert.equal(await article(page, selected).getByText("已安装", { exact: true }).count(), 0,
      "an extracted but unregistered archive must not be advertised as installed");
  });

  await check("inspection timeout destroys the child and permits another install", async () => {
    selected = stalled.package.packageId;
    await page.evaluate(() => { accelerateInspectionTimeout = true; });
    await page.getByRole("button", { name: "导入歌词包", exact: true }).click();
    await waitStatus(page, "读取模组超时");
    assert.equal(page.frames().length, 1);
    assert.equal(staged.get(stalled.package.hash).modes.length, 0);
    await page.evaluate(() => { accelerateInspectionTimeout = false; });
    assert.equal(await page.getByRole("button", { name: "导入歌词包", exact: true }).isEnabled(), true);
  });

  await check("native registration failure preserves an uninstalled UI", async () => {
    selected = "visualizer-prompt"; failRegistration = true;
    await page.getByRole("button", { name: "导入歌词包", exact: true }).click();
    await waitStatus(page, "fixture registry failure");
    failRegistration = false;
    assert.equal(staged.get(fixtures.get(selected).package.hash).modes.length, 0);
    await page.getByRole("button", { name: "刷新模组市场", exact: true }).click();
    await article(page, selected).getByRole("button", { name: "更新", exact: true }).waitFor();
    assert.equal(await article(page, selected).getByText("已安装", { exact: true }).count(), 0);
  });

  await check("duplicate inspection messages activate a package only once", async () => {
    await page.evaluate(({ origin, pack }) => new Promise(resolve => {
      const frame = document.createElement("iframe"); frame.title = "Duplicate inspection test"; frame.src = `${origin}/folia#community-import`;
      const receive = event => {
        if (event.source !== frame.contentWindow || event.origin !== origin) return;
        if (event.data?.type === "folia-community-importer-ready") {
          for (let i = 0; i < 3; i++) frame.contentWindow.postMessage({ type: "folia-community-inspect", requestId: "duplicate", package: pack }, origin);
        }
        if (event.data?.type === "folia-community-inspected") { window.removeEventListener("message", receive); resolve(); }
      };
      window.addEventListener("message", receive); document.body.append(frame);
    }), { origin: loopback, pack: counter.package });
    const inspector = page.frames().find(frame => frame.url().endsWith("#community-import"));
    assert.ok(inspector);
    await page.waitForTimeout(200);
    assert.equal(await inspector.evaluate(() => window.inspectActivations), 1,
      "duplicate ready/load retries must not create duplicate plugin registrations or timers");
    await page.getByTitle("Duplicate inspection test").evaluate(frame => frame.remove());
  });

  await check("original Prompt and Kinetic ZIPs resolve their native iframe assets", async () => {
    const details = [];
    for (const id of ["visualizer-prompt", "visualizer-kinetic"]) {
      selected = id;
      await page.getByRole("button", { name: "导入歌词包", exact: true }).click();
      await waitStatus(page, `“${fixtures.get(id).package.name}”已安装`);
      const saved = staged.get(fixtures.get(id).package.hash);
      hostedState = { ...lyricState(saved.modes[0].mode), playing: true };
      const live = await context.newPage();
      const requested = [], failed = [];
      live.on("request", request => requested.push(request.url()));
      live.on("response", response => { if (response.status() >= 400) failed.push(response.url()); });
      await live.goto(`${loopback}/folia`);
      const container = live.locator(`[data-folia-community="${saved.modes[0].mode}"]`);
      await live.waitForFunction(() => document.querySelector("[data-folia-community]")?.dataset.communityState === "ready");
      const inner = await container.locator("iframe").elementHandle();
      const effect = await inner.contentFrame();
      await effect.waitForFunction(() => [...document.querySelectorAll("canvas")].some(canvas => canvas.width > 0 && canvas.height > 0), undefined, { timeout: 30000 });
      const expected = id === "visualizer-prompt" ? "/stage/stage.js" : "/jizura/jizura.engine.js";
      assert.ok(requested.some(url => url.includes(saved.hash) && url.endsWith(expected)),
        "unmodified ZIP iframe pages must find their real relative runtime through the hash-addressed base URL");
      assert.deepEqual(failed, []);
      await live.screenshot({ path: path.join(output, `${id}-original.png`), omitBackground: true });
      hostedState.canvasEnabled = false;
      await container.waitFor({ state: "detached" });
      await live.waitForTimeout(100);
      assert.equal(live.frames().length, 1, "retiring an original ZIP renderer must destroy its nested browsing context");
      details.push({ mode: saved.modes[0].mode, hash: saved.hash, runtime: expected });
      await live.close();
    }
    return { packages: details };
  });

  await check("native Kinetic settings editor, playback bridge and realm disposal", async () => {
    const kinetic = staged.get(fixtures.get("visualizer-kinetic").package.hash);
    const aurora = staged.get(fixtures.get("sample-aurora-visualizer").package.hash);
    await page.evaluate(({ origin, mode }) => {
      const frame = document.createElement("iframe"); frame.title = "Native community settings";
      frame.style.cssText = "position:fixed;inset:0;width:100%;height:100%;border:0;background:white;z-index:999999";
      window.nativeSettings = { frame, preset: `folia-${mode}`, ready: 0, controls: [] };
      const receive = event => {
        if (event.source !== frame.contentWindow || event.origin !== origin) return;
        if (event.data?.type === "folia-settings-ready") {
          nativeSettings.ready++;
          frame.contentWindow.postMessage({ type: "folia-settings-init", settings: { preset: nativeSettings.preset }, altMode: "translation", daylight: false,
            communityPlayback: { song: { title: "Market test song", artist: "Regression" }, state: "paused", position: 1.2, duration: 30, volume: 0.5,
              lines: Array.from({ length: 10 }, (_, index) => ({ startTime: index * 3, endTime: (index + 1) * 3, fullText: `Market lyric ${index} regression`, words: [] })) } }, origin);
        }
        if (event.data?.type === "folia-community-playback-control") nativeSettings.controls.push(event.data);
      };
      nativeSettings.dispose = () => { window.removeEventListener("message", receive); frame.remove(); };
      window.addEventListener("message", receive); frame.src = `${origin}/folia#settings`; document.body.append(frame);
    }, { origin: loopback, mode: kinetic.modes[0].mode });
    const settingsFrame = page.frameLocator('iframe[title="Native community settings"]');
    await settingsFrame.getByRole("button", { name: /文字PV 操作台/ }).click();
    const editorElement = await settingsFrame.locator('iframe[title="文字PV 操作台"]').elementHandle();
    const editor = await editorElement.contentFrame();
    await editor.waitForFunction(() => !!window.J, undefined, { timeout: 30000 });
    await editor.evaluate(() => {
      for (const message of [{ type: "toggle-play" }, { type: "user-seek", time: 2.5 }, { type: "volume", volume: 0.4 }]) parent.postMessage({ source: "jizura-editor-host", ...message }, "*");
    });
    await page.waitForFunction(() => nativeSettings.controls.length === 3);
    assert.deepEqual(await page.evaluate(() => nativeSettings.controls.map(({ action, value }) => ({ action, ...(value === undefined ? {} : { value }) }))),
      [{ action: "toggle" }, { action: "seek", value: 2.5 }, { action: "volume", value: 0.4 }]);
    const oldContext = editor;
    await page.evaluate(({ mode, origin }) => {
      nativeSettings.preset = `folia-${mode}`;
      nativeSettings.frame.contentWindow.postMessage({ type: "folia-settings-init", settings: { preset: nativeSettings.preset }, altMode: "translation", daylight: false }, origin);
    }, { mode: aurora.modes[0].mode, origin: loopback });
    await page.waitForFunction(() => nativeSettings.ready >= 2);
    await settingsFrame.locator(`[data-folia-community-settings="${aurora.modes[0].mode}"]`).waitFor();
    assert.equal(oldContext.isDetached(), true, "switching away from an imported native panel must destroy its editor and JavaScript realm");
    assert.equal(await settingsFrame.locator('iframe[title="文字PV 操作台"]').count(), 0);
    await page.evaluate(origin => nativeSettings.frame.contentWindow.postMessage({ type: "folia-community-refresh" }, origin), loopback);
    await page.waitForFunction(() => nativeSettings.ready >= 3);
    await page.evaluate(() => nativeSettings.dispose());
    assert.equal(page.frames().length, 1, "closing the settings frame must release every imported editor context");
  });

  await check("package updates retire removed modes without erasing other installed or bundled styles", async () => {
    const result = await page.evaluate(async () => {
      const { registerFoliaCommunityPresets } = await import("/src/foliaCommunity.ts");
      const { presets } = await import("/src/obsLyricsPresets.ts");
      const descriptor = (packageId, id) => ({ packageId, id, mode: `mod:${packageId}:${id}`, label: id, version: "1", defaults: {} });
      const packs = [
        { packageId: "registry-update", modes: [descriptor("registry-update", "old")] },
        { packageId: "registry-other", modes: [descriptor("registry-other", "retained")] },
      ];
      registerFoliaCommunityPresets(packs);
      const before = presets.map(([id]) => id);
      packs[0].modes = [descriptor("registry-update", "replacement")];
      registerFoliaCommunityPresets(packs);
      return { before, after: presets.map(([id]) => id) };
    });
    assert.ok(result.before.includes("folia-mod:registry-update:old"));
    assert.ok(!result.after.includes("folia-mod:registry-update:old"), "a package update must not leave a selection for a deleted renderer");
    assert.ok(result.after.includes("folia-mod:registry-update:replacement"));
    assert.ok(result.after.includes("folia-mod:registry-other:retained"), "retiring a stale renderer must preserve another installed package");
    assert.ok(result.after.includes("folia-mod:visualizer52hz:rings"), "builtin styles must remain available even without a downloaded package record");
  });

  await check("dynamic package HTML export retains the original verified archive", async () => {
    const html = await page.evaluate(async () => {
      const { exportLyricsHtml } = await import("/src/lyricsWorkshop.ts");
      const { initial } = await import("/src/obsLyricsPresets.ts");
      return (await exportLyricsHtml({ id: "market-export", name: "Imported community style", settings: { ...initial, preset: "folia-mod:market-regression-style:stage" } })).text();
    });
    assert.ok(html.includes(counter.archive), "the exported single HTML must carry the original module and assets instead of silently substituting a plain lyric style");
    assert.ok(html.includes('id="rustmusic-effect-0"'),"the matching engine must travel with a dynamic package");
  });

  await check("scene canvas editor shares current lyrics and controls, then retires its playback timer", async () => {
    const scene = await context.newPage();
    await scene.addInitScript(() => {
      const owned = new Set(), set = window.setInterval, clear = window.clearInterval;
      window.setInterval = (callback, delay, ...args) => { const id = set(callback, delay, ...args); owned.add(id); return id; };
      window.clearInterval = id => { owned.delete(id); return clear(id); };
      window.sceneIntervalCount = () => owned.size;
      window.addEventListener("message", event => {
        if (event.data?.type === "folia-community-playback-state") window.scenePlayback = event.data.communityPlayback;
        if (event.data?.type === "inject") window.sceneInject = event.data;
      });
    });
    await scene.goto(`${origin}/__canvas-test`);
    await scene.waitForFunction(() => !!window.canvasTest);
    const baseline = await scene.evaluate(() => sceneIntervalCount());
    const kinetic = staged.get(fixtures.get("visualizer-kinetic").package.hash);
    await scene.evaluate(mode => canvasTest.mount(mode), kinetic.modes[0].mode);
    const settingsElement = await scene.getByTitle("画布 Folia 歌词样式设置").elementHandle();
    const settings = await settingsElement.contentFrame();
    await settings.waitForFunction(() => window.scenePlayback?.lines?.length === 10);
    assert.equal(await settings.evaluate(() => scenePlayback.song.title), "Scene bridge song");
    assert.equal(await settings.evaluate(() => scenePlayback.lines[0].fullText), "Scene lyric 0 bridge");
    await settings.getByRole("button", { name: /文字PV 操作台/ }).click();
    const editorElement = await settings.getByTitle("文字PV 操作台", { exact: true }).elementHandle();
    const editor = await editorElement.contentFrame();
    await editor.waitForFunction(() => window.sceneInject?.lrc?.includes("Scene lyric 0 bridge"));
    await editor.evaluate(() => {
      for (const message of [{ type: "toggle-play" }, { type: "user-seek", time: 2.5 }, { type: "volume", volume: 0.4 }]) parent.postMessage({ source: "jizura-editor-host", ...message }, "*");
    });
    await scene.waitForFunction(() => fixtureActions.length === 3);
    assert.deepEqual(await scene.evaluate(() => fixtureActions), [["toggle"], ["seek", 2500], ["volume", 0.4]]);
    await scene.evaluate(() => canvasTest.unmount());
    await scene.waitForFunction(baseline => sceneIntervalCount() === baseline, baseline);
    assert.equal(scene.frames().length, 1, "closing a scene editor must release both settings and native editor browsing contexts");
    await scene.close();
  });

  await check("the unchanged original particle ZIP survives tiny layout, song recycling and disposal", async () => {
    selected = "lizi-001-particles";
    await page.getByRole("button", { name: "导入歌词包", exact: true }).click();
    await waitStatus(page, `“${fixtures.get(selected).package.name}”已安装`);
    const saved = staged.get(fixtures.get(selected).package.hash);
    hostedState = lyricState(saved.modes[0].mode);
    const live = await context.newPage(), errors = [];
    live.on("pageerror", error => { errors.push(error.message); console.log(error.stack); });
    await live.route(`${loopback}/folia`, route => route.fulfill({ contentType: "text/html", body: pageHtml.replace('<div id="root"></div>', '<style id="tiny-layout">[data-folia-community]{width:0!important;height:0!important;inset:auto!important}</style><div id="root"></div>') }));
    await live.goto(`${loopback}/folia`);
    const container = live.locator(`[data-folia-community="${saved.modes[0].mode}"]`);
    await live.waitForFunction(() => document.querySelector("[data-folia-community]")?.dataset.communityState === "ready");
    const effect = await (await container.locator("iframe").elementHandle()).contentFrame();
    await effect.waitForFunction(() => typeof glyphPoints === "function");
    assert.equal(await effect.evaluate(() => innerWidth), 1, "the common host must keep original unpatched iframe stages measurable while its available layout shrinks to zero");
    await effect.evaluate(() => glyphPoints("Original archive lyric"));
    await live.locator("#tiny-layout").evaluate(style => style.remove());
    await effect.waitForFunction(() => W >= 900 && H >= 500);
    assert.ok(await effect.evaluate(() => glyphPoints("Original archive lyric").pts.length > 0));
    for (let index = 1; index <= 4; index++) {
      hostedState = { ...lyricState(saved.modes[0].mode), trackKey: `original-particle-${index}` };
      await live.waitForTimeout(450);
      assert.equal(live.frames().length, 2, "song recycling must keep only the current original stage browsing context");
    }
    hostedState.canvasEnabled = false;
    await container.waitFor({ state: "detached" });
    await live.waitForTimeout(100);
    assert.equal(live.frames().length, 1);
    assert.deepEqual(errors, [], "the original unmodified marketplace module must not read a zero-height glyph canvas during startup or song retirement");
    await live.close();
    return { hash: saved.hash, originalArchive: true, songRecycles: 4 };
  });

  assert.deepEqual(errors, [], "the market workflow must not throw uncaught UI errors");
} catch (error) {
  report.error = error.stack;
  if (page) { await writeFile(path.join(output, "failed-page.html"), await page.content()); await page.screenshot({ path: path.join(output, "failed-page.png") }); }
  console.log(JSON.stringify({ uiErrors: report.uiErrors, error: error.message }));
  throw error;
} finally {
  await context?.close(); await browser?.close(); await server.close();
  report.completedAt = new Date().toISOString();
  await writeFile(path.join(output, "verification.json"), JSON.stringify(report, null, 2));
}
assert.deepEqual(report.failures, [], "all market installation and error-recovery contracts must pass");
console.log(`PASS ${report.results.length} marketplace workflows without contacting the running player`);
