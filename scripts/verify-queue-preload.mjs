import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import ts from "typescript";
import { transformWithEsbuild } from "vite";

const file = "src/store/uiSlice.ts";
const source = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
let statements;
function visit(node) {
  if (ts.isVariableDeclaration(node) && node.name.getText(source) === "planPreload") {
    const statement = node.parent.parent, block = statement.parent;
    const index = block.statements.indexOf(statement);
    statements = block.statements.slice(index - 2, index + 1).map(statement => statement.getText(source)).join("\n");
  }
  ts.forEachChild(node, visit);
}
visit(source);
assert.ok(statements, "exercise the actual playback preloader rather than a duplicate test implementation");
const { code } = await transformWithEsbuild(statements + "\nmodule.exports = planPreload;", file, { loader: "ts", format: "cjs" });
const module = { exports: {} }, calls = [];
let state = { queue: [{ kind: "track", id: 1 }, { kind: "track", id: 2 }], qIndex: 0, current: { kind: "track", id: 1 }, repeat: "off", shuffle: false, sleepStopAfterTrack: false, sleepStopAfterQueue: false };
vm.runInNewContext(code, { module, get: () => state, peekNextIdx: state => state.qIndex + 1 < state.queue.length ? state.qIndex + 1 : null, api: { enginePreloadNext: payload => { calls.push(payload?.id ?? null); return Promise.resolve(); } } });
const plan = module.exports;
plan();
assert.deepEqual(calls, [2]);
state = { ...state, pos: 5000 }; plan();
assert.deepEqual(calls, [2], "ordinary progress frames must not restart preloading");
state = { ...state, queue: [state.queue[0], { kind: "track", id: 3 }] }; plan();
assert.deepEqual(calls, [2, 3], "a same-length queue edit must replace the stale native next-track preload");
plan();
assert.deepEqual(calls, [2, 3], "the new queue must still be deduplicated across unchanged state notifications");
state = { ...state, sleepStopAfterTrack: true }; plan();
assert.equal(calls.at(-1), null, "stop-after-track must cancel preloading even after an extension edits the queue");
console.log("Queue edits invalidate native preloading without repeating it on playback progress.");
