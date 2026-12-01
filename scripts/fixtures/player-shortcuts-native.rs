#![allow(dead_code)]
use parking_lot::Mutex;
use std::{ffi::c_void, ptr, sync::atomic::{AtomicI32, Ordering}, time::Duration};
use tauri::Manager;
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut};

#[path = "../../src-tauri/src/player_shortcuts.rs"]
mod player_shortcuts;

pub struct AppState { db: Mutex<rusqlite::Connection> }
static RESULT: AtomicI32 = AtomicI32::new(1);
static ACTIONS: Mutex<Vec<String>> = Mutex::new(Vec::new());
mod db {
    pub fn get_setting(conn: &rusqlite::Connection, key: &str) -> Option<String> {
        conn.query_row("SELECT value FROM settings WHERE key=?1", [key], |row| row.get(0)).ok()
    }
}
mod tray {
    pub fn media_control(_: &tauri::AppHandle, action: &str, _: Option<f64>) {
        super::ACTIONS.lock().push(action.to_string());
    }
}

#[link(name = "user32")]
extern "system" {
    fn RegisterHotKey(window: *mut c_void, id: i32, modifiers: u32, key: u32) -> i32;
    fn UnregisterHotKey(window: *mut c_void, id: i32) -> i32;
    fn GetForegroundWindow() -> *mut c_void;
    fn FindWindowExW(parent: *mut c_void, after: *mut c_void, class: *const u16, name: *const u16) -> *mut c_void;
    fn GetWindowThreadProcessId(window: *mut c_void, process: *mut u32) -> u32;
    fn PostMessageW(window: *mut c_void, message: u32, wparam: usize, lparam: isize) -> i32;
}

fn check(app: &tauri::AppHandle) -> Result<(), String> {
    player_shortcuts::init(app);
    let window = app.get_webview_window("main").ok_or("Missing test window")?;
    let get = || tauri::async_runtime::block_on(player_shortcuts::player_shortcuts_get(window.clone())).map(|value| serde_json::to_value(value).unwrap());
    let set = |action: &str, binding: Option<&str>| tauri::async_runtime::block_on(player_shortcuts::player_shortcut_set(window.clone(), action.into(), binding.map(str::to_string)));
    assert!(get()?.as_array().unwrap().iter().all(|row| row["binding"].is_null() && row["active"] == false));
    set("toggle", Some("Ctrl+Alt+Shift+F23"))?;
    assert!(set("next", Some("Control+Alt+Shift+F23")).is_err(), "aliases must conflict at the native shortcut ID");
    let reserved = unsafe { RegisterHotKey(ptr::null_mut(), 25013, 1 | 2 | 4, 0x87) };
    if reserved == 0 { return Err("Could not reserve test system shortcut".into()); }
    let occupied = set("toggle", Some("Ctrl+Alt+Shift+F24"));
    unsafe { UnregisterHotKey(ptr::null_mut(), 25013); }
    assert!(occupied.is_err(), "a key reserved outside the plugin must be rejected by Windows");
    assert_eq!(get()?[0]["binding"], "Ctrl+Alt+Shift+F23", "system conflict retains the previous binding");
    let saved = db::get_setting(&app.state::<AppState>().db.lock(), "player_global_shortcuts").unwrap();
    assert_eq!(serde_json::from_str::<serde_json::Value>(&saved).unwrap()["toggle"], "Ctrl+Alt+Shift+F23");

    let foreground = unsafe { GetForegroundWindow() };
    let class = "global_hotkey_app\0".encode_utf16().collect::<Vec<_>>();
    let mut after = ptr::null_mut();
    let hotkey_window = loop {
        after = unsafe { FindWindowExW(ptr::null_mut(), after, class.as_ptr(), ptr::null()) };
        if after.is_null() { return Err("Plugin hotkey window missing".into()); }
        let mut pid = 0;
        unsafe { GetWindowThreadProcessId(after, &mut pid); }
        if pid == std::process::id() { break after; }
    };
    let shortcut = "Ctrl+Alt+Shift+F23".parse::<Shortcut>().map_err(|error| error.to_string())?;
    assert_ne!(unsafe { PostMessageW(hotkey_window, 0x0312, shortcut.id() as usize, (0x86 << 16) | 7) }, 0);
    for _ in 0..100 {
        if !ACTIONS.lock().is_empty() { break; }
        std::thread::sleep(Duration::from_millis(10));
    }
    assert_eq!(*ACTIONS.lock(), ["toggle"], "the real Windows hotkey callback dispatches the player action once while its window stays hidden");
    assert_eq!(unsafe { GetForegroundWindow() }, foreground, "registration and dispatch never focus the test player");
    assert!(!window.is_visible().unwrap());

    app.global_shortcut().unregister_all().map_err(|error| error.to_string())?;
    app.unmanage::<player_shortcuts::Shortcuts>();
    app.manage(player_shortcuts::Shortcuts::default());
    player_shortcuts::init(app);
    assert_eq!(get()?[0]["active"], true, "startup restores the persisted native registration");
    set("toggle", None)?;
    assert!(get()?[0]["binding"].is_null());
    let released = unsafe { RegisterHotKey(ptr::null_mut(), 25014, 1 | 2 | 4, 0x86) };
    if released != 0 { unsafe { UnregisterHotKey(ptr::null_mut(), 25014); } }
    assert_ne!(released, 0, "clearing a binding releases its OS key reservation");
    println!("PASS: real native defaults, alias conflict, external OS conflict preserving active/persisted binding, hidden-window callback without focus, startup restoration and release.");
    Ok(())
}

fn main() {
    let conn = rusqlite::Connection::open_in_memory().unwrap();
    conn.execute("CREATE TABLE settings(key TEXT PRIMARY KEY,value TEXT NOT NULL)", []).unwrap();
    let app = tauri::Builder::default()
        .plugin(tauri_plugin_global_shortcut::Builder::new().build())
        .manage(AppState { db: Mutex::new(conn) })
        .manage(player_shortcuts::Shortcuts::default())
        .setup(|app| {
            tauri::WebviewWindowBuilder::new(app, "main", tauri::WebviewUrl::External("about:blank".parse().unwrap()))
                .visible(false).focused(false).skip_taskbar(true).build()?;
            let handle = app.handle().clone();
            std::thread::spawn(move || {
                let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| check(&handle)));
                match result {
                    Ok(Ok(())) => { RESULT.store(0, Ordering::SeqCst); }
                    other => eprintln!("FAIL: {other:?}"),
                }
                handle.exit(RESULT.load(Ordering::SeqCst));
            });
            Ok(())
        })
        .build(tauri::generate_context!("../scripts/fixtures/player-shortcuts-native/tauri.conf.json"))
        .expect("Create isolated shortcut checker");
    app.run(|_, _| {});
    std::process::exit(RESULT.load(Ordering::SeqCst));
}
