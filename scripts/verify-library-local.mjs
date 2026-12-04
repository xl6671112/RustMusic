import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFile, writeFile, unlink, mkdir } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { build, preview } from "vite";

const source = await readFile(new URL("../src/libraryFolders.ts", import.meta.url), "utf8");
const helpers = await import(`data:text/javascript;base64,${Buffer.from(ts.transpileModule(source, { compilerOptions: { target: ts.ScriptTarget.ES2021, module: ts.ModuleKind.ESNext } }).outputText).toString("base64")}`);
const locations = [
  { kind: "cache", path: "D:/PlayerCache", default: "C:/DefaultCache" },
  { kind: "downloads", path: "D:/Downloaded", default: "C:/DefaultDownloads" },
  { kind: "accompaniment", path: "D:/AI", default: "C:/DefaultAI" },
];
assert.equal(helpers.libraryTrackSection({ path: "d:\\downloaded\\song.wav" }, locations), "cache", "migrated native locations determine downloaded music instead of directory-name guessing");
assert.equal(helpers.libraryTrackSection({ path: "D:/Downloaded-other/local.wav" }, locations), "local", "a similarly named sibling folder is still user music");
assert.equal(helpers.libraryTrackSection({ path: "D:/AI/vocals.wav" }, locations), "accompaniment", "AI stems must stay out of cached and imported music");
assert(helpers.libraryPathContains("\\\\?\\UNC\\server\\share\\album\\song.wav", "\\\\server\\share"), "Windows UNC prefixes refer to the same imported folder");
const samples = [{ id: 1, path: "D:/Imports/song.wav" }, { id: 2, path: "D:/Imports/Sub/nested.wav" }, { id: 3, path: "E:/Loose/one.wav" }];
let listing = helpers.libraryFolderContents(samples, [{ id: 1, path: "D:/Imports" }, { id: 2, path: "D:/Imports/Sub" }], null);
assert.equal(listing.folders.length, 2, "nested watch folders must not duplicate a root folder");
assert.equal(listing.folders.find(folder => folder.path === "D:/Imports").count, 2);
assert.equal(listing.tracks.length, 0, "root navigation lists folders before exposing their contents");
listing = helpers.libraryFolderContents(samples, [], "D:/Imports");
assert.deepEqual(listing.tracks.map(track => track.id), [1], "entering a folder lists only its own songs");
assert.deepEqual(listing.folders.map(folder => folder.name), ["Sub"], "nested songs are reached through their original subfolder");

