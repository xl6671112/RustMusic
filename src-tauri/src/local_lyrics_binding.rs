use crate::{db, models::LyricsPayload, AppState};
use rusqlite::{params, Connection, OptionalExtension};
use serde::{Deserialize, Serialize};
use tauri::{AppHandle, State};

#[derive(Clone, Serialize, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct LyricsBindingSource {
    pub kind: String,
    pub id: String,
    pub title: String,
    pub artist: String,
}

fn validate_source(source: &LyricsBindingSource) -> Result<(), String> {
    let valid = match source.kind.as_str() {
        "netease" => source.id.parse::<i64>().is_ok_and(|id| id > 0),
        "qq" => !source.id.is_empty() && source.id.len() <= 64 && source.id.bytes().all(|c| c.is_ascii_alphanumeric()),
        "kugou" => source.id.len() == 32 && source.id.bytes().all(|c| c.is_ascii_hexdigit()),
        _ => false,
    };
    if !valid || source.title.chars().count() > 500 || source.artist.chars().count() > 500 {
        return Err("请选择有效的网易云、QQ 音乐或酷狗歌曲".into());
    }
    Ok(())
}

fn local_track_path(conn: &Connection, track_id: i64) -> Result<String, String> {
    let path = db::get_track_path(conn, track_id).ok_or("本地曲目不存在")?;
    if !std::path::Path::new(&path).is_absolute() || path.contains("://") {
        return Err("只有导入的本地音乐可以绑定歌词".into());
    }
    Ok(path)
}

pub(crate) fn bound_lyrics(conn: &Connection, track_id: i64) -> Result<Option<LyricsPayload>, String> {
    let payload: Option<String> = conn.query_row(
        "SELECT b.payload FROM local_lyrics_bindings b JOIN tracks t ON t.id=b.track_id AND t.path=b.track_path WHERE b.track_id=?1",
        [track_id], |row| row.get(0),
    ).optional().map_err(|error| error.to_string())?;
    payload.map(|raw| serde_json::from_str(&raw).map_err(|error| format!("读取绑定歌词失败：{error}"))).transpose()
}

fn store_binding(conn: &Connection, track_id: i64, expected_path: &str, source: &LyricsBindingSource, payload: &LyricsPayload) -> Result<(), String> {
    validate_source(source)?;
    if payload.lines.is_empty() || !payload.lines.iter().any(|line| !line.text.trim().is_empty()) {
        return Err("所选歌曲没有可用歌词，已保留原有歌词".into());
    }
    let raw = serde_json::to_string(payload).map_err(|error| error.to_string())?;
    if raw.len() > 4 * 1024 * 1024 { return Err("歌词内容超过 4 MB，已保留原有歌词".into()); }
    if local_track_path(conn, track_id)? != expected_path { return Err("本地曲目已变化，请重新选择".into()); }
    let source = serde_json::to_string(source).map_err(|error| error.to_string())?;
    conn.execute(
        "INSERT INTO local_lyrics_bindings(track_id,track_path,source,payload) VALUES(?1,?2,?3,?4) ON CONFLICT(track_id) DO UPDATE SET track_path=excluded.track_path,source=excluded.source,payload=excluded.payload",
        params![track_id, expected_path, source, raw],
    ).map_err(|error| error.to_string())?;
    Ok(())
}

#[tauri::command]
pub fn get_local_lyrics_binding(state: State<'_, AppState>, track_id: i64) -> Result<Option<LyricsBindingSource>, String> {
    let conn = state.db.lock();
    local_track_path(&conn, track_id)?;
    let source: Option<String> = conn.query_row(
        "SELECT b.source FROM local_lyrics_bindings b JOIN tracks t ON t.id=b.track_id AND t.path=b.track_path WHERE b.track_id=?1",
        [track_id], |row| row.get(0),
    ).optional().map_err(|error| error.to_string())?;
    source.map(|raw| serde_json::from_str(&raw).map_err(|error| error.to_string())).transpose()
}

#[tauri::command]
pub async fn bind_local_lyrics(app: AppHandle, state: State<'_, AppState>, track_id: i64, source: LyricsBindingSource) -> Result<(), String> {
    validate_source(&source)?;
    let path = local_track_path(&state.db.lock(), track_id)?;
    let payload = match source.kind.as_str() {
        "netease" => crate::commands::netease_lyric(state.clone(), source.id.parse().map_err(|_| "网易云歌曲编号无效")?).await?,
        "qq" => crate::commands::qq_lyric(app, source.id.clone()).await?,
        "kugou" => crate::commands::kugou_lyric(state.clone(), source.id.clone()).await?,
        _ => return Err("歌词平台不支持".into()),
    };
    store_binding(&state.db.lock(), track_id, &path, &source, &payload)
}

