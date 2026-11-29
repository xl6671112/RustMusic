import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {readFile,writeFile} from 'node:fs/promises';
const {chromium}=createRequire('C:/Users/xiaolan/.cache/codex-runtimes/codex-primary-runtime/dependencies/node/node_modules/.package.json')('playwright');
const browser=await chromium.launch({channel:'msedge',headless:true});
try {
 const page=await browser.newPage({viewport:{width:420,height:900}});
 const html=await readFile('outputs/playlist-font-live.html','utf8');
 await page.route('https://gedan.xn--hlr32k.com/p/verify-font-render',route=>route.fulfill({status:200,headers:{'content-type':'text/html; charset=utf-8','content-security-policy':"default-src 'none'; style-src 'unsafe-inline'; img-src https:; font-src data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'"},body:html}));
 await page.goto('https://gedan.xn--hlr32k.com/p/verify-font-render');
 const result=await page.evaluate(async()=>{
  await document.fonts.load('16px PlaylistImported');await document.fonts.ready;
  return {fontLoaded:[...document.fonts].some(f=>f.family==='PlaylistImported'&&f.status==='loaded'),fontFamily:getComputedStyle(document.body).fontFamily,color:getComputedStyle(document.querySelector('h1')).color,songSize:getComputedStyle(document.querySelector('strong')).fontSize,noOverflow:document.documentElement.scrollWidth<=innerWidth};
 });
 assert.equal(result.fontLoaded,true);assert.equal(result.color,'rgb(105, 82, 162)');assert.equal(result.songSize,'22px');assert.equal(result.noOverflow,true);
 await page.screenshot({path:'outputs/playlist-font-live-420.png',fullPage:true});
 await writeFile('outputs/playlist-font-browser-verification.json',JSON.stringify({ok:true,...result,note:'Real Edge rendering of HTTPS-fetched HTML with production CSP; request replayed locally after test page cleanup.'},null,2));
 console.log(JSON.stringify(result));
}finally{await browser.close();}
