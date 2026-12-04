import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdir,readFile,writeFile } from "node:fs/promises";
import path from "node:path";

const address="http://127.0.0.1:17844";
const database=new DatabaseSync(path.join(process.env.APPDATA,"com.rustmusic.app","library.db"),{readOnly:true});
const key=database.prepare("SELECT value FROM settings WHERE key='obs_lyrics_api_key'").get()?.value;
database.close();
assert.ok(key,"the running player must have initialized the local API");
const headers={Authorization:`Bearer ${key}`};
const request=(route,options={})=>fetch(address+route,{...options,headers:{...headers,...options.headers},signal:AbortSignal.timeout(75000)});
const document=await(await fetch(address+"/openapi.json")).json();
assert.ok(document.paths["/workshop/import"],"restart the new player before running native workshop API validation");
const report={passed:false,checks:[],created:null};
const output=path.resolve("outputs/lyrics-workshop");
await mkdir(output,{recursive:true});
let id;
try {
  for(const route of ["/workshop/export","/workshop/import"]){
    const response=await fetch(address+route,{method:"POST",headers:{"Content-Type":route.endsWith("import")?"text/html":"application/json"},body:route.endsWith("import")?"<!doctype html>":"{}"});
    assert.equal(response.status,401,"neither file endpoint may bypass the local AI API key");
  }
  report.checks.push("workshop endpoints require authentication");
  const source=await readFile(process.argv[2]||"C:/Users/xiaolan/Desktop/folia测试.html","utf8");
  const marker=/<script\b(?=[^>]*\bid=["']rustmusic-workshop["'])[^>]*>([\s\S]*?)<\/script\s*>/i.exec(source);
  assert.ok(marker,"provide an actual exported workshop HTML file");
  const metadata=JSON.parse(marker[1]);
  metadata.name=`API-验证-${Date.now()}`;
  metadata.controls=[{id:"highlight",label:"验证高亮",type:"color",defaultValue:"#66ffcc"},{id:"spark-size",label:"验证粒子",type:"number",defaultValue:"8",min:1,max:30,step:1}];
  metadata.settings.customHtmlValues={"spark-size":12};
  const html=source.slice(0,marker.index)+marker[0].replace(marker[1],JSON.stringify(metadata).replaceAll("<","\\u003c"))+source.slice(marker.index+marker[0].length);
  assert.ok(Buffer.byteLength(html)>8*1024*1024,"validate a real engine package above the old 8MiB JSON limit");
  const initial=await(await request("/templates")).json();
  const currentBefore=await(await request("/settings")).json();
  const imported=await request("/workshop/import",{method:"POST",headers:{"Content-Type":"text/html; charset=utf-8"},body:html});
  const saved=await imported.json();
  assert.equal(imported.status,200,saved.error);
  id=saved.id;
  report.created=id;
  assert.equal(saved.name,metadata.name);
  assert.equal(saved.settings.workshopControls.length,2);
  assert.equal(saved.settings.customHtmlValues["spark-size"],12);
  report.checks.push("real HTML package above 8MiB imports with controls and saved values");
  const exported=await request("/workshop/export",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({id})});
  const content=await exported.text();
  assert.equal(exported.status,200,content.slice(0,300));
  assert.match(exported.headers.get("content-type"),/^text\/html/);
  assert.ok(content.includes('type="application/x-rustmusic-effect"'),"AI export must retain executable effect code as an inactive standalone package");
  assert.ok(content.includes('id="rustmusic-workshop-info"'));
  assert.ok(content.includes(metadata.name));
  assert.ok(Buffer.byteLength(content)>8*1024*1024);
  await writeFile(path.join(output,"native-api-export.html"),content);
  report.checks.push("native HTTP export invokes the shared original-effect package builder");
  const duplicate=await request("/workshop/import",{method:"POST",headers:{"Content-Type":"text/html"},body:html});
  assert.equal(duplicate.status,409,"AI imports must not silently replace a user's same-name style");
  const templates=await(await request("/templates")).json();
  assert.equal(templates.length,initial.length+1);
  assert.deepEqual(await(await request("/settings")).json(),currentBefore,"importing for review must not change live output before explicit apply");
  report.checks.push("duplicate names are rejected and current live style remains unchanged");
  report.passed=true;
} finally {
  if(id){
    const cleanup=await request(`/templates/${id}`,{method:"DELETE"});
    report.cleanedUp=cleanup.status===200;
    if(!report.cleanedUp)report.passed=false;
  }
  await writeFile(path.join(output,"native-api-verification.json"),JSON.stringify(report,null,2));
}
assert.ok(report.passed && report.cleanedUp,"native workshop verification and test-style cleanup must both finish");
console.log(JSON.stringify(report,null,2));