const runtimeRequire = createRequire(process.env.RUSTMUSIC_TEST_RUNTIME || import.meta.url);
const { chromium } = runtimeRequire("playwright");
const root = fileURLToPath(new URL("../", import.meta.url));
const html = new URL("../_library-local-test.html", import.meta.url);
const entry = new URL("../_library-local-test.tsx", import.meta.url);
const fixture = `import React from "react";
import {createRoot} from "react-dom/client";
import "./src/index.css";
import {useStore} from "./src/store";
import {initI18n} from "./src/i18n";
import {applyTheme,applyUiTheme} from "./src/theme";
import LibraryView from "./src/views/LibraryView";
import NowPlaying from "./src/components/NowPlaying";
initI18n(); applyTheme("dark"); applyUiTheme("standard");
const base={artist:"Fixture Artist",album:"Fixture Album",albumArtist:"",trackNo:1,disc:1,year:2026,duration:180,format:"wav",bitrate:1411,sampleRate:44100,bitDepth:16,cover:"",hasLrc:false,size:1000,mtime:1,liked:true,playCount:1,lastPlayed:1,likedAt:1,missing:false};
const tracks=[{...base,id:1,title:"Local Song",path:"D:/Imports/local.wav"},{...base,id:2,title:"Nested Song",path:"D:/Imports/Sub/nested.wav"},{...base,id:3,title:"Cache Song",path:"D:/Downloaded/cache.wav"},{...base,id:4,title:"Another Local Song",path:"D:/Imports/another.wav"},{...base,id:5,title:"Loose Song",path:"E:/Loose/loose.wav"},{...base,id:6,title:"Stem Song",path:"D:/AI/stem.wav"}];
const current=(track)=>({...track,kind:"track"});
useStore.setState({tracks,folders:[{id:1,path:"D:/Imports"}],current:current(tracks[0]),queue:[],qIndex:0,playing:false,ready:true,dur:180000,pos:0,uiTheme:"standard",lyrics:{synced:true,lines:[{timeMs:0,text:"Fixture lyric"}]},manualOrder:{library:{},liked:{}},savedOnline:{},likedOnline:[],recentOnline:[],playTracks:(items,index)=>(window as any).__played={ids:items.map(item=>item.id),index},loadLyrics:async(id)=>(window as any).__loadedLyrics=id,loadLyricsByKey:async()=>{},saveManualOrder:async(list,keys)=>(window as any).__savedOrder={list,keys}});
const root=createRoot(document.getElementById("root")!);
(window as any).__renderLibrary=(mode="library")=>root.render(<LibraryView mode={mode}/>);
(window as any).__setLibraryOrder=(keys)=>useStore.setState({manualOrder:{...useStore.getState().manualOrder,library:Object.fromEntries(keys.map((key,index)=>[key,index+1]))}});
(window as any).__renderNowPlaying=(theme="standard",id=1)=>{applyUiTheme(theme);useStore.setState({uiTheme:theme,current:id===0?{...current(tracks[0]),kind:"netease",nid:123,id:null}:current(tracks.find(track=>track.id===id))});root.render(<NowPlaying/>);};
(window as any).__renderLibrary();
`;
let server, browser;
try {
  await writeFile(html, '<!doctype html><html><head><meta charset="UTF-8"></head><body><div id="root" style="height:100vh;display:flex;flex-direction:column"></div><script type="module" src="/_library-local-test.tsx"></script></body></html>');
  await writeFile(entry, fixture);
  await build({ root, build: { outDir: "outputs/library-local-fixture", rollupOptions: { input: "_library-local-test.html" } } });
  server = await preview({ root, build: { outDir: "outputs/library-local-fixture" }, preview: { host: "127.0.0.1", port: 1457, strictPort: true } });
  browser = await chromium.launch({ headless: true, channel: "msedge" });
  const page = await browser.newPage({ viewport: { width: 1180, height: 820 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(locations => {
    window.__calls = [];
    window.__TAURI_INTERNALS__ = { invoke: async(cmd,args)=>{
      window.__calls.push({cmd,args});
      if(cmd==="storage_locations_get")return locations;
      if(cmd==="get_manual_order")return {};
      if(cmd==="get_local_lyrics_binding")return null;
      if(cmd==="netease_search")return {songs:[{id:45,name:"Matched Song",ar:[{name:"Matched Singer"}],al:{name:"Matched Album"},dt:180000}],total:1};
      if(cmd==="plugin:event|listen")return 1;
      if(cmd==="list_accompaniments")return [];
      return null;
    }, convertFileSrc:path=>path,transformCallback:callback=>callback};
    window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
  }, locations);
  await page.goto("http://127.0.0.1:1457/_library-local-test.html");
  await page.getByText("Cache Song", {exact:true}).waitFor();
  assert.equal(await page.getByText("Local Song", {exact:true}).count(),0,"cached music must not expose imported files");
  assert.equal(await page.getByText("Stem Song", {exact:true}).count(),0,"AI stems have their own existing library tabs");
  await page.getByRole("tab",{name:"本地音乐",exact:true}).click();
  await page.getByRole("button",{name:"打开文件夹 Imports",exact:true}).click();
  await page.getByText("Local Song",{exact:true}).waitFor();
  assert.equal(await page.getByText("Cache Song",{exact:true}).count(),0);
  assert.equal(await page.getByText("Nested Song",{exact:true}).count(),0);
  await page.getByRole("button",{name:"播放全部",exact:true}).click();
  assert.deepEqual((await page.evaluate(()=>window.__played)).ids.sort(),[1,4],"folder playback reuses the visible song list");
  await page.getByRole("button",{name:"打开文件夹 Sub",exact:true}).click();
  await page.getByText("Nested Song",{exact:true}).waitFor();
  await page.getByRole("button",{name:"上一级文件夹",exact:true}).click();
  await page.getByText("Local Song",{exact:true}).waitFor();
  await page.getByRole("button",{name:"手动排序",exact:true}).click();
  await page.waitForFunction(()=>window.__savedOrder?.keys.length===6);
  assert.equal(new Set((await page.evaluate(()=>window.__savedOrder)).keys).size,6,"seeding a folder's manual sort preserves hidden tracks from all library sections");
  await page.evaluate(()=>window.__setLibraryOrder(["track:3","track:2","track:1","track:5","track:4","track:6"]));
  await page.waitForTimeout(200);
  const rows = page.locator(".anim-row");
  const first = await rows.nth(0).boundingBox(), second = await rows.nth(1).boundingBox();
  await page.mouse.move(first.x + 80, first.y + first.height / 2);
  await page.mouse.down();
  await page.waitForTimeout(300);
  await page.mouse.move(second.x + 80, second.y + second.height / 2, {steps:8});
  await page.mouse.up();
  await page.waitForTimeout(220);
  assert.equal(new Set((await page.evaluate(()=>window.__savedOrder)).keys).size,6,"dragging inside a folder must retain the manual positions of cached and other-folder songs");
  assert.deepEqual((await page.evaluate(()=>window.__savedOrder)).keys.filter(key=>!["track:1","track:4"].includes(key)),["track:3","track:2","track:5","track:6"],"a scoped drag must preserve the existing relative order of every hidden row");
  const search=page.getByPlaceholder("搜索歌曲、专辑… (Ctrl+F)");
  await search.fill("Nested");
  await page.getByText("Nested Song",{exact:true}).waitFor();
  await search.fill("");
  await page.getByText("Local Song",{exact:true}).waitFor();
  await page.waitForTimeout(350);
  await mkdir("outputs/library-local",{recursive:true});
  await page.screenshot({path:"outputs/library-local/imported-folder.png"});
  for(const theme of ["standard","liquid","skeuo"]){
    await page.evaluate(theme=>window.__renderNowPlaying(theme,1),theme);
    await page.getByRole("button",{name:"匹配歌词",exact:true}).click();
    await page.getByRole("button",{name:"搜索歌曲",exact:true}).click();
    await page.getByRole("button",{name:"绑定歌词：Matched Song · Matched Singer",exact:true}).click();
    await page.waitForFunction(()=>window.__loadedLyrics===1);
    await page.getByText("绑定平台歌词",{exact:true}).waitFor({state:"detached"});
  }
  const calls=await page.evaluate(()=>window.__calls.filter(call=>call.cmd==="bind_local_lyrics"));
  assert.equal(calls.length,3,"every appearance uses the existing binding workflow");
  assert(calls.every(call=>call.args.trackId===1 && call.args.source.id==="45"));
  for(const id of [0,3]){
    await page.evaluate(id=>window.__renderNowPlaying("standard",id),id);
    await page.waitForTimeout(80);
    assert.equal(await page.getByRole("button",{name:"匹配歌词",exact:true}).count(),0,"the new action is limited to imported local songs");
  }
  for(const mode of ["liked","recent"]){
    await page.evaluate(mode=>window.__renderLibrary(mode),mode);
    await page.getByText("Local Song",{exact:true}).waitFor();
    assert.equal(await page.getByText("Cache Song",{exact:true}).count(),1,"favorites and recent history keep the complete existing collection");
  }
  assert.deepEqual(errors,[]);
  console.log("Library classification, folder navigation, preserved sorting, and lyric matching in all 3 appearances passed.");
} finally {
  await browser?.close();
  await server?.httpServer.close();
  await Promise.all([unlink(html).catch(()=>{}),unlink(entry).catch(()=>{})]);
}
