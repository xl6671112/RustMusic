use serde::Serialize;
use sha2::{Digest, Sha256};
use std::{fs, io::{Read, Write}, path::{Path, PathBuf}};
use tauri::{Manager, State};

use crate::{db, AppState};

const STORAGE_KINDS: [&str; 3] = ["cache", "downloads", "accompaniment"];

fn default_path(app_data: &Path, kind: &str) -> PathBuf {
    app_data.join(match kind { "cache" => "downloads", "downloads" => "下载音乐", _ => "Instrumental" })
}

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
    Ok(configured.map(PathBuf::from).unwrap_or_else(|| default_path(app_data, kind)))
}

fn check_writable(directory: &Path) -> Result<(), String> {
    fs::create_dir_all(directory).map_err(|e| e.to_string())?;
    let probe = directory.join(format!(".rustmusic-write-check-{}-{}", std::process::id(), rand::random::<u128>()));
    let mut file = fs::OpenOptions::new().write(true).create_new(true).open(&probe).map_err(|e| e.to_string())?;
    let written = file.write_all(b"RustMusic storage check");
    drop(file);
    let removed = fs::remove_file(&probe);
    written.and(removed).map_err(|e| e.to_string())
}

pub(crate) fn prepare_startup(conn: &rusqlite::Connection, app_data: &Path) -> Result<Vec<String>, String> {
    use rusqlite::OptionalExtension;
    let mut changes = Vec::new();
    let mut warnings = Vec::new();
    for kind in STORAGE_KINDS {
        let key = setting_key(kind)?;
        let configured = conn.query_row("SELECT value FROM settings WHERE key=?1", [key], |row| row.get::<_, String>(0))
            .optional().map_err(|e| format!("无法读取播放器存储设置：{e}"))?.filter(|value| !value.trim().is_empty());
        let default = default_path(app_data, kind);
        let selected = configured.as_deref().map(PathBuf::from).unwrap_or_else(|| default.clone());
        let Err(error) = check_writable(&selected) else { continue; };
        let label = match kind { "cache" => "播放缓存", "downloads" => "下载歌曲", _ => "AI 伴奏" };
        let Some(original) = configured else {
            return Err(format!("{label}默认目录无法创建或写入：{}；{error}", default.display()));
        };
        check_writable(&default).map_err(|fallback_error| format!("{label}目录不可用：{}；{error}。默认目录也无法创建或写入：{}；{fallback_error}", selected.display(), default.display()))?;
        warnings.push(format!("{label}原目录不可用：{}（{error}），已改用默认目录 {}。原路径保存在 storage_recovery_{kind}_dir，旧文件未移动或删除。", selected.display(), default.display()));
        changes.push((key, format!("storage_recovery_{kind}_dir"), original, default));
    }
    if !changes.is_empty() {
        let tx = conn.unchecked_transaction().map_err(|e| format!("无法保存存储恢复设置：{e}"))?;
        for (key, recovery_key, original, default) in changes {
            for (key, value) in [(recovery_key, original), (key.to_owned(), default.to_string_lossy().into_owned())] {
                tx.execute("INSERT INTO settings(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=excluded.value", rusqlite::params![key,value])
                    .map_err(|e| format!("无法保存存储恢复设置：{e}"))?;
            }
        }
        tx.commit().map_err(|e| format!("无法保存存储恢复设置：{e}"))?;
    }
    Ok(warnings)
}

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Location { kind: &'static str, path: String, default: String }

#[tauri::command]
pub async fn storage_locations_get(state: State<'_, AppState>) -> Result<Vec<Location>, String> {
    let conn = state.db.lock();
    STORAGE_KINDS.iter().map(|kind| {
        let default = default_path(&state.app_data, kind);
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
    fn startup_recovers_unavailable_custom_directories_without_losing_the_original_paths() {
        let root = std::env::temp_dir().join(format!("rustmusic-storage-startup-{}", rand::random::<u64>()));
        let app_data = root.join("profile");
        fs::create_dir_all(&root).unwrap();
        let conn = db::init(&app_data.join("library.db")).unwrap();
        for kind in STORAGE_KINDS {
            let blocked = root.join(format!("{kind}-unavailable"));
            fs::write(&blocked, b"existing user file").unwrap();
            db::set_setting(&conn, setting_key(kind).unwrap(), &blocked.to_string_lossy());
        }
        let warnings = prepare_startup(&conn, &app_data).unwrap();
        assert_eq!(warnings.len(), 3);
        for kind in STORAGE_KINDS {
            let blocked = root.join(format!("{kind}-unavailable"));
            assert_eq!(path(&conn, &app_data, kind).unwrap(), default_path(&app_data, kind), "all storage consumers must read the persisted fallback");
            assert_eq!(db::get_setting(&conn, &format!("storage_recovery_{kind}_dir")).as_deref(), Some(blocked.to_string_lossy().as_ref()), "the user's original location must remain recoverable");
            assert!(warnings.iter().any(|warning| warning.contains(blocked.to_string_lossy().as_ref())), "the warning must identify the failed location");
            assert_eq!(fs::read(&blocked).unwrap(), b"existing user file", "startup recovery must not modify files occupying the original location");
            assert_eq!(fs::read_dir(default_path(&app_data, kind)).unwrap().count(), 0, "the writeability probe must clean up only its own file");
        }
        assert!(prepare_startup(&conn, &app_data).unwrap().is_empty(), "persisted defaults must make the next launch stable without repeated recovery");
        drop(conn); fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn startup_rejects_unavailable_defaults_without_committing_partial_recovery() {
        let root = std::env::temp_dir().join(format!("rustmusic-storage-startup-default-{}", rand::random::<u64>()));
        let conn = db::init(&root.join("library.db")).unwrap();
        let original = root.join("blocked-custom");
        fs::write(&original, b"custom user file").unwrap();
        db::set_setting(&conn, "storage_cache_dir", &original.to_string_lossy());
        let blocked_default = default_path(&root, "downloads");
        fs::write(&blocked_default, b"default user file").unwrap();
        let error = prepare_startup(&conn, &root).unwrap_err();
        assert!(error.contains("默认目录") && error.contains(blocked_default.to_string_lossy().as_ref()), "failure must name the unavailable default instead of silently continuing");
        assert_eq!(path(&conn, &root, "cache").unwrap(), original, "another category's recovery must not be committed before all defaults are verified");
        assert!(db::get_setting(&conn, "storage_recovery_cache_dir").is_none());
        assert_eq!(fs::read(&blocked_default).unwrap(), b"default user file");
        drop(conn); fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn startup_recovery_reports_setting_write_failure_and_rolls_back() {
        let root = std::env::temp_dir().join(format!("rustmusic-storage-startup-db-{}", rand::random::<u64>()));
        let conn = db::init(&root.join("library.db")).unwrap();
        let original = root.join("blocked-custom");
        fs::write(&original, b"user file").unwrap();
        db::set_setting(&conn, "storage_cache_dir", &original.to_string_lossy());
        conn.execute_batch("CREATE TRIGGER reject_storage_recovery BEFORE UPDATE ON settings WHEN NEW.key='storage_cache_dir' BEGIN SELECT RAISE(ABORT,'write denied'); END;").unwrap();
        assert!(prepare_startup(&conn, &root).unwrap_err().contains("保存存储恢复设置"));
        assert_eq!(path(&conn, &root, "cache").unwrap(), original, "a failed persisted fallback must not report a successful recovery");
        assert!(db::get_setting(&conn, "storage_recovery_cache_dir").is_none(), "the recovery key and effective path must commit atomically");
        drop(conn); fs::remove_dir_all(root).unwrap();
    }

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
