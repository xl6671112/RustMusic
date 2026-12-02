//! Manage top-level lyric windows and Spout outputs rendered by the player executable.
use serde_json::{json, Value};
use std::{collections::HashMap, io::{BufRead, BufReader, Write}, process::{Command, Stdio}, sync::{mpsc, Mutex, OnceLock}, time::{Duration, Instant}};
use tauri::{AppHandle, Emitter, Listener, Manager};

struct Process { pid: u32, input: Option<std::process::ChildStdin>, window_open: bool, spout_enabled: bool, visible: bool, ready: bool, suspended: bool, title: String, geometry: Value, spout_reply: Option<mpsc::Sender<Result<(), String>>> }
static PROCESSES: OnceLock<Mutex<HashMap<String, Process>>> = OnceLock::new();
static SONG_REFRESH_LISTENER: OnceLock<()> = OnceLock::new();
fn processes() -> &'static Mutex<HashMap<String, Process>> { PROCESSES.get_or_init(Default::default) }

fn watch_song_changes(app: &AppHandle) {
    SONG_REFRESH_LISTENER.get_or_init(|| {
        let engine = app.state::<crate::AppState>().engine.clone();
        let sequence = std::sync::atomic::AtomicU64::new(engine.lyrics_playback_sequence());
        let app = app.clone();
        let event_app = app.clone();
        app.listen("player://lyrics-playback", move |_| {
            let next = engine.lyrics_playback_sequence();
            if next <= sequence.fetch_max(next, std::sync::atomic::Ordering::Relaxed) { return; }
            let Ok(mut processes) = processes().lock() else { return };
            for (id, process) in processes.iter_mut().filter(|(_, process)| process.ready && process.spout_enabled && !process.suspended) {
                if let Some(input) = process.input.as_mut() {
                    if let Err(error) = writeln!(input, "{}", json!({"command":"spout-refresh","sequence":next})).and_then(|_| input.flush()) {
                        let mut value = state(id, process);
                        value["error"] = json!(format!("Spout 切歌刷新失败：{error}"));
                        let _ = event_app.emit_to("main", "obs-lyrics-output-state", value);
                    }
                }
            }
        });
    });
}

