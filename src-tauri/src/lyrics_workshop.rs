//! Standalone lyric documents stay on disk, outside frequently published settings.
use crate::{obs_lyrics, AppState};
use serde_json::{json, Value};
use sha2::{Digest, Sha256};
use std::{fs, io::Write, net::TcpStream, path::Path};
use tauri::State;

pub(crate) const MAX_HTML_BYTES: usize = 64 * 1024 * 1024;
pub(crate) const PAGE: &str = include_str!("../../src/lyrics-workshop-host.html");
const POLICY: &str = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' data: blob:; style-src 'unsafe-inline' data: blob:; img-src data: blob:; font-src data: blob:; media-src data: blob:; connect-src data: blob:; worker-src data: blob:; object-src 'none'; frame-src data: blob:; base-uri 'none'; form-action 'none'; sandbox allow-scripts";

pub(crate) fn valid_id(id: &str) -> bool {
    id.len() == 69 && id.ends_with(".html") && id[..64].bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b))
}

pub(crate) fn validate_controls(settings: &Value) -> Result<(), String> {
    let Some(controls) = settings.get("workshopControls") else { return Ok(()); };
    let controls = controls.as_array().filter(|items| items.len() <= 40).ok_or("歌词工坊可调整项最多 40 项")?;
    let mut ids = std::collections::HashSet::new();
    for control in controls {
        let id = control["id"].as_str().ok_or("歌词工坊参数名称无效")?;
        if id.is_empty() || id.len() > 32 || !id.as_bytes()[0].is_ascii_lowercase() || !id.bytes().all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-') || !ids.insert(id) {
            return Err("歌词工坊参数名称无效或重复".into());
        }
        if !control["label"].as_str().is_some_and(|label| !label.trim().is_empty() && label.chars().count() <= 32) { return Err("歌词工坊参数说明无效".into()); }
        let fallback = control["defaultValue"].as_str().ok_or("歌词工坊默认值无效")?;
        let value = settings["customHtmlValues"].get(id);
        match control["type"].as_str() {
            Some("color") => {
                let valid = |value: &str| value.len() == 7 && value.starts_with('#') && value[1..].bytes().all(|b| b.is_ascii_hexdigit());
                if !valid(fallback) || value.is_some_and(|value| !value.as_str().is_some_and(valid)) { return Err("歌词工坊颜色须使用 #RRGGBB".into()); }
            }
            Some("number") => {
                let min = control["min"].as_f64().ok_or("歌词工坊参数下限无效")?;
                let max = control["max"].as_f64().ok_or("歌词工坊参数上限无效")?;
                let step = control["step"].as_f64().ok_or("歌词工坊参数步长无效")?;
                let fallback = fallback.parse::<f64>().map_err(|_| "歌词工坊默认数值无效")?;
                let valid = |value:f64| value.is_finite() && value >= min && value <= max;
                if min > max || max-min > 100000.0 || step <= 0.0 || !valid(fallback) || value.is_some_and(|value| !value.as_f64().is_some_and(valid)) { return Err("歌词工坊参数超出范围".into()); }
            }
            _ => return Err("歌词工坊参数仅支持 color 或 number".into()),
        }
    }
    Ok(())
}

#[cfg(test)]
fn store(directory: &Path, html: &str) -> Result<String, String> {
    store_with_package(directory, html, None)
}
fn store_with_package(directory: &Path, html: &str, community: Option<&Value>) -> Result<String, String> {
    if html.is_empty() || html.len() > MAX_HTML_BYTES || !html.contains("rustmusic-workshop") {
        return Err("请选择有效的歌词工坊 HTML，最大 64 MB".into());
    }
    let id = format!("{:x}.html", Sha256::digest(html.as_bytes()));
    fs::create_dir_all(directory).map_err(|e| e.to_string())?;
    if let Some(package) = community { crate::folia_community::store_workshop_package(&directory.join("resources").join(&id), package)?; }
    let path = directory.join(&id);
    if !path.exists() { fs::write(path, html).map_err(|e| e.to_string())?; }
    Ok(id)
}

