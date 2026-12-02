//! Top-level lyric renderer; the player manages its control pipe.
use serde_json::{json, Value};
use std::{io::{BufRead, Write}, sync::{atomic::{AtomicBool, Ordering}, mpsc, Arc}, time::{Duration, Instant}};
use tauri::Manager;
use tauri::window::WindowBuilder;
#[path = "lyrics_capture_gpu.rs"]
mod gpu;
#[path = "lyrics_spout_refresh.rs"]
mod spout_refresh;

fn reply(message: Value) { println!("{message}"); let _ = std::io::stdout().flush(); }


pub fn run_if_requested() -> bool {
    let args: Vec<String> = std::env::args().collect();
    if args.get(1).map(String::as_str) != Some("--lyrics-capture") { return false; }
    let Some(id) = args.get(2).filter(|id| !id.is_empty() && id.len() <= 80 && id.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'-')).cloned() else { return true };
    let title = args.get(3).cloned().unwrap_or_else(|| "透明歌词 - 播放器".to_owned());
    let geometry = args.get(4).and_then(|value| serde_json::from_str(value).ok()).unwrap_or(Value::Null);
    let options = args.get(5).and_then(|value| serde_json::from_str::<Value>(value).ok()).unwrap_or(Value::Null);
    let path = if id == "primary" { "lyrics".to_owned() } else { format!("canvas/{id}") };
    let url = format!("http://127.0.0.1:17842/{path}");
    #[cfg(feature = "acceptance-tests")]
    let url = std::env::var("RUSTMUSIC_CAPTURE_SOURCE_URL").unwrap_or(url);
    run_source_with_outputs(url, title, geometry, options["window"].as_bool().unwrap_or(true), format!("RustMusic-Lyrics-{id}"), options["spout"].as_bool().unwrap_or(false), options["playbackSequence"].as_u64().unwrap_or(0));
    true
}

fn capture_title(title: &str) -> String {
    format!("{} - 请使用游戏捕捉", title.trim_end_matches(" - 请使用游戏捕捉"))
}

