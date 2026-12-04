use regex::Regex;
use serde_json::{json, Value};
use std::{collections::VecDeque, fs, io::{Read, Seek, SeekFrom}, path::{Path, PathBuf}, sync::{Mutex, OnceLock}, time::{SystemTime, UNIX_EPOCH}};
use tauri::Manager;

const LOG_TAIL: u64 = 96 * 1024;
const MAX_ERRORS: usize = 64;
#[derive(Default)]
struct Session { marker: Option<PathBuf>, previous: Option<Value>, started_at: u64 }
static SESSION: Mutex<Session> = Mutex::new(Session { marker: None, previous: None, started_at: 0 });
static ERRORS: Mutex<VecDeque<Value>> = Mutex::new(VecDeque::new());

fn now() -> u64 { SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis() as u64 }

pub(crate) fn begin_session() {
    let Some(log) = crate::startup_log::log_path() else { return; };
    if let Err(error) = begin_at(&log.with_file_name("active-session.json")) {
        crate::startup_log::record(&format!("Cannot record diagnostics session: {error}"));
    }
}

fn begin_at(path: &Path) -> Result<(), String> {
    let mut session = SESSION.lock().unwrap_or_else(|e| e.into_inner());
    start_marker(&mut session, path)
}

fn start_marker(session: &mut Session, path: &Path) -> Result<(), String> {
    if session.started_at != 0 { return Ok(()); }
    let previous = fs::File::open(path).ok().and_then(|file| serde_json::from_reader::<_, Value>(file.take(4096)).ok())
        .filter(|v| v["startedAt"].as_u64().is_some() && v["appVersion"].is_string());
    let started_at = now();
    fs::write(path, serde_json::to_vec(&json!({"appVersion":env!("CARGO_PKG_VERSION"),"startedAt":started_at,"pid":std::process::id()})).unwrap()).map_err(|e|e.to_string())?;
    *session = Session { marker: Some(path.into()), previous, started_at };
    Ok(())
}

pub(crate) fn end_session() {
    let mut session = SESSION.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(path) = session.marker.take() {
        if let Err(error) = fs::remove_file(path) { crate::startup_log::record(&format!("Cannot clear diagnostics session: {error}")); }
    }
}

