//! Optional Folia's original Electron loader, connected through a private pipe.
use base64::{engine::general_purpose::STANDARD, Engine as _};
use parking_lot::Mutex;
use serde_json::{json, Value};
use std::{collections::HashMap, fs, io::{BufRead, BufReader, Read, Write}, net::TcpStream, path::{Path, PathBuf}, process::{Child, Command, Stdio}, sync::{atomic::{AtomicBool, AtomicU64, AtomicUsize, Ordering}, mpsc, Arc}, time::{Duration, Instant}};
use tauri::Emitter;

const MAX_LINE: usize = 8 * 1024 * 1024;
const ASSET_PREFIX: &str = "/folia-extension-assets/";
const METHODS: &[&str] = &["host.hello","listMods","setModEnabled","reloadMods","invokeModRpc","invokeModStorage","invokeModSecrets","invokeModNetFetch","invokeModPickFile","invokeModRestoreFile","invokeModReleaseFile","pushRuntimeSnapshot","cancelExport","getFfmpegStatus","openModsDirectory","installModFromZip","getModStorageUsage","clearModCache","getModCallStats","reportModsStartSettled","reportModsStartAlive"];
type Reply = Result<Value, String>;
static RUNTIME: Mutex<Option<Arc<Bridge>>> = Mutex::new(None);
static ENABLED_STATE: Mutex<()> = Mutex::new(());
static ASSET_REQUESTS: AtomicUsize = AtomicUsize::new(0);

struct Bridge {
    input: Mutex<PipeFile>, child: Mutex<Child>, sequence: AtomicU64,
    pending: Mutex<HashMap<u64,mpsc::Sender<Reply>>>, alive: AtomicBool,
    token: String, profile: PathBuf,
}

struct PipeFile(fs::File);
impl PipeFile {
    #[cfg(windows)]
    fn transfer(&self, read: Option<&mut [u8]>, write: Option<&[u8]>) -> std::io::Result<usize> {
        use std::os::windows::io::AsRawHandle;
        use windows::Win32::{Foundation::{CloseHandle,HANDLE,ERROR_IO_PENDING,ERROR_BROKEN_PIPE,WAIT_OBJECT_0}, Storage::FileSystem::{ReadFile,WriteFile}, System::{IO::{OVERLAPPED,GetOverlappedResult,CancelIoEx},Threading::{CreateEventW,WaitForSingleObject}}};
        struct Event(HANDLE);
        impl Drop for Event { fn drop(&mut self) { unsafe { let _=CloseHandle(self.0); } } }
        let convert=|error: windows::core::Error| std::io::Error::from_raw_os_error((error.code().0 as u32 & 0xffff) as i32);
        unsafe {
            let event=Event(CreateEventW(None,true,false,None).map_err(convert)?);
            let handle=HANDLE(self.0.as_raw_handle());
            let mut overlapped=OVERLAPPED::default(); overlapped.hEvent=event.0;
            let reading=read.is_some();
            let result=if let Some(buffer)=read { ReadFile(handle,Some(buffer),None,Some(&mut overlapped)) }
                else { WriteFile(handle,write,None,Some(&mut overlapped)) };
            if let Err(error)=result {
                if error.code()==ERROR_BROKEN_PIPE.to_hresult() && reading { return Ok(0); }
                if error.code()!=ERROR_IO_PENDING.to_hresult() { return Err(convert(error)); }
            }
            // Each operation owns an event so a pending read cannot block a request write.
            if WaitForSingleObject(event.0,if reading { u32::MAX } else { 10_000 })!=WAIT_OBJECT_0 {
                let _=CancelIoEx(handle,Some(&overlapped));
                let mut drained=0; let _=GetOverlappedResult(handle,&overlapped,&mut drained,true);
                return Err(std::io::Error::new(std::io::ErrorKind::TimedOut,"Extension pipe write timed out"));
            }
            let mut transferred=0;
            match GetOverlappedResult(handle,&overlapped,&mut transferred,false) {
                Ok(())=>Ok(transferred as usize),
                Err(error) if reading && error.code()==ERROR_BROKEN_PIPE.to_hresult()=>Ok(0),
                Err(error)=>Err(convert(error)),
            }
        }
    }
}
impl Read for PipeFile {
    fn read(&mut self, buffer:&mut [u8])->std::io::Result<usize> {
        #[cfg(windows)] { self.transfer(Some(buffer),None) }
        #[cfg(not(windows))] { self.0.read(buffer) }
    }
}
impl Write for PipeFile {
    fn write(&mut self, buffer:&[u8])->std::io::Result<usize> {
        #[cfg(windows)] { self.transfer(None,Some(buffer)) }
        #[cfg(not(windows))] { self.0.write(buffer) }
    }
    fn flush(&mut self)->std::io::Result<()> { Ok(()) }
}