pub fn run_source_with_outputs(url: String, title: String, geometry: Value, initial_window: bool, sender_name: String, initial_spout: bool, initial_sequence: u64) {
    if let Err(error) = unsafe { windows::Win32::UI::Shell::SetCurrentProcessExplicitAppUserModelID(windows::core::w!("com.rustmusic.lyrics")) } {
        reply(json!({"error":format!("无法设置独立歌词窗口标识：{error}")}));
        return;
    }
    #[cfg(feature = "acceptance-tests")]
    let app_user_model_id = unsafe {
        match windows::Win32::UI::Shell::GetCurrentProcessExplicitAppUserModelID() {
            Ok(id) => {
                let value = id.to_string();
                windows::Win32::System::Com::CoTaskMemFree(Some(id.0.cast()));
                match value {
                    Ok(value) => value,
                    Err(error) => { reply(json!({"error":error.to_string()})); return; }
                }
            }
            Err(error) => { reply(json!({"error":error.to_string()})); return; }
        }
    };
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    let running = Arc::new(AtomicBool::new(true));
    let window_running = running.clone();
    let window_open = Arc::new(AtomicBool::new(initial_window));
    let spout_enabled = Arc::new(AtomicBool::new(initial_spout));
    let close_window_open = window_open.clone();
    let close_spout_enabled = spout_enabled.clone();
    let result = tauri::Builder::default().on_window_event(move |window, event| {
        if window.label() == "capture-output" {
            if let tauri::WindowEvent::CloseRequested { api, .. } = event {
                api.prevent_close();
                close_window_open.store(false, Ordering::SeqCst);
                let _ = window.hide();
                if close_spout_enabled.load(Ordering::SeqCst) {
                    reply(json!({"windowOpen":false,"visible":false}));
                } else { window_running.store(false, Ordering::SeqCst); }
            }
        }
    }).setup(move |app| {
        use sha2::Digest;
        let data = app.path().app_local_data_dir()?.join("lyrics-capture-webview").join(hex::encode(sha2::Sha256::digest(url.as_bytes())));
        let output = WindowBuilder::new(app, "capture-output").window_classname("RustMusicLyricsCapture").skip_taskbar(false)
            .title(capture_title(&title)).inner_size(960.0, 540.0).min_inner_size(320.0, 180.0)
            .visible(false).build()?;
        if let (Some(width), Some(height)) = (geometry["width"].as_u64(), geometry["height"].as_u64()) {
            output.set_size(tauri::PhysicalSize::new(width.clamp(320, 7680) as u32, height.clamp(180, 4320) as u32))?;
        }
        if let (Some(x), Some(y)) = (geometry["x"].as_i64(), geometry["y"].as_i64()) { output.set_position(tauri::PhysicalPosition::new(x as i32, y as i32))?; }
        let hwnd = output.hwnd()?.0 as isize;
        let visible = Arc::new(AtomicBool::new(initial_window));
        let input_output = output.clone();
        let input_visible = visible.clone();
        let input_running = running.clone();
        let input_window_open = window_open.clone();
        let (spout_tx, spout_rx) = mpsc::channel();
        std::thread::spawn(move || {
            for line in std::io::stdin().lock().lines().map_while(Result::ok) {
                let Ok(command) = serde_json::from_str::<Value>(&line) else { continue };
                let result = match command["command"].as_str() {
                    Some("close") => break,
                    Some("hibernate") => {
                        if let (Ok(size), Ok(position)) = (input_output.inner_size(), input_output.outer_position()) { reply(json!({"geometry":{"width":size.width,"height":size.height,"x":position.x,"y":position.y}})); }
                        let _ = input_output.hide();
                        break;
                    }
                    Some("visible") => {
                        let show = command["visible"] == true && input_window_open.load(Ordering::SeqCst);
                        let result = if show { input_output.unminimize().and_then(|_| input_output.show()) } else { input_output.hide() };
                        if result.is_ok() { input_visible.store(show, Ordering::SeqCst); reply(json!({"visible":show})); }
                        result
                    }
                    Some("window") => {
                        let enabled = command["enabled"] == true;
                        let result = if enabled { input_output.unminimize().and_then(|_| input_output.show()) } else { input_output.hide() };
                        if result.is_ok() {
                            input_window_open.store(enabled, Ordering::SeqCst);
                            input_visible.store(enabled, Ordering::SeqCst);
                            reply(json!({"windowOpen":enabled,"visible":enabled}));
                        }
                        result
                    }
                    Some("spout" | "spout-refresh") => {
                        if spout_tx.send(command).is_err() { break; }
                        continue;
                    }
                    Some("title") => input_output.set_title(&capture_title(command["title"].as_str().unwrap_or("透明歌词"))),
                    #[cfg(feature = "acceptance-tests")]
                    Some("minimize") => input_output.minimize(),
                    _ => continue,
                };
                if let Err(error) = result { reply(json!({"error":error.to_string()})); break; }
            }
            // Release the desktop input area before waiting for GPU/WebView cleanup.
            let _ = input_output.hide();
            input_running.store(false, Ordering::SeqCst);
        });
        let render_app = app.handle().clone();
        std::thread::spawn(move || {
            let render = || -> Result<(), String> {
                let _apartment = gpu::Apartment::new()?;
                let size = output.inner_size().map_err(|e| e.to_string())?;
                let mut surface = crate::lyrics_capture_d3d::CaptureSurface::new(hwnd, size.width, size.height)?;
                surface.set_spout_sender(initial_spout.then_some(sender_name.as_str()))?;
                let source = gpu::GpuSource::start(&render_app, hwnd, url, data, surface.capture_device()?, size.width, size.height)?;
                let mut dimensions = (size.width, size.height);
                let mut first = true;
                let started = Instant::now();
                let mut song_refresh = spout_refresh::SongRefresh::new(initial_sequence);
                #[cfg(feature = "acceptance-tests")]
                let mut diagnostic_frames = 0;
                #[cfg(feature = "acceptance-tests")]
                let mut performance_frames = Vec::new();
                #[cfg(feature = "acceptance-tests")]
                let performance_path = std::env::var_os("RUSTMUSIC_CAPTURE_PERFORMANCE_PATH");
                #[cfg(feature = "acceptance-tests")]
                let mut previous_frame = Instant::now();
                while running.load(Ordering::SeqCst) {
                    while let Ok(command) = spout_rx.try_recv() {
                        if command["command"] == "spout-refresh" {
                            if spout_enabled.load(Ordering::SeqCst) {
                                if let Some(sequence) = command["sequence"].as_u64() {
                                    if song_refresh.request(sequence, Instant::now()) {
                                        surface.set_spout_sender(None)?;
                                    }
                                }
                            }
                            continue;
                        }
                        let enabled = command["enabled"] == true;
                        match surface.set_spout_sender(enabled.then_some(sender_name.as_str())) {
                            Ok(()) => {
                                song_refresh.cancel();
                                spout_enabled.store(enabled, Ordering::SeqCst);
                                reply(json!({"spoutEnabled":enabled}));
                                if !enabled && !window_open.load(Ordering::SeqCst) { return Ok(()); }
                            }
                            Err(error) => reply(json!({"spoutError":error,"spoutEnabled":spout_enabled.load(Ordering::SeqCst)})),
                        }
                    }
                    if spout_enabled.load(Ordering::SeqCst) && song_refresh.reconnect_due(Instant::now()) {
                        surface.set_spout_sender(Some(&sender_name)).map_err(|error| format!("Spout 切歌刷新失败：{error}"))?;
                    }
                    #[cfg(feature = "acceptance-tests")]
                    let frame_started = Instant::now();
                    // A minimized HWND may report zero client size; retain its capture resolution.
                    let size = if output.is_minimized().map_err(|e| e.to_string())? {
                        tauri::PhysicalSize::new(dimensions.0, dimensions.1)
                    } else { output.inner_size().map_err(|e| e.to_string())? };
                    if size.width == 0 || size.height == 0 { std::thread::sleep(Duration::from_millis(100)); continue; }
                    if dimensions != (size.width, size.height) {
                        source.resize(size.width, size.height)?;
                        dimensions = (size.width, size.height);
                    }
                    #[cfg(feature = "acceptance-tests")]
                    let capture_started = Instant::now();
                    let Some(frame) = source.next_frame()? else {
                        if first && started.elapsed() > Duration::from_secs(15) { return Err("网页 GPU 首帧生成超时".into()); }
                        continue;
                    };
                    #[cfg(feature = "acceptance-tests")]
                    let capture_finished = Instant::now();
                    let content_size = frame.ContentSize().map_err(|e| e.to_string())?;
                    if (content_size.Width as u32, content_size.Height as u32) != dimensions { continue; }
                    use windows::core::Interface;
                    let access: windows::Win32::System::WinRT::Direct3D11::IDirect3DDxgiInterfaceAccess = frame.Surface().map_err(|e| e.to_string())?.cast().map_err(|e| e.to_string())?;
                    let texture: windows::Win32::Graphics::Direct3D11::ID3D11Texture2D = unsafe { access.GetInterface() }.map_err(|e| e.to_string())?;
                    let mut texture_size = windows::Win32::Graphics::Direct3D11::D3D11_TEXTURE2D_DESC::default();
                    unsafe { texture.GetDesc(&mut texture_size); }
                    if (texture_size.Width, texture_size.Height) != dimensions { continue; }
                    surface.present_texture(dimensions.0, dimensions.1, &texture)?;
                    drop(texture);
                    drop(access);
                    drop(frame);
                    #[cfg(feature = "acceptance-tests")]
                    if let Some(path) = &performance_path {
                        let finished = Instant::now();
                        let milliseconds = |duration: Duration| duration.as_secs_f64() * 1000.0;
                        performance_frames.push(json!({
                            "captureMs":milliseconds(capture_finished-capture_started),
                            "transferMs":0,
                            "decodeMs":0,
                            "presentMs":milliseconds(finished-capture_finished),
                            "workMs":milliseconds(finished-frame_started),
                            "intervalMs":milliseconds(finished-previous_frame)
                        }));
                        previous_frame = finished;
                        if performance_frames.len() == 180 {
                            std::fs::write(path, serde_json::to_vec(&performance_frames).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
                            return Ok(());
                        }
                    }
                    #[cfg(feature = "acceptance-tests")]
                    if std::env::var_os("RUSTMUSIC_CAPTURE_FRAME_DIRECTORY").is_some() {
                        diagnostic_frames += 1;
                        if diagnostic_frames == 30 && std::env::var_os("RUSTMUSIC_CAPTURE_TEST_EXIT").is_some() { return Ok(()); }
                    }
                    if first {
                        let show = window_open.load(Ordering::SeqCst) && visible.load(Ordering::SeqCst);
                        if show { output.show().map_err(|e| e.to_string())?; }
                        let ready = json!({"windowOpen":window_open.load(Ordering::SeqCst),"visible":show,"spoutEnabled":spout_enabled.load(Ordering::SeqCst)});
                        #[cfg(feature = "acceptance-tests")]
                        let ready = {
                            let mut ready = ready;
                            ready["appUserModelId"] = json!(app_user_model_id);
                            ready
                        };
                        reply(ready);
                        first = false;
                    }
                }
                Ok(())
            };
            match render() {
                Ok(()) => render_app.exit(0),
                Err(error) => { reply(json!({"error":error})); render_app.exit(1); }
            }
        });
        Ok(())
    }).build(context);
    match result { Ok(app) => app.run(|_, _| {}), Err(error) => reply(json!({"error":error.to_string()})) }
}
