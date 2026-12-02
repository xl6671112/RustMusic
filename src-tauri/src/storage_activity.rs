use std::sync::Mutex;

#[derive(Default)]
struct Gate(Mutex<(usize, bool)>);

static GATE: Gate = Gate(Mutex::new((0, false)));

pub(crate) struct Guard<'a> {
    gate: &'a Gate,
    migrating: bool,
}

impl Gate {
    fn enter(&self, migrating: bool) -> Result<Guard<'_>, String> {
        let mut state = self.0.lock().map_err(|e| e.to_string())?;
        if state.1 || (migrating && state.0 != 0) {
            return Err("请等待下载、伴奏处理或存储迁移完成后再试".into());
        }
        if migrating { state.1 = true; } else { state.0 += 1; }
        Ok(Guard { gate: self, migrating })
    }
}

impl Drop for Guard<'_> {
    fn drop(&mut self) {
        let mut state = self.gate.0.lock().unwrap_or_else(|e| e.into_inner());
        if self.migrating { state.1 = false; } else { state.0 -= 1; }
    }
}

pub(crate) fn begin() -> Result<Guard<'static>, String> { GATE.enter(false) }
pub(crate) fn migrate() -> Result<Guard<'static>, String> { GATE.enter(true) }

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn migration_never_overlaps_writers_and_releases_after_errors() {
        let gate = Gate::default();
        let first = gate.enter(false).unwrap();
        let second = gate.enter(false).unwrap();
        assert!(gate.enter(true).is_err(), "in-flight results must not be deleted during migration");
        drop(first);
        assert!(gate.enter(true).is_err());
        drop(second);
        let migration = gate.enter(true).unwrap();
        assert!(gate.enter(false).is_err(), "new writers must not capture the old location");
        assert!(gate.enter(true).is_err(), "only one migration may update paths");
        drop(migration);
        assert!(gate.enter(false).is_ok(), "an early-returned migration must release the gate");
    }
}