fn send(id: &str, command: Value) -> Result<(), String> {
    let mut processes = processes().lock().map_err(|e| e.to_string())?;
    let process = processes.get_mut(id).ok_or("请先创建透明窗口")?;
    let input = process.input.as_mut().ok_or("窗口正在休眠，请重新显示")?;
    writeln!(input, "{command}").and_then(|_| input.flush()).map_err(|e| e.to_string())
}
fn state(id: &str, process: &Process) -> Value {
    json!({"id":id,"windowOpen":process.window_open,"open":process.window_open,"visible":process.visible,"spoutEnabled":process.spout_enabled,"spoutName":format!("RustMusic-Lyrics-{id}"),"running":process.input.is_some() && !process.suspended})
}
fn closed_state(id: &str) -> Value {
    json!({"id":id,"open":false,"windowOpen":false,"visible":false,"spoutEnabled":false,"spoutName":format!("RustMusic-Lyrics-{id}"),"running":false})
}
fn emit(app: &AppHandle, id: &str, process: &Process) {
    let value = state(id, process);
    let _ = app.emit_to("main", "obs-lyrics-output-state", &value);
    let _ = app.emit_to("main", "obs-lyrics-canvas-window", value);
}
pub fn outputs() -> Result<Vec<Value>, String> {
    Ok(processes().lock().map_err(|e| e.to_string())?.iter().filter(|(_, process)| process.ready).map(|(id, process)| state(id, process)).collect())
}
pub fn windows() -> Result<Vec<Value>, String> {
    Ok(outputs()?.into_iter().filter(|output| output["windowOpen"] == true).collect())
}
pub fn close_all_output(app: &AppHandle, id: &str) -> Result<(), String> {
    if let Some(mut process) = processes().lock().map_err(|e| e.to_string())?.remove(id) {
        if let Some(input) = process.input.as_mut() { let _ = writeln!(input, "{}", json!({"command":"close"})); }
    }
    let value = closed_state(id);
    app.emit_to("main", "obs-lyrics-output-state", &value).map_err(|e| e.to_string())?;
    app.emit_to("main", "obs-lyrics-canvas-window", value).map_err(|e| e.to_string())
}
pub fn close(app: &AppHandle, id: &str) -> Result<(), String> {
    let mut processes = processes().lock().map_err(|e| e.to_string())?;
    let Some(process) = processes.get_mut(id) else { return Ok(()) };
    if !process.spout_enabled { drop(processes); return close_all_output(app, id); }
    if let Some(input) = process.input.as_mut() {
        writeln!(input, "{}", json!({"command":"window","enabled":false})).and_then(|_| input.flush()).map_err(|e| e.to_string())?;
    }
    process.window_open = false; process.visible = false;
    emit(app, id, process);
    Ok(())
}
pub async fn visibility(app: AppHandle, id: String, visible: bool) -> Result<(), String> {
    if visible {
        let (title, window_open, spout_enabled, geometry, running) = {
            let processes = processes().lock().map_err(|e| e.to_string())?;
            let process = processes.get(&id).ok_or("请先创建歌词输出")?;
            if process.suspended && process.input.is_some() { return Err("窗口正在回收内存，请稍后重新显示".to_owned()); }
            (process.title.clone(), process.window_open, process.spout_enabled, process.geometry.clone(), process.input.is_some())
        };
        if running { return send(&id, json!({"command":"visible","visible":true})); }
        start(app, id, title, geometry, window_open, spout_enabled).await
    } else {
        let pid = {
            let mut processes = processes().lock().map_err(|e| e.to_string())?;
            let process = processes.get_mut(&id).ok_or("请先创建透明窗口")?;
            if process.input.is_none() { return Ok(()); }
            process.suspended = true;
            let input = process.input.as_mut().unwrap();
            if let Err(error) = writeln!(input, "{}", json!({"command":"hibernate"})).and_then(|_| input.flush()) {
                process.suspended = false;
                return Err(error.to_string());
            }
            process.pid
        };
        tauri::async_runtime::spawn_blocking(move || {
            let started = Instant::now();
            loop {
                let processes = processes().lock().map_err(|e| e.to_string())?;
                if !processes.get(&id).is_some_and(|process| process.pid == pid && process.input.is_some()) { return Ok(()); }
                drop(processes);
                if started.elapsed() > Duration::from_secs(15) { return Err("窗口内存尚未释放，请稍后重试".to_owned()); }
                std::thread::sleep(Duration::from_millis(25));
            }
        }).await.map_err(|e| e.to_string())?
    }
}
pub fn title(id: &str, title: &str) -> Result<(), String> {
    let running = {
        let mut processes = processes().lock().map_err(|e| e.to_string())?;
        let process = processes.get_mut(id).ok_or("请先创建透明窗口")?;
        process.title = title.to_owned();
        process.input.is_some()
    };
    if running { send(id, json!({"command":"title","title":title})) } else { Ok(()) }
}

