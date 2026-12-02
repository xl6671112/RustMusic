import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { transformWithEsbuild } from "vite";

// This fixture needs no browser, player, server or output process.
const file = "src/obsLyricsPublisher.ts";
const { code } = await transformWithEsbuild(fs.readFileSync(file, "utf8"), file, { loader: "ts", format: "cjs" });
const timers = new Map(), module = { exports: {} };
let nextTimer = 0;
vm.runInNewContext(code, {
  module, exports: module.exports,
  setTimeout: callback => { const id = ++nextTimer; timers.set(id, callback); return id; },
  clearTimeout: id => timers.delete(id),
});
const { startObsLyricsPublisher } = module.exports;
let state = { current: { kind: "url", path: "first.wav", title: "first" }, lyrics: { synced: true, lines: [{ timeMs: 0, text: "first" }] }, playing: true, lyricOffsetMs: 0, lyricsAltMode: "translation" };
let listener, complete;
const calls = [];
const stop = startObsLyricsPublisher({ getState: () => state, subscribe: callback => { listener = callback; return () => { listener = undefined; }; } }, payload => {
  calls.push(payload);
  return new Promise(resolve => { complete = resolve; });
});
async function tick() {
  const next = timers.entries().next().value;
  if (next) { timers.delete(next[0]); next[1](); }
  for (let index = 0; index < 5; index++) await Promise.resolve();
}
await tick();
for (let pos = 0; pos < 100; pos++) { state = { ...state, positionMs: pos }; listener(); }
assert.equal(calls.length, 1, "slow native publication must keep only one request in flight");
complete(); await tick();
assert.equal(timers.size, 0, "playback progress must reuse already-published lyrics rather than resend the song");
state = { ...state, current: { ...state.current, title: "updated" } }; listener(); await tick();
assert.equal(calls.at(-1).title, "updated", "changed song metadata must still reach every output");
state = { ...state, lyrics: { synced: true, lines: [{ timeMs: 0, text: "corrected" }] }, lyricOffsetMs: 125, lyricsAltMode: "romanization", playing: false };
listener(); complete(); await tick(); await tick();
assert.equal(calls.at(-1).lyrics.lines[0].text, "corrected", "a lyric correction during publication must not be dropped");
assert.equal(calls.at(-1).lyricOffsetMs, 125);
assert.equal(calls.at(-1).altMode, "romanization");
assert.equal(calls.at(-1).playing, false);
stop(); complete(); await tick();
assert.equal(timers.size, 0, "late acknowledgements after unmount must not restart publication");
assert.equal(listener, undefined);

let reject;
const retryCalls = [];
const stopRetry = startObsLyricsPublisher({ getState: () => state, subscribe: callback => { listener = callback; return () => { listener = undefined; }; } }, payload => {
  retryCalls.push(payload);
  return retryCalls.length === 1 ? new Promise((_, fail) => { reject = fail; }) : Promise.resolve();
});
await tick();
state = { ...state, lyricOffsetMs: 300, playing: false }; listener();
reject(new Error("temporary publication failure"));
await tick(); await tick();
assert.equal(retryCalls.length, 2, "updates arriving during a failed request must be published even when playback then stays paused");
assert.equal(retryCalls.at(-1).lyricOffsetMs, 300);
assert.equal(timers.size, 0, "a recovered publication must not start an endless retry loop");
stopRetry();
console.log("OBS lyric publication lifecycle checks passed.");
