//! One result sidecar per audio path: independent jobs cannot overwrite an index.
use super::{AccompanimentResult, valid_wav};
use std::{collections::HashSet, fs, io::Write, path::Path};

#[derive(Clone, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct Management {
    deleted: HashSet<String>,
    defaults: std::collections::HashMap<String, String>,
}

static MANAGEMENT_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

fn item_key(result: &AccompanimentResult) -> String {
    if result.path.starts_with("cloud:") {
        format!("{}:{}", result.cloud_account.as_deref().unwrap_or(""), result.path)
    } else { result.path.replace('\\', "/").to_lowercase() }
}

fn source_key(result: &AccompanimentResult) -> String {
    if !result.source_kind.is_empty() && !result.source_id.is_empty() {
        format!("{}:{}:{}", result.source_kind, result.source_id, super::shared::stem(result))
    } else if let Some(path) = &result.original_source {
        format!("path:{}:{}", path.replace('\\', "/").to_lowercase(), super::shared::stem(result))
    } else {
        format!("metadata:{}:{}:{}:{}:{}", result.title.trim().to_lowercase(), result.artist.trim().to_lowercase(),
            result.album.trim().to_lowercase(), result.duration_ms, super::shared::stem(result))
    }
}

fn read_management(directory: &Path) -> Result<Management, String> {
    match fs::read(directory.join("library-management.json")) {
        Ok(bytes) => serde_json::from_slice(&bytes).map_err(|e| format!("读取伴奏管理设置失败: {e}")),
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => Ok(Management::default()),
        Err(e) => Err(e.to_string()),
    }
}

fn save_management(directory: &Path, value: &Management) -> Result<(), String> {
    fs::create_dir_all(directory).map_err(|e| e.to_string())?;
    let target = directory.join("library-management.json");
    let temp = target.with_extension(format!("{}.partial", rand::random::<u64>()));
    fs::write(&temp, serde_json::to_vec(value).map_err(|e| e.to_string())?).map_err(|e| e.to_string())?;
    fs::rename(temp, target).map_err(|e| e.to_string())
}

pub(super) fn managed(directory: &Path, mut results: Vec<AccompanimentResult>) -> Result<Vec<AccompanimentResult>, String> {
    let _guard = MANAGEMENT_LOCK.lock().map_err(|e| e.to_string())?;
    let management = read_management(directory)?;
    results.retain(|result| !management.deleted.contains(&item_key(result)));
    for result in &mut results {
        result.is_default = management.defaults.get(&source_key(result)) == Some(&item_key(result));
        if let Some(path) = result.vocals_path.clone().or_else(|| result.vocals_cloud_id.map(|id| format!("cloud:{id}"))) {
            let mut vocal = result.clone(); vocal.path = path; vocal.stem = "vocals".into();
            if management.deleted.contains(&item_key(&vocal)) { result.vocals_path = None; result.vocals_cloud_id = None; }
        }
    }
    Ok(results)
}

pub(super) fn set_default(directory: &Path, result: &AccompanimentResult) -> Result<(), String> {
    let _guard = MANAGEMENT_LOCK.lock().map_err(|e| e.to_string())?;
    let mut management = read_management(directory)?;
    management.defaults.insert(source_key(result), item_key(result));
    save_management(directory, &management)
}

pub(super) fn has_cloud_default(directory: &Path, result: &AccompanimentResult) -> Result<bool, String> {
    let _guard = MANAGEMENT_LOCK.lock().map_err(|e| e.to_string())?;
    Ok(read_management(directory)?.defaults.get(&source_key(result)).is_some_and(|key| key.contains(":cloud:")))
}

pub(super) fn restore_generated(directory: &Path, result: &AccompanimentResult) -> Result<(), String> {
    let _guard = MANAGEMENT_LOCK.lock().map_err(|e| e.to_string())?;
    let mut management = read_management(directory)?;
    let mut changed = management.deleted.remove(&item_key(result));
    if let Some(id) = result.cloud_id {
        changed |= management.deleted.remove(&format!("{}:cloud:{id}", result.cloud_account.as_deref().unwrap_or("")));
    }
    if changed { save_management(directory, &management)?; }
    Ok(())
}

