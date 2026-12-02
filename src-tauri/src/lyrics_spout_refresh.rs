use std::time::{Duration, Instant};

pub struct SongRefresh {
    sequence: u64,
    reconnect_at: Option<Instant>,
}

impl SongRefresh {
    pub fn new(sequence: u64) -> Self {
        Self { sequence, reconnect_at: None }
    }

    pub fn request(&mut self, sequence: u64, now: Instant) -> bool {
        if sequence <= self.sequence { return false; }
        self.sequence = sequence;
        if self.reconnect_at.is_some() { return false; }
        self.reconnect_at = Some(now + Duration::from_millis(500));
        true
    }

    pub fn reconnect_due(&mut self, now: Instant) -> bool {
        if !self.reconnect_at.is_some_and(|deadline| now >= deadline) { return false; }
        self.reconnect_at = None;
        true
    }

    pub fn cancel(&mut self) {
        self.reconnect_at = None;
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_a_new_playback_releases_the_sender() {
        let now = Instant::now();
        let mut refresh = SongRefresh::new(12);
        assert!(!refresh.request(12, now), "starting an output must establish its baseline without another disconnect");
        assert!(!refresh.reconnect_due(now + Duration::from_secs(3600)), "elapsed time alone must never refresh Spout");
        assert!(refresh.request(13, now), "each new playback releases the old sender, including replaying the same track");
        assert!(!refresh.request(13, now), "repeated notifications must not create a refresh loop");
        assert!(!refresh.request(11, now), "late notifications must not replay an old refresh");
        assert!(!refresh.reconnect_due(now + Duration::from_millis(499)));
        assert!(refresh.reconnect_due(now + Duration::from_millis(500)), "receivers get the same half-second release interval as before");
        assert!(!refresh.reconnect_due(now + Duration::from_secs(300)), "a song triggers one reconnect only");
        assert!(refresh.request(14, now + Duration::from_secs(301)));
    }

    #[test]
    fn fast_song_changes_share_the_pending_release_and_disabling_cancels_it() {
        let now = Instant::now();
        let mut refresh = SongRefresh::new(0);
        assert!(refresh.request(1, now));
        assert!(!refresh.request(2, now + Duration::from_millis(400)), "an already released sender has no resources left to release again");
        assert!(refresh.reconnect_due(now + Duration::from_millis(500)), "rapid skipping must not keep postponing the reconnect");
        assert!(!refresh.request(2, now + Duration::from_millis(501)));
        assert!(refresh.request(3, now + Duration::from_secs(1)));
        refresh.cancel();
        assert!(!refresh.reconnect_due(now + Duration::from_secs(2)), "turning Spout off must not resurrect its sender");
    }
}
