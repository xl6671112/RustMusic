import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createReadStream } from "node:fs";
import { mkdir, readdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const output = path.join(root, "outputs/folia-extension-ui-tests");
const { chromium } = createRequire(process.env.RUSTMUSIC_TEST_RUNTIME || import.meta.url)("playwright");
await mkdir(output, { recursive: true });
const calls = [], checks = [], pageErrors = [];
let enabled = false, stopped = false;
const mod = (id, active) => ({ id, name: id, version: "1.0.0", folium: 1, experimental: [], permissions: ["playback.control", "playback.queue", "stageLayers"], status: "loaded", enabled: active, clientUrl: `/__fixture/${id}.js` });
let mods = [mod("fixture-ui", true), mod("fixture-observer", true), mod("fixture-unsupported", true), mod("fixture-disabled", false)];
const styles = (await readdir(path.join(root, "dist/assets"))).filter(name => name.endsWith(".css")).map(name => `<link rel="stylesheet" href="/dist/assets/${name}">`).join("");
const html = `<!doctype html><html data-ui="standard" data-theme="dark"><meta charset="utf-8">${styles}<style>html,body,#root{height:100%;margin:0}</style><div id="root"></div><script type="module">
import React,{useEffect} from 'react';import{createRoot}from'react-dom/client';import CommunityView from'/src/views/CommunityView.tsx';import{Playhead}from'/src/components/PlayerBar.tsx';import{FoliaProgressSlot}from'/src/components/FoliaExtensionSlots.tsx';import{initFx}from'/src/fx.ts';import{useStore}from'/src/store';import{startFoliaExtensions,refreshExtensions,getExtensionSnapshot,selectExtensionSurface,closeExtensionSurface}from'/src/foliaExtensions/controller.ts';
window.store=useStore;window.controller={refreshExtensions,getExtensionSnapshot,selectExtensionSurface,closeExtensionSurface};
useStore.setState({current:{id:1,kind:'track',path:'fixture.mp3',title:'Fixture song',artist:'Fixture artist',album:'Fixture album',cover:'',durationMs:60000,liked:false},queue:[{kind:'track',id:1}],qIndex:0,dur:60000,pos:0,lyricOffsetMs:500,lyrics:{synced:true,lines:[{timeMs:1000,text:'A line',words:[{startMs:1000,endMs:2000,text:'A line'}]}]}});
initFx();function Test(){useEffect(startFoliaExtensions,[]);return React.createElement(React.Fragment,null,React.createElement('div',{'data-testid':'actual-playhead',style:{padding:16}},React.createElement(Playhead,{fallbackTotal:60000})),React.createElement('div',{'data-testid':'actual-stage',style:{position:'relative',height:40}},React.createElement(FoliaProgressSlot,{slot:'app.overlay'})),React.createElement(CommunityView))}createRoot(document.getElementById('root')).render(React.createElement(Test));</script></html>`;
const fixture = `export default function activate(folium){
window.fixtureApi=folium;window.fixtureActive=(window.fixtureActive||0)+1;
folium.every(50,()=>window.fixtureTicks=(window.fixtureTicks||0)+1);
folium.events.on('playback.volumeChanged',value=>window.fixtureVolumeEvent=value);
folium.events.on('playback.queueChanged',value=>window.fixtureQueueEvent=value);
folium.registries.styles.register({id:'color',css:'body { --fixture-extension: active; }'});
const mount=(container)=>{container.textContent='Original Folium mount';return()=>window.fixtureMountDisposed=(window.fixtureMountDisposed||0)+1};
folium.registries.homeTabs.register({id:'home',label:{'zh-CN':'合成首页'},mount});
folium.registries.playerPanelTabs.register({id:'panel',label:{'zh-CN':'合成面板'},mount});
folium.registries.commands.register({id:'volume',label:{'zh-CN':'调整音量'},run(){folium.playback.setVolume(.37);return {message:'调整完成'}}});
folium.registries.settingsSections.register({id:'prefs',label:{'zh-CN':'合成设置'},settings:[{key:'size',type:'number',label:{'zh-CN':'字号'},defaultValue:24,min:10,max:60}]});
folium.registries.progressButtons.register({id:'seek',slot:'progress.leading',mount(container,ctx){const button=document.createElement('button');button.textContent='扩展跳转';button.onclick=()=>ctx.seek(30);container.append(button);window.fixtureProgress=ctx;const off=ctx.onPlaybackTime(value=>window.fixtureProgressTime=value);return()=>{off();window.fixtureProgressDisposed=(window.fixtureProgressDisposed||0)+1}}});
folium.registries.progressButtons.register({id:'label',slot:'progress.trailing',mount(container){container.textContent='扩展尾部'}});
folium.registries.progressLayers.register({id:'marker',mount(container,ctx){const button=document.createElement('button');button.textContent='标记';button.style.cssText='pointer-events:auto;position:absolute;left:25%;top:0;font-size:9px';button.onclick=()=>ctx.seek(15);container.append(button)}});
folium.registries.stageLayers.register({id:'stage',slot:'app.overlay',mount(container,ctx){container.textContent='真实舞台';window.fixtureStage=ctx;window.fixtureStageMounts=(window.fixtureStageMounts||0)+1;ctx.onChange(()=>window.fixtureStageIndex=ctx.getLineIndex());return()=>window.fixtureStageDisposed=(window.fixtureStageDisposed||0)+1}});
const setting={key:'size',type:'number',label:{'zh-CN':'模组字号'},defaultValue:24,min:10,max:60};
const settingsPanel=(container,ctx)=>{const button=document.createElement('button');button.textContent='原作者设置';button.onclick=()=>ctx.settings.set({size:42});container.append(button)};
folium.registries.visualizers.register({id:'lyrics',label:{'zh-CN':'集成歌词'},settings:[setting],settingsPanel,hostLayers:{background:false,subtitles:false},mount(container,ctx){window.fixtureVisual=ctx;const update=()=>container.textContent=ctx.lines[0].fullText+':'+ctx.getSettings().size;update();ctx.onChange(update);return()=>window.fixtureVisualDisposed=(window.fixtureVisualDisposed||0)+1}});
folium.registries.backgrounds.register({id:'sky',label:{'zh-CN':'集成背景'},settings:[setting],settingsPanel,mount(container,ctx){const update=()=>container.textContent='背景:'+ctx.getSettings().size;update();ctx.onChange(update);return()=>window.fixtureBackgroundDisposed=(window.fixtureBackgroundDisposed||0)+1}});
folium.registries.tunings.register({id:'camera',label:{'zh-CN':'集成参数'},target:'sonnet',settings:[{key:'cameraScale',type:'number',label:{'zh-CN':'镜头倍率'},defaultValue:1,min:0,max:3}]});
window.fixtureLines=folium.lyrics.getLines();
return()=>window.fixtureDisposed=(window.fixtureDisposed||0)+1;
}`;
const server = await createServer({ root, configFile: false, plugins: [{name:'test-existing-playhead',enforce:'pre',transform(code,id){if(id.replaceAll('\\','/').endsWith('/src/components/PlayerBar.tsx'))return code+'\nexport { Playhead };';}},react()], optimizeDeps: { noDiscovery: true, include: ["react", "react-dom/client", "lucide-react", "zustand", "@tauri-apps/api/core"] }, appType: "custom", cacheDir: path.join(output, ".vite"), server: { host: "127.0.0.1", port: 14797, strictPort: false, hmr: false, watch: { ignored: ["**/src-tauri/**", "**/outputs/**", "**/_release/**", "**/_third_party/**", "**/folia-extension-host/**"] } } });
server.middlewares.use(async (req, res, next) => {
  const pathname = req.url.split("?")[0];
  if (pathname === "/__community") { res.setHeader("content-type", "text/html"); return res.end(await server.transformIndexHtml(req.url, html)); }
  if (pathname.startsWith("/folia-extensions/")) {
    const target = path.join(root, "dist", pathname);
    res.setHeader("content-type", pathname.endsWith(".css") ? "text/css" : "text/javascript");
    return createReadStream(target).pipe(res);
  }
  if (pathname.startsWith("/__fixture/")) {
    res.setHeader("content-type", "text/javascript");
    return res.end(pathname.includes("unsupported") ? `export default function(api){api.events.on('playback.beforePlay',()=>{})}` : pathname.includes("disabled") ? `export default function(){window.disabledFixtureRan=true}` : pathname.includes("observer") ? `export default function(api){api.events.on('playback.queueChanged',value=>window.fixtureOtherQueueEvent=value)}` : fixture);
  }
  if (pathname !== "/__commands") return next();
  const chunks = []; for await (const chunk of req) chunks.push(chunk);
  const { command, args } = JSON.parse(Buffer.concat(chunks)); calls.push({ command, args });
  let result = null, error;
  if (command === "folia_extension_status") result = { available: true, enabled, running: enabled && !stopped };
  else if (command === "folia_extension_call") {
    if (args.method === "listMods") result = { mods };
    else if (args.method === "setModEnabled") { mods = mods.map(mod => mod.id === args.params[0] ? { ...mod, enabled: args.params[1] } : mod); enabled = mods.some(mod => mod.enabled); result = { ok: true }; }
    else if (["invokeModSecrets", "invokeModStorage", "pushRuntimeSnapshot", "reportModsStartSettled", "reportModsStartAlive"].includes(args.method)) result = { ok: true, result: null };
    else error = `Unexpected extension call ${args.method}`;
  } else if (command === "folia_extension_stop") { stopped = true; enabled = false; }
  else if (command === "fetch_folia_community_market") result = { mods: [] };
  else if (command === "list_folia_community_packages") result = [];
  else if (command === "plugin:event|listen") result = 1;
  else if (!["plugin:event|unlisten", "plugin:event|emit", "set_volume", "seek", "push_desktop_lyrics", "fx_set_enabled"].includes(command)) error = `Unexpected command ${command}`;
  res.setHeader("content-type", "application/json"); res.end(JSON.stringify({ result, error }));
});
await server.listen();
const browser = await chromium.launch({ channel: "msedge", headless: true });
let page;
try {
  page = await browser.newPage({ viewport: { width: 1100, height: 820 } });
  const requested = [];
  page.on("request", request => requested.push(request.url()));
  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("console", message => { if (message.type() === "error") console.error(message.text()); });
  await page.addInitScript(() => {
    let nextId = 1;
    const callbacks = new Map(), listeners = new Map();
    window.fixtureTauriEvent = (event, payload) => { for (const id of listeners.get(event) || []) callbacks.get(id)?.({payload}); };
    window.fixtureNativeEvent = (channel, payload) => window.fixtureTauriEvent('folia-extension-event',{channel,payload});
    window.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener(event, id) { listeners.get(event)?.delete(id); callbacks.delete(id); } };
    window.__TAURI_INTERNALS__ = {
      transformCallback(callback) { const id = nextId++; callbacks.set(id, callback); return id; },
      invoke: async (command, args) => {
        const value = await (await fetch('/__commands', { method: 'POST', body: JSON.stringify({ command, args }) })).json();
        if (value.error) throw Error(value.error);
        if (command === 'plugin:event|listen') { const ids = listeners.get(args.event) || new Set(); ids.add(args.handler); listeners.set(args.event, ids); return args.handler; }
        if (command === 'folia_extension_stop') window.fixtureNativeEvent('host.disconnected', {});
        return value.result;
      },
    };
  });
  await page.goto(`http://127.0.0.1:${server.httpServer.address().port}/__community`, { waitUntil: "domcontentloaded", timeout: 60000 });
  await page.getByRole("heading", { name: "社区入口", exact: true }).waitFor();
  await page.waitForFunction(() => window.controller && !window.controller.getExtensionSnapshot().busy);
  assert.equal(requested.some(url => url.includes("/folia-extensions/runtime.js")), false);
  assert.equal(calls.some(call => call.command === "folia_extension_call"), false);
  checks.push("Disabled extensions load neither the original renderer nor the native host");
  enabled = true;
  await page.evaluate(() => window.dispatchEvent(new Event("folia-extensions-changed")));
  await page.waitForFunction(() => window.controller.getExtensionSnapshot().surfaces.length === 7, null, { timeout: 60000 });
  assert.equal(await page.evaluate(() => window.disabledFixtureRan), undefined);
  checks.push("Only enabled clients activate through the original Folium loader");
  await page.evaluate(()=>window.store.setState({queue:[{kind:'track',id:1},{kind:'track',id:2}]}));
  assert.equal(await page.evaluate(()=>window.fixtureQueueEvent.byThisMod),false);
  await page.evaluate(async()=>{const queue=window.fixtureApi.playback.getQueue({offset:0,limit:10});window.fixtureQueueResult=await window.fixtureApi.playback.replaceQueue(queue.items.map(item=>item.song).reverse(),{expectedVersion:queue.version})});
  assert.equal(await page.evaluate(()=>window.fixtureQueueResult.status),'replaced');
  assert.equal(await page.evaluate(()=>window.fixtureQueueEvent.byThisMod),true);
  assert.equal(await page.evaluate(()=>window.fixtureOtherQueueEvent.byThisMod),false);
  await page.evaluate(()=>window.store.setState({qIndex:0}));
  assert.equal(await page.evaluate(()=>window.fixtureQueueEvent.byThisMod),false);
  checks.push('Queue replacement marks only the originating mod; later user navigation clears the attribution to prevent reorder loops');
  await page.getByRole('button',{name:'扩展跳转',exact:true}).click();
  await page.waitForFunction(()=>window.store.getState().pos===30000);
  assert.equal(await page.evaluate(()=>window.fixtureProgress.getDuration()),60);
  assert.equal(await page.evaluate(()=>window.fixtureProgress.timeToRatio(15)),.25);
  assert.equal(await page.evaluate(()=>window.fixtureProgressTime),30);
  await page.getByRole('button',{name:'标记',exact:true}).click();
  await page.waitForFunction(()=>window.store.getState().pos===15000);
  const slider = page.getByTestId('actual-playhead').locator('.touch-none');
  const box = await slider.boundingBox();
  await page.mouse.click(box.x+box.width*.6,box.y+box.height/2);
  assert.ok(Math.abs(await page.evaluate(()=>window.store.getState().pos)-36000)<500);
  await page.mouse.move(box.x+box.width*.2,box.y+box.height/2);await page.mouse.down();await page.mouse.move(box.x+box.width*.8,box.y+box.height/2);await page.mouse.up();
  assert.ok(Math.abs(await page.evaluate(()=>window.store.getState().pos)-48000)<500);
  await page.waitForFunction(()=>!window.store.getState().scrubbing);
  checks.push('Original progress buttons and layers use live seconds and seek; existing click and drag seeking still work');
  await page.getByText('真实舞台',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.fixtureStage.song.title),'Fixture song');
  assert.ok(Math.abs(await page.evaluate(()=>window.fixtureStage.lyricTime.get())-48.5)<.01);
  assert.equal(await page.evaluate(()=>window.fixtureStage.getLineIndex()),0);
  await page.evaluate(()=>window.fixtureTauriEvent('fx://spectrum',{bands:Array(36).fill(.5),level:.7,beat:false}));
  assert.equal(await page.evaluate(()=>window.fixtureStage.audio.getPower()),.7);
  assert.equal(await page.evaluate(()=>window.fixtureStage.audio.getBands().bass),.5);
  assert.equal(await page.evaluate(()=>window.fixtureStage.audio.getSpectrum().length),36);
  await page.evaluate(()=>window.store.setState({pos:0}));
  await page.waitForFunction(()=>window.fixtureStageIndex===-1);
  assert.equal(await page.evaluate(()=>window.fixtureStageMounts),1);
  checks.push('Original stage context shares current lyrics and native spectrum; line changes do not remount the layer');
  await page.getByRole("tab", { name: "已启用扩展", exact: true }).click();
  assert.deepEqual(await page.evaluate(()=>window.controller.getExtensionSnapshot().surfaces.filter(surface=>['visualizers','backgrounds','tunings'].includes(surface.kind)).map(surface=>surface.kind)),['visualizers','backgrounds','tunings']);
  await page.getByRole('button',{name:'集成歌词',exact:false}).click();
  await page.getByText('A line:24',{exact:true}).waitFor();
  await page.getByRole('button',{name:'原作者设置',exact:true}).click();
  await page.getByText('A line:42',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.fixtureVisual.song.title),'Fixture song');
  await page.evaluate(()=>window.fixtureTauriEvent('fx://spectrum',{bands:Array(36).fill(.25),level:.6,beat:false}));
  assert.equal(await page.evaluate(()=>window.fixtureVisual.audio.getSpectrum()[0]),64);
  await page.getByRole('button',{name:'返回扩展列表'}).click();
  assert.ok(await page.evaluate(()=>window.fixtureVisualDisposed>=1));
  await page.getByRole('button',{name:'集成背景',exact:false}).click();
  await page.getByText('背景:24',{exact:true}).waitFor();
  await page.getByRole('button',{name:'原作者设置',exact:true}).click();
  await page.getByText('背景:42',{exact:true}).waitFor();
  await page.getByRole('button',{name:'返回扩展列表'}).click();
  assert.ok(await page.evaluate(()=>window.fixtureBackgroundDisposed>=1));
  checks.push('Integrated original visualizers, backgrounds and tuning entries expose live settings and shared spectrum; switching releases mounts');
  await page.getByRole("button", { name: "合成首页", exact: false }).click();
  await page.getByText("Original Folium mount", { exact: true }).waitFor();
  await page.getByRole("button", { name: "返回扩展列表" }).click();
  assert.ok(await page.evaluate(() => window.fixtureMountDisposed >= 1));
  await page.getByRole("button", { name: "合成面板", exact: false }).click();
  await page.getByText("Original Folium mount", { exact: true }).waitFor();
  checks.push("Home pages and player panels use the original mount with real teardown");
  await page.getByRole("button", { name: "返回扩展列表" }).click();
  await page.getByRole("button", { name: "调整音量", exact: false }).click();
  await page.getByRole("button", { name: "执行", exact: true }).click();
  await page.waitForFunction(() => window.store.getState().volume === .37);
  await page.waitForTimeout(400);
  assert.ok(calls.some(call => call.command === "set_volume" && call.args.v === .37));
  assert.deepEqual(await page.evaluate(() => window.fixtureVolumeEvent), { volume: .37, muted: false });
  checks.push("Original command UI controls the existing player engine and publishes the original event");
  await page.evaluate(() => window.fixtureApi.playback.seekToLyricTime(10));
  await page.waitForFunction(() => window.store.getState().pos === 9500);
  const projected = await page.evaluate(() => window.fixtureLines);
  assert.equal(projected[0].startTime, 1); assert.equal(projected[0].endTime, 2); assert.equal(projected[0].words[0].startTime, 1); assert.ok(projected[0].renderHints);
  checks.push("Lyric DTOs retain word times and seeking applies the existing lyric offset");
  await page.getByRole("button", { name: "返回扩展列表" }).click();
  await page.getByRole("button", { name: "合成设置", exact: false }).click();
  await page.getByText("字号", { exact: true }).waitFor();
  await page.getByText("unsupported-in-rustmusic:events.playback.beforePlay", { exact: false }).waitFor();
  checks.push("Original settings render and unsupported event hooks report visible errors");
  for (const width of [390, 1100]) {
    await page.setViewportSize({ width, height: 820 });
    assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await page.screenshot({ path: path.join(output, `community-${width}.png`), fullPage: true });
  }
  await page.evaluate(() => window.fixtureNativeEvent('host.disconnected', {}));
  await page.waitForFunction(() => !window.controller.getExtensionSnapshot().running && window.fixtureDisposed === 1);
  const disconnectedTicks = await page.evaluate(() => window.fixtureTicks);
  await page.evaluate(() => window.store.setState({ pos: 12000 }));
  await page.waitForTimeout(250);
  assert.equal(await page.evaluate(() => window.fixtureTicks), disconnectedTicks);
  assert.match(await page.evaluate(() => window.controller.getExtensionSnapshot().error), /宿主已退出/);
  await page.evaluate(() => window.controller.refreshExtensions());
  await page.waitForFunction(() => window.controller.getExtensionSnapshot().surfaces.length === 7);
  checks.push("A disconnected host stops local timers and surfaces; recovery requires an explicit refresh");
  await page.getByRole("button", { name: "关闭全部扩展", exact: true }).click();
  await page.waitForFunction(() => !window.controller.getExtensionSnapshot().enabled && !window.controller.getExtensionSnapshot().busy);
  const before = await page.evaluate(() => window.fixtureTicks);
  await page.waitForTimeout(250);
  assert.equal(await page.evaluate(() => window.fixtureTicks), before);
  assert.equal(await page.evaluate(() => document.querySelectorAll("style[data-folium-style]").length), 0);
  assert.equal(await page.evaluate(() => document.querySelectorAll('link[href$="/folia-extensions/runtime.css"]').length), 0);
  assert.ok(stopped && await page.evaluate(() => window.fixtureDisposed === 2));
  assert.equal(await page.evaluate(() => window.controller.getExtensionSnapshot().error), undefined);
  assert.equal(await page.evaluate(() => window.controller.getExtensionSnapshot().surfaces.length), 0);
  checks.push("Disabling all clients removes original timers, styles, mounts, subscriptions and stops the host");
  assert.deepEqual(pageErrors, []);
  await writeFile(path.join(output, "verification.json"), JSON.stringify({ passed: true, checks, pageErrors }, null, 2));
  console.log(JSON.stringify({ passed: true, checks, report: path.join(output, "verification.json") }));
} catch (error) {
  console.error(JSON.stringify({ pageErrors, calls: calls.slice(-15), state: await page?.evaluate(() => window.controller?.getExtensionSnapshot()) }));
  await page?.screenshot({ path: path.join(output, "failed.png"), fullPage: true });
  throw error;
} finally { await browser.close(); await server.close(); }
