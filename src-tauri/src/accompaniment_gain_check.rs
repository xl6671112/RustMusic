//! Opt-in real-engine volume check, excluded from production.
use tauri::{Listener, Manager};

fn check(engine: &crate::engine::Engine, master: f32, output: f32) -> Result<(), String> {
    let (atomic, sink, _) = engine.acceptance_accompaniment_output();
    if (engine.volume() - master).abs() > 0.0001 || (atomic - output).abs() > 0.0001 || (sink - output).abs() > 0.0001 {
        return Err(format!("Expected master={master} output={output}; actual master={} atomic={atomic} sink={sink}", engine.volume()));
    }
    Ok(())
}

pub async fn run(app: &tauri::AppHandle, restore_only: bool) -> Result<serde_json::Value, String> {
    let engine = app.state::<crate::AppState>().engine.clone();
    if restore_only {
        if crate::commands::get_accompaniment_gain(app.state()) != 20 { return Err("Saved gain was not restored after restarting the process".into()); }
        check(&engine, 0.5, 0.5)?;
        return Ok(serde_json::json!({"gainRestoredAfterProcessRestart":true,"masterRestoredIndependently":true}));
    }
    let path = std::env::var("RUSTMUSIC_ACCEPTANCE_AUDIO").map_err(|e| e.to_string())?;
    let stem = app.state::<crate::AppState>().app_data.join("gain-companion.wav");
    std::fs::copy(&path, &stem).map_err(|e| e.to_string())?;
    crate::commands::set_volume(app.state(), 0.5).await?;
    let events = std::sync::Arc::new(parking_lot::Mutex::new(Vec::<i32>::new()));
    let seen = events.clone();
    let listener = app.listen("player://accompaniment-gain", move |event| {
        if let Ok(gain) = serde_json::from_str(event.payload()) { seen.lock().push(gain); }
    });
    crate::commands::set_accompaniment_gain(app.state(), 20)?;
    crate::accompaniment::play_accompaniment(app.state(), path.clone(), "Gain fixture".into(),
        "Fixture".into(), String::new(), "netease".into(), "998732456".into(), None, None).await?;
    check(&engine, 0.5, 0.7)?;
    let mut original = engine.current.read().clone().ok_or("Gain fixture did not start")?;
    original.quality = Some("FLAC".into());
    engine.play_file(original.clone())?;
    check(&engine, 0.5, 0.5)?;
    let mut target = original.clone();
    target.path = stem.to_string_lossy().into_owned();
    crate::accompaniment::switch_accompaniment(app.clone(), path.clone(), target.clone(), Some(true), Some("instrumental".into())).await?;
    check(&engine, 0.5, 0.7)?;
    crate::commands::pause(app.state()).await?;
    crate::commands::seek(app.state(), 2000).await?;
    check(&engine, 0.5, 0.7)?;
    engine.switch_output_device(None)?;
    check(&engine, 0.5, 0.7)?;
    crate::commands::resume(app.state()).await?;
    check(&engine, 0.5, 0.7)?;
    let mut missing = original.clone(); missing.path = stem.with_file_name("missing-gain.wav").to_string_lossy().into_owned();
    if engine.play_file(missing).is_ok() { return Err("Missing source unexpectedly played".into()); }
    check(&engine, 0.5, 0.7)?;
    crate::accompaniment::switch_accompaniment(app.clone(), path.clone(), original.clone(), Some(false), None).await?;
    check(&engine, 0.5, 0.5)?;
    crate::accompaniment::switch_accompaniment(app.clone(), path.clone(), target.clone(), Some(true), Some("vocals".into())).await?;
    crate::commands::set_vocal_removal(app.clone(), app.state(), 100.0)?;
    check(&engine, 0.5, 0.5)?;
    crate::commands::set_vocal_removal(app.clone(), app.state(), 0.0)?;
    crate::accompaniment::play_accompaniment(app.state(), target.path.clone(), "Gain fixture（人声）".into(),
        "Fixture".into(), String::new(), "netease".into(), "998732456".into(), None, None).await?;
    check(&engine, 0.5, 0.5)?;
    crate::accompaniment::play_accompaniment(app.state(), target.path.clone(), "Gain fixture".into(),
        "Fixture".into(), String::new(), "netease".into(), "998732456".into(), None, None).await?;
    check(&engine, 0.5, 0.7)?;
    crate::commands::set_volume(app.state(), 0.3).await?;
    check(&engine, 0.3, 0.5)?;
    crate::commands::set_accompaniment_gain(app.state(), -50)?;
    check(&engine, 0.3, 0.0)?;
    crate::commands::set_volume(app.state(), 1.0).await?;
    crate::commands::set_accompaniment_gain(app.state(), 50)?;
    check(&engine, 1.0, 1.5)?;
    crate::commands::set_volume(app.state(), 0.0).await?;
    crate::commands::set_accompaniment_gain(app.state(), 20)?;
    check(&engine, 0.0, 0.2)?;
    engine.play_file(original.clone())?;
    check(&engine, 0.0, 0.0)?;
    crate::commands::set_volume(app.state(), 0.5).await?;
    if !engine.acceptance_accompaniment_output().2 { return Err("Realtime separation plugin was unavailable for the live-mode test".into()); }
    crate::commands::set_vocal_removal(app.clone(), app.state(), 100.0)?;
    check(&engine, 0.5, 0.7)?;
    crate::commands::set_vocal_removal(app.clone(), app.state(), 0.0)?;
    check(&engine, 0.5, 0.5)?;
    let old_plugin = std::env::var_os("RUSTMUSIC_REMIX_PLUGIN");
    std::env::set_var("RUSTMUSIC_REMIX_PLUGIN", stem.with_file_name("absent-remix.dll"));
    let bypass = engine.play_file(original.clone());
    if let Some(value) = old_plugin { std::env::set_var("RUSTMUSIC_REMIX_PLUGIN", value); } else { std::env::remove_var("RUSTMUSIC_REMIX_PLUGIN"); }
    bypass?;
    crate::commands::set_vocal_removal(app.clone(), app.state(), 100.0)?;
    if engine.acceptance_accompaniment_output().2 { return Err("Missing plugin unexpectedly marked realtime processing available".into()); }
    check(&engine, 0.5, 0.5)?;
    crate::commands::set_vocal_removal(app.clone(), app.state(), 0.0)?;
    engine.play_file(original)?;
    for invalid in [-51, 51] {
        if crate::commands::set_accompaniment_gain(app.state(), invalid).is_ok() { return Err("Out-of-range gain was accepted".into()); }
    }
    if crate::commands::get_accompaniment_gain(app.state()) != 20 { return Err("Invalid gain changed the active setting".into()); }
    let saved = crate::db::get_setting(&app.state::<crate::AppState>().db.lock(), "accompaniment_gain");
    if saved.as_deref() != Some("20") { return Err("Gain did not persist independently of master".into()); }
    engine.restore_accompaniment_gain("invalid");
    if engine.accompaniment_gain() != 0 { return Err("Malformed saved gain was not reset".into()); }
    engine.restore_accompaniment_gain(saved.as_deref().unwrap());
    if engine.accompaniment_gain() != 20 || !events.lock().contains(&20) { return Err("Gain restore or change event failed".into()); }
    app.unlisten(listener);
    crate::commands::stop(app.state()).await?;
    Ok(serde_json::json!({"realEngine":true,"sharedPlayerVolumeVerified":true,
        "master50Plus20Equals70":true,"originalRetainsMaster":true,"aiVocalsRetainMaster":true,
        "standaloneInstrumentalGain":true,"pauseSeekResumeGain":true,"outputSwitchGain":true,
        "failedStartPreservesGainAndStem":true,"changingMasterUpdatesAccompaniment":true,
        "minus50ClampsAtZero":true,"plus50Allows150":true,"zeroMasterPlus20Equals20":true,
        "realtimeEnabledAndDisabled":true,"unavailableRealtimeDoesNotChangeOriginal":true,
        "invalidGainRejected":true,"gainSavedRestoredAndEmitted":true,"exclusiveHardwareVerified":false}))
}
