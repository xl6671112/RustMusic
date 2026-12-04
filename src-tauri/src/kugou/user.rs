//! 用户歌单与扫码登录（酷狗账号）。

use super::*;

// MakcRe/KuGouMusicApi 43136d7efbdecf46db9f15669237f082a70e2e6d: module/login_token.js + util/crypto.js.
const TOKEN_PATH: &str = "/v5/login_by_token";
const TOKEN_ROUTER: &str = "login.user.kugou.com";

pub fn refresh_token(token: &str, userid: &str) -> Result<String, String> {
    let mut rng = rand::thread_rng();
    let session: String = (0..16)
        .map(|_| format!("{:x}", rng.gen_range(0..16)))
        .collect();
    let now = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|time| time.as_millis() as u64)
        .unwrap_or(0);
    let body = token_request(token, userid, &dfid_of(), now, &session)?;
    let params = vec![
        ("token".into(), token.into()),
        ("userid".into(), userid.into()),
    ];
    let response = gateway(TOKEN_PATH, TOKEN_ROUTER, &params, Some(&body))?;
    token_response(&response, &session, userid)
}

fn token_request(
    token: &str,
    userid: &str,
    dfid: &str,
    now_ms: u64,
    session: &str,
) -> Result<serde_json::Value, String> {
    let key = md5_hex(session);
    let iv = &key[16..];
    let p3 = encrypt_login(
        &serde_json::json!({"clienttime":now_ms/1000,"token":token}).to_string(),
        "90b8382a1bb4ccdcf063102053fd75b8",
        "f063102053fd75b8",
    );
    let pk_plain = serde_json::json!({"clienttime_ms":now_ms,"key":session}).to_string();
    const N:&str="c8006ed03842d2628209bd314984ca5ed6cfe06e30c95f9d4704d9c49791d7a935ba950ecb0bc8ebf5f5994f0bac927a7eb151b3c1de343303fa539c83136eccfd7d7e511e2dbce18eaa9f784c9b50d443e75865979e0a5e216e46c684066a8d6b998580bbaa22d73f5790286bb14742e83244e44db6d707ffe162c5c7002d45";
    if pk_plain.len() > 128 {
        return Err("酷狗续期会话封包过长".into());
    }
    let mut padded = vec![0; 128];
    padded[..pk_plain.len()].copy_from_slice(pk_plain.as_bytes());
    let modulus = BigUint::parse_bytes(N.as_bytes(), 16).ok_or("酷狗续期公钥无效")?;
    let pk = format!(
        "{:0>256}",
        BigUint::from_bytes_be(&padded)
            .modpow(&BigUint::from(65537u32), &modulus)
            .to_str_radix(16)
    );
    Ok(
        serde_json::json!({"dfid":dfid,"p3":p3,"plat":1,"t1":0,"t2":0,"t3":"MCwwLDAsMCwwLDAsMCwwLDA=","pk":pk,"params":encrypt_login("{}",&key,iv),"userid":userid,"clienttime_ms":now_ms}),
    )
}

fn token_response(
    response: &serde_json::Value,
    session: &str,
    userid: &str,
) -> Result<String, String> {
    if response.get("status").and_then(|value| value.as_u64()) != Some(1) {
        return Err("酷狗登录续期未通过".into());
    }
    let mut data = response
        .get("data")
        .filter(|value| value.is_object())
        .cloned()
        .ok_or("酷狗登录续期返回内容不完整")?;
    if let Some(encoded) = data.get("secu_params").and_then(|value| value.as_str()) {
        let key = md5_hex(session);
        let decoded = decrypt_login(encoded, &key, &key[16..])?;
        if let Some(object) = decoded.as_object() {
            data.as_object_mut().unwrap().extend(object.clone());
        } else if let Some(token) = decoded.as_str() {
            data["token"] = serde_json::Value::String(token.into());
        }
    }
    refreshed_token(&data, userid)
}

fn refreshed_token(data: &serde_json::Value, userid: &str) -> Result<String, String> {
    let returned_id = data.get("userid").or_else(|| data.get("user_id"));
    if let Some(value) = returned_id {
        let id = value
            .as_str()
            .map(str::to_owned)
            .or_else(|| value.as_u64().map(|id| id.to_string()))
            .unwrap_or_default();
        if id != userid {
            return Err("酷狗续期返回账号不一致，请重新扫码登录".into());
        }
    }
    data.get("token")
        .and_then(|value| value.as_str())
        .filter(|value| !value.trim().is_empty())
        .map(str::to_owned)
        .ok_or_else(|| "酷狗登录续期未返回有效凭据，请重新扫码登录".into())
}