fn component_root(app_data: &Path) -> Option<PathBuf> {
    let mut candidates = Vec::new();
    candidates.push(app_data.join("optional-components/folia-extension-host"));
    if let Ok(exe) = std::env::current_exe() {
        if let Some(parent) = exe.parent() { candidates.push(parent.join("folia-extension-host")); }
    }
    #[cfg(debug_assertions)]
    candidates.push(Path::new(env!("CARGO_MANIFEST_DIR")).join("../folia-extension-host/dist"));
    candidates.into_iter().find(|root|root.join("runtime/electron.exe").is_file() && root.join("app/main.cjs").is_file())
}

fn enabled_path(profile: &Path) -> PathBuf { profile.join("rustmusic-enabled.json") }
fn cached_enabled(profile: &Path) -> bool {
    let _guard=ENABLED_STATE.lock();
    fs::File::open(enabled_path(profile)).ok()
        .and_then(|file|serde_json::from_reader::<_,Vec<String>>(file.take(64*1024)).ok())
        .is_some_and(|ids|!ids.is_empty())
}
fn cached_mods(profile: &Path) -> Value {
    let _guard=ENABLED_STATE.lock();
    fs::File::open(profile.join("rustmusic-installed.json")).ok()
        .and_then(|file|serde_json::from_reader::<_,Vec<Value>>(file.take(2*1024*1024)).ok())
        .map(Value::Array).unwrap_or_else(||json!([]))
}
fn remember_enabled(profile: &Path, value: &Value) {
    let Some(mods) = value.as_array().or_else(||value.get("mods").and_then(Value::as_array)) else { return; };
    let _guard=ENABLED_STATE.lock();
    let ids: Vec<_> = mods.iter().filter(|item|item["enabled"] == true).filter_map(|item|item["id"].as_str()).take(512).collect();
    let result = (|| -> std::io::Result<()> {
        fs::create_dir_all(profile)?;
        let temporary = profile.join(".rustmusic-enabled.tmp");
        fs::write(&temporary,serde_json::to_vec(&ids)?)?;
        fs::rename(temporary,enabled_path(profile))?;
        let cached: Vec<Value> = mods.iter().take(512).map(|item| {
            let mut entry=serde_json::Map::new();
            for key in ["id","name","version","enabled","trustStale","error","author","description"] {
                if let Some(value)=item.get(key) { entry.insert(key.into(),value.clone()); }
            }
            Value::Object(entry)
        }).collect();
        let temporary=profile.join(".rustmusic-installed.tmp");
        fs::write(&temporary,serde_json::to_vec(&cached)?)?;
        fs::rename(temporary,profile.join("rustmusic-installed.json"))
    })();
    if result.is_err() { crate::startup_log::record("Cannot persist extension enablement summary"); }
}

fn proxy_url(value: &str, token: &str) -> Option<String> {
    let url = tauri::Url::parse(value).ok()?;
    if url.scheme() != "folia-mod" || !url.username().is_empty() || url.password().is_some() { return None; }
    let host = url.host_str()?;
    Some(format!("http://127.0.0.1:17842{ASSET_PREFIX}{token}/{host}{}{}",url.path(),url.query().map(|q|format!("?{q}")).unwrap_or_default()))
}
fn rewrite_urls(value: &mut Value, token: &str) {
    match value {
        Value::String(raw) => { if let Some(url) = proxy_url(raw,token) { *raw = url; } },
        Value::Array(items) => items.iter_mut().for_each(|item|rewrite_urls(item,token)),
        Value::Object(fields) => {
            for (key,item) in fields {
                // Folia's RPC event contract carries a JSON string, not a second object.
                if key == "json" {
                    if let Some(mut decoded) = item.as_str().and_then(|s|serde_json::from_str::<Value>(s).ok()) {
                        rewrite_urls(&mut decoded,token); *item = Value::String(decoded.to_string()); continue;
                    }
                }
                rewrite_urls(item,token);
            }
        },
        _ => {},
    }
}

