use serde_json::{json, Value};
use std::{path::{Path, PathBuf}, process::Command};

#[derive(Clone, Copy, Debug, PartialEq)]
pub enum VideoFormat { Mov, Mp4 }
impl VideoFormat {
    pub fn extension(self) -> &'static str { if self == Self::Mov { "mov" } else { "mp4" } }
}

#[derive(Clone, Debug)]
pub enum Background { Color(String), File(PathBuf) }

#[derive(Clone, Debug)]
pub struct VideoOptions { pub format: VideoFormat, pub background: Option<Background> }
impl VideoOptions {
    pub fn parse(format: Option<&str>, background: Option<&Value>) -> Result<Self, String> {
        let format = match format.unwrap_or("mov") {
            "mov" => VideoFormat::Mov,
            "mp4" => VideoFormat::Mp4,
            _ => return Err("请选择 MOV 或 MP4 导出格式".into()),
        };
        let background = if format == VideoFormat::Mov { None } else {
            let background = match background.filter(|value| !value.is_null()) {
                None => Background::Color("#000000".into()),
                Some(value) => match value["type"].as_str() {
                    Some("color") => {
                        let color = value["color"].as_str().filter(|color| color.len() == 7 && color.starts_with('#') && color[1..].bytes().all(|value| value.is_ascii_hexdigit()))
                            .ok_or("请选择有效的背景颜色")?;
                        Background::Color(color.to_owned())
                    }
                    Some("file") => {
                        let path = PathBuf::from(value["path"].as_str().ok_or("请选择本地背景图片或视频")?);
                        if !path.is_absolute() || !path.is_file() { return Err("本地背景文件不存在或不可读取".into()); }
                        if !supported_file(&path) { return Err("请选择 PNG、JPG、WEBP、BMP 图片或 MP4、MOV、MKV、WEBM、AVI、M4V、GIF 视频".into()); }
                        Background::File(path)
                    }
                    _ => return Err("请选择纯色或本地背景".into()),
                },
            };
            Some(background)
        };
        Ok(Self { format, background })
    }

    pub fn as_json(&self) -> Value {
        json!({"format":self.format.extension(),"background":match &self.background {
            Some(Background::Color(color)) => json!({"type":"color","color":color}),
            Some(Background::File(path)) => json!({"type":"file","path":path}),
            None => Value::Null,
        }})
    }

    pub fn validate_output(&self, output: &Path) -> Result<(), String> {
        if !output.is_absolute() || !output.extension().is_some_and(|extension| extension.eq_ignore_ascii_case(self.format.extension())) {
            return Err(format!("请选择 {} 视频保存位置", self.format.extension().to_ascii_uppercase()));
        }
        if let Some(Background::File(path)) = &self.background {
            if same_file(output, path) { return Err("导出视频不能覆盖本地背景文件".into()); }
        }
        Ok(())
    }