fn encrypt_login(plain: &str, key: &str, iv: &str) -> String {
    use aes::cipher::{BlockEncrypt, KeyInit};
    let cipher = aes::Aes256::new_from_slice(key.as_bytes()).expect("MD5 hex key has 32 bytes");
    let mut bytes = plain.as_bytes().to_vec();
    let pad = 16 - bytes.len() % 16;
    bytes.extend(std::iter::repeat(pad as u8).take(pad));
    let mut previous = iv.as_bytes().to_vec();
    for chunk in bytes.chunks_mut(16) {
        for (byte, previous) in chunk.iter_mut().zip(&previous) {
            *byte ^= previous;
        }
        cipher.encrypt_block(aes::Block::from_mut_slice(chunk));
        previous.copy_from_slice(chunk);
    }
    hex::encode(bytes)
}

fn decrypt_login(encoded: &str, key: &str, iv: &str) -> Result<serde_json::Value, String> {
    use aes::cipher::{BlockDecrypt, KeyInit};
    let mut bytes = hex::decode(encoded).map_err(|_| "酷狗登录续期响应编码无效")?;
    if bytes.is_empty() || bytes.len() % 16 != 0 {
        return Err("酷狗登录续期响应长度无效".into());
    }
    let cipher = aes::Aes256::new_from_slice(key.as_bytes()).map_err(|_| "酷狗登录续期密钥无效")?;
    let mut previous = iv.as_bytes().to_vec();
    for chunk in bytes.chunks_mut(16) {
        let encrypted = chunk.to_vec();
        cipher.decrypt_block(aes::Block::from_mut_slice(chunk));
        for (byte, previous) in chunk.iter_mut().zip(&previous) {
            *byte ^= previous;
        }
        previous = encrypted;
    }
    let padding = usize::from(*bytes.last().unwrap());
    if padding == 0
        || padding > 16
        || !bytes[bytes.len() - padding..]
            .iter()
            .all(|&byte| usize::from(byte) == padding)
    {
        return Err("酷狗登录续期响应填充无效".into());
    }
    bytes.truncate(bytes.len() - padding);
    let text = String::from_utf8(bytes).map_err(|_| "酷狗登录续期响应内容无效")?;
    Ok(serde_json::from_str(&text).unwrap_or(serde_json::Value::String(text)))
}

#[cfg(test)]
mod session_tests {
    use super::*;
    #[test]
    fn pinned_token_route_and_envelope_match_the_upstream_contract() {
        assert_eq!(TOKEN_PATH, "/v5/login_by_token");
        assert_eq!(TOKEN_ROUTER, "login.user.kugou.com");
        let body = token_request(
            "old-token",
            "42",
            "registered-dfid",
            1796428800000,
            "0123456789abcdef",
        )
        .unwrap();
        assert_eq!(body["p3"],"cf1ffdcaf302f47f92991dacab717818208f4ddce3d738bc283b40ea8d197214a81300ba060382a5e014f5d490724768");
        assert_eq!(body["params"], "a1e094dfbae345ed14721a45bdb903ec");
        assert_eq!(body["dfid"], "registered-dfid");
        assert_eq!(body["userid"], "42");
        assert_eq!(body["clienttime_ms"], 1796428800000u64);
        assert_eq!(body["plat"], 1);
        assert!(
            body.get("token").is_none(),
            "Token must only appear inside p3 in the request body"
        );
        assert_eq!(body["pk"].as_str().unwrap().len(), 256);
        assert_eq!(body["pk"],"aaf14597fa78cae1343cf4b519a56609c692d22de2c0811ce73653570c171be168e31bd8758b49f190840bf1bc143338c5548c45118a204d8433c59b6a7f52f5eaab247777892f961a624a77b9eb423294c7ec75e593186301859a283856a423de36d0f86c72d8934788f10cbd337a5e0d799a9338fa1dcb6deb6ce254671dfd");
        let response = serde_json::json!({"status":1,"data":{"userid":"42","secu_params":"bbab636e00b3561a2f4c3f9f57e50bee649a234205391679a7f85a809eda0bd6bdc1615b64f2ea76adccf61fbf0b8163"}});
        assert_eq!(
            token_response(&response, "0123456789abcdef", "42").unwrap(),
            "rotated-token"
        );
        assert!(token_response(
            &serde_json::json!({"status":0,"data":{"token":"fake"}}),
            "0123456789abcdef",
            "42"
        )
        .is_err());
        let key = md5_hex("0123456789abcdef");
        let raw = encrypt_login("raw-token", &key, &key[16..]);
        assert_eq!(
            token_response(
                &serde_json::json!({"status":1,"data":{"userid":"42","secu_params":raw}}),
                "0123456789abcdef",
                "42"
            )
            .unwrap(),
            "raw-token"
        );
    }
    #[test]
    fn login_envelope_matches_the_reference_aes256_cbc_vector() {
        let key = "0123456789abcdef0123456789abcdef";
        let iv = "0123456789abcdef";
        let encoded = encrypt_login("{\"token\":\"old\",\"clienttime\":123}", key, iv);
        assert_eq!(encoded,"27b513f65b06670526beeaa61f34111cf3418e9cbdb02238a03026d3b73e4d0efae7246e85f9fa272220432f85db1610");
        assert_eq!(decrypt_login(&encoded, key, iv).unwrap()["token"], "old");
        assert!(decrypt_login("00", key, iv).is_err());
    }
    #[test]
    fn token_rotation_cannot_mix_accounts_or_accept_an_empty_token() {
        assert_eq!(
            refreshed_token(&serde_json::json!({"userid":42,"token":"new"}), "42").unwrap(),
            "new"
        );
        assert!(refreshed_token(&serde_json::json!({"userid":43,"token":"new"}), "42").is_err());
        assert!(refreshed_token(&serde_json::json!({"userid":42,"token":""}), "42").is_err());
    }
}

