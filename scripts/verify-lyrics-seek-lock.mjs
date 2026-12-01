import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import vm from 'node:vm';

const require = createRequire(import.meta.url);
const ts = require('typescript');
const requests = [], toasts = [], desktopPositions = [];
const dependencies = {
  '../api': { api: { seek: ms => new Promise((resolve, reject) => requests.push({ ms, resolve, reject })) } },
  '../i18n': { tr: text => text },
  '../utils': {},
  './onlineCache': {},
  './util': { pushDesktopLyrics: state => desktopPositions.push(state.pos) },
};
const code = ts.transpileModule(await readFile('src/store/playerSlice.ts', 'utf8'), {
  compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText;
const exports = {};
vm.runInNewContext(code, { exports, require: name => {
  assert.ok(name in dependencies, `unexpected production dependency ${name}`);
  return dependencies[name];
}, setTimeout, clearTimeout });
let state;
const set = patch => Object.assign(state, typeof patch === 'function' ? patch(state) : patch);
state = { ...exports.createPlayerSlice(set, () => state), toast: (...args) => toasts.push(args) };
const flush = () => new Promise(resolve => setImmediate(resolve));
state.seek(20000);
assert.equal(state.scrubbing, true, 'lyric confirmation must block stale engine position frames while seek is pending');
assert.equal(state.pos, 20000);
assert.deepEqual(desktopPositions, [20000], 'paused desktop lyrics receive the confirmed target immediately');
state.seek(40000);
requests[0].resolve();
await flush();
assert.equal(state.scrubbing, true, 'an earlier seek completing cannot unlock a newer pending confirmation');
assert.equal(state.pos, 40000);
requests[1].resolve();
await flush();
assert.equal(state.scrubbing, false, 'engine position events resume after the latest seek completes');
state.seek(60000);
requests[2].reject(new Error('fixture seek failure'));
await flush();
assert.equal(state.scrubbing, false, 'a failed confirmation must not permanently freeze position updates');
assert.equal(toasts.length, 1, 'seek failures remain visible to the user');
console.log('PASS: lyric seek position lock, overlapping confirmations, paused lyrics and failure recovery');
