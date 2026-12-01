import assert from "node:assert/strict";
import { createServer } from "node:http";
import { spawn, spawnSync } from "node:child_process";
import { readFile, writeFile, mkdir, stat } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root=path.resolve(path.dirname(fileURLToPath(import.meta.url)),"..");
const executable=process.argv[2];
assert.ok(executable,"Pass the isolated native renderer executable");
const output=process.argv[3]?path.resolve(process.argv[3]):path.join(root,"outputs/lyrics-video-native");
await mkdir(output,{recursive:true});
const ffmpeg=path.join(root,"_tools/ai-slim-runtime/ffmpeg/ffmpeg.exe");
const sessions=new Map();
const page=String.raw`<!doctype html><meta charset="utf-8"><style>html,body{margin:0;background:transparent;overflow:hidden}canvas{display:block}</style><canvas width="1280" height="720"></canvas><script>
const canvas=document.querySelector('canvas'),ctx=canvas.getContext('2d'),base=location.pathname.replace(/\/page$/,'');let start=0;
function draw(){ctx.clearRect(0,0,1280,720);ctx.fillStyle='rgba(255,30,100,.5)';ctx.fillRect(80,70,180,100);ctx.fillStyle='#20d090';ctx.fillRect(300,70,180,100);ctx.font='bold 80px Arial';ctx.fillStyle='#ffffff';ctx.shadowColor='rgba(255,30,100,.65)';ctx.shadowBlur=25;ctx.fillText('LYRIC VIDEO',120+(start?Math.sin((Date.now()-start)/400)*70:0),370);ctx.shadowBlur=0;ctx.fillStyle='rgba(30,140,255,.3)';ctx.fillRect(start?((Date.now()-start)/5)%950:0,480,110,80);requestAnimationFrame(draw)}
new EventSource(base+'/events').onmessage=e=>{start=Number(e.data)};draw();document.fonts.ready.then(()=>fetch(base+'/ready'));
</script>`;
const server=createServer((req,res)=>{
  const match=/^\/video-export\/([a-z0-9]+)\/(page|ready|status|start|events)$/.exec(req.url);
  if(!match){res.writeHead(404).end();return;}
  const session=sessions.get(match[1]);if(!session){res.writeHead(404).end();return;}
  session.requests.push(match[2]);
  if(match[2]==="page"){res.writeHead(200,{"content-type":"text/html; charset=utf-8","cache-control":"no-store"}).end(page);return;}
  if(match[2]==="ready")session.ready=true;
  if(match[2]==="start"){session.started=Date.now();for(const stream of session.streams)stream.write(`data: ${session.started}\n\n`);}
  if(match[2]==="events"){res.writeHead(200,{"content-type":"text/event-stream","cache-control":"no-cache","connection":"keep-alive"});res.write(": connected\n\n");session.streams.add(res);req.on("close",()=>session.streams.delete(res));return;}
  res.writeHead(200,{"content-type":"application/json"}).end(JSON.stringify({ready:session.ready}));
});
await new Promise(resolve=>server.listen(0,"127.0.0.1",resolve));
const port=server.address().port;
function encode(args){const run=spawnSync(ffmpeg,["-hide_banner","-loglevel","error","-y",...args],{encoding:"utf8",windowsHide:true,timeout:30000});assert.equal(run.status,0,run.stderr);return run;}
function ffmpegChildren(parent){const check=spawnSync("powershell",["-NoProfile","-Command",`Get-CimInstance Win32_Process -Filter "ParentProcessId=${parent} AND Name='ffmpeg.exe'" | Select-Object -ExpandProperty ProcessId | ConvertTo-Json -Compress`],{encoding:"utf8",windowsHide:true,timeout:10000});assert.equal(check.status,0,check.stderr);const value=check.stdout.trim()?JSON.parse(check.stdout):[];return Array.isArray(value)?value:[value];}
async function render(name,{audio=null,cancel=false}={}){
  const session={ready:false,started:0,requests:[],streams:new Set()};sessions.set(name,session);
  const destination=path.join(output,`${name}.mov`);
  const options={url:`http://127.0.0.1:${port}/video-export/${name}/page`,output:destination,ffmpeg,width:1280,height:720,durationMs:cancel?30000:3000,audio};
  const child=spawn(executable,["--lyrics-video-export",JSON.stringify(options)],{windowsHide:true,stdio:["pipe","pipe","pipe"]});
  let buffer="",stderr="",messages=[],encodingPids=[],cancelled=false;
  child.stderr.setEncoding("utf8");child.stderr.on("data",chunk=>stderr+=chunk);
  child.stdout.setEncoding("utf8");child.stdout.on("data",chunk=>{buffer+=chunk;let index;while((index=buffer.indexOf("\n"))!==-1){const line=buffer.slice(0,index).trim();buffer=buffer.slice(index+1);try{const message=JSON.parse(line);messages.push(message);if(cancel&&!cancelled&&"progress" in message){cancelled=true;encodingPids=ffmpegChildren(child.pid);child.stdin.write("cancel\n");}}catch{}}});
  const timer=setTimeout(()=>child.kill(),65000);
  const code=await new Promise((resolve,reject)=>{child.on("error",reject);child.on("close",resolve);});clearTimeout(timer);
  for(const stream of session.streams)stream.end();
  await writeFile(path.join(output,`${name}-renderer.json`),JSON.stringify({code,messages,stderr,requests:session.requests},null,2));
  assert.equal(code,0,`Renderer exited: ${stderr}`);
  if(cancel){assert.ok(cancelled,"the encoder reached a cancellable progress state");assert.ok(encodingPids.length,"the cancellation test observed the actual child ffmpeg");assert.ok(messages.some(message=>message.error==="导出已取消"),JSON.stringify(messages));for(const pid of encodingPids){assert.throws(()=>process.kill(pid,0),"cancellation must reclaim its encoder process");}return {cancelled:true,encoderPids:encodingPids};}
  assert.ok(messages.some(message=>message.completed),JSON.stringify(messages));assert.ok(session.requests.includes("ready")&&session.requests.includes("start"),"the real GPU page was loaded and its independent clock started");
  const metadata=spawnSync(ffmpeg,["-hide_banner","-i",destination],{encoding:"utf8",windowsHide:true,timeout:10000}).stderr;
  assert.match(metadata,/prores \(ap4h /i);assert.match(metadata,/yuva444p(?:10|12)le/);assert.match(metadata,/Duration: 00:00:03\.00/);
  if(audio)assert.match(metadata,/Audio:/);else assert.doesNotMatch(metadata,/Audio:/);
  const frames=[];for(const second of [0.2,2]){const target=path.join(output,`${name}-${second}.rgba`);encode(["-ss",String(second),"-i",destination,"-frames:v","1","-pix_fmt","rgba","-f","rawvideo",target]);frames.push(await readFile(target));}
  assert.equal(frames[0].length,1280*720*4);let transparent=0,partial=0,solid=0,different=0;
  for(let i=3;i<frames[0].length;i+=4){const alpha=frames[0][i];if(alpha===0)transparent++;else if(alpha===255)solid++;else partial++;if(frames[0][i]!==frames[1][i])different++;}
  assert.ok(transparent>100000&&partial>10000&&solid>10000,JSON.stringify({transparent,partial,solid}));assert.ok(different>1000,"the exported glyphs and semi-transparent moving region changed across the song clock");
  const length=(await stat(destination)).size;assert.ok(length>10000);
  const counting=spawnSync(ffmpeg,["-hide_banner","-i",destination,"-map","0:v:0","-f","null","-"],{encoding:"utf8",windowsHide:true,timeout:30000}).stderr;
  assert.match(counting,/frame=\s*90\b/);
  await writeFile(path.join(output,`${name}-ffmpeg.txt`),metadata+"\n"+counting);
  return {path:destination,bytes:length,frames:90,durationSeconds:3,transparent,partial,solid,different,includesAudio:!!audio};
}
try{
  const silent=await render("transparent");
  const audio=path.join(output,"fixture-audio.wav");encode(["-f","lavfi","-i","sine=frequency=440:duration=4","-c:a","pcm_s16le",audio]);
  const withAudio=await render("withaudio",{audio});
  const cancelled=await render("cancelled",{cancel:true});
  await writeFile(path.join(output,"verification.json"),JSON.stringify({passed:true,realWebView2GpuComposition:true,silent,withAudio,cancelled},null,2));
  console.log("PASS: native WebView2 GPU export preserves transparent/partial/solid alpha, animation, 90 frames, audio and encoder cancellation.");
}finally{for(const session of sessions.values())for(const stream of session.streams)stream.end();server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
