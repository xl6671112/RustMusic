import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const source = fs.readFileSync(new URL("../src/lyrics-song-refresh.js", import.meta.url), "utf8");
function page(initial, hash = "") {
  let sequence = initial, reloads = 0, requests = 0, nextTimer = 0;
  const timers = new Map(), listeners = new Map(), parent = {};
  const context = {
    location: { hash, reload: () => { reloads += 1; } }, parent, AbortController,
    fetch: async () => { requests += 1; return { ok: true, text: async () => String(sequence) }; },
    setTimeout: callback => { const id = ++nextTimer; timers.set(id, callback); return id; },
    clearTimeout: id => timers.delete(id),
    addEventListener: (type, listener) => listeners.set(type, listener),
    removeEventListener: type => listeners.delete(type),
  };
  vm.runInNewContext(source, context);
  return {
    get reloads() { return reloads; }, get requests() { return requests; },
    get pending() { return timers.size; },
    sequence: value => { sequence = value; },
    preview: () => listeners.get("message")?.({ source: parent, data: { type: "obs-preview-settings" } }),
    close: () => listeners.get("pagehide")?.(),
    async tick() {
      const first = timers.entries().next().value;
      if (!first) return;
      timers.delete(first[0]);
      await first[1]();
    },
  };
}

const live = page(1);
await live.tick();
await live.tick();
assert.equal(live.reloads, 0, "initial load and unchanged playback must not refresh repeatedly");
live.sequence(2);
await live.tick();
assert.equal(live.reloads, 1, "every new playback refreshes even when the track identity stays the same");
assert.equal(live.pending, 0, "a page awaiting navigation must stop polling");
const reloaded = page(2);
await reloaded.tick();
await reloaded.tick();
assert.equal(reloaded.reloads, 0, "the replacement page must establish a new baseline to prevent refresh loops");

const preview = page(1);
preview.preview();
await preview.tick();
assert.equal(preview.requests, 0, "editing a lyric preview must preserve its unsaved settings");
assert.equal(preview.pending, 0);
assert.equal(page(1, "#settings").pending, 0, "the style editor must never refresh on playback");
const closed = page(1);
closed.close();
assert.equal(closed.pending, 0, "closing the lyric page must release its polling timer");
console.log("Lyric playback refresh checks passed.");
