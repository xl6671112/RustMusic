#[path = "../src/component_update.rs"]
mod component_update;

fn run()->Result<(),String> {
    let args:Vec<String>=std::env::args().collect();
    match args.get(1).map(String::as_str) {
        Some("info") if args.len()==2 => {
            println!("{}",serde_json::json!({"version":env!("CARGO_PKG_VERSION"),"publicKey":component_update::PUBLIC_KEY}));
        }
        Some("catalog") if args.len()==4 => {component_update::catalog(&args[2],std::path::Path::new(&args[3]))?;}
        Some("install") if args.len()==5 || args.len()==6 => {
            let selected=args[4].split(',').filter(|v|!v.is_empty()).map(str::to_owned).collect::<Vec<_>>();
            let mut last=std::time::Instant::now()-std::time::Duration::from_secs(1);
            component_update::install(std::path::Path::new(&args[2]),std::path::Path::new(&args[3]),&selected,|phase,done,total|{
                let percent=if total==0 {0}else{done.saturating_mul(100).checked_div(total).unwrap_or(0).min(100)};
                if last.elapsed()>=std::time::Duration::from_millis(150) || phase=="complete" {
                    use std::io::Write;
                    println!("PROGRESS {phase} {percent}");
                    let _=std::io::stdout().flush();
                    if let Some(file)=args.get(5) {let _=std::fs::write(file,format!("[progress]\r\nphase={phase}\r\npercent={percent}\r\nreceived={done}\r\ntotal={total}\r\n"));}
                    last=std::time::Instant::now();
                }
            })?;
        }
        Some("check-uninstall") if args.len()==3 => component_update::check_uninstall(std::path::Path::new(&args[2]))?,
        Some("plan-update") if args.len()==4 => {
            let (version,bytes)=component_update::update_plan(std::path::Path::new(&args[2]),std::path::Path::new(&args[3]))?;
            println!("{}",serde_json::json!({"version":version,"downloadBytes":bytes}));
        }
        Some("prepare-update") if args.len()==4 => component_update::prepare_update(std::path::Path::new(&args[2]),std::path::Path::new(&args[3]),|_,_,_|{},||false)?,
        Some("apply-update") if args.len()==4 => component_update::apply_update(std::path::Path::new(&args[2]),std::path::Path::new(&args[3]))?,
        Some("uninstall") if args.len()==3 => component_update::uninstall(std::path::Path::new(&args[2]))?,
        _=>return Err("Usage: component_setup info | catalog <release-url> <snapshot-dir> | install <snapshot-dir> <install-dir> <component-ids> [progress.ini] | plan-update <snapshot-dir> <install-dir> | prepare-update <snapshot-dir> <install-dir> | apply-update <snapshot-dir> <install-dir> | check-uninstall <install-dir> | uninstall <install-dir>".into()),
    }
    Ok(())
}
fn main() {if let Err(error)=run() {eprintln!("{error}");std::process::exit(1);}}
