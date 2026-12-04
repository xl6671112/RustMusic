use base64::Engine;
use serde::de::DeserializeOwned;
use serde_json::{json, Value};

use super::{QqPublicPlaylist, QqSong, QqToplist};
use crate::models::LyricsPayload;

fn request<T: DeserializeOwned>(operation: &str, params: Value) -> Result<T, String> {
    let value = crate::folia_platforms::request("qq", operation, params)?;
    serde_json::from_value(value).map_err(|_| format!("QQ 音乐返回内容不完整（{operation}）"))
}

pub fn search(keyword: &str, limit: i64, page: i64) -> Result<Vec<QqSong>, String> {
    if keyword.trim().is_empty() {
        return Ok(vec![]);
    }
    request(
        "search",
        json!({ "keyword": keyword.trim(), "limit": limit.clamp(1,100), "page": page.clamp(1,10000) }),
    )
}

pub fn status() -> Result<Value, String> {
    request("status", json!({}))
}
pub fn logout() -> Result<(), String> {
    request::<Value>("logout", json!({})).map(|_| ())
}
pub fn qr_create(channel: &str) -> Result<Value, String> {
    request("qr_create", json!({"channel":channel}))
}
pub fn qr_check(key: &str) -> Result<Value, String> {
    request("qr_check", json!({"key":key}))
}

pub fn song_url(
    songmid: &str,
    media_mid: &str,
    _musicid: &str,
    _musickey: &str,
    quality: &str,
    vip: bool,
) -> Result<(String, String, &'static str), String> {
    let response: Value = request(
        "audio",
        json!({"id":songmid,"mediaMid":media_mid,"quality":quality,"vip":vip}),
    )?;
    let url = response["url"]
        .as_str()
        .filter(|url| url.starts_with("https://") || url.starts_with("http://"))
        .ok_or_else(|| "QQ 音乐未返回有效播放地址".to_string())?;
    let ext = response["ext"].as_str().unwrap_or("mp3");
    let label = match response["label"].as_str() {
        Some("无损") => "无损",
        Some("HQ") => "HQ",
        _ => "标准",
    };
    Ok((url.to_string(), ext.to_string(), label))
}

pub fn toplists() -> Result<Vec<QqToplist>, String> {
    request("toplists", json!({}))
}
pub fn toplist_tracks(id: i64, page: i64) -> Result<Vec<QqSong>, String> {
    request(
        "toplist_tracks",
        json!({"id":id,"page":page.clamp(1,10000)}),
    )
}
pub fn random_playlist() -> Result<QqPublicPlaylist, String> {
    request("random_playlist", json!({}))
}
pub fn playlist_tracks(id: i64) -> Result<Vec<QqSong>, String> {
    request("playlist", json!({"id":id}))
}
pub fn user_playlists() -> Result<Vec<crate::models::UserPlaylistMeta>, String> {
    #[derive(serde::Deserialize)]
    #[serde(rename_all = "camelCase")]
    struct Playlist {
        id: i64,
        name: String,
        track_count: i64,
    }
    request::<Vec<Playlist>>("playlists", json!({})).map(|items| {
        items
            .into_iter()
            .map(|item| crate::models::UserPlaylistMeta {
                id: item.id,
                name: item.name,
                track_count: item.track_count,
            })
            .collect()
    })
}

fn alternate(value: &Value) -> Option<String> {
    let encoded = value.as_str().filter(|value| !value.is_empty())?;
    let decoded = crate::qrc::decrypt(encoded)
        .ok()
        .or_else(|| {
            base64::engine::general_purpose::STANDARD
                .decode(encoded)
                .ok()
                .map(|bytes| String::from_utf8_lossy(&bytes).into_owned())
        })
        .unwrap_or_else(|| encoded.to_string());
    let content = crate::qrc::extract_lyric_content(&decoded)
        .unwrap_or(decoded)
        .replace("\\n", "\n");
    let content = if crate::qrc::is_qrc(&content) {
        crate::qrc::to_lrc(&content)
    } else {
        content
    };
    crate::lyrics::parse(&content)
        .lines
        .iter()
        .any(|line| line.time_ms.is_some() && !line.text.trim().is_empty())
        .then_some(content)
}

/// Requests and renewal belong to the backend; the existing decoder retains word timing and alternate text.
pub fn lyrics_payload(songmid: &str) -> Result<LyricsPayload, String> {
    let value: Value = request("lyrics", json!({"id":songmid}))?;
    decode_lyrics(&value)
}

fn decode_lyrics(value: &Value) -> Result<LyricsPayload, String> {
    let (source, lrc, translation, romanization) = if let Some(raw) = value.get("qrc") {
        let encoded = raw["lyric"].as_str().ok_or("QQ 逐字歌词缺少内容")?;
        let xml = crate::qrc::decrypt(encoded).map_err(|_| "QQ 逐字歌词解码失败".to_string())?;
        let content = crate::qrc::extract_lyric_content(&xml)
            .ok_or("QQ 逐字歌词格式无效")?
            .replace("\\n", "\n");
        (
            "逐字 QRC",
            crate::qrc::to_enhanced_lrc(&content),
            alternate(&raw["trans"]),
            alternate(&raw["roma"]).or_else(|| alternate(&raw["romalrc"])),
        )
    } else if let Some(raw) = value.get("plain") {
        (
            "行级 LRC",
            raw["lyric"].as_str().unwrap_or("").to_string(),
            alternate(&raw["trans"]),
            alternate(&raw["roma"]).or_else(|| alternate(&raw["romalrc"])),
        )
    } else {
        return Err("QQ 音乐未返回歌词内容".into());
    };
    let mut parsed = crate::lyrics::parse(&lrc);
    if let Some(trans) = translation {
        crate::lyrics::attach_translations(&mut parsed, &trans);
    }
    if let Some(roman) = romanization {
        crate::lyrics::attach_romanizations(&mut parsed, &roman);
    }
    let mut payload = LyricsPayload::new(parsed.synced, parsed.lines);
    if payload.synced {
        payload.source = Some(source.into());
    }
    Ok(payload)
}

pub struct LyricTrans {
    pub lrc: String,
}
pub fn lyric(songmid: &str) -> Result<Option<LyricTrans>, String> {
    let payload = lyrics_payload(songmid)?;
    let lrc = payload
        .lines
        .iter()
        .map(|line| match line.time_ms {
            Some(ms) => format!(
                "[{:02}:{:02}.{:03}]{}",
                ms / 60000,
                (ms / 1000) % 60,
                ms % 1000,
                line.text
            ),
            None => line.text.clone(),
        })
        .collect::<Vec<_>>()
        .join("\n");
    Ok((!lrc.trim().is_empty()).then_some(LyricTrans { lrc }))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn folia_plain_lyrics_keep_translation_and_romanization() {
        let encode = |text: &str| base64::engine::general_purpose::STANDARD.encode(text);
        let payload=decode_lyrics(&json!({"plain":{"lyric":"[00:01.000]君の声","trans":encode("[00:01.000]你的声音"),"roma":encode("[00:01.000]kimi no koe")}})).unwrap();
        assert!(
            payload.synced,
            "Folia's decoded LRC must keep synchronized playback"
        );
        assert_eq!(payload.lines[0].trans.as_deref(), Some("你的声音"));
        assert_eq!(payload.lines[0].roman.as_deref(), Some("kimi no koe"));
    }

    #[test]
    fn malformed_lyrics_never_silently_replace_cached_lyrics() {
        assert!(decode_lyrics(&json!({})).is_err());
        assert!(decode_lyrics(&json!({"qrc":{"lyric":"invalid"}})).is_err());
    }
}
