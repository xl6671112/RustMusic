//! QQ Music uses Folia's pinned backend. Rust adapts existing player commands and lyric decoding.

use serde::{Deserialize, Serialize};

pub const UA: &str = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36";

/// Compatibility for existing startup and quality-audit callers; the backend persists device identity.
pub fn init_guid(_conn: &rusqlite::Connection) {}

pub fn system_proxy() -> Option<ureq::Proxy> {
    for key in [
        "ALL_PROXY",
        "all_proxy",
        "HTTPS_PROXY",
        "https_proxy",
        "HTTP_PROXY",
        "http_proxy",
    ] {
        if let Ok(value) = std::env::var(key) {
            if let Ok(proxy) = ureq::Proxy::new(value) {
                return Some(proxy);
            }
        }
    }
    None
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct QqSong {
    pub id: String,
    #[serde(default)]
    pub song_id: u64,
    pub name: String,
    pub singer: String,
    pub album: String,
    pub album_mid: String,
    pub media_mid: String,
    pub duration_ms: u64,
    pub vip: bool,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct QqToplist {
    pub id: i64,
    pub title: String,
    pub pic: String,
    pub update_time: String,
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct QqPublicPlaylist {
    pub id: i64,
    pub name: String,
    pub cover: String,
    pub listen_num: i64,
    pub creator: String,
    pub songs: Vec<QqSong>,
}

mod folia;
pub use folia::*;
