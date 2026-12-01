//! Opt-in real-engine check, excluded from production.
use tauri::Manager;

pub async fn run(app: &tauri::AppHandle) -> Result<serde_json::Value, String> {
    let path = std::env::var("RUSTMUSIC_ACCEPTANCE_AUDIO").map_err(|e| e.to_string())?;
    let nonce = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_err(|e| e.to_string())?.as_millis();
    let first_id = format!("9{nonce}1");
    let second_id = format!("9{nonce}2");
    let play = |id: &str| crate::accompaniment::play_accompaniment(
        app.state(), path.clone(), "Pitch playback check".into(),
        "Fixture".into(), String::new(), "netease".into(), id.into(), None, None);
    play(&first_id).await?;
    crate::commands::set_pitch_shift(app.state(), 3.0)?;
    if crate::commands::get_pitch_shift(app.state()) != 3.0 { return Err("Pitch command did not apply".into()); }
    crate::commands::pause(app.state()).await?;
    crate::commands::seek(app.state(), 2000).await?;
    if crate::commands::get_pitch_shift(app.state()) != 3.0 { return Err("Pause/seek reset current pitch".into()); }
    let engine = app.state::<crate::AppState>().engine.clone();
    engine.switch_output_device(None)?;
    if crate::commands::get_pitch_shift(app.state()) != 3.0 { return Err("Output switch reset current pitch".into()); }
    let original = engine.current.read().clone().ok_or("Pitch fixture did not start")?;
    let mut missing = original.clone();
    missing.nid = Some(1);
    missing.path = app.state::<crate::AppState>().app_data.join("missing-pitch-fixture.wav").to_string_lossy().into_owned();
    if engine.play_file(missing).is_ok() || engine.pitch.semitones() != 3.0 || engine.current.read().as_ref().map(|track| track.nid) != Some(original.nid) {
        return Err("Failed playback changed the active song or pitch".into());
    }
    let stem = app.state::<crate::AppState>().app_data.join("pitch-companion.wav");
    std::fs::copy(&path, &stem).map_err(|e| e.to_string())?;
    engine.prepare_stem(&path, &stem.to_string_lossy(), true, true)?;
    engine.prepare_stem(&path, &stem.to_string_lossy(), false, true)?;
    if engine.pitch.semitones() != 3.0 { return Err("Switching original/stem audio changed the remembered pitch".into()); }
    let mut original_info = original.clone(); original_info.quality = Some("FLAC".into());
    engine.play_file(original_info)?;
    let mut stem_info = original.clone(); stem_info.path = stem.to_string_lossy().into_owned();
    engine.play_file(stem_info)?;
    if engine.pitch.semitones() != 3.0 { return Err("Standalone accompaniment did not share the original song pitch".into()); }
    play(&second_id).await?;
    if crate::commands::get_pitch_shift(app.state()) != 0.0 { return Err("Next song inherited old pitch".into()); }
    crate::commands::set_pitch_shift(app.state(), -2.0)?;
    play(&first_id).await?;
    if crate::commands::get_pitch_shift(app.state()) != 3.0 { return Err("Previous song lost its remembered pitch".into()); }
    play(&second_id).await?;
    if crate::commands::get_pitch_shift(app.state()) != -2.0 { return Err("Next song lost its own remembered pitch".into()); }
    let mut url_song = original.clone(); url_song.kind = "url".into(); url_song.nid = None;
    engine.play_file(url_song.clone())?;
    engine.set_pitch_shift(5.0)?;
    crate::accompaniment::play_accompaniment(app.state(), stem.to_string_lossy().into_owned(), "URL fixture".into(),
        "Fixture".into(), String::new(), "url".into(), path.clone(), None, None).await?;
    if engine.pitch.semitones() != 5.0 { return Err("URL accompaniment lost the original source pitch".into()); }
    engine.play_file(url_song)?;
    if engine.pitch.semitones() != 5.0 { return Err("URL original did not restore its shared pitch".into()); }
    crate::commands::stop(app.state()).await?;
    Ok(serde_json::json!({"realEngine":true,"pitchCommandApplied":true,
        "pauseSeekRetainedPitch":true,"outputSwitchRetainedPitch":true,
        "unseenSongResetPitch":true,"eachSongRestoredPitch":true,"failedStartPreservedSongAndPitch":true,
        "dualTrackToggleRetainedPitch":true,"originalAndStandaloneStemSharedPitch":true,
        "customUrlOriginalAndStemSharedPitch":true,"subjectiveQualityVerified":false}))
}
