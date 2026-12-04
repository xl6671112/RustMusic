import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { mkdir, writeFile, unlink } from "node:fs/promises";
import { createServer } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const { chromium } = createRequire(process.env.RUSTMUSIC_TEST_RUNTIME || import.meta.url)("playwright");
const html = "_folia-platform-test.html", entry = "_folia-platform-test.tsx", out = "outputs/folia-platform-ui";
let server, browser;
try {
  await mkdir(out, { recursive: true });
  await writeFile(html, '<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><div id="root"></div><script type="module" src="/_folia-platform-test.tsx"></script>');
  await writeFile(entry, `import React from "react";import{createRoot}from"react-dom/client";import"./src/index.css";import FoliaMusicView from"./src/views/FoliaMusicView";import{useStore}from"./src/store";import{initTheme}from"./src/theme";initTheme();
    const root=createRoot(document.getElementById("root"));window.store=useStore;window.renderProvider=(provider)=>root.render(<main style={{height:"100vh",display:"flex"}}><FoliaMusicView key={provider} provider={provider}/></main>);window.renderProvider("qishui");useStore.setState({toast:message=>window.toasts.push(message)});`);
  server = await createServer({ configFile: false, cacheDir: `${out}/vite-cache`, plugins: [
    { name: "fixture-css-sources", enforce: "pre", transform(source, id) { if (id.replaceAll("\\", "/").split("?")[0].endsWith("/src/index.css")) return source.replace('@import "tailwindcss";', '@import "tailwindcss" source(".");'); } },
    react(), tailwindcss(),
  ], optimizeDeps: { entries: [html] }, server: { host: "127.0.0.1", port: 1472, strictPort: true, watch: null, hmr: false } });
  await server.listen();
  browser = await chromium.launch({ channel: "msedge", headless: true });
  const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  await page.addInitScript(() => {
    localStorage.setItem("rustmusic.lang", "zh");
    window.calls=[];window.toasts=[];window.searchHeld=[];window.qrHeld=[];window.qrCreateHeld=[];window.holdQrCreate=false;window.qrCount=0;window.holdSearch=false;
    window.song={id:"9007199254740993123",name:"Fixture Song",artist:"Fixture Artist",album:"Fixture Album",cover:"",durationMs:180000,vip:false};
    window.playlists=[];
    window.__TAURI_INTERNALS__={transformCallback:callback=>callback,invoke:async(command,args)=>{
      window.calls.push({command,args});
      if(command==="folia_play" && window.playError)throw window.playError;
      if(command==="folia_status")return {loggedIn:false,nickname:""};
      if(command==="folia_search"){
        if(window.holdSearch)await new Promise(resolve=>window.searchHeld.push(resolve));
        return {songs:[{...window.song,name:args.keyword}],hasMore:args.page===1};
      }
      if(command==="folia_qr_create"){
        if(window.holdQrCreate)await new Promise((resolve,reject)=>window.qrCreateHeld.push({resolve,reject}));
        return {key:"qr-key",qr:"data:image/svg+xml,"+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="220" height="220"><rect width="220" height="220" fill="white"/><rect x="15" y="15" width="70" height="70" fill="black"/></svg>')};
      }
      if(command==="folia_qr_check"){window.qrCount++;return await new Promise(resolve=>window.qrHeld.push(resolve));}
      if(command==="folia_user_playlists")return [{id:"9007199254740993999",name:"Remote Playlist",trackCount:3}];
      if(command==="folia_import_playlist")return [1,3];
      if(command==="list_playlists")return window.playlists;
      if(command==="folia_lyric")return {synced:true,lines:[{timeMs:0,text:args.provider+" lyrics",words:[{startMs:0,endMs:1000,text:"lyrics"}]}]};
      if(command==="liked_online_list")return [];
      if(command==="download_online")return {name:window.song.name,path:"fixture.flac",quality:"standard"};
      if(command==="list_tracks")return [];
      if(command==="plugin:event|listen")return 1;
      return null;
    }};
    window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
  });
  await page.goto(`http://127.0.0.1:1472/${html}`, { waitUntil:"domcontentloaded", timeout:120000 });
  await page.getByRole("heading",{name:"汽水音乐",exact:true}).waitFor();
  const input=page.getByRole("textbox",{name:"搜索歌曲",exact:true});
  await input.fill("Qishui Song");await page.getByRole("button",{name:"搜索",exact:true}).click();
  await page.getByText("Qishui Song",{exact:true}).waitFor();
  await page.getByRole("button",{name:"播放",exact:true}).click();
  await page.waitForFunction(()=>window.calls.some(call=>call.command==="folia_play"));
  assert.deepEqual(await page.evaluate(()=>window.calls.findLast(call=>call.command==="folia_play").args),{provider:"qishui",track:{...await page.evaluate(()=>window.song),name:"Qishui Song"}},"large platform IDs and exact source metadata must survive playback");
  await page.evaluate(()=>window.renderProvider("bodian"));
  await page.getByRole("heading",{name:"波点音乐",exact:true}).waitFor();
  await input.fill("Bodian Song");await page.getByRole("button",{name:"搜索",exact:true}).click();
  await page.getByText("Bodian Song",{exact:true}).waitFor();
  await page.getByRole("button",{name:"下一首播放",exact:true}).click();
  assert.deepEqual(await page.evaluate(()=>window.store.getState().queue.map(item=>item.kind)),["qishui","bodian"],"same-ID songs from different platforms cannot collide in queues");
  const caches=await page.evaluate(()=>Object.fromEntries(["qishui","bodian"].map(provider=>[provider,window.store.getState().folia[provider].cache[window.song.id].name])));
  assert.deepEqual(caches,{qishui:"Qishui Song",bodian:"Bodian Song"});
  await page.getByRole("button",{name:"我喜欢",exact:true}).click();
  assert.equal(await page.evaluate(()=>window.calls.findLast(call=>call.command==="like_online").args.rid),"9007199254740993123","favorites cannot round long IDs to numbers");
  await page.getByRole("button",{name:"下载到本地",exact:true}).click();
  await page.waitForFunction(()=>window.calls.some(call=>call.command==="download_online"));
  assert.equal(await page.evaluate(()=>window.calls.findLast(call=>call.command==="download_online").args.req.kind),"bodian");
  await page.evaluate(()=>{window.holdSearch=true;window.store.getState().foliaSearch("bodian","old search");window.store.getState().foliaSearch("bodian","new search")});
  await page.waitForFunction(()=>window.searchHeld.length===2);
  await page.evaluate(()=>window.searchHeld[1]());await page.getByText("new search",{exact:true}).waitFor();
  await page.evaluate(()=>window.searchHeld[0]());
  assert.equal(await page.getByText("old search",{exact:true}).count(),0,"late search responses must not replace newer results");
  await page.getByRole("button",{name:"扫码登录",exact:true}).click();
  await page.waitForFunction(()=>window.qrHeld.length===1);
  await page.mouse.click(2,2);
  await page.evaluate(()=>window.qrHeld[0]({status:"confirmed",nickname:"Too Late"}));
  assert.equal(await page.evaluate(()=>window.store.getState().folia.bodian.loggedIn),false,"closing a QR dialog must discard its late response");
  await page.getByRole("button",{name:"扫码登录",exact:true}).click();
  await page.waitForFunction(()=>window.qrHeld.length===2);
  await page.evaluate(()=>window.qrHeld[1]({status:"confirmed",nickname:"Fixture Account"}));
  await page.getByRole("button",{name:"我的歌单",exact:true}).click();
  await page.getByText("Remote Playlist",{exact:true}).waitFor();
  await page.getByRole("button",{name:"导入",exact:true}).click();
  await page.waitForFunction(()=>window.calls.some(call=>call.command==="folia_import_playlist"));
  assert.equal(await page.evaluate(()=>window.calls.findLast(call=>call.command==="folia_import_playlist").args.remotePid),"9007199254740993999","remote playlist IDs remain strings");
  await page.mouse.click(2,2);
  await page.evaluate(async()=>{
    const entry={rowid:1,kind:"qishui",trackId:null,onlineId:window.song.id,title:"Restored Song",artist:"Restored Artist",album:"",cover:"",duration:180,vip:false};
    window.store.getState().playEntries([entry],0);
    await window.store.getState().loadLyricsByKey("qishui-"+window.song.id);
  });
  assert.equal(await page.evaluate(()=>window.store.getState().lyrics.lines[0].text),"qishui lyrics","restored playlists resolve source-specific lyrics");
  assert.equal(await page.evaluate(()=>window.calls.findLast(call=>call.command==="folia_play").args.track.name),"Restored Song","saved entries rebuild metadata before playback");
  await page.evaluate(()=>{window.holdQrCreate=true;window.renderProvider("qishui")});
  await page.getByRole("button",{name:"扫码登录",exact:true}).click();
  await page.waitForFunction(()=>window.qrCreateHeld.length===1);
  const refresh=page.getByRole("button",{name:"刷新二维码",exact:true});
  assert.equal(await refresh.isDisabled(),true,"pending QR creation must prevent repeated refresh requests");
  await refresh.evaluate(button=>{button.click();button.click()});
  assert.equal(await page.evaluate(()=>window.qrCreateHeld.length),1,"repeated clicks must not queue backend QR creations");
  await page.evaluate(()=>window.qrCreateHeld[0].reject("Fixture credential save failure"));
  await page.getByRole("status").filter({hasText:"Fixture credential save failure"}).waitFor();
  await page.waitForFunction(()=>!document.querySelector('[aria-busy="true"]'));
  assert.equal(await refresh.isEnabled(),true,"failed QR creation must leave retry available instead of an endless spinner");
  assert.equal(await page.getByRole("img",{name:"登录二维码",exact:true}).count(),0);
  await page.screenshot({path:`${out}/qr-error.png`,animations:"disabled"});
  await refresh.click();await page.waitForFunction(()=>window.qrCreateHeld.length===2);
  await page.getByRole("status").filter({hasText:"正在获取二维码"}).waitFor();
  await page.evaluate(()=>window.qrCreateHeld[1].resolve());
  await page.getByRole("img",{name:"登录二维码",exact:true}).waitFor();
  await page.getByRole("status").filter({hasText:"请使用对应平台手机应用扫码"}).waitFor();
  await page.waitForFunction(()=>window.qrHeld.length===3);
  await page.evaluate(()=>window.qrHeld[2]({status:"error"}));
  await page.getByRole("status").filter({hasText:"登录未完成"}).waitFor();
  await page.waitForTimeout(2200);
  assert.equal(await page.evaluate(()=>window.qrHeld.length),3,"refused sign-in must stop polling until explicitly retried");
  await page.evaluate(()=>window.holdQrCreate=false);
  await refresh.click();await page.waitForFunction(()=>window.qrHeld.length===4);
  await refresh.click();await page.waitForFunction(()=>window.qrHeld.length===5);
  await page.evaluate(()=>window.qrHeld[3]({status:"confirmed",nickname:"Stale refreshed QR"}));
  assert.equal(await page.evaluate(()=>window.store.getState().folia.qishui.loggedIn),false,"a refreshed QR cannot sign in through the previous poll's late response");
  await page.evaluate(()=>window.qrHeld[4]({status:"expired"}));
  await page.getByRole("status").filter({hasText:"二维码已失效"}).waitFor();
  await page.mouse.click(2,2);
  await page.evaluate(()=>window.holdQrCreate=true);
  await page.getByRole("button",{name:"扫码登录",exact:true}).click();
  await page.waitForFunction(()=>window.qrCreateHeld.length===3);
  await page.mouse.click(2,2);
  await page.evaluate(()=>window.qrCreateHeld[2].resolve());
  await page.waitForTimeout(100);
  assert.equal(await page.evaluate(()=>window.qrHeld.length),5,"closed QR creation must not start a background poll when it resolves late");
  await page.evaluate(()=>{
    window.playError="Qishui did not provide playback information (source-unavailable)";
    window.store.setState({queue:[{kind:"qishui",id:window.song.id},{kind:"qishui",id:"123"}],qIndex:0,failStreak:0});
    window.store.getState().playQueueIndex(0);
  });
  await page.waitForFunction(()=>window.toasts.some(text=>text.includes("已停止自动跳歌")));
  assert.equal(await page.evaluate(()=>window.store.getState().qIndex),0,"missing player data must not walk through the user's queue");
  assert.equal(await page.evaluate(()=>window.store.getState().failStreak),0,"an unsupported audio response is not eight failed tracks");
  assert.equal(await page.evaluate(()=>window.store.getState().unavailable["qishui:"+window.song.id]),undefined,"missing player data must not mark the song as permanently unavailable");
  await page.screenshot({path:`${out}/desktop.png`});
  await page.setViewportSize({width:760,height:720});
  await page.screenshot({path:`${out}/narrow.png`});
  assert.deepEqual(errors,[]);
  console.log("PASS: two source pages, separate same-ID caches/queues, long song and playlist IDs, search races, cancelled QR response, confirmed login, QR failure/retry/loading/expiry/refusal/late-response isolation, playlist import, favorites, download, saved-entry playback and source lyrics; desktop/narrow/error screenshots");
} finally {
  if(browser)await browser.close();if(server)await server.close();
  await unlink(html).catch(()=>{});await unlink(entry).catch(()=>{});
}
