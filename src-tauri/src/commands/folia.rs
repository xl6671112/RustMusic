//! Folia platform packages own protocol/authentication; commands connect their data to the player.
use serde::{Deserialize, Serialize};
use serde_json::{json, Value};
use std::collections::HashSet;
use tauri::{AppHandle, Manager};

use crate::{db, engine::TrackInfo, models::LyricsPayload, AppState};

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FoliaSong {
    pub id: String,
    pub name: String,
    #[serde(default)] pub artist: String,
    #[serde(default)] pub album: String,
    #[serde(default)] pub cover: String,
    #[serde(default)] pub duration_ms: u64,
    #[serde(default)] pub vip: bool,
    #[serde(default)] pub preview: bool,
}

fn provider_id(provider: &str) -> Result<&str, String> {
    match provider {
        "qishui" | "bodian" => Ok(provider),
        _ => Err("不支持的音乐平台".into()),
    }
}

fn media_id(id: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > 256 || !id.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_')) {
        return Err("歌曲或歌单编号无效".into());
    }
    Ok(())
}

fn playlist_id(id: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > 2048 || !id.bytes().all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_' | b':' | b'@' | b'%')) {
        return Err("歌单编号无效".into());
    }
    Ok(())
}

fn request(provider: &str, operation: &str, params: Value) -> Result<Value, String> {
    crate::folia_platforms::request(provider_id(provider)?, operation, params)
}

#[tauri::command]
pub async fn folia_search(provider: String, keyword: String, page: Option<u32>) -> Result<Value, String> {
    provider_id(&provider)?;
    let keyword = keyword.trim().to_string();
    if keyword.is_empty() { return Ok(json!({"songs": [], "hasMore": false})); }
    if keyword.len() > 1024 { return Err("搜索内容过长".into()); }
    super::blocking(move || request(&provider, "search", json!({"keyword": keyword, "page": page.unwrap_or(1).clamp(1, 1000)}))).await
}

#[tauri::command]
pub async fn folia_status(provider: String) -> Result<Value, String> {
    super::blocking(move || request(&provider, "status", json!({}))).await
}

#[tauri::command]
pub async fn folia_qr_create(provider: String) -> Result<Value, String> {
    super::blocking(move || request(&provider, "qr_create", json!({}))).await
}

#[tauri::command]
pub async fn folia_qr_check(provider: String, key: String) -> Result<Value, String> {
    if key.is_empty() || key.len() > 4096 { return Err("登录二维码无效，请重新扫码".into()); }
    super::blocking(move || request(&provider, "qr_check", json!({"key": key}))).await
}

#[tauri::command]
pub async fn folia_logout(provider: String) -> Result<(), String> {
    super::blocking(move || request(&provider, "logout", json!({})).map(|_| ())).await
}

pub(crate) fn song_url(provider: &str, id: &str) -> Result<(String, String, String), String> {
    media_id(id)?;
    let audio = request(provider, "audio", json!({"id": id, "quality": "standard"}))?;
    if audio.get("preview").is_some_and(|preview| preview == &Value::Bool(true) || preview.is_object()) {
        return Err("此歌曲仅提供试听，请登录或检查账号会员权益后重试".into());
    }
    let url = audio.get("url").and_then(Value::as_str).filter(|url| url.starts_with("https://") || url.starts_with("http://"))
        .ok_or("此歌曲暂时没有可播放的音源，请检查账号权益")?.to_string();
    let ext = audio.get("ext").and_then(Value::as_str).filter(|ext| matches!(*ext, "mp3" | "flac" | "m4a" | "aac" | "ogg" | "wav" | "mp4")).unwrap_or("mp3").to_string();
    let quality = audio.get("quality").and_then(Value::as_str).unwrap_or("标准").to_string();
    Ok((url, ext, quality))
}

#[tauri::command]
pub async fn folia_play(app: AppHandle, provider: String, track: FoliaSong) -> Result<(), String> {
    provider_id(&provider)?;
    media_id(&track.id)?;
    super::blocking(move || {
        let state = app.state::<AppState>();
        let (url, _, quality) = song_url(&provider, &track.id)?;
        let info = TrackInfo {
            id: None, kind: provider, path: String::new(), title: track.name,
            artist: track.artist, album: track.album, cover: track.cover,
            duration_ms: track.duration_ms, nid: None, qid: Some(track.id), kgid: None,
            quality: Some(quality),
        };
        super::engine_clone(&state).play_url(url, info.clone())?;
        super::record_online_play(&state, &info, "", track.vip);
        Ok(())
    }).await
}

pub(crate) fn fetch_lyric(provider: &str, id: &str) -> Result<LyricsPayload, String> {
    media_id(id)?;
    let raw = request(provider, "lyrics", json!({"id": id}))?;
    serde_json::from_value(raw).map_err(|_| "平台返回的歌词格式无效".into())
}

