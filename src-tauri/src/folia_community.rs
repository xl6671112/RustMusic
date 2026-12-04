//! Original Folium visualizer archives stay on disk; only their client resources are served.
use crate::AppState;
use base64::{engine::general_purpose::STANDARD, Engine as _};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{collections::{BTreeMap, HashSet}, fs, io::{Cursor, Read, Write}, net::TcpStream, path::{Path, PathBuf}, sync::{OnceLock, RwLock}, time::Duration};
use tauri::{Emitter, State};

const MAX_ARCHIVE: usize = 64 * 1024 * 1024;
const MAX_EXPANDED: usize = 128 * 1024 * 1024;
const MAX_FILE: usize = 32 * 1024 * 1024;
const MAX_CATALOG: usize = 4 * 1024 * 1024;
const FORMAT: &str = "rustmusic-folia-community-v1";

#[derive(Clone, Default)]
struct Registry { root: PathBuf, packages: BTreeMap<String, Value>, modes: Vec<Value> }
fn registry() -> &'static RwLock<Registry> { static VALUE: OnceLock<RwLock<Registry>> = OnceLock::new(); VALUE.get_or_init(|| RwLock::new(Registry::default())) }
fn hash_valid(value: &str) -> bool { value.len() == 64 && value.bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)) }
fn identifier(value: &str) -> bool { !value.is_empty() && value.len() <= 80 && value.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-') }
fn market_identifier(value: &str) -> bool { !value.is_empty() && value.len() <= 96 && value.as_bytes()[0].is_ascii_alphanumeric() && value.bytes().all(|b| b.is_ascii_alphanumeric() || matches!(b,b'.'|b'_'|b'-')) }
fn text(value: &Value, key: &str, max: usize) -> bool { value[key].as_str().is_some_and(|s| !s.trim().is_empty() && s.chars().count() <= max && !s.chars().any(char::is_control)) }
fn safe_path(value: &str) -> bool {
    !value.is_empty() && value.len() <= 1024 && !value.contains(['\\', ':', '%', '<', '>', '"', '|', '?', '*']) && !value.chars().any(char::is_control)
        && value.split('/').all(|part| {
            if part.is_empty() || part == "." || part == ".." || part.ends_with([' ', '.']) { return false; }
            let stem = part.split('.').next().unwrap_or("").to_ascii_uppercase();
            !matches!(stem.as_str(), "CON" | "PRN" | "AUX" | "NUL")
                && !(stem.len() == 4 && (stem.starts_with("COM") || stem.starts_with("LPT")) && matches!(stem.as_bytes()[3], b'1'..=b'9'))
        })
}
fn read_limited(mut source: impl Read, max: usize) -> Result<Vec<u8>, String> {
    let mut bytes = Vec::new(); source.by_ref().take(max as u64 + 1).read_to_end(&mut bytes).map_err(|e| e.to_string())?;
    if bytes.len() > max { return Err("Folia 文件超过大小限制".into()); } Ok(bytes)
}
fn validate_manifest(manifest: &Value) -> Result<(), String> {
    if !manifest["id"].as_str().is_some_and(identifier) || !text(manifest, "name", 160) || !text(manifest, "version", 80)
        || !matches!(manifest["folium"].as_u64(), Some(1 | 2)) || manifest.get("main").is_some_and(|v| !v.is_null()) {
        return Err("请选择只包含网页可视化效果的 Folia 模组，暂不支持后台模组".into());
    }
    let client = manifest["client"].as_str().filter(|s| safe_path(s) && (s.ends_with(".mjs") || s.ends_with(".js"))).ok_or("Folia 模组缺少有效的网页入口")?;
    if client.len() > 256 { return Err("Folia 模组入口路径过长".into()); } Ok(())
}
struct Archive { hash: String, manifest: Value, files: BTreeMap<String, Vec<u8>> }
fn inspect_archive(bytes: &[u8]) -> Result<Archive, String> {
    if bytes.is_empty() || bytes.len() > MAX_ARCHIVE { return Err("Folia 模组 ZIP 最大 64 MB".into()); }
    let mut archive = zip::ZipArchive::new(Cursor::new(bytes)).map_err(|_| "请选择原始 Folia 模组 ZIP 文件")?;
    if archive.len() > 4096 { return Err("Folia 模组文件数量超过限制".into()); }
    let mut raw = BTreeMap::new(); let mut names = HashSet::new(); let mut total = 0usize;
    for index in 0..archive.len() {
        let mut entry = archive.by_index(index).map_err(|_| "Folia 模组压缩包损坏")?;
        let name = entry.name().trim_end_matches('/').to_owned();
        if !safe_path(&name) || !names.insert(name.to_lowercase())
            || entry.unix_mode().is_some_and(|mode| !matches!(mode & 0o170000, 0 | 0o100000 | 0o040000)) {
            return Err("Folia 模组包含不安全或重复的文件路径".into());
        }
        if entry.is_dir() { continue; }
        if entry.size() > MAX_FILE as u64 { return Err("Folia 模组的单个文件超过 32 MB".into()); }
        if entry.size() > (MAX_EXPANDED - total) as u64 { return Err("Folia 模组展开后超过 128 MB".into()); }
        let content = read_limited(&mut entry, MAX_FILE)?;
        total = total.checked_add(content.len()).ok_or("Folia 模组展开大小无效")?;
        if total > MAX_EXPANDED { return Err("Folia 模组展开后超过 128 MB".into()); }
        raw.insert(name, content);
    }
    let manifests: Vec<_> = raw.keys().filter(|name| name.rsplit('/').next() == Some("mod.json")).cloned().collect();
    if manifests.len() != 1 { return Err("ZIP 必须只包含一个 Folia mod.json 清单".into()); }
    let manifest_path = &manifests[0];
    let manifest_bytes = &raw[manifest_path];
    if manifest_bytes.len() > 256 * 1024 { return Err("Folia 模组清单过大".into()); }
    let manifest: Value = serde_json::from_slice(manifest_bytes).map_err(|_| "Folia 模组清单不是有效 JSON")?;
    validate_manifest(&manifest)?;
    let prefix = &manifest_path[..manifest_path.len() - "mod.json".len()];
    let mut files = BTreeMap::new();
    for (name, bytes) in raw {
        let relative = name.strip_prefix(prefix).ok_or("ZIP 包含模组目录以外的文件")?;
        files.insert(relative.to_string(), bytes);
    }
    let client = &files.get(manifest["client"].as_str().unwrap()).ok_or("Folia 模组缺少网页入口文件")?;
    let source = std::str::from_utf8(client).map_err(|_| "Folia 模组网页入口必须使用 UTF-8")?;
    if !source.contains("visualizers") && !source.contains("registerVisualizer") { return Err("这个 Folia 模组没有可导入的歌词可视化效果".into()); }
    Ok(Archive { hash: hex::encode(Sha256::digest(bytes)), manifest, files })
}

impl Registry {
    fn catalog(&self) -> Value { json!({"format":FORMAT,"packages":self.packages.values().collect::<Vec<_>>(),"modes":self.modes}) }
    fn registered_packages(&self) -> Vec<Value> {
        self.packages.iter().filter_map(|(hash, record)| {
            let modes: Vec<_> = self.modes.iter().filter(|mode| mode["hash"].as_str() == Some(hash.as_str())).cloned().collect();
            if modes.is_empty() { return None; }
            let mut active = record.clone(); active["modes"] = json!(modes); Some(active)
        }).collect()
    }
    fn save(&self) -> Result<(), String> {
        let bytes = serde_json::to_vec(&self.catalog()).map_err(|e| e.to_string())?;
        if bytes.len() > MAX_CATALOG { return Err("已安装 Folia 模组目录超过限制".into()); }
        fs::create_dir_all(&self.root).map_err(|e| e.to_string())?;
        let temporary = self.root.join(format!(".catalog-{:016x}.tmp", rand::random::<u64>()));
        let result = (|| { let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&temporary)?;
            file.write_all(&bytes)?; file.sync_all()?; drop(file); fs::rename(&temporary, self.root.join("catalog.json")) })();
        if result.is_err() { let _ = fs::remove_file(&temporary); } result.map_err(|e: std::io::Error| e.to_string())
    }
    fn install(&mut self, archive: Archive) -> Result<Value, String> {
        if let Some(record) = self.packages.get(&archive.hash) { return Ok(record.clone()); }
        if self.packages.len() >= 256 { return Err("本地 Folia 模组数量超过限制".into()); }
        fs::create_dir_all(&self.root).map_err(|e| e.to_string())?;
        let destination = self.root.join(&archive.hash);
        if destination.exists() {
            for (name, bytes) in &archive.files {
                if read_package_file(&self.root, &archive.hash, name).map(|(_, stored)| stored) != Some(bytes.clone()) {
                    return Err("已有 Folia 模组缓存损坏，未覆盖旧版本文件".into());
                }
            }
        } else {
            let temporary = self.root.join(format!(".package-{:016x}", rand::random::<u64>()));
            let result = (|| -> Result<(), std::io::Error> {
                fs::create_dir(&temporary)?;
                for (name, bytes) in &archive.files { let file = temporary.join(name); if let Some(parent) = file.parent() { fs::create_dir_all(parent)?; } fs::write(file, bytes)?; }
                fs::rename(&temporary, &destination)
            })();
            if result.is_err() { let _ = fs::remove_dir_all(&temporary); } result.map_err(|e| e.to_string())?;
        }
        let manifest = archive.manifest;
        let record = json!({"packageId":manifest["id"],"name":manifest["name"],"version":manifest["version"],
            "moduleUrl":format!("/folia-community/{}/{}",archive.hash,manifest["client"].as_str().unwrap()),"manifest":manifest,"hash":archive.hash,"modes":[]});
        let mut updated = self.clone(); updated.packages.insert(archive.hash, record.clone()); updated.save()?; *self = updated; Ok(record)
    }
    fn register(&mut self, hash: &str, modes: Vec<Value>) -> Result<Vec<Value>, String> {
        let record = self.packages.get(hash).ok_or("请先导入 Folia 模组 ZIP")?;
        let checked = validate_modes(record, modes)?;
        let mut updated = self.clone();
        updated.modes.retain(|old| old["hash"].as_str() != Some(hash) && !checked.iter().any(|new| new["mode"] == old["mode"]));
        updated.modes.extend(checked.clone());
        if updated.modes.len() > 1024 { return Err("本地 Folia 可视化效果数量超过限制".into()); }
        updated.packages.get_mut(hash).unwrap()["modes"] = json!(checked);
        updated.save()?; *self = updated; Ok(checked)
    }
}

