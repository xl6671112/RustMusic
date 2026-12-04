import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, writeFile, unlink } from "node:fs/promises";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const { chromium } = createRequire("C:/Users/xiaolan/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/.package.json")("playwright");
const html = "_local-lyrics-test.html", entry = "_local-lyrics-test.tsx", out = "outputs/local-lyrics-binding";
let server, browser;
try {
  await mkdir(out, { recursive: true });
  await writeFile(html, '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="/_local-lyrics-test.tsx"></script>');
  await writeFile(entry, `import React from "react";import{createRoot}from"react-dom/client";import"./src/index.css";import TrackList from"./src/components/TrackList";import{useStore}from"./src/store";
    const track={id:1,path:"C:\\\\Music\\\\local.flac",title:"本地歌曲",artist:"本地歌手",album:"本地专辑",albumArtist:"",trackNo:1,disc:1,year:2026,duration:180,format:"FLAC",bitrate:1000,sampleRate:44100,bitDepth:16,cover:"",hasLrc:true,size:1000,mtime:1,liked:false,playCount:0,lastPlayed:0,likedAt:0,missing:false};
    window.store=useStore;window.track=track;useStore.setState({tracks:[track],current:{kind:"track",...track},dur:180000,toast:(message)=>{window.toasts.push(message)}});
    createRoot(document.getElementById("root")).render(<main style={{padding:12}}><TrackList tracks={[track]} onlineEntries={[{rowid:2,kind:"qq",trackId:null,onlineId:"mid123",title:"在线歌曲",artist:"在线歌手",album:"",cover:"",duration:180000}]}/></main>);`);
  server = await createServer({ configFile: false, cacheDir: `${out}/vite-cache`, plugins: [
    { name: "fixture-css-sources", enforce: "pre", transform(source, id) { if (id.replaceAll("\\", "/").split("?")[0].endsWith("/src/index.css")) return source.replace('@import "tailwindcss";', '@import "tailwindcss" source(".");'); } },
    react(), tailwindcss(),
  ], optimizeDeps: { entries: [html] }, server: { host: "127.0.0.1", port: 1468, strictPort: true, watch: null, hmr: false } });
  await server.listen();
  browser = await chromium.launch({ channel: "msedge", headless: true });
  const page = await browser.newPage({ viewport: { width: 960, height: 820 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem("rustmusic.lang", "zh");
    window.toasts=[];window.calls=[];window.bound=null;window.heldSearch=null;window.holdSearch=false;
    const payload = text => ({synced:true,lines:[{timeMs:100,text,words:[{startMs:100,endMs:500,text}],trans:"translation",roman:"roman"}]});
    window.original=payload("原有歌词");window.snapshot=payload("平台逐字歌词");window.lyricsRequests=[];
    window.__TAURI_INTERNALS__={transformCallback:callback=>callback,invoke:async(command,args)=>{
      window.calls.push({command,args});
      if(command==="get_local_lyrics_binding")return window.bound;
      if(command==="netease_search"){
        if(window.holdSearch)await new Promise(resolve=>{window.heldSearch=resolve});
        if(window.failSearch)throw Error("搜索不可用");
        return {total:1,songs:[{id:123,name:"网易歌词",ar:[{name:"歌手一"}],al:{name:"专辑一"},dt:180000}]};
      }
      if(command==="qq_search")return {songs:[{id:"mid123",name:"QQ 歌词",singer:"歌手二",album:"专辑二",durationMs:181000}]};
      if(command==="kugou_search")return {songs:[{id:"a".repeat(32),name:"酷狗歌词",singer:"歌手三",album:"专辑三",durationMs:182000}]};
      if(command==="bind_local_lyrics"){
        if(window.failBind)throw Error("所选歌曲没有可用歌词，已保留原有歌词");
        window.bound=args.source;return null;
      }
      if(command==="clear_local_lyrics_binding"){window.bound=null;return null;}
      if(command==="get_lyrics"){
        if(window.holdLyrics)return await new Promise(resolve=>window.lyricsRequests.push(resolve));
        return window.bound?window.snapshot:window.original;
      }
      if(command==="list_ai_models")return [];
      if(command==="plugin:event|listen")return 1;
      if(command==="plugin:event|unlisten")return null;
      return null;
    }};
    window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
  });
  await page.goto(`http://127.0.0.1:1468/${html}`, {waitUntil:"domcontentloaded",timeout:120000});
  const local=page.getByText("本地歌曲",{exact:true}), online=page.getByText("在线歌曲",{exact:true});
  await online.click({button:"right"});
  assert.equal(await page.getByRole("button",{name:"绑定平台歌词…",exact:true}).count(),0,"platform rows must retain their own lyrics and never offer local binding");
  await page.mouse.click(850,700);
  await local.click({button:"right"});
  await page.getByRole("button",{name:"绑定平台歌词…",exact:true}).click();
  const search=page.getByRole("button",{name:"搜索歌曲",exact:true}), platform=page.getByLabel("歌词搜索平台");
  await page.getByLabel("搜索歌词歌名").waitFor();
  await page.evaluate(()=>{window.holdSearch=true});
  await search.click();
  await page.waitForFunction(()=>typeof window.heldSearch==="function");
  await platform.selectOption("qq");
  await page.evaluate(()=>window.heldSearch());
  assert.equal(await page.getByRole("button",{name:/绑定歌词：网易歌词/}).count(),0,"a late response from the old platform cannot bind the wrong song");
  await search.click();
  const qq=page.getByRole("button",{name:"绑定歌词：QQ 歌词 · 歌手二",exact:true});
  await qq.waitFor();
  assert.match(await qq.innerText(),/3:01/,"provider durations already use milliseconds like the player's time formatter");
  await page.evaluate(()=>{window.failBind=true});
  await qq.click();
  await page.getByRole("status").filter({hasText:"所选歌曲没有可用歌词"}).waitFor();
  assert.equal(await page.evaluate(()=>window.bound),null,"failed lyric retrieval must keep the original selection");
  await page.evaluate(()=>{window.failBind=false});
  await qq.click();
  await page.waitForFunction(()=>window.toasts.length===1);
  assert.deepEqual(await page.evaluate(()=>window.bound),{kind:"qq",id:"mid123",title:"QQ 歌词",artist:"歌手二"},"the native service receives a provider reference, never untrusted supplied lyrics");
  assert.deepEqual(await page.evaluate(()=>window.store.getState().lyrics),await page.evaluate(()=>window.snapshot),"binding the current song refreshes every lyric field immediately");
  await local.click({button:"right"});await page.getByRole("button",{name:"绑定平台歌词…",exact:true}).click();
  await page.getByRole("button",{name:"恢复原有歌词",exact:true}).click();
  await page.waitForFunction(()=>window.toasts.length===2);
  assert.deepEqual(await page.evaluate(()=>window.store.getState().lyrics),await page.evaluate(()=>window.original),"restore returns control to the unchanged original local lyric reader");
  await page.evaluate(()=>{window.holdLyrics=true;window.store.setState({lyricsFor:null});window.firstLyrics=window.store.getState().loadLyrics(1)});
  await page.waitForFunction(()=>window.lyricsRequests.length===1);
  await page.evaluate(()=>{window.store.setState({lyricsFor:null});window.secondLyrics=window.store.getState().loadLyrics(1)});
  await page.waitForFunction(()=>window.lyricsRequests.length===2);
  await page.evaluate(async()=>{window.lyricsRequests[1](window.snapshot);await window.secondLyrics;window.lyricsRequests[0](window.original);await window.firstLyrics;});
  assert.deepEqual(await page.evaluate(()=>window.store.getState().lyrics),await page.evaluate(()=>window.snapshot),"an old same-song request must never replace lyrics selected after it started");
  await page.evaluate(()=>{window.holdLyrics=false;window.holdSearch=false});
  await local.click({button:"right"});await page.getByRole("button",{name:"绑定平台歌词…",exact:true}).click();
  await page.evaluate(()=>{window.failSearch=true});await search.click();
  await page.getByRole("status").filter({hasText:"搜索失败"}).waitFor();
  await page.evaluate(()=>{window.failSearch=false});await platform.selectOption("kugou");await search.click();
  await page.getByRole("button",{name:"绑定歌词：酷狗歌词 · 歌手三",exact:true}).waitFor();
  await page.screenshot({path:`${out}/desktop.png`});
  await page.setViewportSize({width:390,height:780});
  // Open a fresh dialog so its existing responsive Modal width uses the narrow viewport.
  await page.mouse.click(2,2);await local.click({button:"right"});await page.getByRole("button",{name:"绑定平台歌词…",exact:true}).click();
  await search.click();await page.getByRole("button",{name:/绑定歌词：网易歌词/}).waitFor();
  const overflow=await page.getByLabel("搜索歌词歌名").evaluate(input=>{const dialog=input.closest("form").parentElement.parentElement;const r=dialog.getBoundingClientRect();return r.left<0||r.right>innerWidth||r.bottom>innerHeight});
  assert.equal(overflow,false,"the local lyric picker remains usable on a narrow player window");
  await page.screenshot({path:`${out}/narrow.png`});
  assert.deepEqual(errors,[]);
  console.log("PASS: local-only context action, stale platform search, failed binding preserves selection, complete current-song reload, restore, same-song request race, search errors, three providers, narrow layout");
} finally {
  if(browser)await browser.close();if(server)await server.close();
  await unlink(html).catch(()=>{});await unlink(entry).catch(()=>{});
}
