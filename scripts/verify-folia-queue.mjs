import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const result = await build({ entryPoints: [path.join(root, "src/foliaExtensions/queue.ts")], bundle: true, write: false, format: "esm", platform: "node", plugins: [{
  name: "isolated-player-store", setup(builder) {
    builder.onResolve({ filter: /^\.\.\/store$/ }, () => ({ path: "store", namespace: "fixture" }));
    builder.onLoad({ filter: /.*/, namespace: "fixture" }, () => ({ contents: "export const useStore=globalThis.__foliaQueueStore;" }));
  },
}] });
let state, writes = 0, now = 10000, identity, revision = 0;
const listeners = new Set();
const song = id => ({ kind: "track", id });
const current = id => ({ kind: "track", id, path: `fixture-${id}.mp3`, title: `Song ${id}`, artist: "Artist", album: "Album", durationMs: 90000, liked: false });
const controls = () => { throw new Error("Queue edits must never start or stop live audio"); };
globalThis.__foliaQueueStore = { getState: () => state, setState(patch) { writes++; const previous = state; state = { ...state, ...patch }; for (const listener of listeners) listener(state, previous); } };
const { createExtensionQueue, findExtensionQueueCurrentIndex } = await import(`data:text/javascript;base64,${Buffer.from(result.outputFiles[0].text).toString("base64")}`);
const refs = new Map([1,2,3,4].map(id => [`song-${id}`, song(id)]));
const outline = value => { if (identity !== value.queue) { identity = value.queue; revision++; } return { version: `fixture-${revision}` }; };
const setup = (items = [1,2,3], playing = 2) => {
  state = { queue: items.map(song), qIndex: items.indexOf(playing), current: playing === null ? null : current(playing), history: [0,2], queueExtender: async () => [song(4)], playing: true, pos: 23000, shuffle: false, playSeq: 7,
    togglePlay: controls, playQueueIndex: controls, next: controls, prev: controls };
  writes = 0;
  return createExtensionQueue({ resolveRef: ref => refs.get(ref), queueOutline: outline });
};
const checks = [], originalNow = Date.now, originalRandom = Math.random;
Date.now = () => now;
try {
  let queue = setup(), version = outline(state).version;
  let answer = queue.replaceQueue("album-play", ["song-3","song-2"], "old-version");
  assert.equal(answer.reason, "stale-version");
  assert.equal(writes, 0);
  answer = queue.replaceQueue("album-play", ["song-3","expired","song-2"], version);
  assert.deepEqual(answer, { status: "refused", reason: "stale-ref", version, index: 1, retryAfterMs: null });
  assert.deepEqual(state.queue.map(item => item.id), [1,2,3]);
  assert.equal(writes, 0);
  checks.push("Version and expired-reference refusals leave the whole live queue untouched");

  const originalCurrent = state.current;
  answer = queue.replaceQueue("album-play", ["song-3","song-2","song-2","song-1"], version);
  assert.equal(answer.status, "replaced");
  assert.equal(answer.currentIndex, 1);
  assert.deepEqual(state.queue.map(item => item.id), [3,2,2,1]);
  assert.equal(state.current, originalCurrent);
  assert.equal(state.playing, true);
  assert.equal(state.pos, 23000);
  assert.equal(state.playSeq, 7);
  assert.deepEqual(state.history, []);
  assert.equal(state.queueExtender, null);
  const lastWrites = writes;
  version = answer.version;
  assert.equal(queue.replaceQueue("album-play", ["song-3","song-2","song-2","song-1"], version).status, "replaced");
  assert.equal(writes, lastWrites);
  answer = queue.replaceQueue("album-play", ["song-1","song-2"], version);
  assert.equal(answer.reason, "rate-limited");
  assert.equal(answer.retryAfterMs, 1000);
  checks.push("Album replacement preserves playing audio, duplicates and first current position; identical order is a no-op");

  now += 250;
  answer = queue.replaceQueue("album-play", ["song-1","song-2"], version);
  assert.equal(answer.retryAfterMs, 750);
  answer = queue.replaceQueue("other-mod", ["song-1","song-2"], version);
  assert.equal(answer.status, "replaced");
  now += 750;
  answer = queue.replaceQueue("album-play", ["song-3"], answer.version);
  assert.equal(answer.status, "replaced");
  assert.equal(answer.currentIndex, -1);
  assert.equal(state.qIndex, -1);
  assert.equal(state.current, originalCurrent);
  queue.dispose();
  answer = queue.replaceQueue("album-play", [], answer.version);
  assert.equal(answer.status, "replaced");
  assert.equal(answer.length, 0);
  assert.equal(state.current, originalCurrent);
  checks.push("Per-mod throttling expires correctly and removing the current song never restarts it");

  queue = setup();
  Math.random = () => 0;
  const before = state.current;
  assert.equal(queue.shuffleQueue(), true);
  assert.deepEqual(state.queue.map(item => item.id), [2,3,1]);
  assert.equal(state.qIndex, 0);
  assert.equal(state.current, before);
  assert.equal(state.shuffle, false);
  assert.equal(state.pos, 23000);
  assert.deepEqual(state.history, []);
  assert.equal(state.queueExtender, null);
  queue.dispose();
  queue = setup([1],1);
  assert.equal(queue.shuffleQueue(), false);
  assert.equal(writes, 0);
  queue.dispose();
  queue = setup([], null);
  assert.equal(queue.shuffleQueue(), false);
  assert.equal(writes, 0);
  checks.push("Shuffle actually reorders songs and preserves playback instead of toggling the shuffle preference");

  const providers = [["track",1,"id"],["url",1,"id"],["netease",1,"nid"],["qq","remote","qid"],["kugou","remote","kgid"],["qishui","remote","qid"],["bodian","remote","qid"],["bilibili","remote","qid"],["navidrome","remote","qid"]];
  for (const [kind,id,field] of providers) {
    const value = { current: { ...current(999), kind, [field]: id }, queue: [{kind,id},{kind,id}] };
    assert.equal(findExtensionQueueCurrentIndex(value), 0, `${kind} must use its original playback identity`);
    assert.equal(findExtensionQueueCurrentIndex(value, []), -1);
  }
  queue.dispose();
  checks.push("All nine existing sources locate the displayed song by identity rather than a stale queue index");

  queue = setup();
  const events = [];
  const nested = value => {
    const writer = queue.writerFor(value.queue);
    events.push(writer);
    if (writer === "outer-mod") {
      const outerQueue = value.queue;
      assert.equal(queue.writerFor([song(4)]), null);
      queue.replaceQueue("nested-mod", ["song-4","song-2"], outline(state).version);
      assert.equal(queue.writerFor(outerQueue), "outer-mod", "Nested writes must restore the outer event's writer");
      assert.equal(queue.writerFor(state.queue), null, "The restored outer writer must not label the nested queue");
      globalThis.__foliaQueueStore.setState({ queue: [song(1)] });
    }
  };
  listeners.add(nested);
  queue.replaceQueue("outer-mod", ["song-3","song-2"], outline(state).version);
  listeners.delete(nested);
  assert.deepEqual(events, ["outer-mod","nested-mod",null]);
  assert.equal(queue.writerFor(state.queue), null, "Writer attribution must expire when the synchronous write finishes");
  listeners.add(value => { assert.equal(queue.writerFor(value.queue), null, "Shuffle must not claim another mod's write"); });
  globalThis.__foliaQueueStore.setState({ queue: [song(1),song(2),song(3)] });
  queue.shuffleQueue();
  listeners.clear();
  const failure = new Error("fixture subscriber failed");
  listeners.add(() => { throw failure; });
  assert.throws(() => queue.replaceQueue("throwing-mod", ["song-4"], outline(state).version), error => error === failure);
  listeners.clear();
  assert.equal(queue.writerFor(state.queue), null, "Failed subscribers must not leak a writer into future queue events");
  queue.dispose();
  checks.push("Queue writer attribution is synchronous, queue-specific, nested-safe and cleared even when a subscriber throws");
  const output = path.join(root, "outputs/folia-queue-tests");
  await mkdir(output, { recursive: true });
  await writeFile(path.join(output, "verification.json"), JSON.stringify({ passed: true, checks, realAudioInvoked: false }, null, 2));
  console.log(`PASS ${checks.length} isolated Folium queue contracts`);
} finally { Date.now = originalNow; Math.random = originalRandom; delete globalThis.__foliaQueueStore; }
