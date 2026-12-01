#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub(super) enum PlaybackMode {
    #[default]
    Original,
    Instrumental,
    Vocals,
}

impl PlaybackMode {
    pub fn for_quality(quality: Option<&str>) -> Self {
        match quality {
            Some("AI 伴奏") => Self::Instrumental,
            Some("AI 人声") => Self::Vocals,
            _ => Self::Original,
        }
    }
}

#[derive(Clone, Copy, Debug, Default)]
pub(super) struct GainState {
    pub gain: i32,
    pub mode: PlaybackMode,
    pub realtime_available: bool,
}

pub(super) fn validate_gain(gain: i32) -> Result<(), String> {
    if !(-50..=50).contains(&gain) {
        return Err("Accompaniment gain must be an integer between -50 and 50".into());
    }
    Ok(())
}

impl GainState {
    pub fn effective_volume(&self, base: f32, realtime_enabled: bool) -> f32 {
        let accompaniment = self.mode == PlaybackMode::Instrumental
            || (self.mode == PlaybackMode::Original && realtime_enabled && self.realtime_available);
        if accompaniment { (base + self.gain as f32 / 100.0).max(0.0) } else { base }
    }
}
