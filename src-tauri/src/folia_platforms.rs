//! Local host for Folia's pinned music libraries; no platform protocol is duplicated in Rust.
use base64::Engine as _;
use parking_lot::Mutex;
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{fs, io::{BufRead, BufReader, Read, Write}, path::{Path, PathBuf}, process::{Child, ChildStdin, Command, Stdio}, sync::mpsc, time::Duration};

const SCRIPT: &[u8] = include_bytes!("../../music-platforms/dist/platforms.cjs");
const NODE_GZIP: &[u8] = include_bytes!("../../music-platforms/dist/node.exe.gz");
const MANIFEST: &str = include_str!("../../music-platforms/dist/runtime.json");
const LICENSES: &[u8] = include_bytes!("../../music-platforms/dist/licenses.txt");
// Base64 is ASCII, but keyring stores passwords as UTF-16 within a 2560-byte blob.
const CHUNK_SIZE: usize = 1200;
const MAX_READ_CHUNK_SIZE: usize = 1800;
const MAX_CHUNKS: usize = 256;
const MAX_REPLY: usize = 16 * 1024 * 1024;
static RUNTIME: Mutex<Option<Runtime>> = Mutex::new(None);

#[derive(Deserialize)]
struct RuntimeManifest { sha256: String, size: u64, platform: String, arch: String }
#[derive(Serialize, Deserialize)]
struct StorageManifest { revision: String, chunks: usize }
trait SecretStore {
    fn read(&self, key: &str) -> Result<Option<String>, String>;
    fn write(&self, key: &str, value: &str) -> Result<(), String>;
    fn remove(&self, key: &str);
}
struct Credentials;
impl SecretStore for Credentials {
    fn read(&self, key: &str) -> Result<Option<String>, String> {
        let entry = keyring::Entry::new("RustMusic", key).map_err(|_| "系统凭据管理器不可用")?;
        match entry.get_password() {
            Ok(value) => Ok(Some(value)),
            Err(keyring::Error::NoEntry) => Ok(None),
            Err(_) => Err("无法读取音乐平台登录信息，请检查系统凭据管理器".into()),
        }
    }
    fn write(&self, key: &str, value: &str) -> Result<(), String> { crate::credentials::set(key, value) }
    fn remove(&self, key: &str) { crate::credentials::clear(key); }
}
fn storage_key(provider: &str) -> String { format!("folia_{provider}_storage") }
fn descriptor(store: &impl SecretStore, key: &str) -> Result<Option<StorageManifest>, String> {
    let Some(raw) = store.read(key)? else { return Ok(None) };
    let value: StorageManifest = serde_json::from_str(&raw).map_err(|_| "音乐平台登录信息损坏")?;
    if value.chunks == 0 || value.chunks > MAX_CHUNKS || value.revision.len() != 16
        || !value.revision.bytes().all(|b| b.is_ascii_hexdigit()) {
        return Err("音乐平台登录信息损坏".into());
    }
    Ok(Some(value))
}
fn load_storage(store: &impl SecretStore, provider: &str) -> Result<Value, String> {
    let key = storage_key(provider);
    let Some(meta) = descriptor(store, &key)? else { return Ok(json!({})) };
    let mut encoded = String::new();
    for index in 0..meta.chunks {
        let chunk = store.read(&format!("{key}_{}_{index}", meta.revision))?.ok_or("音乐平台登录信息不完整")?;
        if chunk.len() > MAX_READ_CHUNK_SIZE { return Err("音乐平台登录信息损坏".into()); }
        encoded.push_str(&chunk);
    }
    let bytes = base64::engine::general_purpose::STANDARD.decode(encoded).map_err(|_| "音乐平台登录信息损坏")?;
    let value: Value = serde_json::from_slice(&bytes).map_err(|_| "音乐平台登录信息损坏")?;
    if !value.is_object() { return Err("音乐平台登录信息损坏".into()); }
    Ok(value)
}
fn save_storage(store: &impl SecretStore, provider: &str, value: &Value) -> Result<(), String> {
    if !value.is_object() { return Err("音乐平台登录信息格式错误".into()); }
    let key = storage_key(provider);
    let old = descriptor(store, &key)?;
    let encoded = base64::engine::general_purpose::STANDARD.encode(serde_json::to_vec(value).map_err(|_| "音乐平台登录信息格式错误")?);
    let chunks = encoded.as_bytes().chunks(CHUNK_SIZE).collect::<Vec<_>>();
    if chunks.is_empty() || chunks.len() > MAX_CHUNKS { return Err("音乐平台登录信息过大".into()); }
    let revision = format!("{:016x}", rand::random::<u64>());
    let mut written = Vec::new();
    let result = (|| {
        for (index, chunk) in chunks.iter().enumerate() {
            let chunk_key = format!("{key}_{revision}_{index}");
            store.write(&chunk_key, std::str::from_utf8(chunk).map_err(|_| "音乐平台登录信息格式错误")?)?;
            written.push(chunk_key);
        }
        let meta = StorageManifest { revision: revision.clone(), chunks: chunks.len() };
        store.write(&key, &serde_json::to_string(&meta).map_err(|_| "音乐平台登录信息格式错误")?)
    })();
    if result.is_err() {
        for chunk_key in written { store.remove(&chunk_key); }
        return result;
    }
    if let Some(old) = old {
        for index in 0..old.chunks { store.remove(&format!("{key}_{}_{index}", old.revision)); }
    }
    Ok(())
}
fn file_hash(path: &Path) -> Result<String, String> {
    let mut file = fs::File::open(path).map_err(|_| "无法读取音乐平台运行组件")?;
    let mut digest = Sha256::new();
    let mut buffer = [0u8; 65536];
    loop {
        let size = file.read(&mut buffer).map_err(|_| "无法读取音乐平台运行组件")?;
        if size == 0 { break; }
        digest.update(&buffer[..size]);
    }
    Ok(hex::encode(digest.finalize()))
}
fn extract() -> Result<(PathBuf, PathBuf), String> {
    let manifest: RuntimeManifest = serde_json::from_str(MANIFEST).map_err(|_| "音乐平台运行组件信息损坏")?;
    let platform = if cfg!(windows) { "win32" } else { std::env::consts::OS };
    let arch = match std::env::consts::ARCH { "x86_64" => "x64", "aarch64" => "arm64", other => other };
    if manifest.platform != platform || manifest.arch != arch { return Err("音乐平台运行组件与当前系统不兼容，请重新编译对应版本".into()); }
    let script_hash = hex::encode(Sha256::digest(SCRIPT));
    let base = std::env::var_os("LOCALAPPDATA").map(PathBuf::from).unwrap_or_else(std::env::temp_dir);
    let directory = base.join("RustMusic").join("platform-runtime").join(format!("{}-{}", manifest.sha256, &script_hash[..16]));
    fs::create_dir_all(&directory).map_err(|_| "无法创建音乐平台运行目录")?;
    let node = directory.join(if cfg!(windows) { "node.exe" } else { "node" });
    let script = directory.join("platforms.cjs");
    if fs::metadata(&node).map(|meta| meta.len() != manifest.size).unwrap_or(true)
        || file_hash(&node).ok().as_deref() != Some(&manifest.sha256) {
        let temporary = directory.join(format!("runtime-{}.tmp", std::process::id()));
        let mut source = flate2::read::GzDecoder::new(NODE_GZIP);
        let mut file = fs::File::create(&temporary).map_err(|_| "无法释放音乐平台运行组件")?;
        std::io::copy(&mut source, &mut file).map_err(|_| "无法释放音乐平台运行组件")?;
        file.sync_all().map_err(|_| "无法保存音乐平台运行组件")?;
        drop(file);
        if file_hash(&temporary)? != manifest.sha256 { let _ = fs::remove_file(temporary); return Err("音乐平台运行组件校验失败".into()); }
        if node.exists() { fs::remove_file(&node).map_err(|_| "无法替换音乐平台运行组件")?; }
        fs::rename(&temporary, &node).map_err(|_| "无法安装音乐平台运行组件")?;
        #[cfg(unix)] {
            use std::os::unix::fs::PermissionsExt;
            fs::set_permissions(&node, fs::Permissions::from_mode(0o700)).map_err(|_| "无法设置音乐平台组件权限")?;
        }
    }
    if file_hash(&script).ok().as_deref() != Some(&script_hash) {
        let temporary = directory.join(format!("script-{}.tmp", std::process::id()));
        fs::write(&temporary, SCRIPT).map_err(|_| "无法释放音乐平台接口")?;
        if script.exists() { fs::remove_file(&script).map_err(|_| "无法替换音乐平台接口")?; }
        fs::rename(temporary, &script).map_err(|_| "无法保存音乐平台接口")?;
    }
    let licenses = directory.join("LICENSES.txt");
    if file_hash(&licenses).ok().as_deref() != Some(&hex::encode(Sha256::digest(LICENSES))) {
        fs::write(licenses, LICENSES).map_err(|_| "无法保存音乐平台许可声明")?;
    }
    Ok((node, script))
}
struct Runtime {
    child: Child,
    input: ChildStdin,
    replies: mpsc::Receiver<Result<Value, String>>,
    sequence: u64,
}
impl Runtime {
    fn start() -> Result<Self, String> {
        let (node, script) = extract()?;
        let mut command = Command::new(node);
        command.arg("--use-env-proxy").arg(script).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null())
            .env_remove("NODE_OPTIONS").env_remove("NODE_PATH").env_remove("ELECTRON_RUN_AS_NODE");
        #[cfg(windows)] {
            use std::os::windows::process::CommandExt;
            command.creation_flags(0x08000000);
        }
        let mut child = command.spawn().map_err(|_| "无法启动音乐平台接口，请检查安全软件是否拦截")?;
        let input = child.stdin.take().ok_or("无法连接音乐平台接口")?;
        let output = child.stdout.take().ok_or("无法连接音乐平台接口")?;
        let (sender, replies) = mpsc::channel();
        std::thread::spawn(move || {
            let mut reader = BufReader::new(output);
            loop {
                let mut line = Vec::new();
                let result = reader.by_ref().take(MAX_REPLY as u64 + 1).read_until(b'\n', &mut line);
                match result {
                    Ok(0) => break,
                    Ok(_) if line.len() <= MAX_REPLY => {
                        let result = serde_json::from_slice(&line).map_err(|_| "音乐平台接口返回格式异常".to_string());
                        if sender.send(result).is_err() { break; }
                    }
                    _ => { let _ = sender.send(Err("音乐平台接口返回数据异常".into())); break; }
                }
            }
        });
        Ok(Self { child, input, replies, sequence: 0 })
    }
    fn call(&mut self, provider: &str, operation: &str, params: Value, storage: &Value) -> Result<Value, String> {
        self.sequence += 1;
        let mut bytes = serde_json::to_vec(&json!({ "id": self.sequence, "provider": provider, "operation": operation, "params": params, "storage": storage }))
            .map_err(|_| "音乐平台请求格式错误")?;
        bytes.push(b'\n');
        self.input.write_all(&bytes).and_then(|_| self.input.flush()).map_err(|_| "音乐平台接口连接中断")?;
        let reply = self.replies.recv_timeout(Duration::from_secs(90)).map_err(|_| "音乐平台接口无响应，请重试")??;
        if reply.get("id").and_then(Value::as_u64) != Some(self.sequence) { return Err("音乐平台接口响应不匹配".into()); }
        Ok(reply)
    }
}
impl Drop for Runtime {
    fn drop(&mut self) { let _ = self.child.kill(); let _ = self.child.wait(); }
}
pub fn request(provider: &str, operation: &str, params: Value) -> Result<Value, String> {
    if !["bodian", "qishui", "qq"].contains(&provider) || !params.is_object() { return Err("不支持的音乐平台请求".into()); }
    let mut guard = RUNTIME.lock();
    let storage = load_storage(&Credentials, provider)?;
    if guard.is_none() { *guard = Some(Runtime::start()?); }
    let reply = match guard.as_mut().unwrap().call(provider, operation, params, &storage) {
        Ok(reply) => reply,
        Err(error) => { *guard = None; return Err(error); }
    };
    let next = reply.get("storage").filter(|value| value.is_object()).ok_or("音乐平台登录状态返回异常")?;
    if next != &storage { save_storage(&Credentials, provider, next)?; }
    if reply.get("ok").and_then(Value::as_bool) != Some(true) {
        let code = reply.pointer("/error/code").and_then(Value::as_str).unwrap_or("unavailable");
        let message = reply.pointer("/error/message").and_then(Value::as_str).unwrap_or("音乐平台接口请求失败");
        return Err(format!("{message} ({code})"));
    }
    Ok(reply.get("data").cloned().unwrap_or(Value::Null))
}
pub fn shutdown() {
    if let Some(mut runtime) = RUNTIME.try_lock() { *runtime = None; }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::HashMap;
    #[derive(Default)]
    struct MemorySecrets { data: Mutex<HashMap<String, String>>, reject_manifest: Mutex<bool> }
    impl SecretStore for MemorySecrets {
        fn read(&self, key: &str) -> Result<Option<String>, String> { Ok(self.data.lock().get(key).cloned()) }
        fn write(&self, key: &str, value: &str) -> Result<(), String> {
            assert!(value.encode_utf16().count() * 2 <= 2560, "Windows credentials must remain below the UTF-16 per-entry blob limit");
            if *self.reject_manifest.lock() && key.ends_with("_storage") { return Err("simulated credential write failure".into()); }
            self.data.lock().insert(key.into(), value.into()); Ok(())
        }
        fn remove(&self, key: &str) { self.data.lock().remove(key); }
    }
    #[test]
    fn long_sessions_are_chunked_without_losing_credentials() {
        let store = MemorySecrets::default();
        let value = json!({"session": {"ticket": "x".repeat(12_000), "guardKey": "y".repeat(6000)}, "deviceId": "stable"});
        for provider in ["qishui", "bodian", "qq"] {
            save_storage(&store, provider, &value).unwrap();
            assert_eq!(load_storage(&store, provider).unwrap(), value);
        }
    }
    #[test]
    #[cfg(windows)]
    fn chunks_fit_the_real_windows_credential_store() {
        let name = format!("chunk-{:016x}", rand::random::<u64>());
        let entry = keyring::Entry::new("RustMusic.CredentialTests", &name).unwrap();
        let value = "x".repeat(CHUNK_SIZE);
        entry.set_password(&value).unwrap();
        let restored = entry.get_password();
        let deleted = entry.delete_credential();
        deleted.unwrap();
        assert_eq!(restored.unwrap(), value);
    }
    #[test]
    fn previously_saved_chunks_remain_readable_and_are_rechunked_on_save() {
        let store = MemorySecrets::default();
        let original = json!({"ticket": "x".repeat(920)});
        let encoded = base64::engine::general_purpose::STANDARD.encode(serde_json::to_vec(&original).unwrap());
        assert!(encoded.len() > CHUNK_SIZE && encoded.len() <= 1280);
        let key = storage_key("qishui");
        let revision = "0000000000000001";
        let old_chunk = format!("{key}_{revision}_0");
        store.write(&old_chunk, &encoded).unwrap();
        store.write(&key, &serde_json::to_string(&StorageManifest { revision: revision.into(), chunks: 1 }).unwrap()).unwrap();
        assert_eq!(load_storage(&store, "qishui").unwrap(), original);
        save_storage(&store, "qishui", &original).unwrap();
        assert_eq!(load_storage(&store, "qishui").unwrap(), original);
        assert!(!store.data.lock().contains_key(&old_chunk));
        assert_eq!(descriptor(&store, &key).unwrap().unwrap().chunks, 2);
    }
    #[test]
    fn partial_save_keeps_the_previous_account_readable() {
        let store = MemorySecrets::default();
        let original = json!({"session": {"account": "first", "ticket": "a".repeat(4000)}});
        save_storage(&store, "qq", &original).unwrap();
        *store.reject_manifest.lock() = true;
        assert!(save_storage(&store, "qq", &json!({"session":{"account":"second"}})).is_err());
        assert_eq!(load_storage(&store, "qq").unwrap(), original);
        let chunks = descriptor(&store, &storage_key("qq")).unwrap().unwrap().chunks;
        assert_eq!(store.data.lock().len(), chunks + 1, "Failed generations must not leave orphan credential chunks");
    }
}