pub(super) fn delete(directory: &Path, result: &AccompanimentResult) -> Result<(), String> {
    let _guard = MANAGEMENT_LOCK.lock().map_err(|e| e.to_string())?;
    let mut management = read_management(directory)?;
    let previous = management.clone();
    let key = item_key(result);
    // Validate the exact generated file before recording deletion; source songs are never accepted.
    let audio = if result.path.starts_with("cloud:") { None } else {
        let root = fs::canonicalize(directory).map_err(|e| e.to_string())?;
        let path = fs::canonicalize(&result.path).map_err(|e| e.to_string())?;
        if !path.starts_with(&root) || path.extension().is_none_or(|ext| !ext.eq_ignore_ascii_case("wav"))
            || result.original_source.as_deref().and_then(|p| fs::canonicalize(p).ok()).as_ref() == Some(&path) {
            return Err("只能删除已生成的伴奏文件".into());
        }
        Some(path)
    };
    management.deleted.insert(key.clone());
    if let Some(id) = result.cloud_id {
        management.deleted.insert(format!("{}:cloud:{id}", result.cloud_account.as_deref().unwrap_or("")));
    }
    management.defaults.retain(|_, value| value != &key);
    // Persist the tombstone first so an interrupted cleanup cannot resurrect the item via cloud sync.
    save_management(directory, &management)?;
    if let Some(audio) = audio {
        if let Err(error) = fs::remove_file(&audio) {
            save_management(directory, &previous)?;
            return Err(format!("删除伴奏失败，请先停止播放此音轨: {error}"));
        }
        for sidecar in [audio.with_extension("wav.result.json"), audio.with_extension("wav.cache.json")] {
            match fs::remove_file(sidecar) {
                Ok(()) => {}, Err(e) if e.kind() == std::io::ErrorKind::NotFound => {}, Err(e) => return Err(e.to_string()),
            }
        }
    }
    Ok(())
}

pub(super) fn persist(result: &AccompanimentResult) -> Result<(), String> {
    let audio = Path::new(&result.path);
    if !valid_wav(audio) { return Err("Cannot save an invalid accompaniment".into()); }
    let sidecar = audio.with_extension("wav.result.json");
    let temporary = audio.with_extension(format!("wav.result.{}.partial", rand::random::<u64>()));
    let bytes = serde_json::to_vec(result).map_err(|error| error.to_string())?;
    let saved = (|| -> std::io::Result<()> {
        let mut file = fs::OpenOptions::new().create_new(true).write(true).open(&temporary)?;
        file.write_all(&bytes)?;
        file.sync_all()?;
        drop(file);
        fs::rename(&temporary, &sidecar)
    })();
    if let Err(error) = saved {
        let _ = fs::remove_file(&temporary);
        return Err(format!("保存伴奏列表失败（本地音频保留）: {error}"));
    }
    Ok(())
}

pub(super) fn list(directory: &Path) -> Result<Vec<AccompanimentResult>, String> {
    let entries = match fs::read_dir(directory) {
        Ok(entries) => entries,
        Err(error) if error.kind() == std::io::ErrorKind::NotFound => return Ok(Vec::new()),
        Err(error) => return Err(error.to_string()),
    };
    let mut paths = entries.map(|entry| entry.map(|entry| entry.path()))
        .collect::<Result<Vec<_>, _>>().map_err(|error| error.to_string())?;
    paths.sort();
    let mut seen = HashSet::new();
    let mut results = Vec::new();
    for audio in paths {
        if !audio.extension().is_some_and(|ext| ext.eq_ignore_ascii_case("wav")) || !valid_wav(&audio) { continue; }
        let canonical = fs::canonicalize(&audio).map_err(|error| error.to_string())?;
        let key = canonical.to_string_lossy().into_owned();
        #[cfg(windows)]
        let key = key.to_lowercase();
        if !seen.insert(key) { continue; }
        let known = fs::read(audio.with_extension("wav.result.json")).ok()
            .and_then(|bytes| serde_json::from_slice::<AccompanimentResult>(&bytes).ok())
            .filter(|result| fs::canonicalize(&result.path).ok().as_ref() == Some(&canonical));
        results.push(known.unwrap_or_else(|| AccompanimentResult {
            path: audio.to_string_lossy().into_owned(),
            title: audio.file_stem().unwrap_or_default().to_string_lossy().into_owned(),
            artist: String::new(), album: String::new(),
            device: String::new(), model: String::new(),
            upload_status: "local_only".into(), upload_error: None,
            source_kind: String::new(), source_id: String::new(),
            cover: String::new(), duration_ms: 0,
            ..Default::default()
        }));
    }
    Ok(results)
}