    pub fn encoder(&self, ffmpeg: &Path, output: &Path, width: u32, height: u32, duration: u64, audio: Option<&Path>) -> Command {
        let mut command = Command::new(ffmpeg);
        let dimensions = format!("{width}x{height}");
        let seconds = format!("{:.6}", duration as f64 / 1000.0);
        let frames = (duration * 30).div_ceil(1000).to_string();
        command.args(["-hide_banner","-loglevel","error","-y","-filter_complex_threads","1","-f","rawvideo","-pixel_format","bgra","-video_size",&dimensions,"-framerate","30","-i","pipe:0"]);
        if let Some(background) = &self.background {
            match background {
                Background::Color(color) => { command.args(["-f","lavfi","-i",&format!("color=c=0x{}:s={dimensions}:r=30", &color[1..])]); }
                Background::File(path) => {
                    if image_file(path) { command.args(["-loop","1","-framerate","30"]); }
                    else { command.args(["-stream_loop","-1"]); }
                    command.arg("-i").arg(path);
                }
            }
        }
        if let Some(audio) = audio { command.arg("-i").arg(audio); }
        if self.format == VideoFormat::Mp4 {
            command.args(["-filter_complex",&format!("[1:v:0]scale={width}:{height}:force_original_aspect_ratio=increase,crop={width}:{height},setsar=1,setpts=PTS-STARTPTS,fps=30,format=rgb24[bg];[bg][0:v:0]overlay=0:0:shortest=1:format=auto:alpha=straight,format=yuv420p[video]"),"-map","[video]"]);
        } else { command.args(["-map","0:v:0"]); }
        if audio.is_some() {
            let audio_index = if self.format == VideoFormat::Mp4 { "2:a:0" } else { "1:a:0" };
            command.args(["-map",audio_index,"-c:a",if self.format == VideoFormat::Mp4 { "aac" } else { "pcm_s16le" },"-af","apad"]);
            if self.format == VideoFormat::Mp4 { command.args(["-b:a","192k"]); }
        } else { command.arg("-an"); }
        if self.format == VideoFormat::Mp4 {
            command.args(["-c:v","libx264","-preset","veryfast","-crf","18","-pix_fmt","yuv420p","-movflags","+faststart"]);
        } else { command.args(["-c:v","prores_ks","-profile:v","4444","-pix_fmt","yuva444p10le","-alpha_bits","16"]); }
        command.args(["-threads","4","-frames:v",&frames,"-t",&seconds,"-f",self.format.extension()]).arg(output);
        command
    }
}

fn extension(path: &Path) -> String { path.extension().and_then(|value| value.to_str()).unwrap_or("").to_ascii_lowercase() }
fn image_file(path: &Path) -> bool { matches!(extension(path).as_str(), "png" | "jpg" | "jpeg" | "webp" | "bmp") }
fn supported_file(path: &Path) -> bool { image_file(path) || matches!(extension(path).as_str(), "mp4" | "mov" | "mkv" | "webm" | "avi" | "m4v" | "gif") }
pub fn same_file(first: &Path, second: &Path) -> bool {
    let (Ok(first), Ok(second)) = (first.canonicalize(), second.canonicalize()) else { return false };
    if cfg!(windows) { first.as_os_str().to_string_lossy().eq_ignore_ascii_case(&second.as_os_str().to_string_lossy()) } else { first == second }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn mov_keeps_alpha_and_existing_calls_default_to_mov() {
        let options = VideoOptions::parse(None, None).unwrap();
        assert_eq!(options.format, VideoFormat::Mov);
        let command = options.encoder(Path::new("ffmpeg"), Path::new("output.mov"), 1280, 720, 3000, None);
        let args: Vec<_> = command.get_args().map(|value| value.to_string_lossy().into_owned()).collect();
        assert!(args.iter().any(|value| value == "yuva444p10le"));
        assert!(!args.iter().any(|value| value.contains("overlay=")), "Transparent MOV must not be flattened");
    }
    #[test]
    fn mp4_flattens_straight_alpha_and_maps_song_audio_instead_of_background_audio() {
        let options = VideoOptions::parse(Some("mp4"), Some(&json!({"type":"color","color":"#123456"}))).unwrap();
        let command = options.encoder(Path::new("ffmpeg"), Path::new("output.mp4"), 720, 1280, 3000, Some(Path::new("song.wav")));
        let args: Vec<_> = command.get_args().map(|value| value.to_string_lossy().into_owned()).collect();
        assert!(args.iter().any(|value| value.contains("alpha=straight")));
        assert!(args.iter().any(|value| value == "2:a:0"));
        assert!(args.iter().any(|value| value == "libx264"));
        assert!(args.iter().any(|value| value == "aac"));
        assert!(args.iter().any(|value| value == "+faststart"));
        assert!(args.iter().any(|value| value.contains("color=c=0x123456:s=720x1280")));
    }
    #[test]
    fn invalid_colors_and_network_backgrounds_do_not_enter_the_encoder() {
        assert!(VideoOptions::parse(Some("mp4"), Some(&json!({"type":"color","color":"red;movie=remote"}))).is_err());
        assert!(VideoOptions::parse(Some("mp4"), Some(&json!({"type":"file","path":"https://example.com/video.mp4"}))).is_err());
        assert!(VideoOptions::parse(Some("avi"), None).is_err());
    }
}