fn validate_modes(record: &Value, modes: Vec<Value>) -> Result<Vec<Value>, String> {
    if modes.is_empty() || modes.len() > 64 { return Err("Folia 模组必须注册 1 到 64 个可视化效果".into()); }
    let mut seen = HashSet::new(); let mut result = Vec::new();
    for mut descriptor in modes {
        let id = descriptor["id"].as_str().ok_or("Folia 效果编号无效")?;
        let mode = format!("mod:{}:{id}", record["packageId"].as_str().ok_or("Folia 模组编号无效")?);
        if !identifier(id) || descriptor["mode"].as_str() != Some(mode.as_str()) || !seen.insert(mode)
            || descriptor["moduleUrl"] != record["moduleUrl"]
            || descriptor.get("packageId").is_some_and(|v| v != &record["packageId"])
            || descriptor.get("hash").is_some_and(|v| v != &record["hash"])
            || !text(&descriptor, "label", 160) || descriptor.to_string().len() > 128 * 1024
            || !descriptor["defaults"].as_object().is_some_and(|v| v.len() <= 128)
            || !descriptor["fields"].as_array().is_some_and(|v| v.len() <= 128)
            || descriptor.as_object().is_none_or(|v| v.keys().any(|key| !["mode","id","label","packageId","version","origin","defaults","fields","hostLayers","moduleUrl","hash"].contains(&key.as_str()))) {
            return Err("Folia 模组注册的效果信息无效或不属于此安装包".into());
        }
        let mut fields = HashSet::new();
        for field in descriptor["fields"].as_array().unwrap() {
            if !text(field, "key", 80) || !text(field, "type", 40) || field.to_string().len() > 16 * 1024 || !fields.insert(field["key"].as_str()) {
                return Err("Folia 模组的设置字段无效或重复".into());
            }
        }
        if descriptor.get("hostLayers").is_some_and(|v| !v.as_object().is_some_and(|o| o.len() <= 4 && o.values().all(Value::is_boolean))) { return Err("Folia 模组图层设置无效".into()); }
        for key in ["packageId", "version", "hash", "moduleUrl"] { descriptor[key] = record[key].clone(); }
        descriptor["origin"] = json!("local"); result.push(descriptor);
    }
    Ok(result)
}

