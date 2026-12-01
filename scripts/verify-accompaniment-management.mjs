import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { createServer } from "vite";
import { mkdir, writeFile } from "node:fs/promises";
const require = createRequire("C:/Users/xiaolan/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/.package.json");
const { chromium } = require("playwright");
const server = await createServer({ server:{host:"127.0.0.1",port:1497,strictPort:true} });
await server.listen();
let browser;
try {
  browser = await chromium.launch({headless:true,channel:"msedge"});
  const page = await browser.newPage({viewport:{width:1100,height:800}});
  const errors=[]; page.on("pageerror", e=>errors.push(e.message));
  await page.addInitScript(()=>{
    localStorage.setItem("rustmusic.lang","zh");
    const item={path:"C:/fixture/first.wav",title:"Song",artist:"Artist",album:"Album",durationMs:180000,cover:"",sourceKind:"track",sourceId:"7",device:"CPU",model:"fixture",uploadStatus:"local_only",originalSource:"C:/fixture/original.wav"};
    window.__items=[item,{...item,path:"C:/fixture/second.wav"}]; window.__calls=[];
    window.__TAURI_INTERNALS__={ transformCallback:cb=>cb,convertFileSrc:path=>path,invoke:async(cmd,args)=>{
      window.__calls.push({cmd,args});
      if(cmd==="list_accompaniments"){if(window.__failList)throw new Error("fixture offline");return window.__items;}
      if(cmd==="find_accompaniment")return window.__items.find(x=>x.isDefault)||window.__items[0]||null;
      if(cmd==="set_default_accompaniment"){window.__items=window.__items.map(x=>({...x,isDefault:x.path===args.path}));return;}
      if(cmd==="delete_accompaniment"){const deleted=window.__items.find(x=>x.path===args.path);window.__items=window.__items.filter(x=>x.path!==args.path&&!(deleted?.cloudId!=null&&x.path===`cloud:${deleted.cloudId}`&&x.cloudAccount===deleted.cloudAccount));return;}
      if(cmd==="extract_accompaniment")return window.__items[1];
      if(cmd==="plugin:event|listen")return 1;
      return null;
    }};
    window.__TAURI_EVENT_PLUGIN_INTERNALS__={unregisterListener(){}};
  });
  page.setDefaultTimeout(120000);
  await page.goto("http://127.0.0.1:1497/scripts/fixtures/accompaniment-management.html", {waitUntil:"commit",timeout:120000});
  const rows=page.locator("[data-accompaniment-path]");
  await rows.nth(1).waitFor();
  await page.locator("[data-accompaniment-badge]").waitFor();
  await page.evaluate(()=>window.__generate());
  await page.waitForFunction(()=>window.__calls.some(x=>x.cmd==="extract_accompaniment"));
  const second=()=>page.locator('[data-accompaniment-path="C:/fixture/second.wav"]');
  await second().click({button:"right"});
  await page.getByRole("menuitem",{name:"设为默认伴奏",exact:true}).click();
  await second().getByLabel("默认伴奏",{exact:true}).waitFor();
  await page.getByRole("button",{name:"AI 音轨切换",exact:true}).click();
  await page.waitForFunction(()=>window.__calls.some(x=>x.cmd==="switch_accompaniment"));
  assert.equal(await page.evaluate(()=>window.__calls.findLast(x=>x.cmd==="switch_accompaniment").args.target.path),"C:/fixture/second.wav","the player refreshes cached resolution after changing the default");
  await second().click({button:"right"});
  await page.getByRole("menuitem",{name:"删除音轨",exact:true}).click();
  await page.getByRole("button",{name:"删除",exact:true}).click();
  await page.waitForFunction(()=>document.querySelectorAll("[data-accompaniment-path]").length===1);
  assert.equal(await page.locator("[data-accompaniment-badge]").count(),1,"deleting one model retains availability when another render remains");
  await page.evaluate(()=>window.__availability.refreshAccompanimentAvailability());
  assert.equal(await page.evaluate(()=>window.__availability.getAccompanimentAvailability().length),1,"completed task results do not resurrect deleted audio during refresh");
  await page.getByRole("button",{name:"AI 音轨切换",exact:true}).click();
  await page.waitForFunction(()=>window.__calls.findLast(x=>x.cmd==="switch_accompaniment")?.args.target.path==="C:/fixture/first.wav");
  await rows.first().click({button:"right"});
  await page.getByRole("menuitem",{name:"删除音轨",exact:true}).click();
  await page.getByRole("button",{name:"删除",exact:true}).click();
  await page.waitForFunction(()=>!document.querySelector("[data-accompaniment-badge]"));
  await page.getByRole("button",{name:"AI 音轨切换",exact:true}).click();
  await page.getByRole("dialog",{name:"AI 音轨",exact:true}).waitFor();
  assert.equal(await rows.count(),0,"the last deletion clears library, badge and cached playable state immediately");
  await page.keyboard.press("Escape");
  await page.evaluate(async()=>{
    const local={path:"C:/fixture/offline.wav",title:"Song",artist:"Artist",album:"Album",durationMs:180000,sourceKind:"track",sourceId:"7",cloudId:42,cloudAccount:"one"};
    window.__items=[local,{...local,path:"cloud:42"}];
    await window.__availability.refreshAccompanimentAvailability();
  });
  await page.getByRole("button",{name:"刷新伴奏列表",exact:true}).click();
  await page.waitForFunction(()=>document.querySelectorAll("[data-accompaniment-path]").length===2);
  await page.evaluate(()=>{window.__failList=true;});
  await page.locator('[data-accompaniment-path="C:/fixture/offline.wav"]').click({button:"right"});
  await page.getByRole("menuitem",{name:"删除音轨",exact:true}).click();
  await page.getByRole("button",{name:"删除",exact:true}).click();
  await page.waitForFunction(()=>!document.querySelector("[data-accompaniment-path]"));
  assert.deepEqual(await page.evaluate(()=>window.__availability.getAccompanimentAvailability().map(item=>item.path)),[],"a network outage cannot leave a deleted version's cloud mirror marked playable");
  assert.deepEqual(errors,[]);
  await mkdir("outputs/accompaniment-management",{recursive:true});
  await writeFile("outputs/accompaniment-management/verification.json",JSON.stringify({passed:true,defaultSelectionRefresh:true,deleteOneKeepsAlternative:true,completedTaskDoesNotResurrect:true,lastDeleteClearsPlaybackAndBadge:true,offlineDeleteClearsCloudMirror:true},null,2));
  console.log("PASS: context menu deletion/default, alternative playback, cached player refresh and completed-task resurrection regression.");
} finally { await browser?.close(); await server.close(); }