#[tauri::command]
pub async fn import_lyrics_workshop_html(state: State<'_, AppState>, html: String, community: Option<Value>) -> Result<String, String> {
    let directory = state.app_data.join("lyrics-workshop");
    tauri::async_runtime::spawn_blocking(move || store_with_package(&directory, &html, community.as_ref())).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn read_lyrics_workshop_html(state: State<'_, AppState>, id: String) -> Result<String, String> {
    if !valid_id(&id) { return Err("歌词作品编号无效".into()); }
    let path = state.app_data.join("lyrics-workshop").join(id);
    tauri::async_runtime::spawn_blocking(move || {
        if fs::metadata(&path).map_err(|e| e.to_string())?.len() > MAX_HTML_BYTES as u64 { return Err("歌词作品超过 64 MB".into()); }
        fs::read_to_string(path).map_err(|e| format!("读取歌词作品失败：{e}"))
    }).await.map_err(|e| e.to_string())?
}

fn save_html(path: &Path, html: &str) -> Result<(), String> {
    if !path.is_absolute() || !path.extension().and_then(|ext| ext.to_str()).is_some_and(|ext| ext.eq_ignore_ascii_case("html") || ext.eq_ignore_ascii_case("htm")) {
        return Err("请选择 HTML 文件保存位置".into());
    }
    if html.is_empty() || html.len() > MAX_HTML_BYTES || !html.contains("rustmusic-workshop") {
        return Err("歌词工坊 HTML 无效或超过 64 MB".into());
    }
    let temporary = path.with_file_name(format!(".rustmusic-workshop-{:016x}.tmp", rand::random::<u64>()));
    let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&temporary).map_err(|e| format!("无法创建歌词 HTML：{e}"))?;
    let result = file.write_all(html.as_bytes()).and_then(|_| file.sync_all());
    drop(file);
    // Replace the destination only after the complete document has reached disk.
    let result = result.and_then(|_| fs::rename(&temporary, path));
    if result.is_err() { let _ = fs::remove_file(&temporary); }
    result.map_err(|e| format!("保存歌词 HTML 失败：{e}"))
}

#[tauri::command]
pub async fn save_lyrics_workshop_html(path: String, html: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || save_html(Path::new(&path), &html)).await.map_err(|e| e.to_string())?
}

#[tauri::command]
pub async fn get_lyrics_workshop_runtime(engine: String, preset: Option<String>) -> Result<Value, String> {
    tauri::async_runtime::spawn_blocking(move || match engine.as_str() {
        "folia" => {
            let community = match preset.as_deref().and_then(|preset| preset.strip_prefix("folia-")) {
                Some(mode) => crate::folia_community::export_workshop_package(mode)?, None => None,
            };
            let workers: serde_json::Map<String, Value> = obs_lyrics::FOLIA_WORKERS.iter().map(|(name, bytes)| {
                (format!("/assets/{name}"), Value::String(String::from_utf8_lossy(bytes).into_owned()))
            }).collect();
            Ok(json!({"scripts":[include_str!("../../folia-overlay/dist/folia.js")],
                "css":include_str!("../../folia-overlay/dist/folia.css"),"workers":workers,
                "license":include_str!("../../docs/Folia-AGPL-3.0-LICENSE.txt"),
                "source":"https://github.com/xl6671112/RustMusic","community":community}))
        }
        "jizura" => {
            let read = |name: &str| obs_lyrics::JIZURA_ASSETS.iter().find(|(id, _)| *id == name)
                .map(|(_, bytes)| String::from_utf8_lossy(bytes).into_owned()).ok_or_else(|| format!("缺少 JIZURA 资源：{name}"));
            Ok(json!({"scripts":[read("engine.js")?,read("timeline.js")?,read("runtime.js")?],
                "css":read("runtime.css")?,"workers":{},
                "license":include_str!("../../jizura-overlay/upstream/LICENSE"),
                "source":"https://github.com/852wa/JIZURA"}))
        }
        _ => Err("目前支持导出 Folia 和 JIZURA 歌词 HTML".into()),
    }).await.map_err(|e| e.to_string())?
}