pub(crate) fn initialize(app_data: &Path) -> Result<(), String> {
    let root = app_data.join("folia-community");
    let mut loaded = Registry { root: root.clone(), ..Default::default() };
    let result = (|| -> Result<(), String> {
        let path = root.join("catalog.json"); if !path.exists() { return Ok(()); }
        let value: Value = serde_json::from_slice(&read_limited(fs::File::open(path).map_err(|e| e.to_string())?, MAX_CATALOG)?).map_err(|_| "本地 Folia 模组目录损坏")?;
        if value["format"] != FORMAT { return Err("本地 Folia 模组目录格式不受支持".into()); }
        let packages = value["packages"].as_array().filter(|v| v.len() <= 256).ok_or("本地 Folia 模组目录无效")?;
        for record in packages {
            let hash = record["hash"].as_str().filter(|s| hash_valid(s)).ok_or("本地 Folia 模组校验值无效")?;
            validate_manifest(&record["manifest"])?;
            let expected_url = format!("/folia-community/{hash}/{}", record["manifest"]["client"].as_str().unwrap());
            if record["moduleUrl"] != expected_url || record["packageId"] != record["manifest"]["id"] || record["version"] != record["manifest"]["version"]
                || read_package_file(&root, hash, record["manifest"]["client"].as_str().unwrap()).is_none() {
                return Err("已安装 Folia 模组文件缺失或目录无效".into());
            }
            if loaded.packages.insert(hash.into(), record.clone()).is_some() { return Err("本地 Folia 模组目录包含重复包".into()); }
        }
        let modes = value["modes"].as_array().filter(|v| v.len() <= 1024).ok_or("本地 Folia 效果目录无效")?;
        let mut seen = HashSet::new();
        for descriptor in modes {
            let record = descriptor["hash"].as_str().and_then(|hash| loaded.packages.get(hash)).ok_or("Folia 效果缺少所属模组")?;
            let checked = validate_modes(record, vec![descriptor.clone()])?;
            if !seen.insert(checked[0]["mode"].as_str().unwrap().to_string()) { return Err("本地 Folia 效果重复".into()); }
            loaded.modes.extend(checked);
        }
        Ok(())
    })();
    if result.is_err() { loaded.packages.clear(); loaded.modes.clear(); }
    *registry().write().map_err(|_| "Folia 模组目录暂不可用")? = loaded; result
}
pub(crate) fn is_registered_mode(mode: &str) -> bool { registry().read().is_ok_and(|state| state.modes.iter().any(|entry| entry["mode"].as_str() == Some(mode))) }
pub(crate) fn registered_modes() -> Vec<Value> { registry().read().map(|state| state.modes.clone()).unwrap_or_default() }

// A portable work carries the original module tree, not rewritten JavaScript.
// Its private registry keeps imported versions out of the global market catalog.
pub(crate) fn export_workshop_package(mode: &str) -> Result<Option<Value>, String> {
    let state = registry().read().map_err(|_| "Folia 模组目录暂不可用")?;
    workshop_package(&state, mode)
}
fn workshop_package(state: &Registry, mode: &str) -> Result<Option<Value>, String> {
    let Some(descriptor) = state.modes.iter().find(|entry| entry["mode"].as_str() == Some(mode)) else { return Ok(None); };
    let hash = descriptor["hash"].as_str().ok_or("Folia 模组校验值无效")?;
    let record = state.packages.get(hash).ok_or("Folia 模组文件缺失")?;
    let directory = state.root.join(hash);
    let mut files = BTreeMap::new(); let mut total = 0usize;
    for entry in walkdir::WalkDir::new(&directory).follow_links(false) {
        let entry = entry.map_err(|e| format!("读取 Folia 原始资源失败：{e}"))?;
        if entry.file_type().is_symlink() { return Err("Folia 模组资源包含不安全链接".into()); }
        if !entry.file_type().is_file() { continue; }
        let name = entry.path().strip_prefix(&directory).map_err(|_| "Folia 资源路径无效")?.to_string_lossy().replace('\\', "/");
        if !safe_path(&name) || files.len() >= 4096 { return Err("Folia 模组资源路径或数量无效".into()); }
        let bytes = read_limited(fs::File::open(entry.path()).map_err(|e| e.to_string())?, MAX_FILE)?;
        total = total.checked_add(bytes.len()).ok_or("Folia 资源大小无效")?;
        if total > MAX_EXPANDED { return Err("Folia 模组展开后超过 128 MB".into()); }
        files.insert(name, bytes);
    }
    if files.get("mod.json").and_then(|bytes| serde_json::from_slice::<Value>(bytes).ok()).as_ref() != Some(&record["manifest"]) { return Err("Folia 模组清单与已安装记录不符".into()); }
    let mut archive = zip::ZipWriter::new(Cursor::new(Vec::new()));
    for (name, bytes) in files {
        archive.start_file(name, zip::write::SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated)).map_err(|e| e.to_string())?;
        archive.write_all(&bytes).map_err(|e| e.to_string())?;
    }
    let bytes = archive.finish().map_err(|e| e.to_string())?.into_inner();
    if bytes.len() > MAX_ARCHIVE || bytes.len().div_ceil(3) * 4 > crate::lyrics_workshop::MAX_HTML_BYTES { return Err("Folia 原始资源过大，歌词工坊 HTML 最大 64 MB".into()); }
    let inspected = inspect_archive(&bytes)?;
    let mut descriptor = descriptor.clone();
    descriptor["hash"] = json!(inspected.hash);
    descriptor["moduleUrl"] = json!(format!("/folia-community/{}/{}", inspected.hash, inspected.manifest["client"].as_str().unwrap()));
    Ok(Some(json!({"archive":STANDARD.encode(bytes),"descriptor":descriptor,"manifest":inspected.manifest})))
}

