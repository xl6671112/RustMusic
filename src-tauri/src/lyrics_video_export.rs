//! Isolated, fixed-song lyric export; playback and live canvas settings stay independent.
use crate::AppState;
use crate::lyrics_video_options::{same_file, VideoOptions};
use serde_json::{json, Value};
use std::{fs, io::{BufRead, BufReader, Write}, net::TcpStream, path::PathBuf, process::{Command, Stdio}, sync::{Arc, Mutex, OnceLock, atomic::{AtomicBool, Ordering}}, time::{Duration, Instant}};
use tauri::{AppHandle, Manager};

struct Export {
    id: String,
    snapshot: Value,
    started: Mutex<Option<Instant>>,
    ready: AtomicBool,
    cancel: AtomicBool,
    status: Mutex<Value>,
}
static EXPORT: OnceLock<Mutex<Option<Arc<Export>>>> = OnceLock::new();
fn slot() -> &'static Mutex<Option<Arc<Export>>> { EXPORT.get_or_init(Default::default) }
fn stop_renderer(child: &mut std::process::Child) {
    #[cfg(windows)] {
        use std::os::windows::process::CommandExt;
        // Also stop this export's encoder and isolated WebView if the renderer is stuck.
        let _ = Command::new("taskkill.exe").args(["/PID", &child.id().to_string(), "/T", "/F"]).creation_flags(0x08000000).stdout(Stdio::null()).stderr(Stdio::null()).status();
    }
    let _ = child.kill();
    let _ = child.wait();
}
fn status(job: &Export, phase: &str, progress: f64, error: Option<String>) {
    if let Ok(mut status) = job.status.lock() {
        status["phase"] = json!(phase);
        status["progress"] = json!(progress);
        status["error"] = json!(error);
    }
}
fn transparent_settings(mut settings: Value) -> Value {
    for (key, value) in [("pv", json!({"background":false})), ("jizura", json!({"transparent":true})), ("foliaAppearance", json!({"showOriginalBackground":false,"backgroundColor":"transparent"}))] {
        if !settings[key].is_object() { settings[key] = json!({}); }
        for (name, value) in value.as_object().unwrap() { settings[key][name] = value.clone(); }
    }
    settings
}
fn export_settings(settings: Value, width: u32, height: u32) -> Value {
    let mut settings = transparent_settings(settings);
    settings["canvasOrientation"] = json!(if width >= height { "landscape" } else { "portrait" });
    settings["jizura"]["project"]["aspect"] = json!(if width == height { "1:1" } else if width > height { "16:9" } else { "9:16" });
    settings
}
fn finalize(job: &Export, result: Result<(), String>, temporary: &std::path::Path, output: &std::path::Path) {
    if result.is_ok() && !job.cancel.load(Ordering::SeqCst) {
        match fs::rename(temporary, output) {
            Ok(()) => status(job, "completed", 1.0, None),
            Err(error) => { let _ = fs::remove_file(temporary); status(job, "failed", 0.0, Some(format!("无法保存导出视频：{error}"))); }
        }
    } else {
        let _ = fs::remove_file(temporary);
        if job.cancel.load(Ordering::SeqCst) { status(job, "cancelled", 0.0, None); }
        else { status(job, "failed", 0.0, result.err()); }
    }
}

#[tauri::command]
pub fn lyrics_video_export_status() -> Result<Value, String> {
    let current = slot().lock().map_err(|error| error.to_string())?;
    current.as_ref().map(|job| job.status.lock().map(|value| value.clone()).map_err(|error| error.to_string())).unwrap_or(Ok(Value::Null))
}

#[tauri::command]
pub fn cancel_lyrics_video_export(id: String) -> Result<(), String> {
    let current = slot().lock().map_err(|error| error.to_string())?;
    let job = current.as_ref().filter(|job| job.id == id).ok_or("导出任务已结束")?;
    job.cancel.store(true, Ordering::SeqCst);
    Ok(())
}

