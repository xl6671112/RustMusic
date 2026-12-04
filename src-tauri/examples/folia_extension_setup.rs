#[path = "../src/component_update.rs"]
mod component_update;

fn run()->Result<(),String> {
    let args:Vec<String>=std::env::args().collect();
    if !(3..=4).contains(&args.len()) { return Err("Usage: folia_extension_setup <snapshot-dir> <optional-components-dir> [cancel-after-download-bytes]".into()); }
    let limit=args.get(3).map(|value|value.parse::<u64>().map_err(|e|e.to_string())).transpose()?;
    let cancelled=std::cell::Cell::new(false);
    let mut last=std::time::Instant::now()-std::time::Duration::from_secs(1);
    component_update::install_optional_component(std::path::Path::new(&args[1]),std::path::Path::new(&args[2]),"folia-extension-host","folia-extension-host/",|phase,current,total| {
        if phase=="download" && limit.is_some_and(|limit|current>=limit) { cancelled.set(true); }
        if phase=="complete" || last.elapsed()>=std::time::Duration::from_millis(300) {
            println!("{}",serde_json::json!({"phase":phase,"current":current,"total":total}));last=std::time::Instant::now();
        }
    },||cancelled.get())
}
fn main() { if let Err(error)=run() {eprintln!("{error}");std::process::exit(1);} }
