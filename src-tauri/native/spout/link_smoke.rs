use std::ffi::{c_char, c_void};

#[link(name = "rustmusic_pitch_smoke", kind = "static")]
extern "C" {
    fn rm_pitch_new(channels: i32, rate: i32) -> *mut c_void;
    fn rm_pitch_delete(pitch: *mut c_void);
    fn rm_pitch_latency(pitch: *mut c_void) -> i32;
    fn rm_pitch_process(pitch: *mut c_void, input: *mut f32, output: *mut f32, frames: i32, semitones: f32);
}

#[link(name = "rustmusic_spout", kind = "static")]
extern "C" {
    fn rustmusic_spout_create(device: *mut c_void, name: *const c_char) -> *mut c_void;
}

fn main() {
    unsafe {
        // Force both real native bridges into a program using Rust's default CRT.
        assert!(rustmusic_spout_create(std::ptr::null_mut(), c"smoke".as_ptr()).is_null());
        let pitch = rm_pitch_new(2, 48000);
        assert!(!pitch.is_null());
        assert!(rm_pitch_latency(pitch) > 0);
        let mut input = [0.0_f32; 512];
        let mut output = [0.0_f32; 512];
        rm_pitch_process(pitch, input.as_mut_ptr(), output.as_mut_ptr(), 256, 1.0);
        assert!(output.iter().all(|sample| sample.is_finite()));
        rm_pitch_delete(pitch);
    }
    println!("PASS: Rust default CRT links and runs the actual static pitch and Spout bridges");
}