pub async fn open(app: AppHandle, id: String, title: String) -> Result<(), String> {
    let (running, geometry, spout_enabled) = {
        let processes = processes().lock().map_err(|e| e.to_string())?;
        if processes.get(&id).is_some_and(|process| process.suspended && process.input.is_some()) { return Err("窗口正在回收内存，请稍后重新显示".to_owned()); }
        processes.get(&id).map(|process| (process.input.is_some(), process.geometry.clone(), process.spout_enabled)).unwrap_or((false, Value::Null, false))
    };
    if running { return send(&id, json!({"command":"window","enabled":true})); }
    start(app, id, title, geometry, true, spout_enabled).await
}
pub async fn set_spout(app: AppHandle, id: String, title: String, enabled: bool) -> Result<(), String> {
    let reply = {
        let mut processes = processes().lock().map_err(|e| e.to_string())?;
        if let Some(process) = processes.get_mut(&id) {
            if process.suspended && process.input.is_some() { return Err("窗口正在回收内存，请稍后重试".to_owned()); }
            if !enabled && !process.window_open { drop(processes); return close_all_output(&app, &id); }
            if let Some(input) = process.input.as_mut() {
                if process.spout_reply.is_some() { return Err("Spout 输出正在切换，请稍后重试".to_owned()); }
                writeln!(input, "{}", json!({"command":"spout","enabled":enabled})).and_then(|_| input.flush()).map_err(|e| e.to_string())?;
                let (tx, rx) = mpsc::channel();
                process.spout_reply = Some(tx);
                Some(rx)
            } else {
                process.spout_enabled = enabled;
                emit(&app, &id, process);
                return Ok(());
            }
        } else { None }
    };
    if let Some(reply) = reply {
        let result = tauri::async_runtime::spawn_blocking(move || reply.recv_timeout(Duration::from_secs(10)).map_err(|_| "Spout 输出切换超时".to_owned())?).await.map_err(|e| e.to_string())?;
        if result.is_err() {
            if let Some(process) = processes().lock().map_err(|e| e.to_string())?.get_mut(&id) { process.spout_reply = None; }
        }
        return result;
    }
    if !enabled { return Ok(()); }
    start(app, id, title, Value::Null, false, true).await
}
async fn start(app: AppHandle, id: String, title: String, geometry: Value, window_open: bool, spout_enabled: bool) -> Result<(), String> {
    watch_song_changes(&app);
    let executable = std::env::current_exe().map_err(|e| e.to_string())?;
    let options = json!({"window":window_open,"spout":spout_enabled,"playbackSequence":app.state::<crate::AppState>().engine.lyrics_playback_sequence()});
    let mut child = Command::new(executable)
        .args(["--lyrics-capture", &id, &title, &geometry.to_string(), &options.to_string()]).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null())
        .spawn().map_err(|e| format!("无法创建游戏采集窗口：{e}"))?;
    let pid = child.id();
    let input = child.stdin.take().ok_or("无法连接歌词窗口")?;
    let output = child.stdout.take().ok_or("无法读取歌词窗口状态")?;
    processes().lock().map_err(|e| e.to_string())?.insert(id.clone(), Process { pid, input: Some(input), window_open, spout_enabled, visible: false, ready: false, suspended: false, title, geometry, spout_reply: None });
    let (ready_tx, ready_rx) = mpsc::channel();
    let watched_id = id.clone();
    let error_app = app.clone();
    std::thread::spawn(move || {
        for line in BufReader::new(output).lines().map_while(Result::ok) {
            let Ok(message) = serde_json::from_str::<Value>(&line) else { continue };
            let Ok(mut processes) = processes().lock() else { break };
            let Some(process) = processes.get_mut(&watched_id).filter(|process| process.pid == pid) else { continue };
            if message["geometry"].is_object() {
                process.geometry = message["geometry"].clone();
            }
            if let Some(error) = message["error"].as_str() {
                process.suspended = false;
                let _ = ready_tx.send(Err(error.to_owned()));
                let _ = app.emit_to("main", "obs-lyrics-canvas-window", json!({"id":watched_id,"open":false,"visible":false,"error":error}));
            }
            if let Some(enabled) = message["windowOpen"].as_bool() { process.window_open = enabled; }
            if let Some(enabled) = message["spoutEnabled"].as_bool() {
                process.spout_enabled = enabled;
                if let Some(reply) = process.spout_reply.take() {
                    let result = message["spoutError"].as_str().map(|error| Err(error.to_owned())).unwrap_or(Ok(()));
                    let _ = reply.send(result);
                }
            }
            if let Some(visible) = message["visible"].as_bool() {
                process.visible = visible; process.ready = true;
                emit(&app, &watched_id, process);
                let _ = ready_tx.send(Ok(()));
            } else if process.ready {
                emit(&app, &watched_id, process);
            }
        }
        let _ = child.wait();
        if let Ok(mut processes) = processes().lock() {
            if let Some(process) = processes.get_mut(&watched_id).filter(|process| process.pid == pid) {
                if process.suspended {
                    process.input = None; process.pid = 0; process.visible = false; process.ready = true;
                    if let Some(reply) = process.spout_reply.take() { let _ = reply.send(Err("歌词输出已休眠".to_owned())); }
                    emit(&app, &watched_id, process);
                } else {
                    processes.remove(&watched_id);
                    let value = closed_state(&watched_id);
                    let _ = app.emit_to("main", "obs-lyrics-output-state", &value);
                    let _ = app.emit_to("main", "obs-lyrics-canvas-window", value);
                }
            }
        }
        let _ = ready_tx.send(Err("游戏采集窗口已退出".to_owned()));
    });
    let result = tauri::async_runtime::spawn_blocking(move || ready_rx.recv_timeout(Duration::from_secs(25)).map_err(|_| "游戏采集窗口启动超时".to_owned())?).await.map_err(|e| e.to_string())?;
    if result.is_err() {
        let mut processes = processes().lock().map_err(|e| e.to_string())?;
        if processes.get(&id).is_some_and(|process| process.pid == pid) {
            processes.remove(&id);
            let value = closed_state(&id);
            let _ = error_app.emit_to("main", "obs-lyrics-output-state", &value);
            let _ = error_app.emit_to("main", "obs-lyrics-canvas-window", value);
        }
    }
    result
}