impl Bridge {
    fn start(app: Option<tauri::AppHandle>, profile: PathBuf) -> Result<Arc<Self>,String> {
        if !cfg!(windows) { return Err("原生社区扩展组件暂只支持 Windows".into()); }
        let root = component_root(profile.parent().ok_or("社区扩展路径无效")?).ok_or("请先安装 Folia 社区扩展组件，再启用此类模组")?;
        fs::create_dir_all(&profile).map_err(|_|"无法创建社区扩展目录")?;
        let token = format!("{:032x}",rand::random::<u128>());
        let pipe = format!(r"\\.\pipe\rustmusic-folia-extension-{token}");
        let mut command = Command::new(root.join("runtime/electron.exe"));
        command.arg(root.join("app")).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null())
            .env("RUSTMUSIC_EXTENSION_PIPE",&pipe).env("RUSTMUSIC_EXTENSION_USER_DATA",&profile)
            .env("RUSTMUSIC_EXTENSION_LOCALE","zh-CN").env("ELECTRON_NO_ATTACH_CONSOLE","1")
            .env_remove("ELECTRON_RUN_AS_NODE").env_remove("NODE_OPTIONS").env_remove("NODE_PATH");
        #[cfg(windows)] {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let mut child = command.spawn().map_err(|_|"无法启动社区扩展组件，请检查组件文件是否完整")?;
        let deadline = Instant::now()+Duration::from_secs(15);
        let input = loop {
            let mut options=fs::OpenOptions::new(); options.read(true).write(true);
            #[cfg(windows)] { use std::os::windows::fs::OpenOptionsExt; options.custom_flags(0x40000000); }
            match options.open(&pipe) {
                Ok(file) => break file,
                Err(error) if matches!(error.raw_os_error(),Some(2|231)) && Instant::now()<deadline => {
                    if child.try_wait().ok().flatten().is_some() { return Err("社区扩展组件启动失败".into()); }
                    std::thread::sleep(Duration::from_millis(40));
                },
                Err(_) => { let _=child.kill(); let _=child.wait(); return Err("无法连接社区扩展组件".into()); },
            }
        };
        let output = match input.try_clone() {
            Ok(output) => output,
            Err(_) => { let _=child.kill(); let _=child.wait(); return Err("无法读取社区扩展通信".into()); },
        };
        let bridge = Arc::new(Self { input:Mutex::new(PipeFile(input)),child:Mutex::new(child),sequence:AtomicU64::new(1),
            pending:Mutex::new(HashMap::new()),alive:AtomicBool::new(true),token,profile });
        let weak = Arc::downgrade(&bridge);
        std::thread::spawn(move || {
            let mut reader = BufReader::new(PipeFile(output));
            loop {
                let mut line = Vec::new();
                let read = reader.by_ref().take(MAX_LINE as u64+1).read_until(b'\n',&mut line);
                if !matches!(read,Ok(size) if size>0 && size<=MAX_LINE) { break; }
                let Ok(mut value) = serde_json::from_slice::<Value>(&line) else { break; };
                let Some(bridge) = weak.upgrade() else { break; };
                if let Some(id) = value["id"].as_u64() {
                    if let Some(sender) = bridge.pending.lock().remove(&id) {
                        let result = if value.get("error").is_some() { Err(value["error"]["message"].as_str().unwrap_or("社区扩展请求失败").to_owned()) }
                            else { let mut result=value["result"].take(); rewrite_urls(&mut result,&bridge.token); Ok(result) };
                        let _ = sender.send(result);
                    }
                } else if value["method"] == "host.event" {
                    let channel = value["params"][0].as_str().unwrap_or("");
                    if ["folia-mods:state-changed","folia-mods:log","folia-mods:rpc-message","folia-mods:secret-changed","folia-mods:export-progress"].contains(&channel) {
                        let mut payload = value["params"][1].clone();
                        rewrite_urls(&mut payload,&bridge.token);
                        if channel == "folia-mods:state-changed" { remember_enabled(&bridge.profile,&payload); }
                        if let Some(app)=&app { let _ = app.emit("folia-extension-event",json!({"channel":channel,"payload":payload})); }
                    }
                }
            }
            if let Some(bridge) = weak.upgrade() {
                bridge.alive.store(false,Ordering::Release);
                for (_,sender) in bridge.pending.lock().drain() { let _=sender.send(Err("社区扩展组件已断开，请重新打开社区入口".into())); }
                if let Some(app)=&app { let _=app.emit("folia-extension-event",json!({"channel":"host.disconnected","payload":{}})); }
            }
        });
        Ok(bridge)
    }
    fn call(&self, method: &str, params: Value, timeout: Duration) -> Reply {
        if !self.alive.load(Ordering::Acquire) { return Err("社区扩展组件已断开".into()); }
        let id = self.sequence.fetch_add(1,Ordering::Relaxed);
        let mut bytes=serde_json::to_vec(&json!({"jsonrpc":"2.0","id":id,"method":method,"params":params})).map_err(|_|"社区扩展请求格式无效")?;
        if bytes.len()>=MAX_LINE { return Err("社区扩展请求过大".into()); } bytes.push(b'\n');
        let (sender,receiver)=mpsc::channel();
        { let mut pending=self.pending.lock(); if pending.len()>=64 { return Err("社区扩展请求过多，请稍后重试".into()); } pending.insert(id,sender); }
        let write={ let mut input=self.input.lock(); input.write_all(&bytes).and_then(|_|input.flush()) };
        if write.is_err() { self.pending.lock().remove(&id); return Err("社区扩展通信已中断".into()); }
        match receiver.recv_timeout(timeout) {
            Ok(result) => {
                if ["listMods","setModEnabled","reloadMods","installModFromZip"].contains(&method) {
                    if let Ok(value)=&result { remember_enabled(&self.profile,value); }
                }
                result
            },
            Err(_) => { self.pending.lock().remove(&id); Err("社区扩展响应超时，请确认扩展的提示窗口后重试".into()) },
        }
    }
}
impl Drop for Bridge {
    fn drop(&mut self) { let child=self.child.get_mut(); let _=child.kill(); let _=child.wait(); }
}

