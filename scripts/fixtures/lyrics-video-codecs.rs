#![allow(dead_code)]
#[path = "../../src-tauri/src/lyrics_video_options.rs"]
mod lyrics_video_options;

#[cfg(test)]
mod tests {
    use super::lyrics_video_options::*;
    use serde_json::json;
    use std::{fs, io::Write, path::{Path, PathBuf}, process::{Command, Stdio}};

    struct Files(PathBuf);
    impl Drop for Files { fn drop(&mut self) { let _ = fs::remove_dir_all(&self.0); } }
    fn files() -> Files {
        let root = PathBuf::from(std::env::var_os("RUSTMUSIC_VIDEO_TEST_ROOT").unwrap());
        let path = root.join(format!("codec-fixture-{}", std::process::id()));
        fs::create_dir(&path).unwrap();
        Files(path)
    }
    fn ffmpeg() -> PathBuf { PathBuf::from(std::env::var_os("RUSTMUSIC_VIDEO_TEST_FFMPEG").unwrap()) }
    fn convert(args: &[&str]) -> Vec<u8> {
        let output = Command::new(ffmpeg()).args(["-hide_banner","-loglevel","error","-y"]).args(args).output().unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        output.stdout
    }
    fn frame() -> Vec<u8> {
        let mut frame = vec![0; 128 * 72 * 4];
        for y in 8..32 { for x in 8..40 {
            frame[(y * 128 + x) * 4..(y * 128 + x + 1) * 4].copy_from_slice(&[0,0,255,128]);
        }}
        for y in 8..32 { for x in 64..96 {
            frame[(y * 128 + x) * 4..(y * 128 + x + 1) * 4].copy_from_slice(&[0,255,0,255]);
        }}
        frame
    }
    fn encode(options: &VideoOptions, output: &Path, audio: Option<&Path>) {
        let mut command = options.encoder(&ffmpeg(), output, 128, 72, 2000, audio);
        let mut child = command.stdin(Stdio::piped()).stdout(Stdio::null()).stderr(Stdio::piped()).spawn().unwrap();
        let mut input = child.stdin.take().unwrap();
        let frame = frame();
        for _ in 0..60 { input.write_all(&frame).unwrap(); }
        drop(input);
        let result = child.wait_with_output().unwrap();
        assert!(result.status.success(), "{}", String::from_utf8_lossy(&result.stderr));
    }
    fn metadata(path: &Path) -> String {
        let output = Command::new(ffmpeg()).args(["-hide_banner","-i"]).arg(path).args(["-map","0:v:0","-f","null","-"]).output().unwrap();
        assert!(output.status.success(), "{}", String::from_utf8_lossy(&output.stderr));
        String::from_utf8(output.stderr).unwrap()
    }
    fn pixel(frame: &[u8], x: usize, y: usize) -> &[u8] { &frame[(y * 128 + x) * 4..(y * 128 + x + 1) * 4] }
    fn rgba(path: &Path, time: &str) -> Vec<u8> { convert(&["-ss",time,"-i",path.to_str().unwrap(),"-frames:v","1","-pix_fmt","rgba","-f","rawvideo","pipe:1"]) }
    fn close(actual: &[u8], expected: &[u8], margin: i16) {
        for (a,b) in actual.iter().zip(expected) { assert!((*a as i16 - *b as i16).abs() <= margin, "actual {actual:?}, expected {expected:?}"); }
    }
    fn energy(audio: &[u8], frequency: f64) -> f64 {
        let mut real = 0.0; let mut imaginary = 0.0;
        for (index, sample) in audio.chunks_exact(4).enumerate() {
            let value = f32::from_le_bytes(sample.try_into().unwrap()) as f64;
            let phase = std::f64::consts::TAU * frequency * index as f64 / 48000.0;
            real += value * phase.cos(); imaginary += value * phase.sin();
        }
        real * real + imaginary * imaginary
    }