#[tauri::command]
pub async fn folia_lyric(app: AppHandle, provider: String, id: String) -> Result<LyricsPayload, String> {
    provider_id(&provider)?;
    media_id(&id)?;
    let cached = {
        let state = app.state::<AppState>();
        let conn = state.db.lock();
        db::get_lyrics_cache(&conn, &provider, &id)
    };
    if let Some(payload) = cached.as_deref().filter(|raw| db::lyrics_cache_is_current(raw)).and_then(|raw| serde_json::from_str::<LyricsPayload>(raw).ok()) {
        return Ok(payload);
    }
    super::blocking(move || {
        let payload = match fetch_lyric(&provider, &id) {
            Ok(payload) if !payload.lines.is_empty() => payload,
            result => return cached.and_then(|raw| serde_json::from_str(&raw).ok()).map(Ok).unwrap_or(result),
        };
        let serialized = serde_json::to_string(&payload).map_err(|error| error.to_string())?;
        let state = app.state::<AppState>();
        let conn = state.db.lock();
        db::set_lyrics_cache(&conn, &provider, &id, &serialized);
        Ok(payload)
    }).await
}

#[tauri::command]
pub async fn folia_user_playlists(provider: String) -> Result<Value, String> {
    super::blocking(move || {
        let mut playlists = Vec::new();
        let mut seen = HashSet::new();
        for page in 1..=1000u32 {
            let response = request(&provider, "playlists", json!({"page": page}))?;
            let batch = response.get("playlists").and_then(Value::as_array).ok_or("平台返回的歌单格式无效")?;
            let mut fresh = 0;
            for playlist in batch {
                let id = playlist.get("id").and_then(Value::as_str).ok_or("平台返回的歌单编号无效")?;
                playlist_id(id)?;
                if seen.insert(id.to_string()) { playlists.push(playlist.clone()); fresh += 1; }
            }
            if !response.get("hasMore").and_then(Value::as_bool).unwrap_or(false) { return Ok(Value::Array(playlists)); }
            if fresh == 0 { return Err("歌单列表分页没有前进，请稍后重试".into()); }
        }
        Err("歌单数量超出单次读取范围，未返回不完整列表".into())
    }).await
}

#[tauri::command]
pub async fn folia_import_playlist(app: AppHandle, provider: String, remote_pid: String, name: String) -> Result<(i64, i64), String> {
    provider_id(&provider)?;
    playlist_id(&remote_pid)?;
    if name.trim().is_empty() { return Err("歌单名称不能为空".into()); }
    super::blocking(move || {
        let mut rows = Vec::new();
        let mut seen = HashSet::new();
        let mut page = 1u32;
        loop {
            let response = request(&provider, "playlist", json!({"id": remote_pid, "page": page}))?;
            let songs: Vec<FoliaSong> = serde_json::from_value(response.get("songs").cloned().ok_or("平台返回的歌单内容无效")?)
                .map_err(|_| "平台返回的歌曲信息无效".to_string())?;
            let mut fresh = 0;
            for song in songs {
                media_id(&song.id)?;
                if !seen.insert(song.id.clone()) { continue; }
                fresh += 1;
                rows.push(super::playlists::OnlineTrackRow {
                    rid: song.id, title: song.name, artist: song.artist, album: song.album,
                    cover: song.cover, duration_ms: song.duration_ms.min(i64::MAX as u64) as i64,
                    media_mid: String::new(), vip: song.vip,
                });
            }
            if !response.get("hasMore").and_then(Value::as_bool).unwrap_or(false) { break; }
            if fresh == 0 || page >= 1000 { return Err("歌单分页没有前进，请稍后重试，未保存不完整歌单".into()); }
            let next = response.get("nextPage").and_then(Value::as_u64).unwrap_or(u64::from(page) + 1);
            if next <= u64::from(page) || next > 1000 { return Err("歌单分页无效，未保存不完整歌单".into()); }
            page = next as u32;
        }
        let state = app.state::<AppState>();
        let conn = state.db.lock();
        super::playlists::import_online_tracks(&conn, &provider, &remote_pid, &name, &rows)
    }).await
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn platform_boundary_does_not_route_unknown_providers_or_path_like_ids() {
        for provider in ["qishui", "bodian"] { assert_eq!(provider_id(provider).unwrap(), provider); }
        for provider in ["qq", "netease", "../bodian", ""] { assert!(provider_id(provider).is_err()); }
        for id in ["12345678901234567890", "a-b_c9"] { assert!(media_id(id).is_ok()); }
        for id in ["", "../cache", "track/song", "a\\b"] { assert!(media_id(id).is_err()); }
    }

    #[test]
    fn playlist_context_survives_validation_without_becoming_a_filesystem_path() {
        for id in ["5:123", "123@owner%2B123", "12345678901234567890"] {
            assert!(playlist_id(id).is_ok(), "Folia needs collection source and owner to address the right list");
        }
        for id in ["../5:123", "5:123/next", "a\\b", ""] { assert!(playlist_id(id).is_err()); }
    }
}