pub(crate) fn serve(stream: &mut TcpStream, path: &str, fonts: &Path) -> bool {
    if path == "/workshop-preview" {
        let _ = write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{PAGE}", PAGE.len());
        return true;
    }
    if let Some(raw) = path.strip_prefix("/workshop-resources/") {
        let resource = raw.split_once('/').and_then(|(id, name)| crate::folia_community::workshop_resource(&fonts.with_file_name("lyrics-workshop"), id, name));
        if let Some((mime, bytes)) = resource {
            let _ = write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nCache-Control: public, max-age=31536000, immutable\r\nAccess-Control-Allow-Origin: *\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n",bytes.len());
            let _ = stream.write_all(&bytes);
        } else { let _ = write!(stream,"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"); }
        return true;
    }
    let Some(id) = path.strip_prefix("/workshop-files/") else { return false; };
    let bytes = valid_id(id).then(|| fonts.with_file_name("lyrics-workshop").join(id)).and_then(|path| {
        let size = fs::metadata(&path).ok()?.len();
        (size <= MAX_HTML_BYTES as u64).then(|| fs::read(path).ok()).flatten()
    });
    if let Some(bytes) = bytes {
        let policy = resource_policy(id, stream.local_addr().map(|address| address.port()).unwrap_or(17842));
        let _ = write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: {}\r\nCache-Control: public, max-age=31536000, immutable\r\nContent-Security-Policy: {policy}\r\nX-Content-Type-Options: nosniff\r\nConnection: close\r\n\r\n", bytes.len());
        let _ = stream.write_all(&bytes);
    } else {
        let _ = write!(stream,"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n");
    }
    true
}