fn bridge(app: tauri::AppHandle, app_data: &Path) -> Result<Arc<Bridge>,String> {
    let mut runtime=RUNTIME.lock();
    if runtime.as_ref().is_some_and(|b|!b.alive.load(Ordering::Acquire)) { *runtime=None; }
    if runtime.is_none() {
        if crate::folia_extension_runtime::is_installing() { return Err("社区扩展组件正在安装，请稍后重试".into()); }
        *runtime=Some(Bridge::start(Some(app),app_data.join("folia-extensions"))?);
    }
    Ok(runtime.as_ref().unwrap().clone())
}

pub(crate) fn is_running() -> bool {
    RUNTIME.lock().as_ref().is_some_and(|bridge|bridge.alive.load(Ordering::Acquire))
}

#[tauri::command]
pub fn folia_extension_status(state: tauri::State<'_,crate::AppState>) -> Value {
    json!({"available":component_root(&state.app_data).is_some(),"enabled":cached_enabled(&state.app_data.join("folia-extensions")),
        "running":is_running(),"installedMods":cached_mods(&state.app_data.join("folia-extensions"))})
}
#[tauri::command]
pub async fn folia_extension_call(app: tauri::AppHandle, window: tauri::WebviewWindow, state: tauri::State<'_,crate::AppState>, method: String, params: Value) -> Reply {
    if window.label()!="main" || !METHODS.contains(&method.as_str()) || !params.is_array() { return Err("不支持的社区扩展请求".into()); }
    let root=state.app_data.clone();
    tauri::async_runtime::spawn_blocking(move ||bridge(app,&root)?.call(&method,params,Duration::from_secs(180))).await.map_err(|e|e.to_string())?
}
#[tauri::command]
pub async fn folia_extension_stop(window: tauri::WebviewWindow) -> Result<(),String> {
    if window.label()!="main" { return Err("请从社区入口停用扩展".into()); }
    tauri::async_runtime::spawn_blocking(shutdown).await.map_err(|error|error.to_string())
}
#[tauri::command]
pub async fn install_folia_extension_market_package(app: tauri::AppHandle, window: tauri::WebviewWindow, state: tauri::State<'_,crate::AppState>, id: String) -> Reply {
    if window.label()!="main" { return Err("请从社区入口安装扩展".into()); }
    let root=state.app_data.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let host=bridge(app,&root)?;
        let (item,bytes)=crate::folia_community::download_market_archive(&id)?;
        let directory=root.join("folia-extension-downloads"); fs::create_dir_all(&directory).map_err(|e|e.to_string())?;
        let path=directory.join(format!("{}.zip",item["sha256"].as_str().ok_or("模组校验值无效")?));
        fs::write(&path,bytes).map_err(|e|e.to_string())?;
        let result=host.call("installModFromZip",json!([path.to_string_lossy()]),Duration::from_secs(180));
        let _=fs::remove_file(path);
        result
    }).await.map_err(|e|e.to_string())?
}

