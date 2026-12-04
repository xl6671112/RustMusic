use ed25519_dalek::{Signature, Verifier, VerifyingKey};
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{collections::BTreeSet, fs, io::{Read, Write}, path::{Path, PathBuf}, time::Duration};

pub const PUBLIC_KEY: &str = "18a4f79c46c309b68d1b4c59b1b0e7676ebbb33cccf14e947f071320b0bfa2ea";
const RECEIPT: &str = ".rustmusic-components.json";
const INSTALLED_MANIFEST: &str = ".rustmusic-component-manifest.json";
const INSTALLED_SIGNATURE: &str = ".rustmusic-component-manifest.sig";
const UPDATE_RECEIPT: &str = ".rustmusic-update-components.json";
const UPDATE_MANIFEST: &str = ".rustmusic-update-manifest.json";
const UPDATE_SIGNATURE: &str = ".rustmusic-update-manifest.sig";

#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Manifest {
    pub schema_version: u32, pub platform: String, pub version: String, pub components: Vec<Component>,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Component {
    pub id: String, pub name: String, pub description: String, pub version: String, pub required: bool,
    pub dependencies: Vec<String>, pub archive_url: String, pub mirrors: Vec<String>, pub size: u64,
    pub sha256: String, pub files: Vec<PayloadFile>,
}
#[derive(Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PayloadFile { pub path: String, pub size: u64, pub sha256: String }
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Pointer {
    platform: String, version: String, manifest_url: String, manifest_mirrors: Vec<String>,
    manifest_sha256: String, manifest_signature: String,
}
#[derive(Deserialize, Serialize)]
struct Receipt { version: String, selected: Vec<String> }

