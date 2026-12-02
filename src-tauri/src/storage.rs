use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{fs, io::Read, path::{Path, PathBuf}};
use tauri::{Manager, State};

use crate::{db, AppState};

const STORAGE_KINDS: [&str; 3] = ["cache", "downloads", "accompaniment"];

fn setting_key(kind: &str) -> Result<&'static str, String> {
    match kind {
        "cache" => Ok("storage_cache_dir"),
        "downloads" => Ok("save_dir"),
        "accompaniment" => Ok("accompaniment_dir"),
        _ => Err("未知存储类型".into()),
    }
}

pub(crate) fn path(conn: &rusqlite::Connection, app_data: &Path, kind: &str) -> Result<PathBuf, String> {
    let key = setting_key(kind)?;
    let configured = db::get_setting(conn, key).filter(|value| !value.trim().is_empty());
    Ok(configured.map(PathBuf::from).unwrap_or_else(|| match kind {
        "cache" => app_data.join("downloads"),
        "downloads" => app_data.join("下载音乐"),
        _ => app_data.join("Instrumental"),
    }))
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Location { kind: &'static str, path: String, default: String }

#[tauri::command]
pub async fn storage_locations_get(state: State<'_, AppState>) -> Result<Vec<Location>, String> {
    let conn = state.db.lock();
    STORAGE_KINDS.iter().map(|kind| {
        let default = match *kind {
            "cache" => state.app_data.join("downloads"),
            "downloads" => state.app_data.join("下载音乐"),
            _ => state.app_data.join("Instrumental"),
        };
        Ok(Location {
            kind,
            path: path(&conn, &state.app_data, kind)?.to_string_lossy().into_owned(),
            default: default.to_string_lossy().into_owned(),
        })
    }).collect()
}

fn digest(path: &Path) -> Result<Vec<u8>, String> {
    let mut file = fs::File::open(path).map_err(|e| e.to_string())?;
    let mut hash = Sha256::new();
    let mut buffer = [0u8; 64 * 1024];
    loop {
        let count = file.read(&mut buffer).map_err(|e| e.to_string())?;
        if count == 0 { break; }
        hash.update(&buffer[..count]);
    }
    Ok(hash.finalize().to_vec())
}

fn copy_tree(source: &Path, target: &Path) -> Result<Vec<(PathBuf, Vec<u8>)>, String> {
    let mut copied = Vec::new();
    fs::create_dir_all(target).map_err(|e| e.to_string())?;
    if !source.exists() { return Ok(copied); }
    let mut entries = walkdir::WalkDir::new(source).follow_links(false).into_iter()
        .collect::<Result<Vec<_>, _>>().map_err(|e| e.to_string())?;
    entries.sort_by_key(|entry| entry.depth());
    for entry in entries.into_iter().skip(1) {
        if entry.file_type().is_symlink() { return Err("存储目录含符号链接，已停止迁移".into()); }
        let relative = entry.path().strip_prefix(source).map_err(|e| e.to_string())?;
        let destination = target.join(relative);
        if entry.file_type().is_dir() {
            fs::create_dir_all(&destination).map_err(|e| e.to_string())?;
        } else if destination.exists() {
            let hash = digest(entry.path())?;
            if hash != digest(&destination)? {
                return Err(format!("目标目录已有同名但内容不同的文件：{}", relative.display()));
            }
            copied.push((entry.path().to_path_buf(), hash));
        } else {
            if let Some(parent) = destination.parent() { fs::create_dir_all(parent).map_err(|e| e.to_string())?; }
            fs::copy(entry.path(), &destination).map_err(|e| e.to_string())?;
            let hash = digest(entry.path())?;
            if hash != digest(&destination)? { return Err(format!("文件校验失败：{}", relative.display())); }
            copied.push((entry.path().to_path_buf(), hash));
        }
    }
    Ok(copied)
}

fn normalized(path: &str) -> String {
    let path = path.replace('/', "\\");
    let path = if let Some(rest) = path.strip_prefix(r"\\?\UNC\") { format!(r"\\{rest}") }
        else { path.strip_prefix(r"\\?\").unwrap_or(&path).to_owned() };
    path.trim_end_matches('\\').to_owned()
}

pub(crate) fn relocated(text: &str, old: &Path, new: &Path) -> Option<String> {
    let text = normalized(text);
    let old = normalized(&old.to_string_lossy());
    let prefix = text.get(..old.len())?;
    if !prefix.eq_ignore_ascii_case(&old) || text.as_bytes().get(old.len()).is_some_and(|next| *next != b'\\') { return None; }
    Some(format!("{}{}", normalized(&new.to_string_lossy()), &text[old.len()..]))
}

fn replace_metadata(path: &Path, bytes: &[u8]) -> Result<(), String> {
    let temp = path.with_extension(format!("{}.migration", rand::random::<u64>()));
    fs::write(&temp, bytes).map_err(|e| e.to_string())?;
    fs::rename(&temp, path).map_err(|e| e.to_string())
}

pub(crate) fn rewrite_json_paths(directory: &Path, old: &Path, new: &Path) -> Result<Vec<(PathBuf, Vec<u8>)>, String> {
    let mut changes = Vec::new();
    if !directory.exists() { return Ok(Vec::new()); }
    for entry in walkdir::WalkDir::new(directory).follow_links(false) {
        let entry = entry.map_err(|e| e.to_string())?;
        let name = entry.file_name().to_string_lossy();
        if !entry.file_type().is_file() || !(name.ends_with(".wav.result.json") || name == "library-management.json") { continue; }
        let bytes = fs::read(entry.path()).map_err(|e| e.to_string())?;
        let mut value: serde_json::Value = serde_json::from_slice(&bytes).map_err(|e| format!("读取伴奏信息失败：{e}"))?;
        if name == "library-management.json" {
            let remap_key = |key: &str| -> String {
                if let Some(source) = key.strip_prefix("path:") {
                    if let Some((path, stem)) = source.rsplit_once(':') {
                        if let Some(moved) = relocated(path, old, new) { return format!("path:{}:{stem}", moved.replace('\\', "/").to_lowercase()); }
                    }
                }
                relocated(key, old, new).map(|p| p.replace('\\', "/").to_lowercase()).unwrap_or_else(|| key.to_owned())
            };
            if let Some(deleted) = value.get_mut("deleted").and_then(|v| v.as_array_mut()) {
                for key in deleted { if let Some(text) = key.as_str() { *key = remap_key(text).into(); } }
            }
            if let Some(defaults) = value.get_mut("defaults").and_then(|v| v.as_object_mut()) {
                *defaults = std::mem::take(defaults).into_iter().map(|(key, value)| {
                    let mapped = value.as_str().map(&remap_key).map(serde_json::Value::String).unwrap_or(value);
                    (remap_key(&key), mapped)
                }).collect();
            }
        } else {
            for field in ["path", "originalSource", "replacementTarget", "vocalsPath"] {
                if let Some(value) = value.get_mut(field) {
                    if let Some(moved) = value.as_str().and_then(|text| relocated(text, old, new)) { *value = moved.into(); }
                }
            }
        }
        let updated = serde_json::to_vec(&value).map_err(|e| e.to_string())?;
        if updated != bytes { changes.push((entry.path().to_path_buf(), bytes, updated)); }
    }
    for (index, (path, _, bytes)) in changes.iter().enumerate() {
        if let Err(error) = replace_metadata(path, bytes) {
            for (path, original, _) in &changes[..index] { replace_metadata(path, original)?; }
            return Err(error);
        }
    }
    Ok(changes.into_iter().map(|(path, original, _)| (path, original)).collect())
}

#[tauri::command]
pub async fn storage_location_migrate(app: tauri::AppHandle, kind: String, target: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || {
    let _storage = crate::storage_activity::migrate()?;
    let state = app.state::<AppState>();
    let key = setting_key(&kind)?;
    let target = PathBuf::from(target);
    if !target.is_dir() { return Err("请选择一个已存在的文件夹".into()); }
    let current = {
        let conn = state.db.lock();
        path(&conn, &state.app_data, &kind)?
    };
    fs::create_dir_all(&current).map_err(|e| e.to_string())?;
    let current = PathBuf::from(crate::library::norm_path(&current));
    let parent = PathBuf::from(crate::library::norm_path(&target));
    if current == parent { return Ok(()); }
    let target = parent.join(match kind.as_str() { "cache" => "RustMusicCache", "downloads" => "RustMusicDownloads", _ => "RustMusicAccompaniment" });
    let target = PathBuf::from(crate::library::norm_path(&target));
    if current == target { return Ok(()); }
    if current.starts_with(&target) || target.starts_with(&current) {
        return Err("新旧存储目录不能互相包含".into());
    }
    for other in STORAGE_KINDS {
        if other == kind { continue; }
        let other = path(&state.db.lock(), &state.app_data, other)?;
        let other = PathBuf::from(crate::library::norm_path(&other));
        if target.starts_with(&other) || other.starts_with(&target) { return Err("三类存储目录不能相同或互相包含".into()); }
    }
    if target.exists() && (!target.is_dir() || fs::read_dir(&target).map_err(|e| e.to_string())?.next().is_some()) {
        return Err("播放器专用目标文件夹必须为空，请选择其他位置".into());
    }
    let copied = copy_tree(&current, &target)?;
    if kind == "accompaniment" { rewrite_json_paths(&target, &current, &target)?; }
    if kind == "downloads" {
        let accompaniment = path(&state.db.lock(), &state.app_data, "accompaniment")?;
        let backup = rewrite_json_paths(&accompaniment, &current, &target)?;
        if let Err(error) = db::relocate_folder_paths(&state.db.lock(), &current, &target) {
            for (path, original) in backup { replace_metadata(&path, &original)?; }
            return Err(error);
        }
    }
    if kind != "downloads" {
        let conn = state.db.lock();
        if kind == "cache" { state.engine.set_downloads_dir(target.clone())?; }
        if let Err(error) = conn.execute("INSERT INTO settings(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value", rusqlite::params![key, target.to_string_lossy()]) {
            if kind == "cache" { state.engine.set_downloads_dir(current.clone())?; }
            return Err(format!("保存存储位置失败：{error}"));
        }
    }
    state.engine.relocate_storage_paths(&current, &target);
    let mut retained = Vec::new();
    for (file, hash) in copied {
        if digest(&file).is_ok_and(|actual| actual == hash) && fs::remove_file(&file).is_ok() { continue; }
        retained.push(file);
    }
    for entry in walkdir::WalkDir::new(&current).contents_first(true).into_iter().flatten() {
        if entry.file_type().is_dir() { let _ = fs::remove_dir(entry.path()); }
    }
    if !retained.is_empty() { return Err(format!("路径已更新，部分旧文件未能清理，原文件保留：{}", retained[0].display())); }
    Ok(())
    }).await.map_err(|e| e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migration_matches_windows_path_forms_without_touching_neighbor_folders() {
        let old = Path::new(r"\\?\C:\Music\Instrumental");
        let new = Path::new(r"\\?\D:\Music\RustMusicAccompaniment");
        assert_eq!(relocated("c:/music/instrumental/song.wav", old, new).as_deref(), Some(r"D:\Music\RustMusicAccompaniment\song.wav"));
        assert!(relocated(r"C:\Music\InstrumentalOther\song.wav", old, new).is_none(), "similarly named folders are unrelated user data");
        assert_eq!(relocated(r"\\server\share\Music\song.wav", Path::new(r"\\?\UNC\server\share\Music"), new).as_deref(), Some(r"D:\Music\RustMusicAccompaniment\song.wav"));
    }

    #[test]
    fn migration_copies_and_verifies_files_without_overwriting_conflicts() {
        let root = std::env::temp_dir().join(format!("rustmusic-storage-{}-{}", std::process::id(), rand::random::<u64>()));
        let source = root.join("source");
        let target = root.join("target");
        fs::create_dir_all(&source).unwrap();
        fs::write(source.join("song.wav"), b"saved song").unwrap();
        copy_tree(&source, &target).unwrap();
        assert_eq!(fs::read(target.join("song.wav")).unwrap(), b"saved song");
        fs::write(target.join("song.wav"), b"keep destination").unwrap();
        assert!(copy_tree(&source, &target).is_err(), "a different destination file must never be overwritten");
        assert_eq!(fs::read(source.join("song.wav")).unwrap(), b"saved song", "failed migration leaves the original intact");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn accompaniment_migration_updates_local_sidecar_paths() {
        let root = std::env::temp_dir().join(format!("rustmusic-storage-meta-{}-{}", std::process::id(), rand::random::<u64>()));
        let directory = root.join("target");
        fs::create_dir_all(&directory).unwrap();
        let source = root.join("source");
        fs::create_dir_all(&source).unwrap();
        let original = serde_json::json!({"path":source.join("song.wav").to_string_lossy(),"vocalsPath":source.join("Vocals/vocal.wav").to_string_lossy(),"title":"keep metadata"});
        fs::write(directory.join("song.wav.result.json"), original.to_string()).unwrap();
        rewrite_json_paths(&directory, &fs::canonicalize(&source).unwrap(), &directory).unwrap();
        let result: serde_json::Value = serde_json::from_slice(&fs::read(directory.join("song.wav.result.json")).unwrap()).unwrap();
        assert_eq!(result["path"], directory.join("song.wav").to_string_lossy().as_ref());
        assert_eq!(result["vocalsPath"], directory.join("Vocals").join("vocal.wav").to_string_lossy().as_ref());
        assert_eq!(result["title"], "keep metadata");
        fs::remove_dir_all(root).unwrap();
    }
}