#[cfg(test)]
mod tests {
    use super::*;
    fn directory() -> std::path::PathBuf {
        let dir=std::env::temp_dir().join(format!("rustmusic-library-{}",rand::random::<u64>()));
        fs::create_dir(&dir).unwrap(); dir
    }
    fn fixture(dir:&Path,name:&str)->AccompanimentResult {
        let audio=dir.join(format!("{name}.wav"));
        let mut wav=vec![0u8;1200];
        wav[..4].copy_from_slice(b"RIFF"); wav[8..12].copy_from_slice(b"WAVE"); wav[40..44].copy_from_slice(b"data");
        fs::write(&audio,wav).unwrap();
        AccompanimentResult { path:audio.to_string_lossy().into_owned(),title:name.into(),
            artist:"real artist".into(),album:"real album".into(),device:"gpu-directml".into(),
            model:super::super::MODEL.into(),upload_status:"failed_local_preserved".into(),
            upload_error:Some("fixture network failure".into()),source_kind:"netease".into(),source_id:"42".into(),
            cover:"https://fixture/real-cover.jpg".into(),duration_ms:234567, ..Default::default() }
    }
    #[test]
    fn migration_preserves_default_deleted_and_source_links_with_canonical_windows_paths() {
        let source = directory();
        let target = directory();
        let mut result = fixture(&source, "song");
        result.source_kind.clear(); result.source_id.clear();
        result.original_source = Some(source.join("original.flac").to_string_lossy().into_owned());
        persist(&result).unwrap();
        set_default(&source, &result).unwrap();
        let mut management = read_management(&source).unwrap();
        management.deleted.insert(source.join("deleted.wav").to_string_lossy().replace('\\', "/").to_lowercase());
        save_management(&source, &management).unwrap();
        for entry in fs::read_dir(&source).unwrap() {
            let entry = entry.unwrap(); fs::copy(entry.path(), target.join(entry.file_name())).unwrap();
        }
        crate::storage::rewrite_json_paths(&target, &fs::canonicalize(&source).unwrap(), &fs::canonicalize(&target).unwrap()).unwrap();
        let items = managed(&target, list(&target).unwrap()).unwrap();
        assert!(items[0].is_default, "moving generated audio must retain the user's selected default");
        assert_eq!(items[0].original_source.as_deref(), Some(crate::library::norm_path(&target.join("original.flac")).as_str()), "source association must move with local source files");
        let management = read_management(&target).unwrap();
        assert!(management.deleted.contains(&target.join("deleted.wav").to_string_lossy().replace('\\', "/").to_lowercase()), "deleted results must not reappear after a directory move");
        fs::remove_dir_all(source).unwrap(); fs::remove_dir_all(target).unwrap();
    }
    #[test]
    fn deleting_one_generated_version_preserves_source_and_other_versions() {
        let dir = directory();
        let source = dir.parent().unwrap().join(format!("original-{}.wav", rand::random::<u64>()));
        fs::write(&source, b"original song must survive").unwrap();
        let mut first = fixture(&dir, "first");
        first.original_source = Some(source.to_string_lossy().into_owned());
        first.cloud_id = Some(42); first.cloud_account = Some("account".into());
        let second = fixture(&dir, "second");
        persist(&first).unwrap(); persist(&second).unwrap();
        set_default(&dir, &first).unwrap();
        let known = managed(&dir, list(&dir).unwrap()).unwrap();
        assert!(known.iter().find(|r| r.path == first.path).unwrap().is_default);
        delete(&dir, &first).unwrap();
        assert!(!Path::new(&first.path).exists());
        assert!(!Path::new(&first.path).with_extension("wav.result.json").exists());
        assert_eq!(fs::read(&source).unwrap(), b"original song must survive");
        let mut cloud = first.clone(); cloud.path = "cloud:42".into();
        let remaining = managed(&dir, vec![first.clone(), second.clone(), cloud]).unwrap();
        assert_eq!(remaining.len(), 1, "A deleted local version must not resurrect through its cloud mirror");
        assert_eq!(remaining[0].path, second.path);
        assert!(!remaining[0].is_default, "Deleting the default must clear its selection without deleting alternatives");
        let regenerated = fixture(&dir, "first"); persist(&regenerated).unwrap();
        restore_generated(&dir, &regenerated).unwrap();
        assert_eq!(managed(&dir, list(&dir).unwrap()).unwrap().len(), 2,
            "An explicitly regenerated same-path render must be available again after deletion");
        let mut dangerous = first.clone(); dangerous.path = source.to_string_lossy().into_owned();
        assert!(delete(&dir, &dangerous).is_err(), "Outside source audio is never a generated library deletion target");
        fs::remove_file(source).unwrap(); fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn cloud_defaults_and_deletions_are_local_and_account_scoped() {
        let dir = directory();
        let cloud = AccompanimentResult { path:"cloud:42".into(), cloud_id:Some(42), cloud_account:Some("one".into()),
            source_kind:"qq".into(), source_id:"song".into(), ..Default::default() };
        let mut other = cloud.clone(); other.cloud_account = Some("two".into());
        set_default(&dir, &cloud).unwrap();
        assert!(has_cloud_default(&dir, &cloud).unwrap());
        let visible = managed(&dir, vec![cloud.clone(), other.clone()]).unwrap();
        assert!(visible[0].is_default && !visible[1].is_default);
        delete(&dir, &cloud).unwrap();
        let visible = managed(&dir, vec![cloud, other]).unwrap();
        assert_eq!(visible.len(), 1);
        assert_eq!(visible[0].cloud_account.as_deref(), Some("two"), "Hiding this account's cloud result never hides another account's same numeric ID");
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn restart_reads_real_metadata_and_preserves_local_after_upload_failure() {
        let dir=directory();
        let mut result=fixture(&dir,"song"); persist(&result).unwrap();
        let loaded=list(&dir).unwrap(); assert_eq!(loaded.len(),1);
        assert_eq!(serde_json::to_value(&loaded[0]).unwrap(),serde_json::to_value(&result).unwrap(),
            "A restart must recover real source identity and upload failure, not guess either");
        result.upload_status="uploaded".into(); result.upload_error=None;
        persist(&result).unwrap();
        assert_eq!(list(&dir).unwrap()[0].upload_status,"uploaded","Atomic replacement must update an existing sidecar");
        fs::remove_file(&result.path).unwrap();
        assert!(list(&dir).unwrap().is_empty(),"Deleted files must not remain playable library items");
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn concurrent_jobs_keep_all_paths_and_ignore_partial_sidecars() {
        let dir=directory();
        let jobs:Vec<_>=(0..8).map(|i| {
            let result=fixture(&dir,&format!("song-{i}"));
            std::thread::spawn(move || { persist(&result).unwrap(); persist(&result).unwrap(); })
        }).collect();
        for job in jobs { job.join().unwrap(); }
        fs::write(dir.join("song-0.wav.result.fake.partial"),b"partial").unwrap();
        let loaded=list(&dir).unwrap();
        assert_eq!(loaded.len(),8,"Per-song persistence must not lose concurrent jobs or duplicate repeated results");
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn legacy_files_have_no_invented_identity_and_invalid_audio_is_excluded() {
        let dir=directory();
        fixture(&dir,"legacy");
        fs::write(dir.join("broken.wav"),b"not a wave").unwrap();
        fs::write(dir.join("legacy.wav.cache.json"),br#"{"sourceId":"not a result"}"#).unwrap();
        let loaded=list(&dir).unwrap(); assert_eq!(loaded.len(),1);
        assert_eq!(loaded[0].title,"legacy");
        assert!(loaded[0].source_kind.is_empty()&&loaded[0].source_id.is_empty()&&loaded[0].model.is_empty(),
            "A filename/cache does not establish the original song, model or account");
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn display_suffix_never_overwrites_original_title_and_old_metadata_still_loads() {
        let dir=directory(); let result=fixture(&dir,"original title");
        assert_eq!(super::super::accompaniment_title(&result.title),"original title（伴奏）");
        assert_eq!(super::super::accompaniment_title("original title（伴奏）"),"original title（伴奏）");
        persist(&result).unwrap();
        assert_eq!(list(&dir).unwrap()[0].title,"original title","Only display/upload names get the accompaniment suffix");
        let mut old=serde_json::to_value(result).unwrap();
        old.as_object_mut().unwrap().remove("cover");
        old.as_object_mut().unwrap().remove("durationMs");
        let parsed:AccompanimentResult=serde_json::from_value(old).unwrap();
        assert!(parsed.cover.is_empty()); assert_eq!(parsed.duration_ms,0);
        fs::remove_dir_all(dir).unwrap();
    }
    #[test]
    fn accompaniment_keeps_provider_specific_lyric_lookup_identity() {
        for (kind,id) in [("qq","qq-mid"),("bilibili","BV-real-id"),("navidrome","server-song-id")] {
            assert_eq!(super::super::accompaniment_lyrics_qid(kind,id).as_deref(),Some(id),
                "The original provider's lyric lookup key must survive playing a local accompaniment");
        }
        for kind in ["netease","kugou","track",""] {
            assert_eq!(super::super::accompaniment_lyrics_qid(kind,"42"),None,
                "Providers using nid, kgid or local track ID must not be relabeled as QQ");
        }
    }
}