fn hash(value: &str) -> bool { value.len() == 64 && value.bytes().all(|c| c.is_ascii_hexdigit()) }
fn id(value: &str) -> bool { !value.is_empty() && value.len() <= 64 && value.bytes().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || matches!(c,b'-'|b'_')) }
fn https(value: &str) -> bool {
    tauri::Url::parse(value).is_ok_and(|u| u.scheme()=="https" && u.host_str().is_some() && u.username().is_empty() && u.password().is_none() && u.fragment().is_none())
}
fn version(value: &str) -> Option<Vec<u64>> {
    let parts: Vec<_> = value.split('.').collect();
    if parts.len()!=3 { return None; }
    parts.into_iter().map(|p| if p.is_empty() || !p.bytes().all(|c|c.is_ascii_digit()) { None } else { p.parse().ok() }).collect()
}
fn relative(value: &str) -> bool {
    if value.is_empty() || value.len()>240 || value.contains(['\\',':','\0']) { return false; }
    value.split('/').all(|p| {
        let stem=p.split('.').next().unwrap_or("").to_ascii_uppercase();
        !p.is_empty() && !matches!(p,"."|"..") && !p.ends_with(['.',' ']) && !p.chars().any(|c|c.is_control() || "<>\"|?*".contains(c))
            && !matches!(stem.as_str(),"CON"|"PRN"|"AUX"|"NUL") && !(stem.len()==4 && (stem.starts_with("COM")||stem.starts_with("LPT")) && matches!(stem.as_bytes()[3],b'1'..=b'9'))
    }) && !value.to_ascii_lowercase().starts_with(".rustmusic-") && !value.to_ascii_lowercase().starts_with(".component-")
}
fn linked(meta: &fs::Metadata) -> bool {
    if meta.file_type().is_symlink() { return true; }
    #[cfg(windows)] { use std::os::windows::fs::MetadataExt; return meta.file_attributes() & 0x400 != 0; }
    #[cfg(not(windows))] { false }
}
fn target(root: &Path, name: &str) -> Result<PathBuf,String> {
    if !relative(name) { return Err(format!("Invalid component path: {name}")); }
    let mut path=root.to_owned();
    if fs::symlink_metadata(root).is_ok_and(|m|linked(&m)) { return Err("Installation directory cannot be a link".into()); }
    for part in name.split('/') {
        path.push(part);
        if fs::symlink_metadata(&path).is_ok_and(|m|linked(&m)) { return Err(format!("Component path contains a link: {name}")); }
    }
    Ok(path)
}
impl Manifest {
    pub fn validate(&self) -> Result<(),String> {
        if self.schema_version!=1 || self.platform!="windows-x86_64" || version(&self.version).is_none() || self.components.is_empty() || self.components.len()>100 { return Err("Unsupported component manifest".into()); }
        let mut ids=BTreeSet::new(); let mut paths=BTreeSet::new(); let mut count=0;
        for c in &self.components {
            if !id(&c.id) || !ids.insert(c.id.clone()) || c.name.is_empty() || c.name.len()>200 || c.description.len()>4000 || c.name.chars().chain(c.description.chars()).any(|v| v.is_control() || "[]=".contains(v))
                || version(&c.version).is_none() || !https(&c.archive_url) || c.mirrors.len()>8 || c.mirrors.iter().any(|v|!https(v)) || c.size==0 || c.size>8<<30 || !hash(&c.sha256) || c.files.is_empty() { return Err(format!("Invalid component: {}",c.id)); }
            for f in &c.files {
                count+=1;
                if !relative(&f.path) || !paths.insert(f.path.to_ascii_lowercase()) || !hash(&f.sha256) || f.size>16<<30 || count>20000 { return Err(format!("Invalid or duplicate component file: {}",f.path)); }
            }
        }
        if !self.components.iter().any(|c|c.id=="core" && c.required && c.files.iter().any(|f|f.path=="rustmusic.exe")) { return Err("Required core component is missing".into()); }
        for c in &self.components { if c.dependencies.iter().any(|v|!ids.contains(v)) { return Err("Unknown component dependency".into()); } }
        Ok(())
    }
    pub fn selected(&self, requested: &[String]) -> Result<Vec<&Component>,String> {
        self.validate()?;
        let mut ids:BTreeSet<String>=requested.iter().cloned().collect();
        ids.extend(self.components.iter().filter(|c|c.required).map(|c|c.id.clone()));
        if ids.iter().any(|v|!self.components.iter().any(|c|&c.id==v)) { return Err("Unknown selected component".into()); }
        loop { let before=ids.len(); for c in &self.components { if ids.contains(&c.id) { ids.extend(c.dependencies.iter().cloned()); } } if before==ids.len() { break; } }
        Ok(self.components.iter().filter(|c|ids.contains(&c.id)).collect())
    }
}
fn digest_file(path:&Path)->Result<String,String> {
    let mut file=fs::File::open(path).map_err(|e|e.to_string())?; let mut h=Sha256::new(); let mut buf=[0;65536];
    loop { let n=file.read(&mut buf).map_err(|e|e.to_string())?; if n==0 {break;} h.update(&buf[..n]); }
    Ok(hex::encode(h.finalize()))
}
fn matches(path:&Path, expected:&PayloadFile)->Result<bool,String> {
    match fs::metadata(path) {
        Ok(meta) if meta.is_file() && meta.len()==expected.size => Ok(digest_file(path)?.eq_ignore_ascii_case(&expected.sha256)),
        Ok(_) => Ok(false), Err(e) if e.kind()==std::io::ErrorKind::NotFound => Ok(false), Err(e)=>Err(e.to_string()),
    }
}
pub fn changed_files(root:&Path, components:&[&Component])->Result<Vec<PayloadFile>,String> {
    let mut result=Vec::new();
    for c in components { for f in &c.files { if !matches(&target(root,&f.path)?,f)? { result.push(f.clone()); } } }
    Ok(result)
}
fn verify(raw:&[u8], signature:&str)->Result<Manifest,String> {
    verify_key(raw,signature,PUBLIC_KEY)
}
fn verify_key(raw:&[u8], signature:&str, public_key:&str)->Result<Manifest,String> {
    if raw.len()>16<<20 { return Err("Component manifest is too large".into()); }
    let key:[u8;32]=hex::decode(public_key).map_err(|e|e.to_string())?.try_into().map_err(|_|"Invalid update public key")?;
    let signature=Signature::from_slice(&hex::decode(signature.trim()).map_err(|_|"Invalid manifest signature")?).map_err(|_|"Invalid manifest signature")?;
    VerifyingKey::from_bytes(&key).map_err(|e|e.to_string())?.verify(raw,&signature).map_err(|_|"Component manifest signature verification failed")?;
    let manifest:Manifest=serde_json::from_slice(raw).map_err(|e|e.to_string())?; manifest.validate()?; Ok(manifest)
}
fn agent()->ureq::Agent {
    let mut builder=ureq::AgentBuilder::new().timeout_connect(Duration::from_secs(20)).timeout_read(Duration::from_secs(45));
    for key in ["ALL_PROXY","all_proxy","HTTPS_PROXY","https_proxy","HTTP_PROXY","http_proxy"] { if let Ok(value)=std::env::var(key) { if let Ok(proxy)=ureq::Proxy::new(value) { builder=builder.proxy(proxy);break; } } }
    builder.build()
}
fn response(url:&str)->Result<ureq::Response,String> {
    if !https(url) { return Err("Component downloads require HTTPS".into()); }
    let response=agent().get(url).set("User-Agent","RustMusic-ComponentInstaller").timeout(Duration::from_secs(3600)).call().map_err(|e|e.to_string())?;
    if !https(response.get_url()) { return Err("Component download redirected away from HTTPS".into()); } Ok(response)
}
pub fn catalog(url:&str, output:&Path)->Result<Manifest,String> {
    let mut raw=Vec::new(); response(url)?.into_reader().take((1<<20)+1).read_to_end(&mut raw).map_err(|e|e.to_string())?;
    if raw.len()>1<<20 { return Err("Component release pointer is too large".into()); }
    let p:Pointer=serde_json::from_slice(&raw).map_err(|e|e.to_string())?;
    if p.platform!="windows-x86_64" || !hash(&p.manifest_sha256) || p.manifest_mirrors.len()>8 { return Err("Invalid component release pointer".into()); }
    let mut error=String::new();
    for url in std::iter::once(&p.manifest_url).chain(p.manifest_mirrors.iter()) {
        let attempt=(|| {
            let mut bytes=Vec::new(); response(url)?.into_reader().take((16<<20)+1).read_to_end(&mut bytes).map_err(|e|e.to_string())?;
            if hex::encode(Sha256::digest(&bytes))!=p.manifest_sha256.to_ascii_lowercase() { return Err("Manifest checksum mismatch".into()); }
            let manifest=verify(&bytes,&p.manifest_signature)?;
            if manifest.version!=p.version || manifest.platform!=p.platform { return Err("Manifest and release pointer differ".into()); }
            fs::create_dir_all(output).map_err(|e|e.to_string())?;
            fs::write(output.join("manifest.json"),&bytes).map_err(|e|e.to_string())?;
            fs::write(output.join("manifest.sig"),&p.manifest_signature).map_err(|e|e.to_string())?;
            let mut ini=format!("[release]\r\nversion={}\r\ncount={}\r\n",manifest.version,manifest.components.len());
            for (i,c) in manifest.components.iter().enumerate() { ini+=&format!("[component{i}]\r\nid={}\r\nname={}\r\ndescription={}\r\nrequired={}\r\nsize={}\r\n",c.id,c.name,c.description,u8::from(c.required),c.size); }
            fs::write(output.join("components.ini"),format!("\u{feff}{ini}").encode_utf16().flat_map(u16::to_le_bytes).collect::<Vec<_>>()).map_err(|e|e.to_string())?;
            Ok(manifest)
        })();
        match attempt { Ok(manifest)=>return Ok(manifest),Err(e)=>error=e }
    }
    Err(format!("Unable to load verified component catalog: {error}"))
}
fn download(c:&Component, path:&Path, progress:&mut impl FnMut(&str,u64,u64))->Result<(),String> {
    download_cancellable(c,path,progress,&mut ||false)
}
fn download_cancellable(c:&Component, path:&Path, progress:&mut impl FnMut(&str,u64,u64), cancelled:&mut impl FnMut()->bool)->Result<(),String> {
    let mut error=String::new();
    for url in std::iter::once(&c.archive_url).chain(c.mirrors.iter()) {
        let attempt=(|| {
            let mut input=response(url)?.into_reader(); let mut file=fs::File::create(path).map_err(|e|e.to_string())?; let mut total=0; let mut h=Sha256::new(); let mut buf=[0;65536];
            loop { if cancelled() {return Err("Update download cancelled".into());} let n=input.read(&mut buf).map_err(|e|e.to_string())?; if n==0 {break;} total+=n as u64; if total>c.size { return Err("Component archive exceeds expected size".into()); } file.write_all(&buf[..n]).map_err(|e|e.to_string())?;h.update(&buf[..n]);progress("download",total,c.size); }
            if total!=c.size || !hex::encode(h.finalize()).eq_ignore_ascii_case(&c.sha256) { return Err("Component archive checksum mismatch".into()); } file.sync_all().map_err(|e|e.to_string())
        })();
        match attempt { Ok(())=>return Ok(()),Err(e)=>{error=e;let _=fs::remove_file(path);if cancelled() {return Err(error);}} }
    }
    Err(format!("All component download routes failed: {error}"))
}
fn extract(c:&Component, archive:&Path, output:&Path)->Result<(),String> {
    let mut zip=zip::ZipArchive::new(fs::File::open(archive).map_err(|e|e.to_string())?).map_err(|e|e.to_string())?;
    if zip.len()>20000 { return Err("Component archive has too many entries".into()); }
    let mut seen=BTreeSet::new();
    for i in 0..zip.len() {
        let mut entry=zip.by_index(i).map_err(|e|e.to_string())?;
        let name=entry.name().trim_end_matches('/').to_owned();
        if !relative(&name) || entry.unix_mode().is_some_and(|m|m&0o170000==0o120000) { return Err("Unsafe component archive path".into()); }
        if entry.is_dir() { if !c.files.iter().any(|f|f.path.starts_with(&(name.clone()+"/"))) { return Err("Unexpected component archive directory".into()); } continue; }
        let expected=c.files.iter().find(|f|f.path==name).ok_or("Unexpected component archive file")?;
        if !seen.insert(name.clone()) || entry.size()!=expected.size { return Err("Duplicate or invalid component archive entry".into()); }
        let path=target(output,&name)?; fs::create_dir_all(path.parent().ok_or("Invalid extraction path")?).map_err(|e|e.to_string())?;
        let mut file=fs::OpenOptions::new().write(true).create_new(true).open(&path).map_err(|e|e.to_string())?;
        if std::io::copy(&mut entry.by_ref().take(expected.size+1),&mut file).map_err(|e|e.to_string())?!=expected.size { return Err("Component extraction size mismatch".into()); }
        drop(file); if !matches(&path,expected)? { return Err("Extracted component checksum mismatch".into()); }
    }
    if seen.len()!=c.files.len() { return Err("Component archive is missing files".into()); } Ok(())
}
struct Cleanup(PathBuf);
impl Drop for Cleanup { fn drop(&mut self) { let _=fs::remove_dir_all(&self.0); } }