#[tauri::command]
pub fn start_lyrics_video_export(app: AppHandle, path: String, settings: Value, width: u32, height: u32, include_audio: bool, format: Option<String>, background: Option<Value>) -> Result<Value, String> {
    if !cfg!(windows) { return Err("歌词视频导出暂仅支持 Windows".into()); }
    if !matches!((width, height), (1280,720) | (1920,1080) | (720,1280) | (1080,1920) | (720,720) | (1080,1080)) { return Err("请选择 720p 或 1080p 画幅".into()); }
    crate::obs_lyrics::validate_obs_lyrics_template(settings.clone())?;
    let video = VideoOptions::parse(format.as_deref(), background.as_ref())?;
    let output = PathBuf::from(path);
    video.validate_output(&output)?;
    let parent = output.parent().filter(|parent| parent.is_dir()).ok_or("保存目录不存在")?;
    let executable = std::env::current_exe().map_err(|error| error.to_string())?;
    let root = executable.parent().ok_or("播放器目录无效")?;
    let ffmpeg = [root.join("ai/ffmpeg/ffmpeg.exe"), PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("../_tools/ai-slim-runtime/ffmpeg/ffmpeg.exe")]
        .into_iter().find(|path| path.is_file()).ok_or("缺少播放器视频编码依赖，请重新安装完整播放器")?;
    let state = app.state::<AppState>();
    let current = state.engine.current.read().clone().ok_or("请先选择一首有歌词的歌曲")?;
    if same_file(&output, std::path::Path::new(&current.path)) { return Err("导出视频不能覆盖当前歌曲文件".into()); }
    let audio = if include_audio { Some(fs::File::open(&current.path).map_err(|_| "歌曲音频尚未完整缓存，请等待下载完成后导出，或取消包含音频")?) } else { None };
    let key = format!("{}:{}", current.kind, current.id.map(|id| id.to_string()).or_else(|| current.nid.map(|id| id.to_string())).or(current.qid).or(current.kgid).unwrap_or_else(|| current.path.clone()));
    let duration = state.engine.dur_ms.load(Ordering::Relaxed);
    if !(1..=7_200_000).contains(&duration) { return Err("导出歌曲时长须在 2 小时以内".into()) }
    let mut snapshot = crate::obs_lyrics::video_snapshot()?;
    if snapshot["trackKey"].as_str() != Some(key.as_str()) || !snapshot["lyrics"]["lines"].as_array().is_some_and(|lines| lines.iter().any(|line| line["text"].as_str().is_some_and(|text| !text.trim().is_empty()))) {
        return Err("当前歌曲的歌词尚未加载完成".into());
    }
    snapshot["settings"] = export_settings(settings, width, height);
    snapshot["videoExport"] = json!(true);
    snapshot["exportSize"] = json!({"width":width,"height":height});
    snapshot["durationMs"] = json!(duration);
    snapshot["audioSpectrum"] = json!([]);
    snapshot["canvasEnabled"] = json!(true);
    snapshot["playbackRate"] = json!(1);
    let mut current_export = slot().lock().map_err(|error| error.to_string())?;
    if current_export.as_ref().is_some_and(|job| job.status.lock().map(|status| matches!(status["phase"].as_str(), Some("preparing" | "exporting"))).unwrap_or(true)) { return Err("已有歌词视频正在导出".into()) }
    let id = format!("{:032x}", rand::random::<u128>());
    let temporary = parent.join(format!(".rustmusic-{id}.part.{}", video.format.extension()));
    let audio_path = parent.join(format!(".rustmusic-{id}.audio"));
    fs::OpenOptions::new().write(true).create_new(true).open(&temporary).map_err(|error| format!("无法写入保存目录：{error}"))?;
    let job = Arc::new(Export { id: id.clone(), snapshot, started: Mutex::new(None), ready: AtomicBool::new(false), cancel: AtomicBool::new(false), status: Mutex::new(json!({"id":id,"phase":"preparing","progress":0,"path":output,"error":null})) });
    *current_export = Some(job.clone());
    std::thread::spawn(move || {
        let result = (|| {
            // A private audio snapshot survives playback changes and cache eviction.
            if let Some(mut audio) = audio {
                let mut copy = fs::OpenOptions::new().write(true).create_new(true).open(&audio_path).map_err(|error| error.to_string())?;
                std::io::copy(&mut audio, &mut copy).map_err(|error| format!("无法保存歌曲音频快照：{error}"))?;
            }
            run(&job, executable, ffmpeg, &temporary, width, height, duration, audio_path.is_file().then_some(audio_path.as_path()), &video)
        })();
        let _ = fs::remove_file(audio_path);
        finalize(&job, result, &temporary, &output);
    });
    Ok(json!({"id":id}))
}