// ---------- 用户歌单（需登录） ----------

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct KgUserPlaylist {
    /// global_collection_id（字符串，可直接用于 playlist_tracks 导入曲目）
    pub id: String,
    pub name: String,
    pub track_count: i64,
}

/// 账号下全部自建/收藏歌单（cloudlist 服务，普通网关签名即可）
pub fn user_playlists(token: &str, userid: &str) -> Result<Vec<KgUserPlaylist>, String> {
    if token.is_empty() || userid.is_empty() {
        return Err(crate::i18n::pick(
            "请先扫码登录酷狗账号",
            "Please scan QR code to sign in to KuGou first",
        )
        .into());
    }
    let mut out = Vec::new();
    let pagesize = 50i64;
    // 全量分页（同网易云版）：封顶 5 页会把 250 首之后的歌单静默截断。
    // 加个上限防服务端异常时无限翻页
    for page in 1..=100i64 {
        let body = serde_json::json!({
            "userid": userid.parse::<i64>().unwrap_or(0),
            "token": token,
            "total_ver": 979,
            "type": 2,
            "page": page,
            "pagesize": pagesize,
        });
        let extra = vec![
            ("plat".into(), "1".into()),
            ("userid".into(), userid.to_string()),
            ("token".into(), token.to_string()),
        ];
        let v = gateway_ex(
            "/v7/get_all_list",
            "cloudlist.service.kugou.com",
            &extra,
            Some(&body),
            &[],
        )
        .map_err(|e| {
            crate::i18n::pick(
                format!("获取用户歌单失败: {e}"),
                format!("Failed to fetch user playlists: {e}"),
            )
        })?;
        let list = v
            .pointer("/data/info")
            .and_then(|x| x.as_array())
            .cloned()
            .unwrap_or_default();
        let got = list.len() as i64;
        for p in &list {
            // 已删除的歌单跳过
            if p.get("is_del").and_then(|x| x.as_i64()) == Some(1) {
                continue;
            }
            let id = p
                .get("global_collection_id")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .to_string();
            let name = p
                .get("name")
                .and_then(|x| x.as_str())
                .unwrap_or("")
                .trim()
                .to_string();
            if id.is_empty() || name.is_empty() {
                continue;
            }
            out.push(KgUserPlaylist {
                id,
                name,
                track_count: p.get("count").and_then(|x| x.as_i64()).unwrap_or(0),
            });
        }
        if got < pagesize {
            break;
        }
    }
    Ok(out)
}

// ---------- 扫码登录 ----------

