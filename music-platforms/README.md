# Local Music Platform Host

RustMusic runs the same pinned API libraries used by its Folia source checkout:

- `bodian-music-api` 0.1.2
- `qishui-music-api` 0.2.1
- `@yakult-green-tea/qq-music-api` 3.3.6

The libraries own platform requests, signatures, QR authorization, membership checks and session renewal. The host adapts their results to the player's existing audio engine and account UI. It does not start an HTTP server or require a user-installed Node.js. QQ imports the library's neutral authentication service and original route handlers, avoiding the package root that starts a Koa server.

`catalog.cjs` adapts the Bodian and Qishui packages. `qq.cjs` adapts QQ Music. `lyrics.ts` reuses Folia's original lyric parsers and converts seconds into the player's millisecond contract. `runner.cjs` transports requests over private parent-child pipes; credentials are never put on the command line or written to plaintext files.

## Build

1. Run `node scripts/build-music-platforms.mjs` from the player root using Node.js 26.1.0. It installs the exact locked dependencies with `npm ci --ignore-scripts` when missing or changed. The lyric parser dependencies are included here, so this build does not depend on Folia overlay dependencies being installed first.
2. Build the Rust player normally. The generated JS bundle, compressed Node executable, runtime manifest and license notices are embedded in the player executable and released to a versioned user-local cache when needed.

`RUSTMUSIC_NODE_BINARY` may select an explicit build-time Node executable. The Windows x64 binary must match the official release SHA256 `35ebb74da6acb56fdf570de64f1ae510d6d18ca09da494a3e1ac87edd32d263b`, verified against `https://nodejs.org/dist/v26.1.0/SHASUMS256.txt`. The runtime starts with `--use-env-proxy` so both native HTTPS and Fetch respect configured HTTP/HTTPS proxy environment variables.

Node.js licensing is included verbatim in `NODE-LICENSE.txt`, obtained from `https://raw.githubusercontent.com/nodejs/node/v26.1.0/LICENSE`. The build combines this and installed dependency license/notice files into the embedded `licenses.txt`; the deployed host writes `LICENSES.txt` beside its extracted executable. The exact dependency sources and integrity values are in `package-lock.json`.

## Verification

Run `node music-platforms/test.mjs` after building from the player root for adapter, cursor, preview, opaque-ID, session-restore, lyric-timing, proxy and QQ protocol tests. A real bundled-host test checks repeated RPCs, stale snapshot protection and automatic exit after its parent closes the pipe. Rust unit tests in `folia_platforms.rs` verify that large sessions are safely split across system credential entries and failed writes preserve the previous account. Tests do not use a current player session or modify an account.

Runtime input and output are JSON lines. A request contains `id`, `provider`, `operation`, `params`, and the provider's opaque `storage`. Storage hydrates an adapter once; subsequent account changes remain authoritative inside the running process because QQ authorization may finalize asynchronously between requests. Each response returns the latest storage for encrypted persistence. Standard output contains no upstream logs. The child exits on pipe close or when its parent process disappears.