fn run(job: &Arc<Export>, executable: PathBuf, ffmpeg: PathBuf, temporary: &std::path::Path, width: u32, height: u32, duration: u64, audio: Option<&std::path::Path>, video: &VideoOptions) -> Result<(), String> {
    let mut options = json!({"url":format!("http://127.0.0.1:17842/video-export/{}/page",job.id),"output":temporary,"ffmpeg":ffmpeg,"width":width,"height":height,"durationMs":duration,"audio":audio});
    let video = video.as_json();
    options["format"] = video["format"].clone();
    options["background"] = video["background"].clone();
    let mut command = Command::new(executable);
    #[cfg(windows)] { use std::os::windows::process::CommandExt; command.creation_flags(0x08000000); }
    let mut child = command.args(["--lyrics-video-export", &options.to_string()]).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null()).spawn().map_err(|error| format!("无法启动歌词导出：{error}"))?;
    let mut input = child.stdin.take();
    let output = child.stdout.take().ok_or("导出进程没有输出通道")?;
    let watching = job.clone();
    let reader = std::thread::spawn(move || {
        let mut finished = false;
        let mut failure = None;
        for line in BufReader::new(output).lines().map_while(Result::ok) {
            let Ok(message) = serde_json::from_str::<Value>(&line) else { continue };
            if let Some(error) = message["error"].as_str() { failure = Some(error.to_owned()); }
            if let Some(progress) = message["progress"].as_f64() { status(&watching, "exporting", progress.clamp(0.0, 0.999), None); }
            if message["completed"] == true { finished = true; }
        }
        (finished, failure)
    });
    let started = Instant::now();
    let mut cancel_sent = None;
    let result = loop {
        if job.cancel.load(Ordering::SeqCst) && cancel_sent.is_none() {
            if let Some(input) = input.as_mut() { let _ = writeln!(input, "cancel"); let _ = input.flush(); }
            cancel_sent = Some(Instant::now());
        }
        if cancel_sent.is_some_and(|sent| sent.elapsed() > Duration::from_secs(10)) { stop_renderer(&mut child); break Err("导出已取消".into()); }
        if started.elapsed() > Duration::from_millis(duration + 120_000) { stop_renderer(&mut child); break Err("导出超时，请降低分辨率后重试".into()); }
        match child.try_wait() {
            Ok(Some(exit)) => break if exit.success() { Ok(()) } else { Err("歌词视频编码失败".into()) },
            Ok(None) => std::thread::sleep(Duration::from_millis(100)),
            Err(error) => { stop_renderer(&mut child); break Err(error.to_string()); }
        }
    };
    drop(input);
    let (finished, failure) = reader.join().map_err(|_| "导出状态读取失败")?;
    if let Some(error) = failure { return Err(error); }
    result?;
    if !finished { return Err("导出未完成，已保留原有文件".into()); }
    Ok(())
}