fn optional_component<'a>(manifest:&'a Manifest, component_id:&str, prefix:&str)->Result<&'a Component,String> {
    if !prefix.ends_with('/') || !relative(prefix.trim_end_matches('/')) { return Err("Invalid optional component directory".into()); }
    let component=manifest.components.iter().find(|c|c.id==component_id).ok_or("Optional component is not in the signed catalog")?;
    if component.required || !component.dependencies.is_empty() || component.files.iter().any(|f|!f.path.starts_with(prefix)) {
        return Err("Optional component includes unrelated files or dependencies".into());
    }
    Ok(component)
}

/// Installs only this optional component; player receipts and update markers are untouched.
pub fn install_optional_component(snapshot:&Path, root:&Path, component_id:&str, prefix:&str,
    mut progress:impl FnMut(&str,u64,u64), mut cancelled:impl FnMut()->bool)->Result<(),String> {
    let raw=fs::read(snapshot.join("manifest.json")).map_err(|e|e.to_string())?;
    let signature=fs::read_to_string(snapshot.join("manifest.sig")).map_err(|e|e.to_string())?;
    let manifest=verify(&raw,&signature)?;
    let component=optional_component(&manifest,component_id,prefix)?;
    let selected=[component];
    if cancelled() { return Err("Optional component installation cancelled".into()); }
    progress("check",0,component.files.len() as u64);
    let changed=changed_files(root,&selected)?;
    if changed.is_empty() { progress("complete",1,1); return Ok(()); }
    let stage=snapshot.join(format!(".component-stage-{:016x}",rand::random::<u64>()));
    fs::create_dir(&stage).map_err(|e|e.to_string())?;
    let _clean=Cleanup(stage.clone());
    let payload=stage.join("payload");fs::create_dir(&payload).map_err(|e|e.to_string())?;
    let archive=stage.join(format!("{}.zip",component.id));
    download_cancellable(component,&archive,&mut progress,&mut cancelled)?;
    if cancelled() { return Err("Optional component installation cancelled".into()); }
    progress("extract",0,component.files.len() as u64);
    extract(component,&archive,&payload)?;
    progress("verify",0,component.files.len() as u64);
    for (index,file) in component.files.iter().enumerate() {
        if cancelled() { return Err("Optional component installation cancelled".into()); }
        if !matches(&target(&payload,&file.path)?,file)? { return Err("Verified optional component file is missing".into()); }
        progress("verify",index as u64+1,component.files.len() as u64);
    }
    for file in changed_files(root,&selected)? {
        if !changed.iter().any(|original|original.path==file.path) { return Err("Optional component files changed during download; retry installation".into()); }
    }
    if cancelled() { return Err("Optional component installation cancelled".into()); }
    fs::create_dir_all(root).map_err(|e|e.to_string())?;
    let root=root.canonicalize().map_err(|e|e.to_string())?;
    let paths:Vec<String>=changed.iter().map(|file|file.path.clone()).collect();
    transaction_checked(&root,&payload,&paths,|done,total|progress("install",done,total),|| {
        if cancelled() { return Err("Optional component installation cancelled".into()); }
        if !changed_files(&root,&selected)?.is_empty() { return Err("Installed optional component checksum mismatch".into()); }
        Ok(())
    })?;
    progress("complete",1,1);Ok(())
}