pub(crate) fn store_workshop_package(root: &Path, package: &Value) -> Result<(), String> {
    let encoded = package["archive"].as_str().filter(|v| v.len() <= crate::lyrics_workshop::MAX_HTML_BYTES).ok_or("歌词作品缺少原始 Folia 资源包")?;
    let archive = inspect_archive(&STANDARD.decode(encoded).map_err(|_| "歌词作品的 Folia 资源编码无效")?)?;
    let record = json!({"packageId":archive.manifest["id"],"version":archive.manifest["version"],"hash":archive.hash,
        "moduleUrl":format!("/folia-community/{}/{}",archive.hash,archive.manifest["client"].as_str().unwrap())});
    let modes = validate_modes(&record, vec![package["descriptor"].clone()])?;
    if package["manifest"] != archive.manifest { return Err("歌词作品的 Folia 清单与资源不匹配".into()); }
    if root.exists() && workshop_registry(root).is_some_and(|state| state.modes != modes) { return Err("歌词作品的资源绑定与已保存版本不符".into()); }
    let mut state = Registry { root: root.into(), ..Default::default() };
    state.install(archive)?;
    state.register(record["hash"].as_str().unwrap(), modes)?;
    Ok(())
}

fn workshop_registry(root: &Path) -> Option<Registry> {
    let value: Value = serde_json::from_slice(&read_limited(fs::File::open(root.join("catalog.json")).ok()?, MAX_CATALOG).ok()?).ok()?;
    let records = value["packages"].as_array().filter(|v| v.len() == 1)?;
    let record = &records[0]; let hash = record["hash"].as_str().filter(|v| hash_valid(v))?;
    validate_manifest(&record["manifest"]).ok()?;
    if record["moduleUrl"] != format!("/folia-community/{hash}/{}",record["manifest"]["client"].as_str()?) || record["packageId"] != record["manifest"]["id"] { return None; }
    let modes = validate_modes(record, value["modes"].as_array()?.clone()).ok()?;
    Some(Registry { root: root.into(), packages: [(hash.into(), record.clone())].into(), modes })
}
pub(crate) fn is_workshop_mode(id: &str, mode: &str) -> bool {
    if !crate::lyrics_workshop::valid_id(id) { return false; }
    let Some(directory) = registry().read().ok().map(|state| state.root.with_file_name("lyrics-workshop").join("resources").join(id)) else { return false; };
    workshop_registry(&directory).is_some_and(|state| state.modes.iter().any(|entry| entry["mode"].as_str() == Some(mode)))
}
pub(crate) fn workshop_resource(directory: &Path, id: &str, path: &str) -> Option<(&'static str, Vec<u8>)> {
    if !crate::lyrics_workshop::valid_id(id) { return None; }
    let state = workshop_registry(&directory.join("resources").join(id))?;
    route(&state, &format!("/folia-community/{path}"))
}

#[tauri::command]
pub async fn import_folia_community_package(state: State<'_, AppState>, path: String) -> Result<Value, String> {
    let root = state.app_data.join("folia-community");
    tauri::async_runtime::spawn_blocking(move || {
        let path = Path::new(&path);
        if !path.is_absolute() || !path.extension().and_then(|s| s.to_str()).is_some_and(|s| s.eq_ignore_ascii_case("zip")) { return Err("请选择 Folia 市场原始 ZIP 文件".into()); }
        let archive = inspect_archive(&read_limited(fs::File::open(path).map_err(|e| e.to_string())?, MAX_ARCHIVE)?)?;
        let mut state = registry().write().map_err(|_| "Folia 模组目录暂不可用")?;
        if state.root != root { return Err("Folia 模组目录尚未初始化".into()); } state.install(archive)
    }).await.map_err(|e| e.to_string())?
}
#[tauri::command]
pub async fn register_folia_community_modes(app: tauri::AppHandle, hash: String, modes: Vec<Value>) -> Result<Vec<Value>, String> {
    let registered = tauri::async_runtime::spawn_blocking(move || registry().write().map_err(|_| "Folia 模组目录暂不可用")?.register(&hash, modes)).await.map_err(|e| e.to_string())??;
    let _ = app.emit("folia-community-changed", ()); Ok(registered)
}
#[tauri::command]
pub fn list_folia_community_packages() -> Result<Vec<Value>, String> { Ok(registry().read().map_err(|_| "Folia 模组目录暂不可用")?.registered_packages()) }