#[derive(Serialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct KgQrCheck {
    /// waiting | scanned | success | expired
    pub status: String,
    pub nickname: Option<String>,
    pub avatar: Option<String>,
    pub token: Option<String>,
    pub userid: Option<String>,
    pub vip_type: Option<i64>,
}

/// 生成登录二维码：login-user v2/qrcode（Web 端签名），返回 (key, 二维码 png dataURL)
pub fn qr_create() -> Result<(String, String), String> {
    let pairs = vec![
        ("appid".into(), "1001".into()),
        ("type".into(), "1".into()),
        ("plat".into(), "4".into()),
        (
            "qrcode_txt".into(),
            "https://h5.kugou.com/apps/loginQRCode/html/index.html?appid=1005&".into(),
        ),
        ("srcappid".into(), "2919".into()),
        ("dfid".into(), dfid_of()),
        ("mid".into(), mid_of()),
        ("uuid".into(), "-".into()),
        ("clientver".into(), CLIENTVER.into()),
        ("clienttime".into(), now_secs().to_string()),
    ];
    let mut pairs = pairs;
    pairs.push(("signature".into(), sign_web(&pairs)));
    let query = pairs
        .iter()
        .map(|(k, v)| format!("{k}={}", form_encode(v)))
        .collect::<Vec<_>>()
        .join("&");
    let v = get_json(
        &format!("https://login-user.kugou.com/v2/qrcode?{query}"),
        "https://h5.kugou.com/",
        UA,
        crate::i18n::pick("酷狗登录二维码", "Kugou login QR code"),
    )?;
    let key = v
        .pointer("/data/qrcode")
        .and_then(|s| s.as_str())
        .ok_or(crate::i18n::pick(
            "未获取到二维码标识",
            "QR code key not returned",
        ))?
        .to_string();
    // 接口直接返回二维码图片（dataURL）；缺失时前端按 key 自行提示刷新
    let img = v
        .pointer("/data/qrcode_img")
        .and_then(|s| s.as_str())
        .unwrap_or("")
        .to_string();
    Ok((key, img))
}

/// 轮询扫码状态：0 过期 / 1 等待 / 2 待确认 / 4 成功（带 token+userid）
pub fn qr_check(key: &str) -> Result<KgQrCheck, String> {
    let pairs = vec![
        ("plat".into(), "4".into()),
        ("appid".into(), APPID.into()),
        ("srcappid".into(), "2919".into()),
        ("qrcode".into(), key.to_string()),
        ("dfid".into(), dfid_of()),
        ("mid".into(), mid_of()),
        ("uuid".into(), "-".into()),
        ("clientver".into(), CLIENTVER.into()),
        ("clienttime".into(), now_secs().to_string()),
    ];
    let mut pairs = pairs;
    pairs.push(("signature".into(), sign_web(&pairs)));
    let query = pairs
        .iter()
        .map(|(k, v)| format!("{k}={}", form_encode(v)))
        .collect::<Vec<_>>()
        .join("&");
    let v = get_json(
        &format!("https://login-user.kugou.com/v2/get_userinfo_qrcode?{query}"),
        "https://h5.kugou.com/",
        UA,
        crate::i18n::pick("酷狗扫码状态", "Kugou QR status"),
    )?;
    let status_code = v
        .pointer("/data/status")
        .and_then(|s| s.as_i64())
        .unwrap_or(1);
    let status = match status_code {
        0 => "expired",
        2 => "scanned",
        4 => "success",
        _ => "waiting",
    };
    let get_str = |k: &str| -> Option<String> {
        v.pointer(&format!("/data/{k}"))
            .and_then(|x| {
                x.as_str()
                    .map(|s| s.to_string())
                    .or_else(|| x.as_i64().map(|n| n.to_string()))
            })
            .filter(|s| !s.is_empty())
    };
    if status == "success" {
        let token = get_str("token");
        let userid = get_str("userid");
        if token.is_none() || userid.is_none() {
            return Err(crate::i18n::pick(
                "登录响应缺少凭证（token/userid）",
                "Login response missing credentials (token/userid)",
            )
            .into());
        }
        return Ok(KgQrCheck {
            status: "success".into(),
            nickname: get_str("nickname"),
            avatar: get_str("avatar"),
            token,
            userid,
            vip_type: v.pointer("/data/vip_type").and_then(|x| x.as_i64()),
        });
    }
    Ok(KgQrCheck {
        status: status.into(),
        nickname: None,
        avatar: None,
        token: None,
        userid: None,
        vip_type: None,
    })
}
