use super::{Engine, TrackInfo};
use rusqlite::{params, Connection, OptionalExtension};
use tauri::{Emitter, Manager};

pub(super) fn key_for(conn: &Connection, info: &TrackInfo) -> Option<String> {
    let id = match info.kind.as_str() {
        "netease" => info.nid.filter(|id| *id > 0).map(|id| id.to_string()),
        "kugou" => info.kgid.clone(),
        "qq" | "bilibili" | "navidrome" | "qishui" | "bodian" => info.qid.clone(),
        _ => None,
    }.filter(|id| !id.is_empty());
    if let Some(id) = id {
        let scope = if info.kind == "navidrome" {
            crate::db::get_setting(conn, "navidrome_server").unwrap_or_default()
        } else { String::new() };
        return Some(format!("song_pitch_v1:{}:{scope}:{id}", info.kind));
    }
    // Generated local stems retain the original library ID, not its file path.
    let original = if info.kind == "track" {
        info.id.and_then(|id| crate::db::get_track(conn, id)).map(|track| track.path)
    } else { None };
    let original = original.as_deref().or_else(|| if info.kind == "url" { info.qid.as_deref().filter(|path| !path.is_empty()) } else { None });
    let path = original.unwrap_or(&info.path);
    if path.is_empty() { return None; }
    let path = crate::library::norm_path(std::path::Path::new(path));
    #[cfg(windows)]
    let path = path.to_lowercase();
    Some(format!("song_pitch_v1:path:{path}"))
}

pub(super) fn load(conn: &Connection, key: Option<&str>) -> Result<f32, String> {
    let Some(key) = key else { return Ok(0.0); };
    let stored = conn.query_row("SELECT value FROM settings WHERE key = ?1", [key], |row| row.get::<_, String>(0))
        .optional().map_err(|error| error.to_string())?;
    Ok(stored.and_then(|value| value.parse::<f32>().ok())
        .filter(|value| value.is_finite() && (-12.0..=12.0).contains(value)).unwrap_or(0.0))
}

fn save(conn: &Connection, key: &str, semitones: f32) -> Result<(), String> {
    conn.execute("INSERT INTO settings(key, value) VALUES(?1, ?2) ON CONFLICT(key) DO UPDATE SET value = ?2",
        params![key, semitones.to_string()]).map(|_| ()).map_err(|error| error.to_string())
}

