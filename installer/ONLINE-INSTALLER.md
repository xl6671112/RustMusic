# Online Installer

The 1.2.13 online installer is a new installation option. This release does not
change the update offered to existing users. Integration with the player's
component repair/update flow is planned for the next version.

The installer retrieves the current signed component catalog from the backend.
The player and required dependencies are mandatory; AI models are optional and
downloaded separately. Neither the player payload nor model weights are embedded
in this installer. Microsoft Edge WebView2 must be installed on the computer.

The helper verifies the catalog's Ed25519 signature, component ZIP hashes and
individual file hashes. It compares installed files with the selected component
inventory and repairs missing or changed files. A changed component downloads its
whole ZIP; this is not a binary delta or a download of individual changed files.
Existing user settings and unlisted files are not part of the managed inventory.

## Build

From `src-tauri`, build the helper with the existing Cargo dependencies and a
static C runtime. Keep its output separate from normal player builds and restore
the previous build flags afterward:

```powershell
$previousRustFlags = $env:RUSTFLAGS
$helperTarget = Join-Path $env:TEMP 'RustMusic-component-helper-static'
try {
    $env:RUSTFLAGS = '-C target-feature=+crt-static'
    cargo build --locked --release --example component_setup `
        --target x86_64-pc-windows-msvc --target-dir $helperTarget
    if ($LASTEXITCODE) { throw 'Helper compilation failed' }
} finally {
    if ($null -eq $previousRustFlags) { Remove-Item Env:RUSTFLAGS -ErrorAction SilentlyContinue }
    else { $env:RUSTFLAGS = $previousRustFlags }
}
```

Prepare verified component ZIPs with `scripts/build-component-release.ps1
-Action Prepare`. After uploading them, finalize the catalog with `-Action
Finalize`, a real download map, a private signing key, `asset_signer`, and Python
with `cryptography` installed.

To include every model currently offered by the backend, run
`scripts/build-component-models.ps1` with an existing finalized component
directory as `-BaseDirectory` and a new `-Destination`. The base directory must
contain both `archives.json` and `release-manifest.json`; the latter supplies
the existing download routes. This checks the downloaded model packages,
preserves existing component archives and model folders, and adds missing models
as optional components. Model names and descriptions come from the saved backend catalog.
An unsupported or invalid model stops preparation rather than silently omitting
it. New backend models require preparing and publishing a new signed catalog;
the installer reads that catalog on its next run without being rebuilt.

After uploading any new archives, finalize the new directory with `-Action
Finalize`, a complete real download map, a private signing key, `asset_signer`,
and Python with `cryptography` installed. Publish the signed manifest and update
only the independent component release pointer. Keep signing keys outside the
public repository. This does not change updates offered to existing users.

Build the installer with Inno Setup 6 using `installer/build-online.ps1`. Supply
the verified helper path and SHA256, signing key, signer executable, and output
directory. The helper's compiled verification key must match the signing key.
The build emits the online installer and its detached signature.
