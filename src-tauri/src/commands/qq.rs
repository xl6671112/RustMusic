//! QQ 音乐：搜索 / 播放取链 / 扫码登录 / 歌词 / 榜单歌单

use serde_json::json;
use tauri::{AppHandle, Manager, State};

use crate::db;
use crate::engine::TrackInfo;
use crate::models::LyricsPayload;
use crate::AppState;

use super::{engine_clone, notify_quality_fallback};

// ---------- QQ 音乐在线曲库 ----------

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct QqPlayReq {
    pub songmid: String,
    pub title: String,
    #[serde(default)]
    pub artist: String,
    #[serde(default)]
    pub album: String,
    #[serde(default)]
    pub album_mid: String,
    #[serde(default)]
    pub media_mid: String,
    #[serde(default)]
    pub duration_ms: u64,
    /// 搜索结果里的 VIP 标志，用于播放失败分类（权益不足 vs 真无版权）
    #[serde(default)]
    pub vip: bool,
}

pub(crate) fn qq_song_url(
    _state: &State<AppState>,
    songmid: &str,
    media_mid: &str,
    quality: &str,
    vip: bool,
) -> Result<(String, String, &'static str), String> {
    crate::qq::song_url(songmid, media_mid, "", "", quality, vip)
}

#[tauri::command]
pub async fn qq_search(keyword: String, page: Option<i64>) -> Result<serde_json::Value, String> {
    let songs = super::blocking(move || crate::qq::search(&keyword, 30, page.unwrap_or(1))).await?;
    Ok(json!({ "songs": songs }))
}

#[tauri::command]
pub async fn qq_play(app: AppHandle, track: QqPlayReq) -> Result<(), String> {
    let task_app = app.clone();
    super::blocking(move || qq_play_task(&task_app, track)).await
}

/// 同步任务体：取链是阻塞网络调用（经 blocking 在专用线程池执行）
fn qq_play_task(app: &AppHandle, track: QqPlayReq) -> Result<(), String> {
    let state = app.state::<AppState>();
    let quality_setting = {
        let conn = state.db.lock();
        super::source_quality(&conn, "qq")
    };
    let quality = super::resolve_quality("qq", &quality_setting);
    let (url, _ext, quality_label) = qq_song_url(
        &state,
        &track.songmid,
        &track.media_mid,
        &quality,
        track.vip,
    )?;
    notify_quality_fallback(
        app,
        "QQ 音乐",
        &quality_setting,
        quality_label,
        crate::i18n::pick(
            "账号权益未含该音质或该曲无对应音源版本",
            "membership doesn't include this quality or no matching track version exists",
        ),
    );
    // 封面优先用数据库存的完整 URL（歌单导入时已写入），缺失再拼 album_mid
    let cover = {
        let conn = state.db.lock();
        db::get_online_cover(&conn, "qq", &track.songmid).unwrap_or_else(|| {
            if track.album_mid.is_empty() {
                String::new()
            } else {
                format!(
                    "https://y.gtimg.cn/music/photo_new/T002R300x300M000{}.jpg",
                    track.album_mid
                )
            }
        })
    };
    let info = TrackInfo {
        id: None,
        kind: "qq".into(),
        path: String::new(),
        title: track.title.clone(),
        artist: track.artist.clone(),
        album: track.album.clone(),
        cover: cover.clone(),
        duration_ms: track.duration_ms,
        nid: None,
        qid: Some(track.songmid.clone()),
        kgid: None,
        quality: Some(quality_label.to_string()),
    };
    // 记录到“最近播放”（在线曲目元数据轻量入库）
    super::record_online_play(&state, &info, &track.media_mid, track.vip);
    engine_clone(&state).play_url(url, info)
}

#[tauri::command]
pub async fn qq_lyric(app: AppHandle, songmid: String) -> Result<LyricsPayload, String> {
    let state = app.state::<AppState>();
    let cached = {
        let conn = state.db.lock();
        db::get_lyrics_cache(&conn, "qq", &songmid)
    };
    if let Some(json) = cached.as_deref() {
        if db::lyrics_cache_is_current(json) {
            if let Ok(p) = serde_json::from_str::<LyricsPayload>(json) {
                return Ok(p);
            }
        }
    }
    let songmid_for_task = songmid.clone();
    let payload = super::blocking(move || crate::qq::lyrics_payload(&songmid_for_task)).await;
    let payload = match payload {
        Ok(p) if !p.lines.is_empty() => p,
        result => {
            if let Some(p) =
                cached.and_then(|json| serde_json::from_str::<LyricsPayload>(&json).ok())
            {
                return Ok(p);
            }
            return result;
        }
    };
    if !payload.lines.is_empty() {
        if let Ok(json) = serde_json::to_string(&payload) {
            let conn = state.db.lock();
            db::set_lyrics_cache(&conn, "qq", &songmid, &json);
        }
    }
    Ok(payload)
}
#[tauri::command]
pub async fn qq_qr_create() -> Result<serde_json::Value, String> {
    let value = super::blocking(|| crate::qq::qr_create("qq")).await?;
    Ok(json!({ "qrsig": value["key"], "qr": value["qr"] }))
}