fn https_url(raw: &str) -> Result<tauri::Url, String> {
    let url = tauri::Url::parse(raw).map_err(|_| "Folia 下载地址无效")?;
    if url.scheme() != "https" || url.host_str().is_none() || !url.username().is_empty() || url.password().is_some() { return Err("Folia 下载需要 HTTPS 地址".into()); } Ok(url)
}
fn get_https(raw: &str) -> Result<ureq::Response, String> {
    let mut builder = ureq::AgentBuilder::new().redirects(0).timeout_connect(Duration::from_secs(15)).timeout_read(Duration::from_secs(30));
    if let Some(proxy) = crate::qq::system_proxy() { builder = builder.proxy(proxy); }
    let agent = builder.build(); let mut url = https_url(raw)?;
    for _ in 0..8 {
        let response = agent.get(url.as_str()).set("User-Agent", "RustMusic-FoliaMarket").timeout(Duration::from_secs(300)).call().map_err(|_| "暂时无法连接 Folia 模组下载服务")?;
        if !matches!(response.status(), 301 | 302 | 303 | 307 | 308) { return Ok(response); }
        let location = response.header("Location").ok_or("Folia 下载重定向缺少目标地址")?;
        url = https_url(url.join(location).map_err(|_| "Folia 下载重定向地址无效")?.as_str())?;
    }
    Err("Folia 下载重定向次数过多".into())
}
fn market() -> Result<Value, String> {
    let response = get_https(&format!("{}/api/folia-mods", crate::updater::WEBSITE))?;
    let value: Value = serde_json::from_slice(&read_limited(response.into_reader(), MAX_CATALOG)?).map_err(|_| "Folia 模组市场目录无效")?;
    let mods = value["mods"].as_array().filter(|mods| mods.len() <= 512).ok_or("Folia 模组市场目录无效")?;
    let mut seen = HashSet::new();
    for item in mods {
        let id = item["id"].as_str().filter(|id| market_identifier(id)).ok_or("Folia 市场模组编号无效")?;
        item["sha256"].as_str().filter(|hash| hash_valid(hash)).ok_or("Folia 市场模组校验值无效")?;
        if !seen.insert(id) || !text(item, "name", 160) || !text(item, "version", 80) || !item["size"].as_u64().is_some_and(|size| size > 0 && size <= MAX_ARCHIVE as u64) { return Err("Folia 市场模组信息无效".into()); }
        https_url(item["archiveUrl"].as_str().ok_or("Folia 市场模组缺少下载地址")?)?;
    }
    Ok(value)
}
#[tauri::command]
pub async fn fetch_folia_community_market() -> Result<Value, String> { tauri::async_runtime::spawn_blocking(market).await.map_err(|e| e.to_string())? }
pub(crate) fn download_market_archive(id: &str) -> Result<(Value, Vec<u8>), String> {
    if !market_identifier(id) { return Err("Folia 市场模组编号无效".into()); }
    let catalog = market()?;
    let item = catalog["mods"].as_array().unwrap().iter().find(|item| item["id"].as_str() == Some(id)).ok_or("此 Folia 模组暂未上架")?;
    let response = get_https(item["archiveUrl"].as_str().unwrap())?;
    let bytes = read_limited(response.into_reader(), item["size"].as_u64().unwrap() as usize)?;
    if bytes.len() as u64 != item["size"].as_u64().unwrap() || hex::encode(Sha256::digest(&bytes)) != item["sha256"].as_str().unwrap() { return Err("Folia 模组下载大小或校验值不符，未安装".into()); }
    Ok((item.clone(),bytes))
}
#[tauri::command]
pub async fn install_folia_community_market_package(state: State<'_, AppState>, id: String) -> Result<Value, String> {
    let root = state.app_data.join("folia-community");
    tauri::async_runtime::spawn_blocking(move || {
        let (item,bytes) = download_market_archive(&id)?;
        let archive = inspect_archive(&bytes)?;
        if archive.manifest["id"] != item["id"] || archive.manifest["version"] != item["version"] { return Err("Folia 模组与后台市场版本不一致，未安装".into()); }
        let mut state = registry().write().map_err(|_| "Folia 模组目录暂不可用")?;
        if state.root != root { return Err("Folia 模组目录尚未初始化".into()); } state.install(archive)
    }).await.map_err(|e| e.to_string())?
}

