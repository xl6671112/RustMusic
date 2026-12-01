//! WebView2 composition to an alpha-preserving ProRes 4444 MOV, outside playback.
use serde_json::{json, Value};
use std::{io::{BufRead, Write}, path::{Path, PathBuf}, process::{Child, Command, Stdio}, sync::{Arc, atomic::{AtomicBool, Ordering}}, time::{Duration, Instant}};
use tauri::{Manager, window::WindowBuilder};
use windows::{core::Interface, Graphics::DirectX::Direct3D11::IDirect3DDevice, Win32::{Foundation::HMODULE, Graphics::{Direct3D::D3D_DRIVER_TYPE_HARDWARE, Direct3D11::*, Dxgi::{Common::*, IDXGIAdapter, IDXGIDevice}}, System::WinRT::Direct3D11::{CreateDirect3D11DeviceFromDXGIDevice, IDirect3DDxgiInterfaceAccess}}};
#[path = "lyrics_capture_gpu.rs"]
mod gpu;

fn reply(value: Value) { println!("{value}"); let _ = std::io::stdout().flush(); }
struct Encoder(Child);
impl Drop for Encoder { fn drop(&mut self) { let _ = self.0.kill(); let _ = self.0.wait(); } }

struct Reader { device: ID3D11Device, context: ID3D11DeviceContext, staging: ID3D11Texture2D, width: u32, height: u32 }
impl Reader {
    fn new(width: u32, height: u32) -> Result<Self, String> {
        let mut device = None;
        let mut context = None;
        unsafe { D3D11CreateDevice(None::<&IDXGIAdapter>, D3D_DRIVER_TYPE_HARDWARE, HMODULE::default(), D3D11_CREATE_DEVICE_BGRA_SUPPORT, None, D3D11_SDK_VERSION, Some(&mut device), None, Some(&mut context)).map_err(|error| error.to_string())?; }
        let device = device.ok_or("视频渲染设备未创建")?;
        let context = context.ok_or("视频渲染上下文未创建")?;
        unsafe { let multithread: ID3D11Multithread = context.cast().map_err(|error| error.to_string())?; let _ = multithread.SetMultithreadProtected(true); }
        let descriptor = D3D11_TEXTURE2D_DESC { Width:width, Height:height, MipLevels:1, ArraySize:1, Format:DXGI_FORMAT_B8G8R8A8_UNORM, SampleDesc:DXGI_SAMPLE_DESC { Count:1, Quality:0 }, Usage:D3D11_USAGE_STAGING, CPUAccessFlags:D3D11_CPU_ACCESS_READ.0 as u32, ..Default::default() };
        let mut staging = None;
        unsafe { device.CreateTexture2D(&descriptor, None, Some(&mut staging)).map_err(|error| error.to_string())?; }
        Ok(Self { device, context, staging:staging.ok_or("视频回读纹理未创建")?, width, height })
    }
    fn capture_device(&self) -> Result<IDirect3DDevice, String> {
        let dxgi: IDXGIDevice = self.device.cast().map_err(|error| error.to_string())?;
        unsafe { CreateDirect3D11DeviceFromDXGIDevice(&dxgi) }.and_then(|device| device.cast()).map_err(|error| error.to_string())
    }
    fn read(&self, frame: &gpu::GpuFrame, output: &mut [u8]) -> Result<(), String> {
        let access: IDirect3DDxgiInterfaceAccess = frame.Surface().map_err(|error| error.to_string())?.cast().map_err(|error| error.to_string())?;
        let texture: ID3D11Texture2D = unsafe { access.GetInterface() }.map_err(|error| error.to_string())?;
        let mut descriptor = D3D11_TEXTURE2D_DESC::default();
        unsafe { texture.GetDesc(&mut descriptor); }
        if (descriptor.Width, descriptor.Height, descriptor.Format) != (self.width, self.height, DXGI_FORMAT_B8G8R8A8_UNORM) { return Err("导出画面尺寸或像素格式发生变化".into()); }
        unsafe {
            self.context.CopyResource(&self.staging, &texture);
            let mut mapped = D3D11_MAPPED_SUBRESOURCE::default();
            self.context.Map(&self.staging, 0, D3D11_MAP_READ, 0, Some(&mut mapped)).map_err(|error| error.to_string())?;
            for y in 0..self.height as usize {
                let row = std::slice::from_raw_parts((mapped.pData as *const u8).add(y * mapped.RowPitch as usize), self.width as usize * 4);
                let target = &mut output[y * row.len()..(y+1) * row.len()];
                target.copy_from_slice(row);
                straight_alpha(target);
            }
            self.context.Unmap(&self.staging, 0);
        }
        Ok(())
    }
}