#[tauri::command]
pub async fn qq_qr_check(qrsig: String) -> Result<serde_json::Value, String> {
    super::blocking(move || crate::qq::qr_check(&qrsig)).await
}

#[tauri::command]
pub async fn qq_wx_qr_create() -> Result<serde_json::Value, String> {
    let value = super::blocking(|| crate::qq::qr_create("wechat")).await?;
    Ok(json!({ "uuid": value["key"], "qr": value["qr"] }))
}

/// 微信扫码状态由 Folia 的统一会话服务维护。
#[tauri::command]
pub async fn qq_wx_qr_check(uuid: String) -> Result<serde_json::Value, String> {
    super::blocking(move || crate::qq::qr_check(&uuid)).await
}

#[tauri::command]
pub async fn qq_status() -> Result<serde_json::Value, String> {
    super::blocking(crate::qq::status).await
}

#[tauri::command]
pub async fn qq_logout(app: AppHandle) -> Result<(), String> {
    super::blocking(move || {
        crate::qq::logout()?;
        let state = app.state::<AppState>();
        let conn = state.db.lock();
        db::set_setting(&conn, "qq_musicid", "");
        crate::credentials::clear("qq_musickey");
        crate::credentials::clear("qq_session");
        crate::credentials::clear("qq_wx_refresh_token");
        db::set_setting(&conn, "qq_wx_refresh_token", "");
        db::set_setting(&conn, "qq_encrypt_uin", "");
        db::set_setting(&conn, "qq_nickname", "");
        Ok(())
    })
    .await
}

// ---------- 榜单 / 随机推荐（网易云、QQ，匿名可用） ----------

#[tauri::command]
pub async fn qq_toplists() -> Result<serde_json::Value, String> {
    let toplists = super::blocking(crate::qq::toplists).await?;
    Ok(json!({ "toplists": toplists }))
}

#[tauri::command]
pub async fn qq_toplist_tracks(
    top_id: i64,
    page: Option<i64>,
) -> Result<serde_json::Value, String> {
    let page = page.unwrap_or(1).max(1);
    let songs = super::blocking(move || crate::qq::toplist_tracks(top_id, page)).await?;
    Ok(json!({ "songs": songs, "hasMore": songs.len() as i64 >= 100 }))
}

#[tauri::command]
pub async fn qq_random_playlist() -> Result<crate::qq::QqPublicPlaylist, String> {
    super::blocking(crate::qq::random_playlist).await
}

#[tauri::command]
pub async fn qq_user_playlists() -> Result<Vec<crate::models::UserPlaylistMeta>, String> {
    super::blocking(crate::qq::user_playlists).await
}

/// 导入 QQ 音乐歌单：远程 dissid 拉曲目 → 查找/合并/创建本地播放列表。
/// 语义与网易云版一致：已有列表去重合并、顺序不动，新歌追加末尾。
/// 返回 (本地播放列表 id, 本次实际新增条数)
#[tauri::command]
pub async fn qq_import_playlist(
    app: AppHandle,
    remote_pid: i64,
    name: String,
) -> Result<(i64, i64), String> {
    let task_app = app.clone();
    super::blocking(move || qq_import_playlist_task(&task_app, remote_pid, name)).await
}

/// 同步任务体：歌单拉取是阻塞网络调用（经 blocking 在专用线程池执行）
fn qq_import_playlist_task(
    app: &AppHandle,
    remote_pid: i64,
    name: String,
) -> Result<(i64, i64), String> {
    let state = app.state::<AppState>();
    let songs = crate::qq::playlist_tracks(remote_pid)?;
    let rows: Vec<super::playlists::OnlineTrackRow> = songs
        .iter()
        .map(|t| super::playlists::OnlineTrackRow {
            rid: t.id.clone(),
            title: t.name.clone(),
            artist: t.singer.clone(),
            album: t.album.clone(),
            // 封面按 album_mid 拼 CDN 规则 URL（导入时即写入完整地址）
            cover: format!(
                "https://y.gtimg.cn/music/photo_new/T002R300x300M000{}.jpg",
                t.album_mid
            ),
            duration_ms: t.duration_ms as i64,
            media_mid: t.media_mid.clone(),
            vip: t.vip,
        })
        .collect();
    let (list_id, added) = {
        let conn = state.db.lock();
        super::playlists::import_online_tracks(&conn, "qq", &remote_pid.to_string(), &name, &rows)?
    };
    Ok((list_id, added))
}
