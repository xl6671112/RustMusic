// This bridge is embedded in exported HTML, before the effect's own scripts.
(() => {
  const metadata = JSON.parse(document.getElementById('rustmusic-workshop').textContent);
  if (parent === window) return;
  document.getElementById('rustmusic-workshop-info')?.remove();
  const nativeFetch = window.fetch.bind(window), listeners = new Set(), cleanups = new Set(), urls = new Map();
  const file = /^\/workshop-files\/([a-f0-9]{64}\.html)$/.exec(location.pathname)?.[1];
  const resourcePrefix = file ? location.origin+'/workshop-resources/'+file+'/' : '';
  const packaged = metadata.community?.descriptor;
  const community = packaged && resourcePrefix ? {...packaged,moduleUrl:resourcePrefix+packaged.moduleUrl.replace(/^\/folia-community\//,'')} : undefined;
  let state = null, receivedAt = performance.now(), disposed = false, rendered = false;
  let liveFiles = {};
  function applyControls(settings) {
    for (const control of metadata.controls || metadata.settings.workshopControls || []) {
      if (!/^[a-z][a-z0-9-]{0,31}$/.test(control.id)) continue;
      const value = settings?.customHtmlValues?.[control.id] ?? control.defaultValue;
      if (control.type==='color' ? /^#[\da-f]{6}$/i.test(value) : Number.isFinite(Number(value))) {
        document.documentElement.style.setProperty('--rustmusic-'+control.id,String(value));
      }
    }
  }
  applyControls(metadata.settings);
  // Sandboxed documents have no origin storage; upstream engines only need
  // temporary preferences here because the player supplies the saved settings.
  for (const key of ['localStorage', 'sessionStorage']) {
    try { void window[key]; } catch {
      const values = new Map();
      Object.defineProperty(window, key, { value: {
        get length() { return values.size; },
        key(index) { return [...values.keys()][index] ?? null; },
        getItem(key) { return values.get(String(key)) ?? null; },
        setItem(key, value) { values.set(String(key), String(value)); },
        removeItem(key) { values.delete(String(key)); }, clear() { values.clear(); }
      } });
    }
  }
  function currentState() {
    if (state) return {...state,positionMs:(Number(state.positionMs)||0)+(state.playing?Math.max(0,performance.now()-receivedAt)*(Number(state.playbackRate)||1):0)};
    return {settings:metadata.settings,trackKey:null,title:'',artist:'',playing:false,playbackRate:1,
      positionMs:0,durationMs:0,canvasEnabled:true,
      lyrics:{synced:true,lines:[]},audioSpectrum:{power:0,bands:[]}};
  }
  function asset(path) {
    const id=String(path).split('/').pop(),encoded=liveFiles[id] || metadata.files?.[id];
    if (!encoded) return String(path).startsWith('data:')?path:'';
    if (!urls.has(id)) {
      const extension=id.split('.').pop(),mime={ttf:'font/ttf',otf:'font/otf',woff:'font/woff',woff2:'font/woff2',png:'image/png',jpg:'image/jpeg',webp:'image/webp',gif:'image/gif'}[extension];
      const bytes=Uint8Array.from(atob(encoded),value=>value.charCodeAt(0));
      urls.set(id,URL.createObjectURL(new Blob([bytes],{type:mime||'application/octet-stream'})));
    }
    return urls.get(id);
  }
  function dispose() {
    if (disposed) return;
    disposed=true;
    for (const cleanup of cleanups) { try { cleanup(); } catch(error) { console.error(error); } }
    cleanups.clear();listeners.clear();
    for (const url of urls.values()) URL.revokeObjectURL(url);
    urls.clear();state=null;liveFiles={};
  }
  window.RustMusicLyrics=Object.freeze({
    version:1,asset,community,getState:currentState,
    subscribe(listener) { listeners.add(listener); listener(currentState()); return ()=>listeners.delete(listener); },
    onDispose(cleanup) { cleanups.add(cleanup); return ()=>cleanups.delete(cleanup); },
    ready() { if (!rendered) { rendered=true;parent.postMessage({type:'rustmusic-workshop-rendered'},'*'); } }
  });
  window.fetch=(input,options)=>{
    const path=typeof input==='string'?input:input instanceof URL?input.href:input.url;
    if (/^\/state(?:\?|$)/.test(path)) return Promise.resolve(new Response(JSON.stringify(currentState()),{headers:{'Content-Type':'application/json'}}));
    const embedded=/^\/(?:fonts|folia-images)\//.test(path)?asset(path):path;
    if (/^(data:|blob:)/.test(embedded)) return nativeFetch(embedded,options);
    if (community && new URL(embedded,location.href).href.startsWith(resourcePrefix)) return nativeFetch(embedded,options);
    return Promise.reject(Error('单文件歌词只使用内嵌资源：'+path));
  };
  addEventListener('message',event=>{
    if (event.source===parent && event.data?.type==='rustmusic-workshop-assets' && !disposed) {
      liveFiles=event.data.files || {};
      for (const [id,url] of urls) if (!metadata.files?.[id] && !liveFiles[id]) { URL.revokeObjectURL(url);urls.delete(id); }
      return;
    }
    if (event.source!==parent||event.data?.type!=='rustmusic-workshop-state'||!event.data.state||disposed) return;
    state=event.data.state;receivedAt=performance.now();applyControls(state.settings);
    for (const listener of listeners) listener(currentState());
  });
  addEventListener('pagehide',dispose,{once:true});
  addEventListener('error',event=>parent.postMessage({type:'rustmusic-workshop-error',error:event.message},'*'));
  function startEffects() {
    document.getElementById('rustmusic-workshop-info')?.remove();
    for (const link of document.querySelectorAll('link[rel="rustmusic-workshop-stylesheet"]')) link.rel='stylesheet';
    for (const node of document.querySelectorAll('script[type="application/x-rustmusic-effect"]')) {
      const effect=document.createElement('script');
      for (const attribute of node.attributes) if (!['type','data-rustmusic-type'].includes(attribute.name)) effect.setAttribute(attribute.name,attribute.value);
      effect.type=node.dataset.rustmusicType || 'text/javascript';effect.textContent=node.textContent;
      node.replaceWith(effect);
    }
  }
  if (document.readyState==='loading') addEventListener('DOMContentLoaded',startEffects,{once:true});
  else startEffects();
  parent.postMessage({type:'rustmusic-workshop-ready',assets:Object.keys(metadata.files || {})},'*');
})();