pub fn install(snapshot:&Path, root:&Path, requested:&[String], mut progress:impl FnMut(&str,u64,u64))->Result<(),String> {
    let raw=fs::read(snapshot.join("manifest.json")).map_err(|e|e.to_string())?;
    let signature=fs::read_to_string(snapshot.join("manifest.sig")).map_err(|e|e.to_string())?;
    let manifest=verify(&raw,&signature)?;
    reject_newer_executable(root,&manifest.version)?;
    if let Ok(raw)=fs::read(root.join(RECEIPT)) {
        let receipt:Receipt=serde_json::from_slice(&raw).map_err(|_|"Installed component receipt is invalid")?;
        if version(&receipt.version)>version(&manifest.version) { return Err("Refusing to downgrade the installed player".into()); }
    }
    let selected=manifest.selected(requested)?; let changed=changed_files(root,&selected)?;
    for c in selected.iter().filter(|c|!c.required) {
        for f in c.files.iter().filter(|f|f.path.ends_with("/model.json")) {
            let existing=target(root,&f.path)?;
            if existing.exists() && !matches(&existing,f)? {
                let marker:serde_json::Value=serde_json::from_slice(&fs::read(&existing).map_err(|e|e.to_string())?).map_err(|_|"Existing model information is invalid; choose another installation directory")?;
                if marker["package_id"].as_str()!=Some(c.id.as_str()) {return Err(format!("An existing custom model occupies {}; choose another installation directory to preserve it",f.path));}
            }
        }
    }
    let stage=snapshot.join(format!(".component-stage-{:016x}",rand::random::<u64>()));fs::create_dir(&stage).map_err(|e|e.to_string())?;let _clean=Cleanup(stage.clone());
    let payload=stage.join("payload");fs::create_dir(&payload).map_err(|e|e.to_string())?;
    for c in &selected {
        if c.files.iter().any(|f|changed.iter().any(|v|v.path==f.path)) {
            let archive=stage.join(format!("{}.zip",c.id));download(c,&archive,&mut progress)?;extract(c,&archive,&payload)?;
        }
    }
    progress("verify",0,1);
    for f in &changed { if !matches(&target(&payload,&f.path)?,f)? {return Err("Verified staged component file is missing".into());} }
    for f in changed_files(root,&selected)? {
        if !changed.iter().any(|original|original.path==f.path) {return Err("Installed files changed during download; retry without changing the installation directory".into());}
    }
    fs::create_dir_all(root).map_err(|e|e.to_string())?;
    let root=root.canonicalize().map_err(|e|e.to_string())?;
    for f in &changed {
        let path=target(&root,&f.path)?;
        if path.exists() { fs::OpenOptions::new().write(true).open(&path).map_err(|_|format!("Please close applications using {} and retry; the installation was not changed",f.path))?; }
    }
    let receipt=serde_json::to_vec_pretty(&Receipt{version:manifest.version.clone(),selected:selected.iter().map(|c|c.id.clone()).collect()}).map_err(|e|e.to_string())?;
    fs::write(payload.join(RECEIPT),&receipt).map_err(|e|e.to_string())?;
    fs::write(payload.join(INSTALLED_MANIFEST),&raw).map_err(|e|e.to_string())?;
    fs::write(payload.join(INSTALLED_SIGNATURE),&signature).map_err(|e|e.to_string())?;
    let mut paths:Vec<String>=changed.iter().map(|f|f.path.clone()).collect();paths.extend([INSTALLED_MANIFEST.into(),INSTALLED_SIGNATURE.into(),RECEIPT.into()]);
    transaction(&root,&payload,&paths,|done,total|progress("install",done,total))?;
    progress("complete",1,1);Ok(())
}
fn transaction(root:&Path,payload:&Path,paths:&[String],mut progress:impl FnMut(u64,u64))->Result<(),String> {
    transaction_checked(root,payload,paths,&mut progress,||Ok(()))
}
#[cfg(windows)]
fn replace_file(replacement:&Path,destination:&Path,backup:Option<&Path>)->Result<(),String> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name="kernel32")]
    extern "system" {fn ReplaceFileW(replaced:*const u16,replacement:*const u16,backup:*const u16,flags:u32,exclude:*mut std::ffi::c_void,reserved:*mut std::ffi::c_void)->i32;}
    let wide=|path:&Path|path.as_os_str().encode_wide().chain(Some(0)).collect::<Vec<_>>();
    let destination=wide(destination);let replacement=wide(replacement);let backup=backup.map(wide);
    if unsafe {ReplaceFileW(destination.as_ptr(),replacement.as_ptr(),backup.as_ref().map_or(std::ptr::null(),|v|v.as_ptr()),0,std::ptr::null_mut(),std::ptr::null_mut())}==0 {return Err(std::io::Error::last_os_error().to_string());}Ok(())
}
fn transaction_checked(root:&Path,payload:&Path,paths:&[String],mut progress:impl FnMut(u64,u64), validate:impl FnOnce()->Result<(),String>)->Result<(),String> {
    let backup=root.join(format!(".component-backup-{:016x}",rand::random::<u64>()));fs::create_dir(&backup).map_err(|e|e.to_string())?;
    let mut committed:Vec<(PathBuf,Option<PathBuf>)>=Vec::new();
    let result:Result<(),String>=(|| {
        for (i,name) in paths.iter().enumerate() {
            let path=if [RECEIPT,INSTALLED_MANIFEST,INSTALLED_SIGNATURE,UPDATE_RECEIPT,UPDATE_MANIFEST,UPDATE_SIGNATURE].contains(&name.as_str()) {root.join(name)} else {target(root,name)?};
            if fs::symlink_metadata(&path).is_ok_and(|meta|linked(&meta)) {return Err("Component metadata cannot be a link".into());}
            fs::create_dir_all(path.parent().ok_or("Invalid install path")?).map_err(|e|e.to_string())?;
            let new=backup.join(format!("{i}.new"));fs::copy(payload.join(name),&new).map_err(|e|e.to_string())?;
            #[cfg(windows)] {
                let old=if path.exists() {
                    let old=backup.join(format!("{i}.old"));
                    if let Err(error)=replace_file(&new,&path,Some(&old)) {
                        // ReplaceFileW may return an error after moving the original to its backup.
                        if old.exists() {committed.push((path.clone(),Some(old)));}
                        return Err(error);
                    }
                    Some(old)
                } else {fs::rename(&new,&path).map_err(|e|e.to_string())?;None};
                committed.push((path.clone(),old));
            }
            #[cfg(not(windows))] {
                let old=if path.exists() {let old=backup.join(format!("{i}.old"));fs::rename(&path,&old).map_err(|e|e.to_string())?;Some(old)} else {None};
                committed.push((path.clone(),old));fs::rename(&new,&path).map_err(|e|e.to_string())?;
            }
            progress(i as u64+1,paths.len() as u64);
        }
        validate()
    })();
    if let Err(error)=result {
        let mut failures=Vec::new();
        for (path,old) in committed.into_iter().rev() {
            #[cfg(windows)]
            if let Some(old)=old.as_ref().filter(|_|path.exists()) {
                if let Err(error)=replace_file(old,&path,None) {failures.push(error);}
                continue;
            }
            if path.exists() {if let Err(e)=fs::remove_file(&path) {failures.push(e.to_string());continue;}}
            if let Some(old)=old {if let Err(e)=fs::rename(old,path) {failures.push(e.to_string());}}
        }
        if !failures.is_empty() {return Err(format!("Install failed: {error}; recovery files kept at {}: {}",backup.display(),failures.join("; ")));}
        let _=fs::remove_dir_all(&backup);return Err(format!("Install failed and previous files were restored: {error}"));
    }
    let _=fs::remove_dir_all(&backup);Ok(())
}

