#[path = "../../src-tauri/src/engine/accompaniment_gain.rs"]
mod gain;

use gain::{validate_gain, GainState, PlaybackMode};

fn close(actual: f32, expected: f32) {
    assert!((actual - expected).abs() < 0.00001, "expected {expected}, got {actual}");
}

#[test]
fn accepted_offsets_match_the_user_visible_percentage_point_range() {
    for offset in -50..=50 {
        assert!(validate_gain(offset).is_ok());
    }
    for offset in [i32::MIN, -51, 51, i32::MAX] {
        assert!(validate_gain(offset).is_err(), "invalid offset {offset} accepted");
    }
}

#[test]
fn saved_song_role_distinguishes_vocals_from_accompaniment() {
    assert_eq!(PlaybackMode::for_quality(Some("AI \u{4f34}\u{594f}")), PlaybackMode::Instrumental);
    assert_eq!(PlaybackMode::for_quality(Some("AI \u{4eba}\u{58f0}")), PlaybackMode::Vocals);
    for quality in [None, Some("lossless"), Some("")] {
        assert_eq!(PlaybackMode::for_quality(quality), PlaybackMode::Original);
    }
}

#[test]
fn default_preferences_leave_ordinary_music_unchanged() {
    let state = GainState::default();
    assert_eq!(state.mode, PlaybackMode::Original);
    assert_eq!(state.gain, 0);
    assert!(!state.realtime_available);
    close(state.effective_volume(0.5, true), 0.5);
}

#[test]
fn accompaniment_offsets_are_percentage_points_and_preserve_master_volume() {
    let master = 0.5;
    let mut state = GainState { gain: 20, mode: PlaybackMode::Instrumental, realtime_available: true };
    close(state.effective_volume(master, false), 0.7);
    state.mode = PlaybackMode::Original;
    close(state.effective_volume(master, false), 0.5);
    state.mode = PlaybackMode::Vocals;
    close(state.effective_volume(master, true), 0.5);
    close(master, 0.5);
}

#[test]
fn realtime_gain_requires_both_enabled_removal_and_a_usable_source() {
    for available in [false, true] {
        let state = GainState { gain: 20, mode: PlaybackMode::Original, realtime_available: available };
        close(state.effective_volume(0.5, false), 0.5);
        close(state.effective_volume(0.5, true), if available { 0.7 } else { 0.5 });
    }
}

#[test]
fn vocals_bypass_gain_even_when_realtime_removal_is_enabled() {
    for offset in [-50, 20, 50] {
        let state = GainState { gain: offset, mode: PlaybackMode::Vocals, realtime_available: true };
        close(state.effective_volume(0.5, true), 0.5);
    }
}

#[test]
fn offsets_keep_amplification_and_floor_only_below_zero() {
    let mut state = GainState { gain: 50, mode: PlaybackMode::Instrumental, realtime_available: false };
    close(state.effective_volume(1.0, false), 1.5);
    state.gain = -50;
    close(state.effective_volume(0.1, false), 0.0);
    state.gain = 20;
    close(state.effective_volume(0.0, false), 0.2);
}

#[test]
fn every_valid_offset_obeys_song_role_and_realtime_gating() {
    for offset in -50..=50 {
        for master in [0.0, 0.1, 0.5, 1.0] {
            let adjusted = (master + offset as f32 / 100.0).max(0.0);
            for available in [false, true] {
                for enabled in [false, true] {
                    let mut state = GainState { gain: offset, mode: PlaybackMode::Instrumental, realtime_available: available };
                    close(state.effective_volume(master, enabled), adjusted);
                    state.mode = PlaybackMode::Vocals;
                    close(state.effective_volume(master, enabled), master);
                    state.mode = PlaybackMode::Original;
                    close(state.effective_volume(master, enabled), if available && enabled { adjusted } else { master });
                }
            }
        }
    }
}