fn straight_alpha(pixels: &mut [u8]) {
    for pixel in pixels.chunks_exact_mut(4) {
        let alpha = pixel[3] as u32;
        for color in &mut pixel[..3] { *color = if alpha == 0 { 0 } else { ((*color as u32 * 255 + alpha / 2) / alpha).min(255) as u8 }; }
    }
}

fn render(app: &tauri::AppHandle, hwnd: isize, options: Value, cancelled: Arc<AtomicBool>, data: PathBuf) -> Result<(), String> {
    let width = options["width"].as_u64().ok_or("导出宽度无效")? as u32;
    let height = options["height"].as_u64().ok_or("导出高度无效")? as u32;
    if !matches!((width,height),(1280,720)|(1920,1080)|(720,1280)|(1080,1920)|(720,720)|(1080,1080)) { return Err("导出分辨率无效".into()); }
    let url = options["url"].as_str().filter(|url| url.starts_with("http://127.0.0.1:") && url.split_once("/video-export/").is_some() && url.ends_with("/page")).ok_or("导出页面地址无效")?;
    let base = url.trim_end_matches("/page");
    let duration = options["durationMs"].as_u64().filter(|duration| (1..=7_200_000).contains(duration)).ok_or("歌曲时长无效")?;
    let _apartment = gpu::Apartment::new()?;
    let reader = Reader::new(width,height)?;
    let source = gpu::GpuSource::start(app,hwnd,url.into(),data,reader.capture_device()?,width,height)?;
    let agent = ureq::AgentBuilder::new().timeout(Duration::from_secs(5)).build();
    let waiting = Instant::now();
    loop {
        if cancelled.load(Ordering::SeqCst) { return Err("导出已取消".into()); }
        let ready: Value = agent.get(&format!("{base}/status")).call().map_err(|error| error.to_string())?.into_json().map_err(|error| error.to_string())?;
        if ready["ready"] == true { break; }
        if waiting.elapsed() > Duration::from_secs(30) { return Err("歌词风格加载超时".into()); }
        std::thread::sleep(Duration::from_millis(100));
    }
    // Font and module loading complete before the isolated song clock begins.
    let warmup = Instant::now();
    let mut pixels = vec![0; width as usize * height as usize * 4];
    let mut received = false;
    while warmup.elapsed() < Duration::from_secs(3) {
        if cancelled.load(Ordering::SeqCst) { return Err("导出已取消".into()); }
        if let Some(frame) = source.next_frame()? { reader.read(&frame,&mut pixels)?; received = true; }
    }
    if !received { return Err("未收到歌词画面，请检查显卡驱动和 WebView2".into()); }
    let output = options["output"].as_str().ok_or("输出文件无效")?;
    let ffmpeg = options["ffmpeg"].as_str().filter(|file| Path::new(file).is_file()).ok_or("视频编码依赖不存在")?;
    let mut command = Command::new(ffmpeg);
    { use std::os::windows::process::CommandExt; command.creation_flags(0x08000000); }
    let frames = (duration * 30).div_ceil(1000);
    command.args(["-hide_banner","-loglevel","error","-y","-f","rawvideo","-pixel_format","bgra","-video_size",&format!("{width}x{height}"),"-framerate","30","-i","pipe:0"]);
    if let Some(audio) = options["audio"].as_str() {
        command.args(["-i",audio,"-map","0:v:0","-map","1:a:0","-c:a","pcm_s16le","-af","apad","-t",&format!("{:.6}",duration as f64 / 1000.0)]);
    } else { command.arg("-an"); }
    let mut encoder = Encoder(command.args(["-c:v","prores_ks","-profile:v","4444","-pix_fmt","yuva444p10le","-alpha_bits","16","-threads","4","-frames:v",&frames.to_string(),"-f","mov",output]).stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::piped()).spawn().map_err(|error| format!("无法启动 MOV 编码：{error}"))?);
    let stderr = encoder.0.stderr.take().ok_or("视频编码错误通道未创建")?;
    let diagnostic = std::thread::spawn(move || {
        let mut lines = std::collections::VecDeque::new();
        for line in std::io::BufReader::new(stderr).lines().map_while(Result::ok) {
            if lines.len() == 20 { lines.pop_front(); }
            lines.push_back(line);
        }
        lines.into_iter().collect::<Vec<_>>().join("\n")
    });
    let mut input = encoder.0.stdin.take().ok_or("视频编码输入通道未创建")?;
    agent.get(&format!("{base}/start")).call().map_err(|error| error.to_string())?;
    let started = Instant::now();
    for index in 0..frames {
        if cancelled.load(Ordering::SeqCst) { return Err("导出已取消".into()); }
        let target = Duration::from_secs_f64(index as f64 / 30.0);
        if let Some(wait) = target.checked_sub(started.elapsed()) { std::thread::sleep(wait); }
        if started.elapsed().saturating_sub(target) > Duration::from_millis(1500) { return Err("当前分辨率下编码速度不足，请使用 720p 后重试".into()); }
        if let Some(frame) = source.next_frame_wait(Duration::ZERO)? { reader.read(&frame,&mut pixels)?; }
        input.write_all(&pixels).map_err(|error| format!("视频编码中断：{error}"))?;
        if index % 30 == 0 { reply(json!({"progress":index as f64 / frames as f64})); }
    }
    drop(input);
    let finishing = Instant::now();
    loop {
        if cancelled.load(Ordering::SeqCst) { return Err("导出已取消".into()); }
        if let Some(exit) = encoder.0.try_wait().map_err(|error| error.to_string())? {
            let detail = diagnostic.join().unwrap_or_default();
            if !exit.success() { return Err(format!("MOV 编码失败：{detail}")); }
            break;
        }
        if finishing.elapsed() > Duration::from_secs(45) { return Err("MOV 保存超时".into()); }
        std::thread::sleep(Duration::from_millis(100));
    }
    Ok(())
}