pub(crate) fn serve(stream: &mut TcpStream, path: &str) -> bool {
    let Some(rest) = path.strip_prefix("/video-export/") else { return false };
    let Some((id, action)) = rest.split_once('/') else { return false };
    let job = slot().lock().ok().and_then(|slot| slot.as_ref().filter(|job| job.id == id).cloned());
    let Some(job) = job else { let _ = write!(stream,"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"); return true };
    let (mime, body) = match action {
        "page" => {
            let page = crate::obs_lyrics::lyrics_page_for_settings(&job.snapshot["settings"]);
            let script = format!(r#"<script>(()=>{{const fetchOriginal=window.fetch.bind(window);window.fetch=(input,options)=>{{const url=new URL(typeof input==='string'?input:input.url,location.href);return fetchOriginal(url.origin===location.origin&&url.pathname==='/state'?'/video-export/{id}/state':input,options)}};let sent=false;const ready=()=>{{if(!sent){{sent=true;document.fonts.ready.then(()=>fetchOriginal('/video-export/{id}/ready'))}}}};addEventListener('rustmusic-workshop-rendered',ready,{{once:true}});addEventListener('load',()=>{{if(!document.getElementById('workshop')||document.documentElement.dataset.workshopReady==='true')ready()}})}})();</script><style>html,body{{background:transparent!important}}[data-folia-original-background]{{display:none!important}}</style>"#);
            ("text/html; charset=utf-8", page.replacen("<head>", &format!("<head>{script}"), 1))
        }
        "ready" => { job.ready.store(true, Ordering::SeqCst); ("application/json", "true".into()) }
        "status" => ("application/json", json!({"ready":job.ready.load(Ordering::SeqCst)}).to_string()),
        "start" => { if let Ok(mut started) = job.started.lock() { if started.is_none() { *started = Some(Instant::now()); } } ("application/json", "true".into()) }
        "state" => {
            let mut snapshot = job.snapshot.clone();
            let elapsed = job.started.lock().ok().and_then(|started| started.map(|instant| instant.elapsed().as_millis() as u64));
            snapshot["positionMs"] = json!(elapsed.unwrap_or(0).min(snapshot["durationMs"].as_u64().unwrap_or(0)));
            snapshot["playing"] = json!(elapsed.is_some());
            ("application/json", snapshot.to_string())
        }
        _ => { let _ = write!(stream,"HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"); return true; }
    };
    let _ = write!(stream,"HTTP/1.1 200 OK\r\nContent-Type: {mime}\r\nContent-Length: {}\r\nCache-Control: no-store\r\nConnection: close\r\n\r\n{body}",body.len());
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn transparent_export_preserves_style_but_removes_only_opaque_backgrounds() {
        let original = json!({"preset":"pv-tool","pv":{"template":"blueBold","palette":{"text":"#ff0044"},"background":true},"jizura":{"project":{"style":"noir"}},"foliaAppearance":{"fontSize":64,"showOriginalBackground":true}});
        let exported = transparent_settings(original.clone());
        assert_eq!(exported["pv"]["palette"], original["pv"]["palette"]);
        assert_eq!(exported["pv"]["background"], false);
        assert_eq!(exported["jizura"]["transparent"], true);
        assert_eq!(exported["jizura"]["project"], original["jizura"]["project"]);
        assert_eq!(exported["foliaAppearance"]["fontSize"], 64);
        assert_eq!(exported["foliaAppearance"]["showOriginalBackground"], false);
        assert_eq!(original["pv"]["background"], true, "export must not change the live lyric source");
    }
    #[test]
    fn output_dimensions_take_priority_without_mutating_saved_style() {
        let original = json!({"canvasOrientation":"landscape","jizura":{"project":{"aspect":"4:3","style":"noir"}}});
        let portrait = export_settings(original.clone(), 720, 1280);
        assert_eq!(portrait["canvasOrientation"], "portrait");
        assert_eq!(portrait["jizura"]["project"]["aspect"], "9:16");
        assert_eq!(portrait["jizura"]["project"]["style"], "noir");
        assert_eq!(export_settings(original.clone(), 720, 720)["jizura"]["project"]["aspect"], "1:1");
        assert_eq!(original["jizura"]["project"]["aspect"], "4:3");
    }
    #[test]
    fn cancelled_or_failed_exports_never_replace_the_existing_video() {
        let directory = std::env::temp_dir().join(format!("rustmusic-export-test-{:032x}", rand::random::<u128>()));
        fs::create_dir(&directory).unwrap();
        let output = directory.join("saved.mov");
        let temporary = directory.join("export.part.mov");
        let job = Export { id:"test".into(),snapshot:json!({}),started:Mutex::new(None),ready:AtomicBool::new(false),cancel:AtomicBool::new(false),status:Mutex::new(json!({})) };
        fs::write(&output, b"original").unwrap();
        for cancelled in [false,true] {
            fs::write(&temporary,b"incomplete").unwrap();
            job.cancel.store(cancelled,Ordering::SeqCst);
            finalize(&job,if cancelled { Ok(()) } else { Err("encoder failed".into()) },&temporary,&output);
            assert_eq!(fs::read(&output).unwrap(),b"original");
            assert!(!temporary.exists());
            assert_eq!(job.status.lock().unwrap()["phase"],if cancelled { "cancelled" } else { "failed" });
        }
        job.cancel.store(false,Ordering::SeqCst);
        fs::write(&temporary,b"complete").unwrap();
        finalize(&job,Ok(()),&temporary,&output);
        assert_eq!(fs::read(&output).unwrap(),b"complete");
        assert_eq!(job.status.lock().unwrap()["phase"],"completed");
        fs::remove_file(output).unwrap();
        fs::remove_dir(directory).unwrap();
    }
}