pub(crate) fn redact(text: &str) -> String {
    static RULES: OnceLock<(Regex, Regex, Regex, Regex)> = OnceLock::new();
    let (secret, url, windows_path, private_path) = RULES.get_or_init(|| (
        Regex::new(r"(?i)authorization|bearer\s|cookie|password|passwd|api[_ -]?key|access[_ -]?token|refresh[_ -]?token|secret|session[_ -]?id|credential").unwrap(),
        Regex::new(r#"(?i)\b(?:https?|file|ftp|folia-mod)://[^\s<>\"']+"#).unwrap(),
        Regex::new(r#"(?i)\b[a-z]:[\\/][^\r\n\"<>|]*|\\\\[^\s\"<>]+"#).unwrap(),
        Regex::new(r#"/(?:Users|home|tmp|var/folders)/[^\r\n\"<>]*"#).unwrap(),
    ));
    text.lines().map(|line| {
        if secret.is_match(line) { return "[redacted sensitive line]".to_owned(); }
        let line = url.replace_all(line, "[URL]");
        let line = windows_path.replace_all(&line, "[PATH]");
        private_path.replace_all(&line, "[PATH]").into_owned()
    }).collect::<Vec<_>>().join("\n")
}

fn bounded(text: &str, bytes: usize) -> String {
    let mut end = text.len().min(bytes);
    while !text.is_char_boundary(end) { end -= 1; }
    text[..end].to_owned()
}

fn tail(path: &Path) -> Result<String, std::io::Error> {
    let mut file = fs::File::open(path)?;
    let length = file.metadata()?.len();
    file.seek(SeekFrom::Start(length.saturating_sub(LOG_TAIL)))?;
    let mut bytes = Vec::new();
    file.take(LOG_TAIL).read_to_end(&mut bytes)?;
    Ok(bounded(&redact(&String::from_utf8_lossy(&bytes)),128 * 1024))
}

fn snapshot(app: Option<&tauri::AppHandle>) -> Value {
    let session = SESSION.lock().unwrap_or_else(|e|e.into_inner());
    let session = json!({"startedAt":session.started_at,"previousAbnormalExit":session.previous.is_some()});
    let mut logs = Vec::new();
    if let Some(log) = crate::startup_log::log_path() {
        for (source, path) in [("startup",log.to_owned()),("startup.previous",log.with_extension("previous.log"))] {
            match tail(&path) {
                Ok(text) => logs.push(json!({"source":source,"text":text})),
                Err(e) if e.kind() == std::io::ErrorKind::NotFound => {},
                Err(_) => logs.push(json!({"source":source,"text":"[log unavailable]"})),
            }
        }
    }
    let mut components = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        if let Some(root) = exe.parent() {
            for (name, path) in [("music-platforms","music-platforms"),("folia-overlay","folia-overlay"),("pv-overlay","pv-overlay"),("Remix","Remix.dll")] {
                components.push(json!({"name":name,"present":root.join(path).exists()}));
            }
        }
    }
    let mut outputs = json!({});
    if let Some(state) = app.and_then(|app|app.try_state::<crate::AppState>()) {
        if let Some(conn) = state.db.try_lock() {
            if let Some(settings) = crate::db::get_setting(&conn,"obs_lyrics_settings").and_then(|s|serde_json::from_str::<Value>(&s).ok()) {
                for key in ["enabled","mode","spoutEnabled","windowEnabled","sceneMode"] {
                    if let Some(value) = settings.get(key).filter(|v|v.is_boolean() || (key=="mode" && v.as_str().is_some_and(|s|s.len()<=100 && s.chars().all(|c|c.is_alphanumeric() || "-_:".contains(c))))) {
                        outputs[key] = value.clone();
                    }
                }
            }
        }
    }
    json!({"schemaVersion":1,"createdAt":now(),"app":{"version":env!("CARGO_PKG_VERSION"),"debug":cfg!(debug_assertions)},
        "system":{"os":std::env::consts::OS,"architecture":std::env::consts::ARCH},"session":session,
        "components":components,"outputs":outputs,"logs":logs,"uiErrors":ERRORS.lock().unwrap_or_else(|e|e.into_inner()).iter().cloned().collect::<Vec<_>>()})
}

#[tauri::command]
pub fn get_diagnostics_status() -> Value {
    let session = SESSION.lock().unwrap_or_else(|e|e.into_inner());
    json!({"previousAbnormalExit":session.previous.is_some(),"previousVersion":session.previous.as_ref().and_then(|v|v["appVersion"].as_str()).map(redact)})
}

#[tauri::command]
pub fn dismiss_diagnostics_recovery() { SESSION.lock().unwrap_or_else(|e|e.into_inner()).previous = None; }

#[tauri::command]
pub fn record_ui_error(message: String, source: String) {
    let mut errors = ERRORS.lock().unwrap_or_else(|e|e.into_inner());
    if errors.len() == MAX_ERRORS { errors.pop_front(); }
    errors.push_back(json!({"message":bounded(&redact(&bounded(&message,8192)),2048),"source":bounded(&redact(&bounded(&source,1024)),256)}));
}

fn write_report(path: &Path, report: &Value) -> Result<(), String> {
    let content = serde_json::to_vec_pretty(report).map_err(|e|e.to_string())?;
    if content.len() > 768 * 1024 { return Err("诊断内容过大，请先重启播放器再导出".into()); }
    fs::write(path, content).map_err(|e|format!("无法导出诊断：{e}"))
}

pub(crate) fn export_startup_failure() -> Result<PathBuf, String> {
    let log = crate::startup_log::log_path().ok_or("无法访问诊断目录")?;
    let path = log.with_file_name(format!("diagnostics-{}.json", now()));
    write_report(&path, &snapshot(None))?;
    Ok(path)
}

#[tauri::command]
pub async fn export_diagnostics(app: tauri::AppHandle, path: String) -> Result<(), String> {
    tauri::async_runtime::spawn_blocking(move || write_report(Path::new(&path), &snapshot(Some(&app))))
        .await.map_err(|e|e.to_string())?
}

fn feedback_body(kind: &str, description: &str, contact: &str, collect: impl FnOnce() -> Value) -> Result<Value, String> {
    if !matches!(kind,"bug"|"suggestion") { return Err("请选择问题反馈或意见建议".into()); }
    if !(10..=6000).contains(&description.trim().chars().count()) { return Err("请填写 10 至 6000 字的问题描述".into()); }
    if contact.chars().count() > 200 { return Err("联系方式不能超过 200 字".into()); }
    let mut body = json!({"type":kind,"description":description.trim(),"contact":contact.trim(),"appVersion":env!("CARGO_PKG_VERSION")});
    if kind == "bug" { body["diagnostics"] = collect(); }
    Ok(body)
}

#[tauri::command]
pub async fn submit_feedback(app: tauri::AppHandle, kind: String, description: String, contact: String) -> Result<Value,String> {
    tauri::async_runtime::spawn_blocking(move || {
        let body = feedback_body(&kind,&description,&contact,||snapshot(Some(&app)))?;
        let value = crate::user_account::request("POST","/api/feedback",None,Some(body))?;
        if value["status"] != "received" || !value["id"].is_u64() { return Err("服务器未确认收到反馈，请稍后重试".into()); }
        Ok(value)
    }).await.map_err(|e|e.to_string())?
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exported_logs_remove_secrets_and_private_paths() {
        let text = redact("Authorization: Bearer sample-key\ncookie=login\napi_key=private\nGET https://name:pass@server.test/a?q=private\nfailed C:\\Users\\Alice\\song.mp3\nfile /home/alice/song.mp3\nrenderer unavailable");
        for private in ["sample-key","login","private","Alice","alice","server.test","song.mp3","name:pass"] { assert!(!text.contains(private),"{private}"); }
        assert!(text.contains("renderer unavailable"));
    }
    #[test]
    fn suggestions_never_collect_diagnostics_but_bugs_require_them() {
        let body = feedback_body("suggestion","建议增加一个新的歌词布局功能","",||panic!("suggestions must not read local logs")).unwrap();
        assert!(body.get("diagnostics").is_none());
        assert_eq!(feedback_body("bug","打开歌词设置之后就会发生崩溃","",||json!({"schemaVersion":1})).unwrap()["diagnostics"]["schemaVersion"],1);
        assert!(feedback_body("bad","0123456789","",||Value::Null).is_err());
    }
    #[test]
    fn log_export_reads_only_a_bounded_tail() {
        let path = std::env::temp_dir().join(format!("diagnostics-{}.log",rand::random::<u128>()));
        fs::write(&path,vec![b'x';LOG_TAIL as usize*2]).unwrap();
        assert_eq!(tail(&path).unwrap().len(),LOG_TAIL as usize);
        fs::remove_file(path).unwrap();
    }
    #[test]
    fn error_queue_is_bounded_and_redacted() {
        for _ in 0..MAX_ERRORS+5 { record_ui_error("cookie=private".into(),"https://private.test".into()); }
        let errors = ERRORS.lock().unwrap();
        assert_eq!(errors.len(),MAX_ERRORS);
        assert!(!serde_json::to_string(&*errors).unwrap().contains("private"));
    }
    #[test]
    fn recovery_remembers_abnormal_exit_without_replacing_the_active_session() {
        let root = std::env::temp_dir().join(format!("diagnostics-session-{}",rand::random::<u128>()));
        fs::create_dir_all(&root).unwrap();
        let path = root.join("active.json");
        fs::write(&path,r#"{"appVersion":"1.2.18","startedAt":1,"pid":123}"#).unwrap();
        let mut session = Session::default();
        start_marker(&mut session,&path).unwrap();
        assert_eq!(session.previous.as_ref().unwrap()["startedAt"],1);
        let marker = fs::read(&path).unwrap();
        start_marker(&mut session,&root.join("another.json")).unwrap();
        assert_eq!(fs::read(&path).unwrap(),marker);
        assert!(!root.join("another.json").exists());
        fs::remove_file(&path).unwrap();
        let mut clean = Session::default();
        start_marker(&mut clean,&path).unwrap();
        assert!(clean.previous.is_none());
        fs::remove_dir_all(root).unwrap();
    }
}