fn resource_policy(id: &str, port: u16) -> String {
    let sources = format!("http://127.0.0.1:{port}/workshop-resources/{id}/ http://localhost:{port}/workshop-resources/{id}/");
    POLICY.replace("data: blob:;", &format!("data: blob: {sources};")).replace("base-uri 'none'", &format!("base-uri {sources}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn author_controls_validate_identity_defaults_and_user_ranges() {
        let mut settings=json!({"workshopControls":[{"id":"highlight","label":"高亮","type":"color","defaultValue":"#66ffcc"},{"id":"size","label":"尺寸","type":"number","defaultValue":"8","min":1,"max":30,"step":1}],"customHtmlValues":{"highlight":"#ffffff","size":12}});
        assert!(validate_controls(&settings).is_ok());
        settings["customHtmlValues"]["highlight"]=json!("url(http://evil)");
        assert!(validate_controls(&settings).is_err(),"author controls cannot inject CSS syntax through their saved values");
        settings["customHtmlValues"]=json!({});
        settings["workshopControls"][1]["id"]=json!("highlight");
        assert!(validate_controls(&settings).is_err(),"duplicate control identities would overwrite each other's saved values");
        settings["workshopControls"][1]["id"]=json!("size");
        settings["workshopControls"][1]["defaultValue"]=json!("NaN");
        assert!(validate_controls(&settings).is_err(),"invalid author defaults must fail import instead of creating broken sliders");
    }
    #[test]
    fn exports_write_exact_utf8_html_and_replace_existing_documents() {
        let directory = std::env::temp_dir().join(format!("rustmusic-workshop-export-{}", rand::random::<u64>()));
        fs::create_dir_all(&directory).unwrap();
        let path = directory.join("歌词.HTML");
        let html = "<!doctype html><script id='rustmusic-workshop'>{\"name\":\"测试\"}</script><script>window.authorEffect=true</script>";
        save_html(&path, html).unwrap();
        assert_eq!(fs::read(&path).unwrap(), html.as_bytes(), "native export must produce a complete shareable UTF-8 file");
        let edited = html.replace("true", "false");
        save_html(&path, &edited).unwrap();
        assert_eq!(fs::read_to_string(&path).unwrap(), edited, "confirmed overwrites must preserve edited engine code");
        assert_eq!(fs::read_dir(&directory).unwrap().count(), 1, "successful exports leave no temporary files");
        fs::remove_dir_all(directory).unwrap();
    }
    #[test]
    fn failed_exports_preserve_existing_files_and_clean_up_temporary_data() {
        let directory = std::env::temp_dir().join(format!("rustmusic-workshop-export-failure-{}", rand::random::<u64>()));
        fs::create_dir_all(&directory).unwrap();
        let path = directory.join("saved.html");
        fs::write(&path, "existing work").unwrap();
        assert!(save_html(&path, "invalid HTML").is_err());
        assert!(save_html(&path, &("rustmusic-workshop".to_string()+&"x".repeat(MAX_HTML_BYTES))).is_err());
        assert_eq!(fs::read_to_string(&path).unwrap(), "existing work", "validation errors cannot truncate an author's existing document");
        let html = "<script id='rustmusic-workshop'>{}</script>";
        assert!(save_html(Path::new("relative.html"), html).is_err());
        assert!(save_html(&directory.join("player.exe"), html).is_err());
        assert!(save_html(&directory.join("missing").join("saved.html"), html).is_err());
        let blocked = directory.join("blocked.html");
        fs::create_dir(&blocked).unwrap();
        assert!(save_html(&blocked, html).is_err(), "an unwritable destination must return an error rather than fake success");
        assert_eq!(fs::read_dir(&directory).unwrap().count(), 2, "failed destination replacement must remove its temporary document");
        fs::remove_dir_all(directory).unwrap();
    }
    #[test]
    fn workshop_ids_cannot_escape_the_asset_directory() {
        assert!(valid_id(&format!("{}.html", "a".repeat(64))));
        for id in ["../settings.html".to_string(), format!("{}.html", "/".repeat(64)), "é".repeat(32)+"x.html"] {
            assert!(!valid_id(&id));
        }
    }
    #[test]
    fn portable_resources_only_extend_policy_inside_the_current_work() {
        let id = format!("{}.html", "a".repeat(64));
        let policy = resource_policy(&id,17842);
        assert!(policy.contains(&format!("http://127.0.0.1:17842/workshop-resources/{id}/")));
        assert!(policy.contains("sandbox allow-scripts"));
        assert!(!policy.contains("allow-same-origin"));
        assert!(!policy.contains("connect-src http:"),"private API endpoints must remain outside the portable work's network policy");
        assert!(!policy.contains("http://127.0.0.1:17842/;"),"relative module support cannot grant the entire local server");
    }
    #[test]
    fn imports_preserve_edited_code_and_deduplicate_identical_files() {
        let directory = std::env::temp_dir().join(format!("rustmusic-workshop-{}", rand::random::<u64>()));
        let html = "<!doctype html><script id='rustmusic-workshop' type='application/json'>{}</script><script>window.changed=true</script>";
        let id = store(&directory, html).unwrap();
        assert_eq!(id, store(&directory, html).unwrap());
        assert_eq!(fs::read_to_string(directory.join(&id)).unwrap(), html);
        assert_ne!(store(&directory, &html.replace("true", "false")).unwrap(), id);
        assert!(store(&directory, "unrecognized HTML").is_err());
        fs::remove_dir_all(directory).unwrap();
    }
    #[test]
    fn stored_effects_are_served_from_the_profile_with_an_isolated_origin() {
        use std::{io::Read, net::TcpListener};
        let directory = std::env::temp_dir().join(format!("rustmusic-workshop-http-{}", rand::random::<u64>()));
        let html = "<script id='rustmusic-workshop'>window.authorEffect=true</script>";
        let id = store(&directory.join("lyrics-workshop"), html).unwrap();
        let listener = TcpListener::bind("127.0.0.1:0").unwrap();
        let mut client = TcpStream::connect(listener.local_addr().unwrap()).unwrap();
        let (mut server, _) = listener.accept().unwrap();
        assert!(serve(&mut server, &format!("/workshop-files/{id}"), &directory.join("lyrics-fonts")));
        drop(server);
        let mut response = String::new();
        client.read_to_string(&mut response).unwrap();
        assert!(response.starts_with("HTTP/1.1 200 OK"));
        assert!(response.contains("sandbox allow-scripts"));
        assert!(response.contains("script-src 'unsafe-inline' 'unsafe-eval' data: blob:"), "the isolated artwork must allow Pixi's shader initialization instead of silently rendering fallback text");
        assert!(!response.contains("allow-same-origin"), "shader compatibility cannot grant access to the player's origin");
        assert!(response.contains("connect-src data: blob:"));
        assert!(response.ends_with(html), "the renderer receives the exact imported code");
        assert_eq!(crate::obs_lyrics::lyrics_page_for_settings(&json!({"preset":"folia-nebbia", "workshopFile":id})), PAGE);
        fs::remove_dir_all(directory).unwrap();
    }
}