fn update_components(manifest:&Manifest)->Result<Vec<&Component>,String> {
    let selected=manifest.selected(&[])?;
    for component in &selected {for file in &component.files {
        let path=file.path.to_ascii_lowercase();let first=path.split('/').next().unwrap_or("");
        let model_folder=first.strip_prefix("ai").is_some_and(|v|!v.is_empty()&&v.bytes().all(|b|b.is_ascii_digit()));
        let name=path.rsplit('/').next().unwrap_or("");
        let runtime=name.ends_with(".dll")&&(name.starts_with("msvcp140")||name.starts_with("vcruntime140")||matches!(name,"concrt140.dll"|"vccorlib140.dll"));
        if model_folder || [".onnx",".pth",".pt",".ckpt",".safetensors"].iter().any(|ext|name.ends_with(ext)) || (runtime&&!path.starts_with("ai/_internal/numpy.libs/")) {return Err(format!("Update catalog includes an optional model or system runtime: {}",file.path));}
    }}
    Ok(selected)
}
pub fn update_plan(snapshot:&Path,root:&Path)->Result<(String,u64),String> {
    let manifest=verify(&fs::read(snapshot.join("manifest.json")).map_err(|e|e.to_string())?,&fs::read_to_string(snapshot.join("manifest.sig")).map_err(|e|e.to_string())?)?;
    reject_newer_executable(root,&manifest.version)?;
    let selected=update_components(&manifest)?;let changed=changed_files(root,&selected)?;
    let total=selected.iter().filter(|c|c.files.iter().any(|f|changed.iter().any(|v|v.path==f.path))).map(|c|c.size).sum();
    Ok((manifest.version,total))
}
pub fn prepare_update(snapshot:&Path,root:&Path,mut progress:impl FnMut(&str,u64,u64),mut cancelled:impl FnMut()->bool)->Result<(),String> {
    let manifest=verify(&fs::read(snapshot.join("manifest.json")).map_err(|e|e.to_string())?,&fs::read_to_string(snapshot.join("manifest.sig")).map_err(|e|e.to_string())?)?;
    reject_newer_executable(root,&manifest.version)?;
    let selected=update_components(&manifest)?;let changed=changed_files(root,&selected)?;
    let total:u64=selected.iter().filter(|c|c.files.iter().any(|f|changed.iter().any(|v|v.path==f.path))).map(|c|c.size).sum();let mut received=0;
    let payload=snapshot.join("update-payload");fs::create_dir(&payload).map_err(|e|e.to_string())?;
    for component in &selected {
        if cancelled() {return Err("Update download cancelled".into());}
        if component.files.iter().any(|f|changed.iter().any(|v|v.path==f.path)) {
            let archive=snapshot.join(format!("update-{}.zip",component.id));
            download_cancellable(component,&archive,&mut |phase,done,_|progress(phase,received+done,total),&mut cancelled)?;
            extract(component,&archive,&payload)?;received+=component.size;let _=fs::remove_file(archive);
        }
    }
    for file in &changed {if !matches(&target(&payload,&file.path)?,file)? {return Err("Prepared update file failed verification".into());}}
    let helper=selected.iter().flat_map(|c|c.files.iter()).find(|f|f.path=="resources/component_setup.exe").ok_or("Update catalog is missing its installation helper")?;
    let staged=target(&payload,&helper.path)?;let source=if matches(&staged,helper)? {staged} else {target(root,&helper.path)?};
    if !matches(&source,helper)? {return Err("Update installation helper failed verification".into());}
    fs::copy(source,snapshot.join("update-helper.exe")).map_err(|e|e.to_string())?;
    progress("complete",total,total);Ok(())
}
pub fn verified_update_helper(snapshot:&Path)->Result<PathBuf,String> {
    let manifest=verify(&fs::read(snapshot.join("manifest.json")).map_err(|e|e.to_string())?,&fs::read_to_string(snapshot.join("manifest.sig")).map_err(|e|e.to_string())?)?;
    let selected=update_components(&manifest)?;
    let expected=selected.iter().flat_map(|c|c.files.iter()).find(|f|f.path=="resources/component_setup.exe").ok_or("Update catalog is missing its installation helper")?;
    let helper=snapshot.join("update-helper.exe");
    if !matches(&helper,expected)? || fs::symlink_metadata(&helper).is_ok_and(|m|linked(&m)) {return Err("Update installation helper failed verification".into());}Ok(helper)
}
pub fn apply_update(snapshot:&Path,root:&Path)->Result<(),String> {
    let manifest=verify(&fs::read(snapshot.join("manifest.json")).map_err(|e|e.to_string())?,&fs::read_to_string(snapshot.join("manifest.sig")).map_err(|e|e.to_string())?)?;
    reject_newer_executable(root,&manifest.version)?;
    let selected=update_components(&manifest)?;let changed=changed_files(root,&selected)?;
    let root=root.canonicalize().map_err(|e|e.to_string())?;let payload=snapshot.join("update-payload");
    for file in &changed {
        if !matches(&target(&payload,&file.path)?,file)? {return Err("Installation changed after download; no files were installed".into());}
        let path=target(&root,&file.path)?;
        if path.exists() {uninstall_access(&path)?;fs::OpenOptions::new().write(true).open(&path).map_err(|e|e.to_string())?;}
    }
    for name in [UPDATE_RECEIPT,UPDATE_MANIFEST,UPDATE_SIGNATURE] {if root.join(name).exists() {uninstall_access(&root.join(name))?;}}
    let receipt=serde_json::to_vec_pretty(&Receipt{version:manifest.version.clone(),selected:selected.iter().map(|c|c.id.clone()).collect()}).map_err(|e|e.to_string())?;
    fs::write(payload.join(UPDATE_RECEIPT),receipt).map_err(|e|e.to_string())?;
    for (source,destination) in [("manifest.json",UPDATE_MANIFEST),("manifest.sig",UPDATE_SIGNATURE)] {fs::copy(snapshot.join(source),payload.join(destination)).map_err(|e|e.to_string())?;}
    let mut paths:Vec<String>=changed.iter().map(|f|f.path.clone()).collect();paths.extend([UPDATE_RECEIPT.into(),UPDATE_MANIFEST.into(),UPDATE_SIGNATURE.into()]);
    transaction_checked(&root,&payload,&paths,|_,_|{},|| {
        if !changed_files(&root,&selected)?.is_empty() {return Err("Installed update verification failed; restoring previous files".into());}Ok(())
    })
}