pub fn run_if_requested() -> bool {
    let args: Vec<_> = std::env::args().collect();
    if args.get(1).map(String::as_str) != Some("--lyrics-video-export") { return false; }
    let Some(options) = args.get(2).and_then(|options| serde_json::from_str::<Value>(options).ok()) else { reply(json!({"error":"导出参数无效"})); return true };
    let cancelled = Arc::new(AtomicBool::new(false));
    let watching = cancelled.clone();
    std::thread::spawn(move || { let _ = std::io::stdin().lock().lines().next(); watching.store(true,Ordering::SeqCst); });
    let mut context = tauri::generate_context!();
    context.config_mut().app.windows.clear();
    let result = tauri::Builder::default().setup(move |app| {
        let window = WindowBuilder::new(app,"lyrics-video-export").title("歌词视频导出").visible(false).skip_taskbar(true).build()?;
        let hwnd = window.hwnd()?.0 as isize;
        let data = app.path().app_local_data_dir()?.join("lyrics-video-webview");
        let handle = app.handle().clone();
        std::thread::spawn(move || {
            match render(&handle,hwnd,options,cancelled,data) {
                Ok(()) => reply(json!({"completed":true})),
                Err(error) => reply(json!({"error":error})),
            }
            handle.exit(0);
        });
        Ok(())
    }).run(context);
    if let Err(error) = result { reply(json!({"error":error.to_string()})); }
    true
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn glow_edges_retain_alpha_and_straight_color_for_video_compositing() {
        let mut pixels = [32,64,128,128, 255,255,255,0, 15,30,60,255];
        straight_alpha(&mut pixels);
        assert_eq!(pixels,[64,128,255,128, 0,0,0,0, 15,30,60,255]);
    }
}