#[tauri::command]
pub fn clear_local_lyrics_binding(state: State<'_, AppState>, track_id: i64) -> Result<(), String> {
    let conn = state.db.lock();
    local_track_path(&conn, track_id)?;
    conn.execute("DELETE FROM local_lyrics_bindings WHERE track_id=?1", [track_id]).map_err(|error| error.to_string())?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::models::{LyricLine, Word};
    fn source() -> LyricsBindingSource { LyricsBindingSource { kind: "netease".into(), id: "123".into(), title: "歌名".into(), artist: "歌手".into() } }
    fn payload() -> LyricsPayload { LyricsPayload::new(true, vec![LyricLine { time_ms: Some(100), text: "原词".into(), words: Some(vec![Word { start_ms: 100, end_ms: 500, text: "原词".into() }]), trans: Some("translation".into()), roman: Some("roman".into()) }]) }
    fn database(path: &std::path::Path) -> Connection {
        let conn = db::init(path).unwrap();
        conn.execute("INSERT OR IGNORE INTO tracks(id,path) VALUES(1,?1)", [std::env::temp_dir().join("binding-song.flac").to_string_lossy().as_ref()]).unwrap();
        conn
    }
    #[test]
    fn selected_lyrics_survive_reopen_with_word_timing_and_translation() {
        let file = std::env::temp_dir().join(format!("rustmusic-lyrics-binding-{}.db", rand::random::<u64>()));
        {
            let conn = database(&file); let path = local_track_path(&conn, 1).unwrap();
            store_binding(&conn, 1, &path, &source(), &payload()).unwrap();
        }
        {
            let conn = database(&file); let saved = bound_lyrics(&conn, 1).unwrap().unwrap();
            assert_eq!(serde_json::to_value(saved).unwrap(), serde_json::to_value(payload()).unwrap());
            conn.execute("DELETE FROM local_lyrics_bindings WHERE track_id=1", []).unwrap();
            assert!(bound_lyrics(&conn, 1).unwrap().is_none(), "restoring leaves the normal local lyrics reader in control");
        }
        let _ = std::fs::remove_file(file);
    }
    #[test]
    fn failed_selection_never_overwrites_existing_binding() {
        let conn = database(std::path::Path::new(":memory:")); let path = local_track_path(&conn, 1).unwrap();
        store_binding(&conn, 1, &path, &source(), &payload()).unwrap();
        assert!(store_binding(&conn, 1, &path, &source(), &LyricsPayload::new(false, vec![])).is_err());
        let mut unsupported = source(); unsupported.kind = "local".into();
        assert!(store_binding(&conn, 1, &path, &unsupported, &payload()).is_err());
        assert!(store_binding(&conn, 1, "changed", &source(), &payload()).is_err());
        assert_eq!(bound_lyrics(&conn, 1).unwrap().unwrap().lines[0].text, "原词");
        assert!(local_track_path(&conn, 999).is_err(), "online-only identifiers cannot become local bindings");
        conn.execute("UPDATE tracks SET path='https://example.invalid/song' WHERE id=1", []).unwrap();
        assert!(local_track_path(&conn, 1).is_err());
        assert!(bound_lyrics(&conn, 1).unwrap().is_none(), "a replaced track must not inherit a different file's lyrics");
    }
    #[test]
    fn moving_and_deleting_music_keep_binding_lifecycle_consistent() {
        let conn = database(std::path::Path::new(":memory:"));
        conn.execute("UPDATE tracks SET path=?1 WHERE id=1", [r"C:\Music\song.flac"]).unwrap();
        store_binding(&conn, 1, r"C:\Music\song.flac", &source(), &payload()).unwrap();
        db::relocate_folder_paths(&conn, std::path::Path::new(r"C:\Music"), std::path::Path::new(r"D:\Songs")).unwrap();
        assert_eq!(bound_lyrics(&conn, 1).unwrap().unwrap().lines[0].roman.as_deref(), Some("roman"), "storage migration must keep the offline lyric snapshot associated with its music");
        db::delete_track(&conn, 1);
        assert_eq!(conn.query_row("SELECT count(*) FROM local_lyrics_bindings", [], |row| row.get::<_, i64>(0)).unwrap(), 0, "deleted music must release its saved lyrics");
        conn.execute("INSERT INTO tracks(id,path) VALUES(2,?1)", [r"D:\Songs\other.flac"]).unwrap();
        store_binding(&conn, 2, r"D:\Songs\other.flac", &source(), &payload()).unwrap();
        db::delete_tracks(&conn, &[2]);
        assert_eq!(conn.query_row("SELECT count(*) FROM local_lyrics_bindings", [], |row| row.get::<_, i64>(0)).unwrap(), 0);
    }
}
