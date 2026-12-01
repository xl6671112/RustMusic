use parking_lot::Mutex;
use serde::Serialize;
use std::collections::BTreeMap;
use tauri::{AppHandle, Manager, WebviewWindow};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};

use crate::{db, AppState};

const SETTINGS_KEY: &str = "player_global_shortcuts";
const ACTIONS: [&str; 3] = ["toggle", "prev", "next"];

#[derive(Default)]
struct Bindings {
    saved: BTreeMap<String, String>,
    active: BTreeMap<String, Shortcut>,
    errors: BTreeMap<String, String>,
}

#[derive(Default)]
pub struct Shortcuts(Mutex<Bindings>);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShortcutStatus {
    action: String,
    binding: Option<String>,
    active: bool,
    error: Option<String>,
}

fn parse(binding: &str) -> Result<Shortcut, String> {
    let shortcut = binding.replace("Win+", "Super+").parse::<Shortcut>()
        .map_err(|_| "此组合键不支持全局快捷键，请更换按键。".to_string())?;
    if shortcut.mods.is_empty() {
        return Err("请同时按住 Ctrl、Alt、Shift 或 Win 组合设置快捷键。".into());
    }
    Ok(shortcut)
}

fn register(app: &AppHandle, action: &str, shortcut: Shortcut) -> Result<(), String> {
    let hotkeys = app.global_shortcut();
    if hotkeys.is_registered(shortcut) {
        return Err("该快捷键已被播放器或主播控制台占用，请更换组合键。".into());
    }
    let action = action.to_string();
    hotkeys.on_shortcut(shortcut, move |app, _, event| {
        if event.state() == ShortcutState::Pressed {
            crate::tray::media_control(app, &action, None);
        }
    }).map_err(|error| format!("该快捷键可能已被其他应用或系统占用，无法注册：{error}"))
}

fn persist(app: &AppHandle, saved: &BTreeMap<String, String>) -> Result<(), String> {
    let value = serde_json::to_string(saved).map_err(|error| error.to_string())?;
    app.state::<AppState>().db.lock().execute(
        "INSERT INTO settings(key,value) VALUES(?1,?2) ON CONFLICT(key) DO UPDATE SET value=?2",
        rusqlite::params![SETTINGS_KEY, value],
    ).map_err(|error| format!("无法保存快捷键：{error}"))?;
    Ok(())
}

fn snapshot(bindings: &Bindings) -> Vec<ShortcutStatus> {
    ACTIONS.iter().map(|action| ShortcutStatus {
        action: (*action).into(),
        binding: bindings.saved.get(*action).cloned(),
        active: bindings.active.contains_key(*action),
        error: bindings.errors.get(*action).cloned(),
    }).collect()
}

/// Restore without changing focus; unavailable saved bindings stay visible in settings.
pub fn init(app: &AppHandle) {
    let state = app.state::<Shortcuts>();
    let mut bindings = state.0.lock();
    let saved = db::get_setting(&app.state::<AppState>().db.lock(), SETTINGS_KEY);
    match saved.as_deref().map(serde_json::from_str::<BTreeMap<String, String>>) {
        Some(Ok(saved)) => bindings.saved = saved.into_iter().filter(|(action, _)| ACTIONS.contains(&action.as_str())).collect(),
        Some(Err(error)) => {
            let message = format!("无法读取已保存的快捷键，请重新设置：{error}");
            eprintln!("{message}");
            bindings.errors.insert("toggle".into(), message);
        }
        None => {}
    }
    for (action, binding) in bindings.saved.clone() {
        match parse(&binding).and_then(|shortcut| {
            register(app, &action, shortcut)?;
            Ok(shortcut)
        }) {
            Ok(shortcut) => { bindings.active.insert(action, shortcut); }
            Err(error) => {
                eprintln!("[player-shortcut] {action}: {error}");
                bindings.errors.insert(action, error);
            }
        }
    }
}

#[tauri::command]
pub async fn player_shortcuts_get(window: WebviewWindow) -> Result<Vec<ShortcutStatus>, String> {
    if window.label() != "main" { return Err("请在播放器设置中查看快捷键。".into()); }
    Ok(snapshot(&window.state::<Shortcuts>().0.lock()))
}

#[tauri::command]
pub async fn player_shortcut_set(window: WebviewWindow, action: String, binding: Option<String>) -> Result<Vec<ShortcutStatus>, String> {
    if window.label() != "main" { return Err("请在播放器设置中修改快捷键。".into()); }
    if !ACTIONS.contains(&action.as_str()) { return Err("不支持的播放器操作。".into()); }
    let app = window.app_handle();
    let state = app.state::<Shortcuts>();
    let mut bindings = state.0.lock();
    let previous = bindings.active.get(&action).copied();
    let next = binding.as_deref().map(parse).transpose()?;
    if next.is_some() && previous == next { return Ok(snapshot(&bindings)); }
    if let Some(shortcut) = next { register(app, &action, shortcut)?; }
    let mut saved = bindings.saved.clone();
    if let Some(binding) = binding { saved.insert(action.clone(), binding); }
    else { saved.remove(&action); }
    if let Err(error) = persist(app, &saved) {
        if let Some(shortcut) = next {
            if let Err(cleanup) = app.global_shortcut().unregister(shortcut) {
                return Err(format!("{error}；清除新快捷键失败：{cleanup}"));
            }
        }
        return Err(error);
    }
    if let Some(previous) = previous {
        if let Err(error) = app.global_shortcut().unregister(previous) {
            let rollback = persist(app, &bindings.saved);
            let cleanup = next.map(|shortcut| app.global_shortcut().unregister(shortcut)).transpose();
            return Err(format!("无法解除原快捷键：{error}；恢复设置：{rollback:?}；清除新快捷键：{cleanup:?}"));
        }
    }
    bindings.saved = saved;
    bindings.active.remove(&action);
    if let Some(shortcut) = next { bindings.active.insert(action.clone(), shortcut); }
    bindings.errors.remove(&action);
    Ok(snapshot(&bindings))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn defaults_do_not_reserve_any_global_keys() {
        let rows = snapshot(&Bindings::default());
        assert_eq!(rows.len(), 3);
        assert!(rows.iter().all(|row| row.binding.is_none() && !row.active && row.error.is_none()));
    }

    #[test]
    fn aliases_resolve_to_the_same_os_shortcut_for_conflict_detection() {
        assert_eq!(parse("Ctrl+Alt+P").unwrap(), parse("Control+Alt+KeyP").unwrap());
        assert_eq!(parse("Win+Shift+P").unwrap(), parse("Super+Shift+KeyP").unwrap());
        assert!(parse("KeyP").is_err(), "ordinary typing must not become a global media trigger");
        assert!(parse("Ctrl").is_err());
    }
}