fn mime(name: &str) -> Option<&'static str> {
    Some(match name.rsplit('.').next()?.to_ascii_lowercase().as_str() {
        "js" | "mjs" => "text/javascript; charset=utf-8", "json" | "map" => "application/json", "html" | "htm" => "text/html; charset=utf-8", "css" => "text/css; charset=utf-8",
        "png" => "image/png", "jpg" | "jpeg" => "image/jpeg", "gif" => "image/gif", "webp" => "image/webp", "avif" => "image/avif", "svg" => "image/svg+xml", "ico" => "image/x-icon",
        "woff" => "font/woff", "woff2" => "font/woff2", "ttf" => "font/ttf", "otf" => "font/otf", "wasm" => "application/wasm",
        "mp4" | "m4a" => "video/mp4", "webm" => "video/webm", "mp3" => "audio/mpeg", "ogg" => "audio/ogg", "wav" => "audio/wav", "txt" | "md" => "text/plain; charset=utf-8", _ => return None,
    })
}
fn read_package_file(root: &Path, hash: &str, name: &str) -> Option<(&'static str, Vec<u8>)> {
    if !hash_valid(hash) || !safe_path(name) { return None; }
    let mime = mime(name)?;
    let root = root.canonicalize().ok()?; let directory = root.join(hash).canonicalize().ok()?;
    let path = directory.join(name).canonicalize().ok()?;
    if !directory.starts_with(&root) || !path.starts_with(&directory) || !path.is_file() { return None; }
    let bytes = read_limited(fs::File::open(path).ok()?, MAX_FILE).ok()?; Some((mime, bytes))
}
fn route(state: &Registry, path: &str) -> Option<(&'static str, Vec<u8>)> {
    if path == "/folia-community/catalog" { return Some(("application/json; charset=utf-8", serde_json::to_vec(&state.catalog()).ok()?)); }
    let raw = path.strip_prefix("/folia-community/")?;
    let decoded = percent_encoding::percent_decode_str(raw).decode_utf8().ok()?;
    let (hash, name) = decoded.split_once('/')?;
    if !state.packages.contains_key(hash) { return None; } read_package_file(&state.root, hash, name)
}
pub(crate) fn serve(stream: &mut TcpStream, path: &str) -> bool {
    if !path.starts_with("/folia-community/") { return false; }
    let asset = registry().read().ok().and_then(|state| route(&state, path));
    if let Some((mime, bytes)) = asset {
        let cache = if path == "/folia-community/catalog" { "no-store" } else { "public, max-age=31536000, immutable" };
        let _ = write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nCache-Control: {cache}\r\nAccess-Control-Allow-Origin: *\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n",bytes.len()); let _ = stream.write_all(&bytes);
    } else { let _ = write!(stream,"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"); }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    const CLIENT: &str = "export default api => api.registries.visualizers.register({id:'stage'});";
    fn manifest(version: &str) -> Value { json!({"folium":1,"id":"fixture-lyrics","name":"Fixture lyrics","version":version,"client":"client.mjs"}) }
    fn zip_files(files: Vec<(String, Vec<u8>)>) -> Vec<u8> {
        let mut output = zip::ZipWriter::new(Cursor::new(Vec::new()));
        for (name, bytes) in files { output.start_file(name, zip::write::SimpleFileOptions::default()).unwrap(); output.write_all(&bytes).unwrap(); }
        output.finish().unwrap().into_inner()
    }
    fn package(version: &str) -> Vec<u8> { zip_files(vec![("folder/mod.json".into(), serde_json::to_vec(&manifest(version)).unwrap()), ("folder/client.mjs".into(),CLIENT.as_bytes().to_vec()),("folder/images/a.png".into(),vec![1,2,3])]) }
    struct Directory(PathBuf);
    impl Directory { fn new() -> Self { let root = std::env::temp_dir().join(format!("rustmusic-folia-community-test-{:016x}",rand::random::<u64>())); fs::create_dir(&root).unwrap(); Self(root) } }
    impl Drop for Directory { fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); } }
    fn descriptor(record: &Value) -> Value { json!({"mode":"mod:fixture-lyrics:stage","id":"stage","label":"Fixture stage","moduleUrl":record["moduleUrl"],"defaults":{"opacity":0.8},"fields":[{"key":"opacity","type":"number","min":0,"max":1,"defaultValue":0.8}],"hostLayers":{"background":true,"subtitles":true}}) }

    #[test]
    fn original_wrapped_archives_remain_byte_exact_and_reimports_do_not_duplicate_resources() {
        let directory = Directory::new(); let mut state = Registry { root: directory.0.clone(), ..Default::default() };
        let bytes = package("1.0.0"); let record = state.install(inspect_archive(&bytes).unwrap()).unwrap();
        let hash = record["hash"].as_str().unwrap();
        assert_eq!(fs::read(directory.0.join(hash).join("client.mjs")).unwrap(),CLIENT.as_bytes(),"importing a market archive must not rewrite its original code");
        assert_eq!(state.install(inspect_archive(&bytes).unwrap()).unwrap(),record);
        assert!(state.registered_packages().is_empty(),"packages whose renderer failed registration must not appear installed");
        assert_eq!(state.packages.len(),1,"the same original ZIP must share the existing installed copy");
        assert_eq!(fs::read_dir(&directory.0).unwrap().count(),2,"only one package directory and one catalog should exist");
    }

    #[test]
    fn portable_workshop_keeps_original_relative_modules_fonts_and_html_in_a_private_registry() {
        let installed = Directory::new(); let recipient = Directory::new();
        let client = "import { label } from './modules/label.mjs'; export default api => api.registries.visualizers.register({id:'stage',label});";
        let files = vec![("mod.json".into(),serde_json::to_vec(&manifest("1")).unwrap()),("client.mjs".into(),client.as_bytes().to_vec()),
            ("modules/label.mjs".into(),b"export const label='original renderer';".to_vec()),("stage/index.html".into(),b"<style>@font-face{font-family:fixture;src:url('../fonts/custom.woff2')}</style><script src='../modules/label.mjs' type='module'></script>".to_vec()),("fonts/custom.woff2".into(),vec![1,2,3,4])];
        let mut source = Registry { root: installed.0.clone(), ..Default::default() };
        let record = source.install(inspect_archive(&zip_files(files.clone())).unwrap()).unwrap();
        source.register(record["hash"].as_str().unwrap(),vec![descriptor(&record)]).unwrap();
        let catalog_before = fs::read(installed.0.join("catalog.json")).unwrap();
        let package = workshop_package(&source,"mod:fixture-lyrics:stage").unwrap().unwrap();
        let id = format!("{}.html","a".repeat(64));
        let root = recipient.0.join("resources").join(&id);
        store_workshop_package(&root,&package).unwrap();
        let imported = workshop_registry(&root).unwrap();
        assert_eq!(imported.modes[0]["mode"],"mod:fixture-lyrics:stage");
        assert_eq!(imported.modes[0]["defaults"]["opacity"],0.8,"author settings must travel with the exact renderer");
        assert_eq!(fs::read(installed.0.join("catalog.json")).unwrap(),catalog_before,"HTML export and isolated import cannot change globally installed modes");
        let hash = package["descriptor"]["hash"].as_str().unwrap();
        for (name, bytes) in files {
            let (_,actual) = workshop_resource(&recipient.0,&id,&format!("{hash}/{name}")).unwrap();
            assert_eq!(actual,bytes,"relative dependencies must retain their original paths and content: {name}");
        }
        assert!(workshop_resource(&recipient.0,&id,&format!("{hash}/../catalog.json")).is_none());
        assert!(workshop_resource(&recipient.0,&id,&format!("{}/client.mjs","b".repeat(64))).is_none(),"a work cannot load another package through its private URL");
        assert!(workshop_resource(&recipient.0,&format!("{}.html","b".repeat(64)),&format!("{hash}/client.mjs")).is_none(),"another work cannot borrow this work's resource binding");
        assert!(workshop_package(&source,"mod:missing:stage").unwrap().is_none());
    }

    #[test]
    fn portable_workshop_rejects_forged_mode_or_manifest_before_extracting_files() {
        let installed = Directory::new(); let recipient = Directory::new();
        let mut source = Registry { root: installed.0.clone(), ..Default::default() };
        let record = source.install(inspect_archive(&package("1")).unwrap()).unwrap();
        source.register(record["hash"].as_str().unwrap(),vec![descriptor(&record)]).unwrap();
        let package = workshop_package(&source,"mod:fixture-lyrics:stage").unwrap().unwrap();
        for key in ["mode","hash","moduleUrl"] {
            let mut forged = package.clone();forged["descriptor"][key]=json!("unrelated-effect");
            assert!(store_workshop_package(&recipient.0.join(key),&forged).is_err(),"invalid {key} must never extend the trusted mode list");
            assert!(!recipient.0.join(key).exists(),"validation must finish before extracting untrusted code");
        }
        let mut forged = package.clone();forged["manifest"]["id"]=json!("another-package");
        assert!(store_workshop_package(&recipient.0.join("manifest"),&forged).is_err());
        assert!(!recipient.0.join("manifest").exists());
    }

    #[test]
    fn archive_paths_and_entry_types_cannot_escape_or_alias_windows_files() {
        for name in ["../escape.js","/absolute.js","C:/outside.js","folder/../evil.js","folder\\evil.js","folder/file:stream","folder/CON.txt","folder/name. ","folder/%2e%2e/evil.js"] {
            let bytes = zip_files(vec![("mod.json".into(),serde_json::to_vec(&manifest("1")).unwrap()),("client.mjs".into(),CLIENT.as_bytes().to_vec()),(name.into(),vec![1])]);
            assert!(inspect_archive(&bytes).is_err(),"unsafe archive path was accepted: {name}");
        }
        let mut output = zip::ZipWriter::new(Cursor::new(Vec::new()));
        output.add_symlink("link", "../outside", zip::write::SimpleFileOptions::default()).unwrap();
        assert!(inspect_archive(&output.finish().unwrap().into_inner()).is_err(),"symbolic links must never be extracted");
        let duplicate = zip_files(vec![("mod.json".into(),vec![]),("MOD.JSON".into(),vec![])]);
        assert!(inspect_archive(&duplicate).is_err(),"case aliases must not overwrite another entry on Windows");
    }

    #[test]
    fn backend_and_utility_packages_are_rejected_before_any_code_is_executed() {
        let mut main = manifest("1"); main["main"] = json!("main.cjs");
        let bytes = zip_files(vec![("mod.json".into(),serde_json::to_vec(&main).unwrap()),("client.mjs".into(),CLIENT.as_bytes().to_vec())]);
        assert!(inspect_archive(&bytes).is_err());
        let utility = zip_files(vec![("mod.json".into(),serde_json::to_vec(&manifest("1")).unwrap()),("client.mjs".into(),b"export default api => api.registries.commands.register({});".to_vec())]);
        assert!(inspect_archive(&utility).is_err(),"a command-only mod cannot masquerade as a lyric style");
        let multiple = zip_files(vec![("one/mod.json".into(),vec![]),("two/mod.json".into(),vec![])]);
        assert!(inspect_archive(&multiple).is_err(),"multi-package archives are ambiguous and cannot select an arbitrary manifest");
    }

    #[test]
    fn bounded_reads_stop_oversized_payloads_and_truncated_json_cannot_be_installed() {
        assert!(read_limited(Cursor::new(vec![0;33]),32).is_err(),"streaming a download must stop beyond the declared bound");
        assert_eq!(read_limited(Cursor::new(vec![0;32]),32).unwrap().len(),32);
        assert!(inspect_archive(b"not a zip").is_err());
        let bytes = zip_files(vec![("mod.json".into(),b"{".to_vec()),("client.mjs".into(),CLIENT.as_bytes().to_vec())]);
        assert!(inspect_archive(&bytes).is_err(),"a damaged manifest must not create a partly registered package");
    }

    #[test]
    fn registration_is_tied_to_the_imported_package_and_failed_edits_preserve_the_catalog() {
        let directory = Directory::new(); let mut state = Registry { root: directory.0.clone(), ..Default::default() };
        let record = state.install(inspect_archive(&package("1")).unwrap()).unwrap(); let hash = record["hash"].as_str().unwrap();
        let good = descriptor(&record); state.register(hash,vec![good.clone()]).unwrap(); let previous = fs::read(directory.0.join("catalog.json")).unwrap();
        for field in ["mode","moduleUrl","packageId","hash"] {
            let mut value = good.clone(); value[field] = json!("another-package");
            assert!(state.register(hash,vec![value]).is_err(),"the {field} cannot register another package's code or namespace");
            assert_eq!(fs::read(directory.0.join("catalog.json")).unwrap(),previous,"failed registration must not damage saved styles");
        }
        let mut duplicate = good.clone(); duplicate["fields"] = json!([{"key":"a","type":"number"},{"key":"a","type":"color"}]);
        assert!(state.register(hash,vec![duplicate]).is_err());
        assert!(state.register(&"a".repeat(64),vec![good]).is_err(),"descriptors require an installed archive");
    }

    #[test]
    fn updated_modes_use_the_latest_registration_while_old_content_remains_reproducible() {
        let directory = Directory::new(); let mut state = Registry { root: directory.0.clone(), ..Default::default() };
        let old = state.install(inspect_archive(&package("1")).unwrap()).unwrap(); state.register(old["hash"].as_str().unwrap(),vec![descriptor(&old)]).unwrap();
        let new = state.install(inspect_archive(&package("2")).unwrap()).unwrap(); state.register(new["hash"].as_str().unwrap(),vec![descriptor(&new)]).unwrap();
        assert_eq!(state.modes.len(),1); assert_eq!(state.modes[0]["version"],"2"); assert_eq!(state.packages.len(),2);
        let active = state.registered_packages(); assert_eq!(active.len(),1); assert_eq!(active[0]["hash"],new["hash"],"an updated mode must not leave an obsolete installed entry in the marketplace");
        assert!(route(&state,old["moduleUrl"].as_str().unwrap()).is_some(),"upgrading must retain the exact resources referenced by old saved presets");
        let persisted: Value = serde_json::from_slice(&fs::read(directory.0.join("catalog.json")).unwrap()).unwrap();
        assert_eq!(persisted["modes"],json!(state.modes),"registered metadata must survive application restart");
    }

    #[test]
    fn static_routes_expose_only_registered_package_files_with_correct_mime_and_no_traversal() {
        let directory = Directory::new(); let mut state = Registry { root: directory.0.clone(), ..Default::default() };
        let record = state.install(inspect_archive(&package("1")).unwrap()).unwrap(); let hash = record["hash"].as_str().unwrap();
        let (mime,content) = route(&state,record["moduleUrl"].as_str().unwrap()).unwrap(); assert_eq!(mime,"text/javascript; charset=utf-8"); assert_eq!(content,CLIENT.as_bytes());
        assert!(route(&state,&format!("/folia-community/{hash}/%2e%2e/catalog.json")).is_none());
        assert!(route(&state,&format!("/folia-community/{hash}/%5c..%5ccatalog.json")).is_none());
        assert!(route(&state,&format!("/folia-community/{hash}/client.mjs:stream")).is_none());
        assert!(route(&state,&format!("/folia-community/{}/client.mjs","b".repeat(64))).is_none());
        assert!(route(&state,&format!("/folia-community/{hash}/images/a.png")).is_some());
        let (_,catalog) = route(&state,"/folia-community/catalog").unwrap(); assert_eq!(serde_json::from_slice::<Value>(&catalog).unwrap()["packages"].as_array().unwrap().len(),1);
    }

    #[test]
    fn downloads_cannot_use_plaintext_or_credential_bearing_urls() {
        for url in ["http://pd.5ray.com/file.zip","file:///private.zip","https://account:secret@pd.5ray.com/file.zip"] { assert!(https_url(url).is_err()); }
        assert!(https_url("https://pd.5ray.com/share/fixture?download=1").is_ok());
    }

    #[test]
    fn startup_restores_registered_modes_before_saved_lyric_settings_are_validated() {
        let directory = Directory::new(); let root = directory.0.join("folia-community");
        let mut state = Registry { root, ..Default::default() };
        let record = state.install(inspect_archive(&package("1")).unwrap()).unwrap(); state.register(record["hash"].as_str().unwrap(),vec![descriptor(&record)]).unwrap();
        let portable = workshop_package(&state,"mod:fixture-lyrics:stage").unwrap().unwrap();
        let workshop_id = format!("{}.html","c".repeat(64));
        store_workshop_package(&directory.0.join("lyrics-workshop/resources").join(&workshop_id),&portable).unwrap();
        initialize(&directory.0).unwrap();
        assert!(is_registered_mode("mod:fixture-lyrics:stage"),"the cached allowlist must be restored before persisted canvases are loaded");
        assert_eq!(list_folia_community_packages().unwrap().len(),1);
        assert_eq!(registered_modes().len(),1);
        assert!(!is_registered_mode("mod:another-package:stage"));
        let guard = registry().read().unwrap(); assert!(route(&guard,record["moduleUrl"].as_str().unwrap()).is_some()); drop(guard);
        fs::write(directory.0.join("folia-community/catalog.json"),b"{").unwrap();
        assert!(initialize(&directory.0).is_err(),"a corrupt catalog must be surfaced instead of silently reported as loaded");
        assert!(!is_registered_mode("mod:fixture-lyrics:stage"));
        assert!(is_workshop_mode(&workshop_id,"mod:fixture-lyrics:stage"),"an imported HTML remains usable on a computer without the original package installed globally");
        assert!(!is_workshop_mode(&format!("{}.html","d".repeat(64)),"mod:fixture-lyrics:stage"),"an unrelated file identifier must not gain this work's mode");
        let mut settings = json!({"preset":"folia-mod:fixture-lyrics:stage","mode":"current-next","motion":true,"css":"",
            "font":"Arial, sans-serif","shadow":"0 2px 3px #000","size":42,"width":900,"weight":700,"align":"center","color":"#ffffff",
            "strokeWidth":0,"lineHeight":1.25,"letterSpacing":0,"translationSize":23,"rows":3,"offsetY":0,
            "workshopFile":workshop_id,"foliaTunings":{"mod:fixture-lyrics:stage":{"opacity":0.4}},
            "foliaAssets":{"mod:fixture-lyrics:stage":[{"id":"image","name":"Author image","file":format!("{}.png","a".repeat(64))}]}});
        let validated = crate::obs_lyrics::validate_obs_lyrics_template(settings.clone());
        assert!(validated.is_ok(),"private-work binding must validate the selected preset, saved author tuning and assets together: {validated:?}");
        settings.as_object_mut().unwrap().remove("workshopFile");
        assert!(crate::obs_lyrics::validate_obs_lyrics_template(settings).is_err(),"portable import cannot globally allow an uninstalled package mode");
    }
}
