import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import { transformWithEsbuild } from "vite";

const source = await readFile(new URL("../src/host-console/ConsoleLyrics.tsx", import.meta.url), "utf8");
const compiled = await transformWithEsbuild(source, "ConsoleLyrics.tsx", { jsx: "transform", jsxFactory: "element" });
const code = compiled.code.replace(/^import .*;\r?$/gm, "").replace("export default ", "");
const flush = () => new Promise(resolve => setImmediate(resolve));

function mount() {
  const registrations = [], emitted = [], stopped = [], errors = [];
  let cleanup;
  const context = {
    useEffect: effect => { cleanup = effect(); },
    useRef: () => ({ current: null }),
    element: () => ({}),
    performance: { now: () => 0 },
    cancelAnimationFrame: () => {},
    listen: (event, callback) => new Promise((resolve, reject) => {
      registrations.push({ event, callback, accept: () => resolve(() => stopped.push(event)), reject });
    }),
    emit: async event => { emitted.push(event); },
  };
  runInNewContext(`${code}\nConsoleLyrics({onError: message => errors.push(message)});`, { ...context, errors });
  return { registrations, emitted, stopped, errors, unmount: () => cleanup() };
}

const readyEvent = "host-console://lyrics-ready";
const expectedListeners = ["dlyrics://push", "webview://resumed"];
const live = mount();
assert.deepEqual(live.registrations.map(({ event }) => event), expectedListeners);
const resume = live.registrations.find(({ event }) => event === "webview://resumed");
resume.accept();
await flush();
resume.callback({ payload: {} });
assert.deepEqual(live.emitted, [], "A resume before lyrics are listening must not request a snapshot that would be dropped");
live.registrations[0].accept();
await flush();
assert.deepEqual(live.emitted, [readyEvent], "The first complete listening setup requests a full snapshot");
resume.callback({ payload: {} });
await flush();
assert.deepEqual(live.emitted, [readyEvent, readyEvent], "Main WebView recovery retries a handshake lost while it was suspended");
live.unmount();
assert.deepEqual(live.stopped.sort(), expectedListeners.toSorted(), "Closing the console removes both lyrics and recovery listeners");
resume.callback({ payload: {} });
await flush();
assert.equal(live.emitted.length, 2, "A callback already queued during closing cannot reactivate the relay");

const closing = mount();
closing.unmount();
closing.registrations.forEach(registration => registration.accept());
await flush();
assert.deepEqual(closing.stopped.sort(), expectedListeners.toSorted(), "Subscriptions finishing after close are immediately released");
assert.deepEqual(closing.emitted, [], "A closed console never requests another lyric snapshot");

const partial = mount();
partial.registrations[0].accept();
partial.registrations[1].reject(new Error("resume listen failed"));
await flush();
assert.equal(partial.errors.length, 1, "A failed recovery subscription is surfaced");
partial.unmount();
assert.deepEqual(partial.stopped, ["dlyrics://push"], "A failed second subscription does not leak the first listener");
assert.deepEqual(partial.emitted, []);
console.log("Console lyrics lifecycle: ready ordering, resume recovery, normal/late/partial listener cleanup passed");