#[cfg(windows)]
fn reject_newer_executable(root:&Path, incoming:&str)->Result<(),String> {
    use std::os::windows::ffi::OsStrExt;
    #[link(name="version")]
    extern "system" {
        fn GetFileVersionInfoSizeW(name:*const u16, handle:*mut u32)->u32;
        fn GetFileVersionInfoW(name:*const u16,handle:u32,len:u32,data:*mut std::ffi::c_void)->i32;
        fn VerQueryValueW(data:*const std::ffi::c_void,key:*const u16,value:*mut *mut std::ffi::c_void,len:*mut u32)->i32;
    }
    let exe=target(root,"rustmusic.exe")?;
    if !exe.exists() {return Ok(());}
    let name:Vec<u16>=exe.as_os_str().encode_wide().chain(Some(0)).collect();
    unsafe {
        let size=GetFileVersionInfoSizeW(name.as_ptr(),std::ptr::null_mut());
        if size==0 {return Err("Cannot determine installed player version; choose an empty installation directory".into());}
        let mut data=vec![0u8;size as usize];let mut value=std::ptr::null_mut();let mut length=0;
        if GetFileVersionInfoW(name.as_ptr(),0,size,data.as_mut_ptr().cast())==0 || VerQueryValueW(data.as_ptr().cast(),[92u16,0].as_ptr(),&mut value,&mut length)==0 || length<24 {return Err("Cannot read installed player version".into());}
        let words=std::slice::from_raw_parts(value.cast::<u32>(),length as usize/4);
        let current=vec![(words[2]>>16) as u64,(words[2]&65535) as u64,(words[3]>>16) as u64];
        if Some(current)>version(incoming) {return Err("A newer player is already installed; this installer will not downgrade it".into());}
    }
    Ok(())
}
#[cfg(not(windows))]
fn reject_newer_executable(_: &Path,_:&str)->Result<(),String> {Ok(())}

