#![allow(dead_code)]
#[path = "../../src-tauri/src/lyrics_video_options.rs"]
mod lyrics_video_options;
#[path = "../../src-tauri/src/lyrics_video_renderer.rs"]
mod lyrics_video_renderer;

fn main() {
    assert!(lyrics_video_renderer::run_if_requested(), "Use the isolated export options");
}