pub(crate) fn shutdown() {
    let runtime=RUNTIME.lock().take();
    if let Some(runtime)=runtime {
        let _=runtime.call("host.shutdown",json!([]),Duration::from_secs(2));
        let deadline=Instant::now()+Duration::from_secs(2);
        while Instant::now()<deadline {
            if runtime.child.lock().try_wait().ok().flatten().is_some() { break; }
            std::thread::sleep(Duration::from_millis(20));
        }
    }
}

fn source_url(path: &str, token: &str) -> Option<String> {
    let raw=path.strip_prefix(ASSET_PREFIX)?.strip_prefix(token)?.strip_prefix('/')?;
    let url=tauri::Url::parse(&format!("folia-mod://{raw}")).ok()?;
    if !url.username().is_empty() || url.password().is_some() || url.host_str().is_none() || url.fragment().is_some() { return None; }
    Some(url.to_string())
}
struct ActiveAsset;
impl Drop for ActiveAsset { fn drop(&mut self) { ASSET_REQUESTS.fetch_sub(1,Ordering::AcqRel); } }
pub(crate) fn serve(stream: &mut TcpStream, request_path: &str, range: Option<&str>) -> bool {
    if !request_path.starts_with(ASSET_PREFIX) { return false; }
    let runtime=RUNTIME.lock().clone();
    let Some(runtime)=runtime else { let _=write!(stream,"HTTP/1.1 410 Gone\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"); return true; };
    let Some(url)=source_url(request_path,&runtime.token) else { let _=write!(stream,"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"); return true; };
    if ASSET_REQUESTS.fetch_add(1,Ordering::AcqRel)>=8 {
        ASSET_REQUESTS.fetch_sub(1,Ordering::AcqRel);
        let _=write!(stream,"HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"); return true;
    }
    let Ok(mut stream)=stream.try_clone() else { ASSET_REQUESTS.fetch_sub(1,Ordering::AcqRel); return true; };
    let range=range.map(str::to_owned);
    std::thread::spawn(move || {
        let _active=ActiveAsset;
        let _=stream.set_write_timeout(Some(Duration::from_secs(10)));
        let mut sent=false;
        // Resources are bounded and served away from the existing lyrics listener.
        let result=if url.starts_with("folia-mod://_files/") { media_asset(&runtime,&mut stream,&url,range.as_deref(),&mut sent) }
            else { simple_asset(&runtime,&mut stream,&url,&mut sent) };
        if result.is_err() && !sent { let _=write!(stream,"HTTP/1.1 502 Bad Gateway\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"); }
    });
    true
}
fn simple_asset(runtime: &Bridge, stream: &mut TcpStream, url: &str, sent: &mut bool) -> Result<(),String> {
    let result=runtime.call("host.readAsset",json!([url]),Duration::from_secs(15))?;
    let bytes=STANDARD.decode(result["base64"].as_str().ok_or("扩展资源响应无效")?).map_err(|_|"扩展资源编码无效")?;
    if bytes.len()>4*1024*1024 { return Err("扩展资源过大".into()); }
    let content_type=result["contentType"].as_str().filter(|s|!s.contains(['\r','\n'])).unwrap_or("application/octet-stream");
    let status=match result["status"].as_u64().unwrap_or(200) { 200=>"200 OK",400=>"400 Bad Request",403=>"403 Forbidden",404=>"404 Not Found",_=>"502 Bad Gateway" };
    *sent=true;
    write!(stream,"HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\nContent-Length: {}\r\nAccess-Control-Allow-Origin: *\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",bytes.len()).and_then(|_|stream.write_all(&bytes)).map_err(|e|e.to_string())
}
fn byte_range(header: Option<&str>, total: u64) -> Result<(u64,u64),String> {
    if total==0 { return Err("空媒体文件".into()); }
    let Some(header)=header else { return Ok((0,total-1)); };
    let (start,end)=header.strip_prefix("bytes=").and_then(|s|s.split_once('-')).ok_or("媒体范围无效")?;
    if start.is_empty() {
        let suffix=end.parse::<u64>().ok().filter(|size|*size>0).ok_or("媒体范围无效")?;
        return Ok((total.saturating_sub(suffix),total-1));
    }
    let start=start.parse::<u64>().map_err(|_|"媒体范围无效")?;
    let end=if end.is_empty() { total-1 } else { end.parse::<u64>().map_err(|_|"媒体范围无效")?.min(total-1) };
    if start>end || start>=total { return Err("媒体范围越界".into()); } Ok((start,end))
}
fn media_asset(runtime: &Bridge, stream: &mut TcpStream, url: &str, range: Option<&str>, sent: &mut bool) -> Result<(),String> {
    // The upstream picked-file handler retains access checks and range semantics.
    let mut result=runtime.call("host.readAssetChunk",json!([url,0,512*1024-1]),Duration::from_secs(15))?;
    if result["status"]!=206 {
        let status=match result["status"].as_u64() { Some(403)=>"403 Forbidden",Some(404)=>"404 Not Found",Some(416)=>"416 Range Not Satisfiable",_=>"502 Bad Gateway" };
        *sent=true;
        write!(stream,"HTTP/1.1 {status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n").map_err(|e|e.to_string())?;
        return Ok(());
    }
    let total=result["contentRange"].as_str().and_then(|s|s.rsplit_once('/')).and_then(|(_,total)|total.parse::<u64>().ok()).ok_or("媒体大小响应无效")?;
    let (start,end)=match byte_range(range,total) {
        Ok(range)=>range,
        Err(_)=>{ *sent=true; let _=write!(stream,"HTTP/1.1 416 Range Not Satisfiable\r\nContent-Range: bytes */{total}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"); return Ok(()); },
    };
    let content_type=result["contentType"].as_str().filter(|s|!s.contains(['\r','\n'])).unwrap_or("application/octet-stream");
    let status=if range.is_some() { "206 Partial Content" } else { "200 OK" };
    let range_header=if range.is_some() { format!("Content-Range: bytes {start}-{end}/{total}\r\n") } else { String::new() };
    *sent=true;
    write!(stream,"HTTP/1.1 {status}\r\nContent-Type: {content_type}\r\n{range_header}Content-Length: {}\r\nAccept-Ranges: bytes\r\nAccess-Control-Allow-Origin: *\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n",end-start+1).map_err(|e|e.to_string())?;
    let mut cursor=start;
    while cursor<=end {
        let chunk_end=(cursor+512*1024-1).min(end);
        if cursor!=0 || chunk_end!=(512*1024-1).min(total-1) {
            result=runtime.call("host.readAssetChunk",json!([url,cursor,chunk_end]),Duration::from_secs(15))?;
        }
        if result["status"]!=206 { return Err("媒体读取失败".into()); }
        let bytes=STANDARD.decode(result["base64"].as_str().ok_or("媒体数据无效")?).map_err(|_|"媒体数据无效")?;
        if bytes.len() as u64!=chunk_end-cursor+1 || bytes.len()>512*1024 { return Err("媒体分段大小无效".into()); }
        stream.write_all(&bytes).map_err(|e|e.to_string())?;
        cursor=chunk_end+1;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn private_resource_urls_preserve_relative_modules_and_version_query() {
        let token="0123456789abcdef0123456789abcdef";
        let target=proxy_url("folia-mod://test-mod/sub/client.mjs?v=abc",token).unwrap();
        let imported=tauri::Url::parse(&target).unwrap().join("./helper.mjs").unwrap();
        assert_eq!(source_url(&format!("{}?{}",tauri::Url::parse(&target).unwrap().path(),"v=abc"),token).unwrap(),"folia-mod://test-mod/sub/client.mjs?v=abc");
        assert_eq!(source_url(imported.path(),token).unwrap(),"folia-mod://test-mod/sub/helper.mjs");
        assert!(source_url(imported.path(),"wrong-token").is_none());
        assert!(proxy_url("https://unrelated.test/file",token).is_none());
    }
    #[test]
    fn rpc_event_json_is_still_a_string_after_mapping_urls() {
        let mut event=json!({"json":r#"{"url":"folia-mod://_files/token/video.mp4"}"#});
        rewrite_urls(&mut event,"session");
        let decoded: Value=serde_json::from_str(event["json"].as_str().unwrap()).unwrap();
        assert!(decoded["url"].as_str().unwrap().starts_with("http://127.0.0.1:17842/folia-extension-assets/session/_files/"));
    }
    #[test]
    fn installing_disabled_extensions_does_not_enable_startup() {
        let root=std::env::temp_dir().join(format!("extension-state-{}",rand::random::<u128>()));
        remember_enabled(&root,&json!({"mods":[{"id":"fixture","enabled":false}]}));
        assert!(!cached_enabled(&root));
        remember_enabled(&root,&json!([{"id":"fixture","enabled":true}]));
        assert!(cached_enabled(&root));
        remember_enabled(&root,&json!({"mods":[]}));
        assert!(!cached_enabled(&root));
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn disabled_installed_mods_remain_visible_without_caching_live_resource_tokens() {
        let root=std::env::temp_dir().join(format!("extension-catalog-{}",rand::random::<u128>()));
        remember_enabled(&root,&json!({"mods":[{"id":"fixture","name":"Fixture","version":"1.0.0","enabled":false,"clientUrl":"http://127.0.0.1/private-token/client.mjs","dataPath":"private-path"}]}));
        assert!(!cached_enabled(&root));
        let cached=cached_mods(&root);
        assert_eq!(cached[0]["id"],"fixture");
        assert_eq!(cached[0]["enabled"],false);
        assert!(cached[0].get("clientUrl").is_none());
        assert!(cached[0].get("dataPath").is_none());
        remember_enabled(&root,&json!({"mods":[]}));
        assert_eq!(cached_mods(&root),json!([]));
        fs::remove_dir_all(root).unwrap();
    }
    #[test]
    fn video_ranges_support_seeking_suffixes_and_reject_invalid_bounds() {
        assert_eq!(byte_range(None,100).unwrap(),(0,99));
        assert_eq!(byte_range(Some("bytes=10-19"),100).unwrap(),(10,19));
        assert_eq!(byte_range(Some("bytes=90-"),100).unwrap(),(90,99));
        assert_eq!(byte_range(Some("bytes=-20"),100).unwrap(),(80,99));
        assert!(byte_range(Some("bytes=100-"),100).is_err());
        assert!(byte_range(Some("bytes=20-10"),100).is_err());
        assert!(byte_range(Some("bytes=-0"),100).is_err());
        assert!(byte_range(Some("bytes=1-2,4-5"),100).is_err());
    }
    #[test]
    #[cfg(windows)]
    #[ignore = "Build the optional Folia extension host before running this integration test"]
    fn rust_parent_connects_to_the_real_electron_pipe_without_enabling_modules() {
        let profile=std::env::temp_dir().join(format!("rustmusic-extension-bridge-{}",rand::random::<u128>()));
        let runtime=Bridge::start(None,profile.clone()).unwrap();
        let hello=runtime.call("host.hello",json!([]),Duration::from_secs(30)).unwrap();
        assert_eq!(hello["protocol"],1);
        let first=runtime.clone();
        let parallel=std::thread::spawn(move ||first.call("listMods",json!([]),Duration::from_secs(20)).unwrap());
        assert_eq!(runtime.call("host.hello",json!([]),Duration::from_secs(20)).unwrap()["protocol"],1);
        assert_eq!(parallel.join().unwrap()["mods"],json!([]));
        assert!(!cached_enabled(&profile));
        runtime.call("host.shutdown",json!([]),Duration::from_secs(10)).unwrap();
        drop(runtime);
        let _=fs::remove_dir_all(profile);
    }
}
