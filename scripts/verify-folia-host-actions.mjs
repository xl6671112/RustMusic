import assert from "node:assert/strict";
import vm from "node:vm";
import { build } from "esbuild";

const file = "src/foliaExtensions/actions.ts";
const bundle = await build({ entryPoints: [file], bundle: true, write: false, format: "cjs", platform: "node", plugins: [{
  name: "isolated-store", setup(builder) { builder.onResolve({ filter: /^\.\.\/store$/ }, () => ({ path: "../store", external: true })); },
}] });
const code = bundle.outputFiles[0].text;
const module = { exports: {} }, calls = [], events = [];
let state = { volume: 0.5, theme: "dark", accent: "amber", current: null, queue: [], qIndex: -1, tracks: [], neteaseLiked: {}, savedOnline: {}, likedOnline: [], recentOnline: [], pos: 5000, dur: 60000, lyricOffsetMs: 500, playing: false,
  toggleLike: id => calls.push(["track", id]), neteaseToggleLike: id => calls.push(["netease", id]), toggleLikeOnline: row => { calls.push(["online", row]); return Promise.resolve(); },
  seek: time => calls.push(["seek", time]), setVolume: volume => { calls.push(["volume", volume]); state = { ...state, volume }; },
  jumpTo: index => { calls.push(["jump", index]); state = { ...state, qIndex: index }; },
  playQueueIndex: () => assert.fail("extension selection must use the existing jump action that synchronizes history and queue position"),
};
vm.runInNewContext(code, {
  module, exports: module.exports,
  require: name => { assert.equal(name, "../store"); return { useStore: { getState: () => state, setState: patch => { state = { ...state, ...patch }; } } }; },
  document: { documentElement: {} }, getComputedStyle: () => ({ getPropertyValue: () => " #f4758f " }),
  window: { dispatchEvent: event => events.push(event) },
  CustomEvent: class { constructor(type, options) { this.type = type; this.detail = options.detail; } },
});
const { createHostActions, currentSong, playbackState, extensionTheme, queueOutline, releaseHostState } = module.exports;
const actions = createHostActions({ lines: () => [], openSurface() {}, closeSurface: () => false });
assert.equal(actions.toggleLike(), false, "an empty player must report that no song can be liked");
assert.equal(playbackState().canLike, false);
state = { ...state, current: { kind: "track", id: 42, liked: true } };
assert.equal(playbackState().liked, true); assert.equal(actions.toggleLike(), true);
assert.deepEqual(calls.pop(), ["track", 42], "local favorites must use the existing persisted library action");
state = { ...state, current: { kind: "netease", nid: 17 }, neteaseLiked: { 17: true } };
assert.equal(playbackState().liked, true); actions.toggleLike();
assert.deepEqual(calls.pop(), ["netease", 17], "cloud favorites must use the platform's existing account-aware action");
state = { ...state, current: { kind: "qq", qid: "qq17", title: "Song", artist: "Artist", album: "Album", cover: "cover.jpg", durationMs: 60000 }, savedOnline: { "qq-qq17": true }, recentOnline: [{ kind: "qq", onlineId: "qq17", mediaMid: "original-media", vip: true }] };
assert.equal(playbackState().liked, true); actions.toggleLike();
assert.equal(calls.at(-1)[1].mediaMid, "original-media", "favoriting from an extension must retain metadata needed for future playback");
assert.equal(calls.at(-1)[1].vip, true);
assert.equal(playbackState({ ...state, savedOnline: {} }).liked, false, "events must be able to compare previous and current platform favorite state");
state = { ...state, current: { kind: "url", id: 9 } };
assert.equal(actions.toggleLike(), false, "unsupported favorite sources must not claim a successful write");
actions.openVolume();
assert.equal(events.at(-1).type, "playerbar:popover"); assert.equal(events.at(-1).detail, "vol");
assert.equal(extensionTheme().accentColor, "#f4758f", "extensions need a CSS color rather than a theme key such as amber");
actions.seekToLyricTime(2);
assert.deepEqual(calls.at(-1), ["seek", 1500], "lyric seeks must remove the existing lyric offset exactly once");
actions.setMuted(true); actions.setMuted(false);
assert.deepEqual(calls.slice(-2), [["volume", 0], ["volume", 0.5]], "unmuting must restore the player's previous volume");
const before = queueOutline().version;
state = { ...state, queue: [{ kind: "track", id: 42 }] };
assert.notEqual(queueOutline().version, before, "an edited queue must invalidate stale extension snapshots");
state = { ...state, current: { kind: "track", id: 42, title: "Current" }, queue: [{ kind: "track", id: 99 }, { kind: "track", id: 42 }], qIndex: 0, history: [], playing: true, pos: 12000 };
assert.equal(currentSong().ref, "song-track:42", "a stale index must never give the displayed song another track's ref");
const snapshot = actions.getQueue(undefined, 20);
assert.equal(snapshot.currentIndex, 1);
assert.equal(await actions.playSongRef("song-track:42"), true);
assert.deepEqual(calls.at(-1), ["jump", 1]);
assert.equal(await actions.playQueueItem(0, "song-track:99"), true);
assert.deepEqual(calls.at(-1), ["jump", 0]);
const replacement = actions.replaceQueue("fixture", snapshot.items.map(item => item.song.ref).reverse(), snapshot.version);
assert.equal(replacement.status, "replaced", "host actions must route queue writes to the same live queue adapter");
assert.equal(state.qIndex, 0);
assert.equal(state.current.id, 42);
assert.equal(state.playing, true);
assert.equal(state.pos, 12000);
assert.equal(actions.replaceQueue("fixture", ["expired-ref"], replacement.version).reason, "stale-ref");
assert.equal(typeof actions.shuffleQueue(), "boolean");
releaseHostState();
assert.equal(actions.replaceQueue("fixture", ["song-track:42"], queueOutline().version).reason, "stale-ref", "closing the extension host must release retained song references");
console.log("Folia host actions and persisted favorite routing checks passed.");
