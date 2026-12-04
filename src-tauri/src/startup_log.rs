use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::{Path, PathBuf};
use std::sync::{Mutex, OnceLock};
use std::time::{SystemTime, UNIX_EPOCH};

const MAX_LOG_BYTES: u64 = 1024 * 1024;
static LOG_PATH: OnceLock<Option<PathBuf>> = OnceLock::new();
static LOG_LOCK: Mutex<()> = Mutex::new(());

pub(crate) fn log_path() -> Option<&'static Path> {
    LOG_PATH.get_or_init(|| {
        let mut roots = Vec::new();
        #[cfg(windows)]
        if let Some(root) = std::env::var_os("LOCALAPPDATA") { roots.push(PathBuf::from(root)); }
        #[cfg(not(windows))]
        if let Some(root) = std::env::var_os("XDG_STATE_HOME") { roots.push(PathBuf::from(root)); }
        roots.push(std::env::temp_dir());
        for root in roots {
            let directory = root.join("com.rustmusic.app").join("logs");
            if fs::create_dir_all(&directory).is_err() { continue; }
            let path = directory.join("startup.log");
            if OpenOptions::new().create(true).append(true).open(&path).is_ok() { return Some(path); }
        }
        None
    }).as_deref()
}

fn append(path: &Path, message: &str) -> std::io::Result<()> {
    if fs::metadata(path).map(|m| m.len() >= MAX_LOG_BYTES).unwrap_or(false) {
        let previous = path.with_extension("previous.log");
        if previous.exists() { fs::remove_file(&previous)?; }
        fs::rename(path, previous)?;
    }
    let timestamp = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs();
    let message: String = message.chars().take(8192).collect();
    writeln!(OpenOptions::new().create(true).append(true).open(path)?, "[{timestamp} pid={}] {message}", std::process::id())
}

pub(crate) fn record(message: &str) {
    eprintln!("[startup] {message}");
    let _guard = LOG_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    if let Some(path) = log_path() {
        if let Err(error) = append(path, message) { eprintln!("[startup] Cannot write log: {error}"); }
    }
}

pub(crate) fn install() {
    let previous = std::panic::take_hook();
    std::panic::set_hook(Box::new(move |info| {
        record(&format!("panic: {info}"));
        previous(info);
    }));
    record(&format!("RustMusic {} starting", env!("CARGO_PKG_VERSION")));
}

pub(crate) fn fatal(error: &str) {
    record(&format!("Application startup failed: {error}"));
    let location = log_path().map(|p| format!("错误记录：{}", p.display()))
        .unwrap_or_else(|| "错误记录无法写入，请检查用户临时目录的写入权限。".into());
    let message = format!("播放器未能启动。\n\n{error}\n\n{location}");
    #[cfg(windows)]
    {
        use windows::core::PCWSTR;
        use windows::Win32::UI::WindowsAndMessaging::{MessageBoxW, MB_ICONERROR, MB_OK, MB_YESNO, IDYES};
        let text: Vec<u16> = format!("{message}\n\n是否导出脱敏诊断？").encode_utf16().chain(Some(0)).collect();
        let title: Vec<u16> = "RustMusic 启动失败".encode_utf16().chain(Some(0)).collect();
        if unsafe { MessageBoxW(None, PCWSTR(text.as_ptr()), PCWSTR(title.as_ptr()), MB_YESNO | MB_ICONERROR) } == IDYES {
            let result = match crate::diagnostics::export_startup_failure() {
                Ok(path) => format!("诊断已导出：{}", path.display()),
                Err(error) => error,
            };
            let result: Vec<u16> = result.encode_utf16().chain(Some(0)).collect();
            unsafe { MessageBoxW(None, PCWSTR(result.as_ptr()), PCWSTR(title.as_ptr()), MB_OK); }
        }
    }
    #[cfg(not(windows))]
    eprintln!("{message}");
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn startup_log_keeps_failure_details_and_bounds_history() {
        let directory = std::env::temp_dir().join(format!("rustmusic-startup-log-{}", rand::random::<u128>()));
        fs::create_dir_all(&directory).unwrap();
        let path = directory.join("startup.log");
        fs::write(&path, vec![b'x'; MAX_LOG_BYTES as usize]).unwrap();
        append(&path, "database unavailable: permission denied").unwrap();
        let content = fs::read_to_string(&path).unwrap();
        assert!(content.contains("database unavailable: permission denied"));
        assert_eq!(fs::metadata(path.with_extension("previous.log")).unwrap().len(), MAX_LOG_BYTES);
        fs::write(&path, vec![b'y'; MAX_LOG_BYTES as usize]).unwrap();
        append(&path, "next startup").unwrap();
        assert_eq!(fs::read(path.with_extension("previous.log")).unwrap()[0], b'y');
        assert_eq!(fs::read_dir(&directory).unwrap().count(), 2);
        fs::remove_dir_all(directory).unwrap();
    }
}