impl Engine {
    pub fn set_pitch_shift(&self, semitones: f32) -> Result<(), String> {
        let active = self.pitch_track.lock();
        let previous = self.pitch.semitones();
        self.pitch.set(semitones)?;
        if let Some(key) = active.as_deref() {
            let state = self.app.state::<crate::AppState>();
            let result = {
                let conn = state.db.lock();
                save(&conn, key, semitones)
            };
            if let Err(error) = result {
                self.pitch.set(previous)?;
                return Err(error);
            }
        }
        let _ = self.app.emit("player://pitch", semitones);
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn song(kind: &str, path: &str) -> TrackInfo {
        TrackInfo { id: None, kind: kind.into(), path: path.into(), title: String::new(), artist: String::new(),
            album: String::new(), cover: String::new(), duration_ms: 0, nid: None, qid: None, kgid: None, quality: None }
    }

    #[test]
    fn revisiting_songs_and_reopening_database_restores_each_own_pitch() {
        let path = std::env::temp_dir().join(format!("rustmusic-song-pitch-{}.db", std::process::id()));
        let a = song("track", "pitch-memory-original-a.wav");
        let b = song("track", "pitch-memory-original-b.wav");
        let (a_key, b_key);
        {
            let conn = crate::db::init(&path).unwrap();
            a_key = key_for(&conn, &a).unwrap(); b_key = key_for(&conn, &b).unwrap();
            save(&conn, &a_key, 3.0).unwrap();
            assert_eq!(load(&conn, Some(&b_key)).unwrap(), 0.0, "Unseen songs must never inherit the previous key");
            save(&conn, &b_key, -2.0).unwrap();
            assert_eq!(load(&conn, Some(&a_key)).unwrap(), 3.0);
        }
        {
            let conn = crate::db::init(&path).unwrap();
            assert_eq!(load(&conn, Some(&a_key)).unwrap(), 3.0, "Pitch must survive app restarts");
            assert_eq!(load(&conn, Some(&b_key)).unwrap(), -2.0);
            save(&conn, &a_key, 0.0).unwrap();
        }
        {
            let conn = crate::db::init(&path).unwrap();
            assert_eq!(load(&conn, Some(&a_key)).unwrap(), 0.0, "Reset must replace a previously saved transposition");
            assert_eq!(load(&conn, Some(&b_key)).unwrap(), -2.0);
        }
        let _ = std::fs::remove_file(path);
    }

    #[test]
    fn platform_identity_ignores_quality_and_cache_paths_and_separates_providers() {
        let conn = crate::db::init(std::path::Path::new(":memory:")).unwrap();
        for kind in ["netease", "qq", "kugou", "bilibili", "navidrome", "qishui", "bodian"] {
            let mut original = song(kind, "download-a.flac");
            original.nid = Some(42); original.qid = Some("42".into()); original.kgid = Some("42".into());
            let mut stem = original.clone(); stem.path = "instrumental-b.wav".into(); stem.quality = Some("AI accompaniment".into());
            assert_eq!(key_for(&conn, &original), key_for(&conn, &stem), "Original/stem and quality choices share one musical key");
            save(&conn, &key_for(&conn, &original).unwrap(), 4.0).unwrap();
        }
        let mut qq = song("qq", "same-path"); qq.qid = Some("42".into());
        let mut netease = qq.clone(); netease.kind = "netease".into(); netease.nid = Some(42);
        assert_ne!(key_for(&conn, &qq), key_for(&conn, &netease), "Equal IDs from different platforms are different songs");
        let mut nd = qq.clone(); nd.kind = "navidrome".into();
        let first = key_for(&conn, &nd);
        crate::db::set_setting(&conn, "navidrome_server", "https://another-server.example");
        assert_ne!(first, key_for(&conn, &nd), "Navidrome IDs are scoped to their music server");
    }

    #[test]
    fn local_stems_retain_original_song_identity_and_invalid_records_do_not_leak() {
        let conn = crate::db::init(std::path::Path::new(":memory:")).unwrap();
        conn.execute("INSERT INTO tracks(id, path) VALUES(73, ?1)", ["original-library.wav"]).unwrap();
        let mut original = song("track", "original-library.wav"); original.id = Some(73);
        let mut stem = original.clone(); stem.path = "generated-instrumental.wav".into();
        let key = key_for(&conn, &original).unwrap();
        assert_eq!(Some(key.clone()), key_for(&conn, &stem));
        for invalid in ["NaN", "inf", "13", "-13", "not-a-number"] {
            conn.execute("INSERT OR REPLACE INTO settings(key, value) VALUES(?1, ?2)", params![&key, invalid]).unwrap();
            assert_eq!(load(&conn, Some(&key)).unwrap(), 0.0, "Broken preferences must fall back to the original musical key");
        }
        assert_eq!(load(&conn, None).unwrap(), 0.0);
    }

    #[test]
    fn custom_url_stems_share_original_cache_identity() {
        let conn = crate::db::init(std::path::Path::new(":memory:")).unwrap();
        let original = song("url", "downloads/url-stable-source-d.wav");
        let mut stem = song("url", "Instrumental/generated-instrumental.wav");
        stem.qid = Some(original.path.clone());
        let original_key = key_for(&conn, &original).unwrap();
        let stem_key = key_for(&conn, &stem).unwrap();
        assert_eq!(original_key, stem_key, "URL accompaniment source IDs already hold the original cache path");
        save(&conn, &original_key, -4.0).unwrap();
        assert_eq!(load(&conn, Some(&stem_key)).unwrap(), -4.0);
    }
}
