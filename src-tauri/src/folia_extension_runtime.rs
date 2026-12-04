//! Installs the signed, optional Folia host without updating the player.
use serde_json::{json, Value};
use std::{fs, path::PathBuf, sync::atomic::{AtomicBool, Ordering}, time::{Duration, Instant}};
use tauri::Emitter;

const ENDPOINT: &str = "https://music.xn--hlr32k.com/api/folia-extension-runtime?platform=windows-x86_64";
const COMPONENT: &str = "folia-extension-host";
static INSTALLING: AtomicBool = AtomicBool::new(false);
static CANCELLED: AtomicBool = AtomicBool::new(false);

pub(crate) fn is_installing() -> bool { INSTALLING.load(Ordering::Acquire) }

struct Installation;
impl Drop for Installation { fn drop(&mut self) { INSTALLING.store(false,Ordering::Release); } }
struct Snapshot(PathBuf);
impl Drop for Snapshot { fn drop(&mut self) { let _=fs::remove_dir_all(&self.0); } }

fn message(phase:&str)->&str {
    match phase {
        "catalog"=>"正在获取社区扩展组件清单",
        "check"=>"正在检查已安装的组件文件",
        "download"=>"正在下载社区扩展组件",
        "extract"=>"正在解压社区扩展组件",
        "verify"=>"正在校验社区扩展组件",
        "install"=>"正在安装社区扩展组件",
        "complete"=>"社区扩展组件已安装，可继续添加模组",
        "cancelled"=>"已取消安装，原有组件保持不变",
        _=>"社区扩展组件安装失败，可稍后重试",
    }
}

#[tauri::command]
pub async fn install_folia_extension_runtime(app:tauri::AppHandle, window:tauri::WebviewWindow,
    state:tauri::State<'_,crate::AppState>)->Result<Value,String> {
    if window.label()!="main" { return Err("请从社区入口安装组件".into()); }
    if !cfg!(windows) { return Err("社区扩展组件暂只支持 Windows".into()); }
    if INSTALLING.compare_exchange(false,true,Ordering::AcqRel,Ordering::Acquire).is_err() {
        return Err("社区扩展组件正在安装，请等待完成或先取消".into());
    }
    let guard=Installation;
    CANCELLED.store(false,Ordering::Release);
    if crate::folia_extensions::is_running() { return Err("社区扩展正在使用中，请先停用扩展后再修复组件".into()); }
    let app_data=state.app_data.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let _guard=guard;
        let mut last_phase=String::new();
        let mut last_emit=Instant::now()-Duration::from_secs(1);
        let mut emit=|phase:&str,current:u64,total:u64| {
            if phase!=last_phase || current==total || last_emit.elapsed()>=Duration::from_millis(120) {
                let _=app.emit("folia-extension-runtime-install-progress",json!({"phase":phase,"current":current,"total":total,"message":message(phase)}));
                last_phase=phase.to_owned();last_emit=Instant::now();
            }
        };
        let result=(|| {
            let downloads=app_data.join("optional-component-downloads");
            fs::create_dir_all(&downloads).map_err(|e|e.to_string())?;
            let snapshot=Snapshot(downloads.join(format!("folia-extension-{:016x}",rand::random::<u64>())));
            emit("catalog",0,1);
            let manifest=crate::component_update::catalog(ENDPOINT,&snapshot.0)?;
            if CANCELLED.load(Ordering::Acquire) { return Err("Optional component installation cancelled".to_owned()); }
            crate::component_update::install_optional_component(&snapshot.0,&app_data.join("optional-components"),COMPONENT,
                "folia-extension-host/",&mut emit,||CANCELLED.load(Ordering::Acquire))?;
            let _=app.emit("folia-extensions-changed",json!({"installed":true}));
            Ok(json!({"installed":true,"component":COMPONENT,"version":manifest.components.iter().find(|item|item.id==COMPONENT).map(|item|item.version.as_str())}))
        })();
        if result.is_err() {
            emit(if CANCELLED.load(Ordering::Acquire) {"cancelled"} else {"error"},0,1);
        }
        result
    }).await.map_err(|e|e.to_string())?
}

#[tauri::command]
pub fn cancel_folia_extension_runtime_install(window:tauri::WebviewWindow)->Result<(),String> {
    if window.label()!="main" { return Err("请从社区入口取消安装".into()); }
    CANCELLED.store(true,Ordering::Release);Ok(())
}