    #[test]
    fn real_ffmpeg_preserves_mov_alpha_and_composites_mp4_color_without_dark_edges() {
        let files = files();
        let mov = files.0.join("transparent.mov");
        encode(&VideoOptions::parse(None, None).unwrap(), &mov, None);
        let mov_meta = metadata(&mov);
        assert!(mov_meta.contains("prores (ap4h") && mov_meta.contains("yuva444p"), "{mov_meta}");
        let pixels = rgba(&mov, "1");
        assert_eq!(pixel(&pixels, 0, 0)[3], 0);
        close(pixel(&pixels, 20, 20), &[255,0,0,128], 4);
        let mp4 = files.0.join("solid.mp4");
        let options = VideoOptions::parse(Some("mp4"), Some(&json!({"type":"color","color":"#204080"}))).unwrap();
        encode(&options, &mp4, None);
        let info = metadata(&mp4);
        assert!(info.contains("Video: h264") && info.contains("yuv420p"), "{info}");
        assert!(info.contains("Duration: 00:00:02.00") && info.contains("frame=   60"), "{info}");
        assert!(!info.contains("Audio:"), "Silent export must not inherit audio");
        let pixels = rgba(&mp4, "1");
        close(pixel(&pixels, 0, 0), &[32,64,128,255], 10);
        close(pixel(&pixels, 20, 20), &[144,32,64,255], 12);
        close(pixel(&pixels, 80, 20), &[0,255,0,255], 10);
        let data = fs::read(&mp4).unwrap();
        let atom = |name: &[u8]| data.windows(4).position(|bytes| bytes == name).unwrap();
        assert!(atom(b"moov") < atom(b"mdat"), "MP4 must permit playback before downloading the complete video");
    }

    #[test]
    fn local_images_fill_the_frame_videos_loop_and_only_song_audio_is_encoded() {
        let files = files();
        let image = files.0.join("wide background.png");
        convert(&["-f","lavfi","-i","color=c=0x204080:s=256x72","-frames:v","1",image.to_str().unwrap()]);
        let image_options = VideoOptions::parse(Some("mp4"), Some(&json!({"type":"file","path":image}))).unwrap();
        let image_mp4 = files.0.join("image.mp4");
        encode(&image_options, &image_mp4, None);
        let pixels = rgba(&image_mp4, "1.8");
        close(pixel(&pixels, 0, 0), &[32,64,128,255], 10);
        close(pixel(&pixels, 127, 71), &[32,64,128,255], 10);
        let background = files.0.join("short background.mp4");
        convert(&["-f","lavfi","-i","color=c=0x204080:s=256x72:r=30:d=0.3","-f","lavfi","-i","sine=frequency=880:duration=0.3","-c:v","libx264","-pix_fmt","yuv420p","-c:a","aac","-shortest",background.to_str().unwrap()]);
        let song = files.0.join("song.wav");
        convert(&["-f","lavfi","-i","sine=frequency=440:sample_rate=48000:duration=1.1",song.to_str().unwrap()]);
        let video = files.0.join("looped.mp4");
        let options = VideoOptions::parse(Some("mp4"), Some(&json!({"type":"file","path":background}))).unwrap();
        encode(&options, &video, Some(&song));
        let info = metadata(&video);
        assert!(info.contains("Duration: 00:00:02.00") && info.contains("Audio: aac"), "{info}");
        close(pixel(&rgba(&video, "1.8"), 0, 0), &[32,64,128,255], 12);
        let audio = convert(&["-ss","0.1","-i",video.to_str().unwrap(),"-t","0.5","-vn","-ac","1","-ar","48000","-f","f32le","pipe:1"]);
        assert!(energy(&audio, 440.0) > 10.0 * energy(&audio, 880.0), "MP4 must contain the selected song instead of background-video audio");
        let tail = convert(&["-ss","1.6","-i",video.to_str().unwrap(),"-t","0.2","-vn","-ac","1","-ar","48000","-f","f32le","pipe:1"]);
        assert!(tail.len() > 1000 && tail.chunks_exact(4).all(|bytes| f32::from_le_bytes(bytes.try_into().unwrap()).abs() < 0.01), "Short song audio must pad to video duration");
        assert!(options.validate_output(&background).is_err(), "Export must not destroy the selected background");
    }
}
