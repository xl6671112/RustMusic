pub struct SongRefresh {
    sequence: u64,
}

impl SongRefresh {
    pub fn new(sequence: u64) -> Self {
        Self { sequence }
    }

    pub fn request(&mut self, sequence: u64) -> bool {
        if sequence <= self.sequence { return false; }
        self.sequence = sequence;
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn each_playback_refreshes_once_without_a_timer() {
        let mut refresh = SongRefresh::new(12);
        assert!(!refresh.request(12), "opening an output establishes its baseline without another refresh");
        assert!(refresh.request(13), "each playback refreshes resources, including replaying the same song");
        assert!(!refresh.request(13), "duplicate notifications must not cause a refresh loop");
        assert!(!refresh.request(11), "late notifications must not refresh the current song");
        assert!(refresh.request(14), "rapid skipping must not suppress the next playback");
    }
}
