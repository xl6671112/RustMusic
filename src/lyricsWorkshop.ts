import { invoke } from "@tauri-apps/api/core";
import { exportLyricsTemplate, importLyricsTemplate, type LyricsTemplate } from "./obsLyricsTemplates";
import bridge from "./lyrics-workshop-runtime.js?raw";
import type { LyricHtmlSetting } from "./lyricHtml";

export const maxWorkshopBytes = 64 * 1024 * 1024;
type CommunityPackage = { archive: string; descriptor: {mode: string;hash: string;moduleUrl: string}; manifest: Record<string,unknown> };
type Runtime = { scripts: string[]; css: string; workers: Record<string,string>; license: string; source: string; community?: CommunityPackage };
const json = (value: unknown) => JSON.stringify(value).replace(/</g,"\\u003c");
const script = (value: string) => value.replace(/<\/script/gi,"<\\/script");
const base64 = (text: string) => {
  const bytes=new TextEncoder().encode(text),parts:string[]=[];
  for(let index=0;index<bytes.length;index+=32768)parts.push(String.fromCharCode(...bytes.subarray(index,index+32768)));
  return btoa(parts.join(""));
};
export function workshopControls(value: unknown): LyricHtmlSetting[] {
  if(value===undefined)return [];
  if(!Array.isArray(value)||value.length>40)throw Error("歌词工坊可调整项最多 40 项");
  const ids=new Set<string>();
  return value.map(control=>{
    if(!control||typeof control!=="object"||typeof control.id!=="string"||!/^[a-z][a-z0-9-]{0,31}$/.test(control.id)||ids.has(control.id)||typeof control.label!=="string"||!control.label.trim()||[...control.label].length>32||!["color","number"].includes(control.type))throw Error("歌词工坊可调整项无效");
    ids.add(control.id);
    const fallback=String(control.defaultValue??"");
    if(control.type==="color"&&!/^#[\da-f]{6}$/i.test(fallback))throw Error("歌词工坊默认颜色须使用 #RRGGBB");
    if(control.type==="number"&&(![control.min,control.max,control.step].every(v=>typeof v==="number"&&Number.isFinite(v))||!fallback.trim()||!Number.isFinite(Number(fallback))||control.min>Number(fallback)||Number(fallback)>control.max||control.step<=0||control.max-control.min>100000))throw Error("歌词工坊可调整项范围无效");
    return {id:control.id,label:control.label,type:control.type,defaultValue:fallback,min:control.type==="number"?control.min:0,max:control.type==="number"?control.max:100,step:control.type==="number"?control.step:1};
  });
}
function parse(html: string) {
  if(new TextEncoder().encode(html).length>maxWorkshopBytes)throw Error("歌词工坊 HTML 最大 64 MB");
  const document=new DOMParser().parseFromString(html,"text/html");
  const nodes=document.querySelectorAll('script#rustmusic-workshop[type="application/json"]');
  if(nodes.length!==1)throw Error("请选择包含歌词工坊信息的 HTML 文件");
  const metadata=JSON.parse(nodes[0].textContent||"null");
  if(!metadata||metadata.format!=="rustmusic-workshop"||metadata.version!==1||!["folia","jizura"].includes(metadata.engine)||typeof metadata.name!=="string"||!metadata.name.trim()||[...metadata.name].length>80||!metadata.settings||!metadata.files)throw Error("歌词工坊信息或版本无效");
  if(metadata.engine!== (metadata.settings.preset==="jizura"?"jizura":String(metadata.settings.preset).startsWith("folia-")?"folia":""))throw Error("歌词工坊引擎与设置不匹配");
  if(metadata.community && (metadata.engine!=="folia" || typeof metadata.community.archive!=="string" || metadata.settings.preset!==`folia-${metadata.community.descriptor?.mode}`))throw Error("歌词作品与内嵌的 Folia 模组不匹配");
  workshopControls(metadata.controls??metadata.settings.workshopControls);
  return {document,metadata};
}
function packageHtml(html: string): string {
  const {document,metadata}=parse(html);
  document.getElementById("rustmusic-workshop-info")?.remove();
  for(const node of [...document.scripts]){
    if(node.id==="rustmusic-workshop-runtime" || node.textContent?.includes("window.RustMusicLyrics=Object.freeze({")){
      node.remove();
    }else if(!node.type || ["module","text/javascript","application/javascript"].includes(node.type)){
      node.dataset.rustmusicType=node.type||"text/javascript";
      node.type="application/x-rustmusic-effect";
    }
  }
  for(const link of document.querySelectorAll('link[rel="stylesheet"]'))link.setAttribute("rel","rustmusic-workshop-stylesheet");
  const info=document.createElement("main");
  info.id="rustmusic-workshop-info";
  info.style.cssText="max-width:720px;margin:64px auto;padding:24px;font:16px/1.7 system-ui,sans-serif;color:#20242a;background:#fff;overflow-wrap:anywhere";
  const title=document.createElement("h1");title.textContent=metadata.name;info.append(title);
  const author=typeof metadata.author==="string"?metadata.author:metadata.author?.name;
  for(const text of ["歌词作品包",`作者：${typeof author==="string"&&author.trim()?author:"未填写"}`,`引擎：${metadata.engine==="folia"?"Folia":"JIZURA"}`,"请在播放器中导入此文件，使用包内的歌词效果。",...(typeof metadata.source==="string"?[`项目来源：${metadata.source}`]:[])]){
    const paragraph=document.createElement("p");paragraph.textContent=text;info.append(paragraph);
  }
  document.body.prepend(info);
  const runtime=document.createElement("script");runtime.id="rustmusic-workshop-runtime";runtime.textContent=script(bridge);
  document.getElementById("rustmusic-workshop")!.after(runtime);
  return "<!doctype html>\n"+document.documentElement.outerHTML;
}
export async function exportLyricsHtml(template: LyricsTemplate): Promise<Blob> {
  let html:string;
  if(template.settings.workshopFile){
    html=await invoke<string>("read_lyrics_workshop_html",{id:template.settings.workshopFile});
    const {document,metadata}=parse(html);
    const settings={...template.settings};delete settings.workshopFile;
    const packaged=JSON.parse(await (await exportLyricsTemplate({...template,settings}, {workshopFile:template.settings.workshopFile})).text());
    document.getElementById("rustmusic-workshop")!.textContent=json({...metadata,name:template.name,controls:workshopControls(template.settings.workshopControls??metadata.controls),settings:packaged.settings,files:{...metadata.files,...packaged.files}});
    document.title=template.name;
    html="<!doctype html>\n"+document.documentElement.outerHTML;
  }else{
    const engine=template.settings.preset==="jizura"?"jizura":template.settings.preset.startsWith("folia-")?"folia":null;
    if(!engine)throw Error("请选择 Folia、JIZURA 或已导入的歌词 HTML 风格");
    const settings={...template.settings};
    if(settings.preset.startsWith("folia-mod:")){
      const mode=settings.preset.slice(6);
      if(settings.foliaTunings)settings.foliaTunings=Object.fromEntries(Object.entries(settings.foliaTunings).filter(([id])=>id===mode));
      if(settings.foliaTuningEnabled)settings.foliaTuningEnabled=Object.fromEntries(Object.entries(settings.foliaTuningEnabled).filter(([id])=>id===mode));
      if(settings.foliaAssets)settings.foliaAssets=Object.fromEntries(Object.entries(settings.foliaAssets).filter(([id])=>id===mode));
    }
    const packaged=JSON.parse(await (await exportLyricsTemplate({...template,settings})).text());
    const runtime=await invoke<Runtime>("get_lyrics_workshop_runtime",{engine,preset:template.settings.preset});
    const metadata={format:"rustmusic-workshop",version:1,engine,name:template.name,controls:workshopControls(template.settings.workshopControls),settings:packaged.settings,files:packaged.files,source:runtime.source,license:runtime.license,...(runtime.community?{community:runtime.community,author:runtime.community.manifest.author}: {})};
    const scripts=runtime.scripts.map((source,index)=>{
      for(const [path,worker]of Object.entries(runtime.workers))source=source.replaceAll(JSON.stringify(path),JSON.stringify("data:text/javascript;base64,"+base64(worker)));
      return `<script id="rustmusic-effect-${index}" type="${engine==="folia"?"module":"text/javascript"}">${script(source)}</script>`;
    }).join("\n");
    const title=document.createElement("title");title.textContent=template.name;
    const content=engine==="folia"?'<div id="root"></div>':'<canvas id="jizura-canvas" aria-label="JIZURA 歌词"></canvas><div id="jizura-error" role="status" hidden></div>';
    html=`<!doctype html>\n<html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">${title.outerHTML}<link rel="stylesheet" href="data:text/css;base64,${base64(runtime.css)}"></head><body>${content}\n<script id="rustmusic-workshop" type="application/json">${json(metadata)}</script>\n<script>${script(bridge)}</script>\n${scripts}\n</body></html>`;
  }
  const blob=new Blob([packageHtml(html)],{type:"text/html;charset=utf-8"});
  if(blob.size>maxWorkshopBytes)throw Error("歌词工坊 HTML 最大 64 MB");
  return blob;
}
export async function importLyricsHtml(file: Blob): Promise<LyricsTemplate> {
  if(file.size>maxWorkshopBytes)throw Error("歌词工坊 HTML 最大 64 MB");
  const html=await file.text(),{metadata}=parse(html);
  const settings={...metadata.settings,workshopControls:workshopControls(metadata.controls??metadata.settings.workshopControls)};delete settings.workshopFile;delete settings.localStyleId;
  const id=await invoke<string>("import_lyrics_workshop_html",{html,community:metadata.community??null});
  const template=await importLyricsTemplate(new Blob([JSON.stringify({format:"rustmusic-lyrics-template",version:1,name:metadata.name,settings,files:metadata.files})]),{workshopFile:id});
  return {...template,settings:{...template.settings,workshopFile:id}};
}
