//! 本地歌词读取（同目录 .lrc 优先，其次内嵌标签）

use lofty::prelude::*;
use tauri::{AppHandle, State};

use crate::db;
use crate::lyrics;
use crate::models::LyricsPayload;
use crate::AppState;

/// 读取文本文件：UTF-8（剥 BOM）优先，非法 UTF-8 时按 GB18030 解码
/// （GBK 的超集；Windows 记事本时代的中文 .lrc / 外部工具导出的 m3u
/// 大量是 GBK——read_to_string 遇到会直接报错，内容静默消失）。
/// .lrc 歌词与 m3u 歌单导入共用
pub(crate) fn read_text_file_decoded(path: &std::path::Path) -> Option<String> {
    let bytes = std::fs::read(path).ok()?;
    let bytes = match bytes.strip_prefix(&[0xEF, 0xBB, 0xBF][..]) {
        Some(rest) => rest.to_vec(),
        None => bytes,
    };
    if let Ok(text) = String::from_utf8(bytes.clone()) {
        return Some(text);
    }
    let (decoded, _, had_errors) = encoding_rs::GB18030.decode(&bytes);
    if had_errors {
        return None;
    }
    Some(decoded.into_owned())
}

fn read_lrc_text(path: &std::path::Path) -> Option<String> {
    read_text_file_decoded(path)
}

// ---------- 歌词 ----------

#[tauri::command]
pub async fn get_lyrics(
    app: AppHandle,
    state: State<'_, AppState>,
    track_id: i64,
) -> Result<LyricsPayload, String> {
    let (path, lrc) = {
        let conn = state.db.lock();
        if let Some(payload) = crate::local_lyrics_binding::bound_lyrics(&conn, track_id)? {
            return Ok(payload);
        }
        let path = db::get_track_path(&conn, track_id)
            .ok_or_else(|| crate::i18n::pick("曲目不存在", "Track not found"))?;
        let lrc = db::get_lrc_path(&conn, track_id);
        (path, lrc)
    };

    if let Some(lrc_path) = lrc {
        if let Some(text) = read_lrc_text(std::path::Path::new(&lrc_path)) {
            let p = lyrics::parse(&text);
            if !p.lines.is_empty() {
                return Ok(LyricsPayload::new(p.synced, p.lines));
            }
        }
    }

    // 下载的伴奏源曲内嵌的是 LRC 原词，沿用原曲的在线译文、音译和逐字时间轴。
    let source_dir = std::path::Path::new(&path).parent();
    if let Some(source) = source_dir
        .and_then(|dir| dir.strip_prefix(state.app_data.join("AccompanimentSources")).ok())
        .and_then(|dir| dir.to_str())
    {
        let online = if let Some(id) = source.strip_prefix("netease-").and_then(|id| id.parse().ok()) {
            super::netease_lyric(state, id).await
        } else if let Some(id) = source.strip_prefix("qq-") {
            super::qq_lyric(app, id.to_owned()).await
        } else if let Some((provider, id)) = source.split_once('-').filter(|(provider, _)| matches!(*provider, "qishui" | "bodian")) {
            super::folia_lyric(app, provider.to_owned(), id.to_owned()).await
        } else {
            Ok(LyricsPayload::new(false, vec![]))
        };
        if let Ok(payload) = online {
            if !payload.lines.is_empty() {
                return Ok(payload);
            }
        }
    }

    // 内嵌歌词
    if let Ok(tagged) = lofty::read_from_path(&path) {
        if let Some(tag) = tagged.primary_tag().or_else(|| tagged.first_tag()) {
            if let Some(text) = tag.get_string(&lofty::tag::ItemKey::Lyrics) {
                let p = lyrics::parse(text);
                if !p.lines.is_empty() {
                    return Ok(LyricsPayload::new(p.synced, p.lines));
                }
            }
        }
    }
    Ok(LyricsPayload::new(false, vec![]))
}