fn uninstall_files(root:&Path)->Result<Vec<PathBuf>,String> {
    let manifest=verify(&fs::read(root.join(INSTALLED_MANIFEST)).map_err(|e|e.to_string())?,&fs::read_to_string(root.join(INSTALLED_SIGNATURE)).map_err(|e|e.to_string())?)?;
    let receipt:Receipt=serde_json::from_slice(&fs::read(root.join(RECEIPT)).map_err(|e|e.to_string())?).map_err(|e|e.to_string())?;
    let components=manifest.selected(&receipt.selected)?;let mut files=Vec::new();
    for c in components {for f in &c.files {
        let path=target(root,&f.path)?;
        if matches(&path,f)? {files.push(path);}
    }}
    files.extend([RECEIPT,INSTALLED_MANIFEST,INSTALLED_SIGNATURE].map(|name|root.join(name)));
    if root.join(UPDATE_RECEIPT).exists() {
        let update=verify(&fs::read(root.join(UPDATE_MANIFEST)).map_err(|e|e.to_string())?,&fs::read_to_string(root.join(UPDATE_SIGNATURE)).map_err(|e|e.to_string())?)?;
        for component in update_components(&update)? {for file in &component.files {
            let path=target(root,&file.path)?;
            if !files.contains(&path) && matches(&path,file)? {files.push(path);}
        }}
        files.extend([UPDATE_RECEIPT,UPDATE_MANIFEST,UPDATE_SIGNATURE].map(|name|root.join(name)));
    }
    for file in &files {uninstall_access(file)?;}
    Ok(files)
}
fn uninstall_access(path:&Path)->Result<(),String> {
    let meta=fs::symlink_metadata(path).map_err(|e|e.to_string())?;
    if linked(&meta) || !meta.is_file() || meta.permissions().readonly() {return Err(format!("Cannot safely remove {}",path.display()));}
    let mut options=fs::OpenOptions::new();options.read(true);
    #[cfg(windows)] {use std::os::windows::fs::OpenOptionsExt;options.access_mode(0x10000).share_mode(7);}
    options.open(path).map_err(|_|format!("Please close applications using {} before uninstalling",path.display()))?;
    Ok(())
}
pub fn check_uninstall(root:&Path)->Result<(),String> {uninstall_files(root).map(|_|())}
pub fn uninstall(root:&Path)->Result<(),String> {
    let files=uninstall_files(root)?;let mut directories=BTreeSet::new();
    for file in files {
        fs::remove_file(&file).map_err(|e|e.to_string())?;
        let mut parent=file.parent();while let Some(path)=parent {if path==root {break;}directories.insert(path.to_owned());parent=path.parent();}
    }
    for directory in directories.into_iter().rev() {let _=fs::remove_dir(directory);}
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    fn sandbox()->Cleanup {
        let path=std::env::temp_dir().join(format!("component-test-{:016x}",rand::random::<u64>()));fs::create_dir(&path).unwrap();Cleanup(path)
    }
    fn file(path:&str,content:&[u8])->PayloadFile {PayloadFile{path:path.into(),size:content.len() as u64,sha256:hex::encode(Sha256::digest(content))}}
    fn component(id:&str,required:bool,files:Vec<PayloadFile>)->Component {
        Component{id:id.into(),name:id.into(),description:"fixture".into(),version:"1.0.0".into(),required,dependencies:vec![],archive_url:"https://example.test/component.zip".into(),mirrors:vec![],size:100,sha256:"a".repeat(64),files}
    }
    fn manifest()->Manifest {
        Manifest{schema_version:1,platform:"windows-x86_64".into(),version:"1.2.13".into(),components:vec![component("core",true,vec![file("rustmusic.exe",b"core")]),component("model",false,vec![file("ai1/model.onnx",b"weights")])]}
    }
    #[test]
    fn same_release_repairs_actual_files_and_unselected_models_do_not_loop() {
        let root=sandbox();let m=manifest();let selected=m.selected(&[]).unwrap();
        assert_eq!(changed_files(&root.0,&selected).unwrap().len(),1,"A missing mandatory file needs repair even without a version change");
        fs::write(root.0.join("rustmusic.exe"),b"core").unwrap();
        assert!(changed_files(&root.0,&selected).unwrap().is_empty(),"An absent unselected model must not trigger an endless repair");
        fs::write(root.0.join("rustmusic.exe"),b"evil").unwrap();
        assert_eq!(changed_files(&root.0,&selected).unwrap().len(),1,"Same-size corruption must be detected by content hash");
        fs::write(root.0.join("rustmusic.exe"),b"core").unwrap();
        assert!(changed_files(&root.0,&selected).unwrap().is_empty(),"A successfully repaired release must have no remaining download plan");
    }
    #[test]
    fn selected_components_include_required_dependencies_and_reject_unknown_ids() {
        let mut m=manifest();m.components.push(component("inference",false,vec![file("ai/runtime.json",b"runtime")]));m.components[1].dependencies.push("inference".into());
        let selected=m.selected(&["model".into()]).unwrap();assert_eq!(selected.len(),3,"Choosing a model automatically supplies its required runtime");
        assert!(m.selected(&["missing".into()]).is_err());m.components[1].dependencies.push("unknown".into());assert!(m.validate().is_err());
    }
    #[test]
    fn optional_host_installs_do_not_select_core_models_or_foreign_paths() {
        let mut m=manifest();
        m.components.push(component("folia-extension-host",false,vec![file("folia-extension-host/runtime/electron.exe",b"host")]));
        m.validate().unwrap();
        let selected=optional_component(&m,"folia-extension-host","folia-extension-host/").unwrap();
        assert_eq!(selected.files.len(),1,"Installing an extension must not select required core or optional AI models");
        assert!(optional_component(&m,"core","folia-extension-host/").is_err());
        m.components[2].dependencies.push("core".into());
        assert!(optional_component(&m,"folia-extension-host","folia-extension-host/").is_err(),"Optional installation cannot pull player dependencies");
        m.components[2].dependencies.clear();m.components[2].files.push(file("ai/model.onnx",b"weights"));
        assert!(optional_component(&m,"folia-extension-host","folia-extension-host/").is_err(),"A signed optional component still cannot escape its dedicated directory");
    }
    #[test]
    fn windows_path_aliases_and_ini_injection_are_rejected_before_disk_access() {
        for path in ["../outside","C:/outside","file:stream","dir\\file","CON.txt","LPT1","dir/trailing.","/absolute",RECEIPT,".rustmusic-component-manifest.json"] {assert!(!relative(path),"unsafe path {path}");}
        let mut m=manifest();m.components[1].files[0].path="RUSTMUSIC.EXE".into();assert!(m.validate().is_err(),"Windows case aliases cannot overwrite another component");
        let mut m=manifest();m.components[1].description="description\r\n[release]".into();assert!(m.validate().is_err(),"Catalog text cannot inject installer INI sections");
    }
    #[test]
    fn signature_authenticates_the_exact_snapshot_bytes() {
        use ed25519_dalek::{Signer,SigningKey};
        let key=SigningKey::from_bytes(&[7;32]);let public=hex::encode(key.verifying_key().to_bytes());let mut raw=serde_json::to_vec(&manifest()).unwrap();let signature=hex::encode(key.sign(&raw).to_bytes());
        assert!(verify_key(&raw,&signature,&public).is_ok());raw.push(b' ');assert!(verify_key(&raw,&signature,&public).is_err(),"Even JSON-equivalent tampering must fail raw-byte signature verification");
        assert!(verify(&raw,&signature).is_err(),"A fixture signing key must not authorize production installation");
    }
    #[test]
    fn unlisted_and_traversing_archive_files_cannot_install() {
        let root=sandbox();let c=component("core",true,vec![file("rustmusic.exe",b"core")]);
        for (i,name) in ["../outside","helper.exe","rustmusic.exe"].iter().enumerate() {
            let archive=root.0.join(format!("{i}.zip"));let mut zip=zip::ZipWriter::new(fs::File::create(&archive).unwrap());zip.start_file(*name,zip::write::SimpleFileOptions::default()).unwrap();zip.write_all(b"core").unwrap();zip.finish().unwrap();
            let result=extract(&c,&archive,&root.0.join(format!("out{i}")));
            assert_eq!(result.is_ok(),i==2,"Only exact signed inventory entries may be extracted");
        }
    }
    #[test]
    fn failed_commit_restores_old_files_and_preserves_user_content() {
        let root=sandbox();let payload=sandbox();fs::write(root.0.join("first.dll"),b"old").unwrap();fs::write(root.0.join("user.txt"),b"keep").unwrap();fs::write(payload.0.join("first.dll"),b"new").unwrap();
        assert!(transaction(&root.0,&payload.0,&["first.dll".into(),"missing.dll".into()],|_,_|{}).is_err());
        assert_eq!(fs::read(root.0.join("first.dll")).unwrap(),b"old","A later failure must roll back files already committed");
        assert_eq!(fs::read(root.0.join("user.txt")).unwrap(),b"keep");
        assert!(!root.0.join(RECEIPT).exists(),"Failed installation must not record completion");
    }
    #[test]
    fn update_profile_excludes_models_and_generic_runtimes() {
        let mut m=manifest();assert_eq!(update_components(&m).unwrap().len(),1,"Optional models must not enter automatic repairs");
        for path in ["ai1/model.json","ai/model.onnx","ai/checkpoint.pt","vcruntime140.dll","ffmpeg/msvcp140.dll"] {
            m.components[0].files.push(file(path,b"payload"));assert!(update_components(&m).is_err(),"Update must reject {path}");m.components[0].files.pop();
        }
        m.components[0].files.push(file("ai/_internal/numpy.libs/msvcp140-test.dll",b"private"));assert!(update_components(&m).is_ok(),"NumPy's private dependency remains part of the player payload");
    }
    #[test]
    fn post_commit_verification_rolls_back_payload_and_receipt() {
        let root=sandbox();let payload=sandbox();
        for (path,old,new) in [("player.dll",b"old".as_slice(),b"new".as_slice()),(UPDATE_RECEIPT,b"old receipt".as_slice(),b"new receipt".as_slice())] {fs::write(root.0.join(path),old).unwrap();fs::write(payload.0.join(path),new).unwrap();}
        let result=transaction_checked(&root.0,&payload.0,&["player.dll".into(),UPDATE_RECEIPT.into()],|_,_|{},||Err("verification failed".into()));
        assert!(result.is_err());assert_eq!(fs::read(root.0.join("player.dll")).unwrap(),b"old","Verification failure must undo a fully committed payload");
        assert_eq!(fs::read(root.0.join(UPDATE_RECEIPT)).unwrap(),b"old receipt","A failed update cannot record the new release as installed");
    }
    #[cfg(windows)]
    #[test]
    fn blocked_atomic_replace_restores_earlier_files() {
        use std::os::windows::fs::OpenOptionsExt;
        let root=sandbox();let payload=sandbox();
        for name in ["first.dll","locked.dll"] {fs::write(root.0.join(name),b"old").unwrap();fs::write(payload.0.join(name),b"new").unwrap();}
        let lock=fs::OpenOptions::new().read(true).share_mode(3).open(root.0.join("locked.dll")).unwrap();
        assert!(transaction(&root.0,&payload.0,&["first.dll".into(),"locked.dll".into()],|_,_|{}).is_err());
        drop(lock);
        for name in ["first.dll","locked.dll"] {assert_eq!(fs::read(root.0.join(name)).unwrap(),b"old","A blocked atomic replacement must preserve both the blocked target and earlier committed files");}
    }
    #[test]
    fn file_checks_reject_links_in_managed_paths() {
        let root=sandbox();fs::write(root.0.join("outside"),b"core").unwrap();
        #[cfg(unix)] {std::os::unix::fs::symlink(root.0.join("outside"),root.0.join("rustmusic.exe")).unwrap();assert!(changed_files(&root.0,&manifest().selected(&[]).unwrap()).is_err());}
        #[cfg(windows)] {use std::os::windows::fs::MetadataExt;assert!(!linked(&fs::metadata(&root.0).unwrap()));assert_eq!(fs::metadata(&root.0).unwrap().file_attributes()&0x400,0);}
    }
    #[cfg(windows)]
    #[test]
    fn uninstall_precheck_respects_delete_sharing_without_changing_files() {
        use std::os::windows::fs::OpenOptionsExt;
        let root=sandbox();let path=root.0.join("managed.dll");fs::write(&path,b"keep").unwrap();
        uninstall_access(&path).unwrap();
        let lock=fs::OpenOptions::new().read(true).share_mode(3).open(&path).unwrap();
        assert!(uninstall_access(&path).is_err(),"Read/write sharing alone does not authorize removing a file another application has locked against deletion");
        drop(lock);assert_eq!(fs::read(&path).unwrap(),b"keep","Preflight must leave both successful and blocked files untouched");
        uninstall_access(&path).unwrap();
    }
}
