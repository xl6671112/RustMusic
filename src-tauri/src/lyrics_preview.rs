use serde_json::Value;
use std::sync::Mutex;
use tauri::{AppHandle, Emitter, Manager, WebviewUrl, WebviewWindowBuilder};

const LABEL: &str = "lyrics-preview";
static SETTINGS: Mutex<Option<Value>> = Mutex::new(None);

#[tauri::command]
pub fn get_lyrics_preview_settings() -> Result<Option<Value>, String> {
    Ok(SETTINGS.lock().map_err(|e| e.to_string())?.clone())
}

#[tauri::command]
pub fn update_lyrics_preview(app: AppHandle, settings: Value) -> Result<(), String> {
    *SETTINGS.lock().map_err(|e| e.to_string())? = Some(settings.clone());
    app.emit_to(LABEL, "lyrics-preview-settings", settings).map_err(|e| e.to_string())
}

#[tauri::command]
pub async fn open_lyrics_preview(app: AppHandle, settings: Value) -> Result<(), String> {
    update_lyrics_preview(app.clone(), settings)?;
    if let Some(window) = app.get_webview_window(LABEL) {
        window.show().map_err(|e| e.to_string())?;
        return window.set_focus().map_err(|e| e.to_string());
    }
    let parent = app.get_webview_window("main").ok_or("播放器窗口不可用")?;
    let window = WebviewWindowBuilder::new(&app, LABEL, WebviewUrl::App("lyrics-preview.html".into()))
        .title("歌词预览")
        .inner_size(640.0, 390.0)
        .min_inner_size(300.0, 200.0)
        .parent(&parent).map_err(|e| e.to_string())?
        .resizable(true)
        .center()
        .additional_browser_args("--disable-features=msWebOOUI,msPdfOOUI,msSmartScreenProtection --memory-usage-target-level=low")
        .build().map_err(|e| e.to_string())?;
    window.on_window_event(move |event| {
        if matches!(event, tauri::WindowEvent::Destroyed) {
            if let Ok(mut settings) = SETTINGS.lock() { *settings = None; }
            let _ = app.emit_to("main", "lyrics-preview-closed", ());
        }
    });
    Ok(())
}

#[tauri::command]
pub async fn close_lyrics_preview(app: AppHandle) -> Result<(), String> {
    if let Some(window) = app.get_webview_window(LABEL) {
        window.close().map_err(|e| e.to_string())?;
    } else {
        *SETTINGS.lock().map_err(|e| e.to_string())? = None;
    }
    Ok(())
}
