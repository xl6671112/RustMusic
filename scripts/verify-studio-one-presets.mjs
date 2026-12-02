import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";
import { transformWithEsbuild } from "vite";

const file = "src/host-console/studio-one-presets.ts";
const { code } = await transformWithEsbuild(fs.readFileSync(file, "utf8"), file, { loader: "ts", format: "cjs" });
const module = { exports: {} };
const storage = new Map();
vm.runInNewContext(code, { module, exports: module.exports, localStorage: { getItem: key => storage.get(key) } });
const { captureStudioOneTracks, planStudioOnePreset, readStudioOnePresets, STUDIO_ONE_PRESETS_KEY } = module.exports;
const channel = { token: "old-a", id: "a", name: "Vocal", channelType: 0, index: 1,
  volume: 0.8, maxVolume: 2, mute: false, monitor: true, plugin: "EQ", pluginEnabled: true };
const original = [channel, { ...channel, token: "old-a2", plugin: "Reverb", pluginEnabled: false },
  { ...channel, token: "old-b", id: "b", index: 2, monitor: false, plugin: "Compressor" }];
const tracks = captureStudioOneTracks(original);
assert.equal(tracks.length, 2, "Multiple plugin rows must capture each track only once");
assert.equal(tracks[0].plugins.length, 2, "Each loaded plugin retains its own enabled state");
const preset = { id: "saved", name: "Live", tracks };
const reconnected = original.map((item, index) => ({ ...item, token: `new-${index}`, volume: 0.1,
  mute: true, monitor: !item.monitor, pluginEnabled: !item.pluginEnabled })).reverse();
// A reconnect can renumber native tokens, but does not change channel or insert identities.
const current = [reconnected[0], reconnected[2], reconnected[1]];
const plan = planStudioOnePreset(preset, current);
assert.equal(plan.missing.length, 0);
assert(plan.writes.length > 0);
assert(plan.writes.every(write => write.token.startsWith("new-")), "Presets must resolve current host tokens rather than replay expired pointers");
assert.equal(plan.writes.filter(write => write.field === "volume").length, 2, "A track receives one volume command regardless of plugin count");
assert(plan.writes.filter(write => write.field === "volume").every(write => write.value === 0.8));
const monitorWrites = plan.writes.filter(write => write.field === "monitor");
assert.equal(monitorWrites[0].value, 0, "Turn off the previous input before enabling the saved mutually exclusive input");
assert.equal(monitorWrites.at(-1).value, 1);
const pluginWrites = plan.writes.filter(write => write.field === "pluginEnabled");
assert.equal(pluginWrites.find(write => write.token === "new-0").value, 1);
assert.equal(pluginWrites.find(write => write.token === "new-1").value, 0);
assert.equal(planStudioOnePreset(preset, original).writes.length, 0, "Applying an already active preset does not write redundant host changes");

const remote = [
  { ...channel, id: "ucnet:channel/ch1", token: "ucnet:channel/ch1#voice-uuid", plugin: null, pluginEnabled: null },
  { ...channel, id: "ucnet:channel/ch1", token: "ucnet:channel/ch1/inserts/slot2#voice-uuid/EQ", volume: null },
  { ...channel, id: "ucnet:channel/ch1", token: "ucnet:channel/ch1/inserts/slot10#voice-uuid/EQ", volume: null, pluginEnabled: false },
];
const remotePreset = { ...preset, tracks: captureStudioOneTracks(remote) };
const moved = remote.map(row => ({ ...row, id: "ucnet:channel/ch9", token: row.token.replace("/ch1", "/ch9"), volume: row.volume == null ? null : 0.1,
  pluginEnabled: row.pluginEnabled == null ? null : !row.pluginEnabled })).reverse();
const movedPlan = planStudioOnePreset(remotePreset, moved);
assert.equal(movedPlan.missing.length, 0, "UCNET channel numbers can change while the host's real track identity stays stable");
assert(movedPlan.writes.every(write => write.token.includes("/ch9")));
assert.equal(movedPlan.writes.find(write => write.token.includes("slot2"))?.value, 1);
assert.equal(movedPlan.writes.find(write => write.token.includes("slot10"))?.value, 0, "Repeated remote plugins follow insert slots even when snapshot order changes");
const replaced = remote.map(row => ({ ...row, token: row.token.replace("voice-uuid", "another-uuid") }));
assert(planStudioOnePreset(remotePreset, replaced).missing.length > 0, "A reused remote channel number must never apply a preset to a different track");
const duplicateNative = [channel, { ...channel, token: "second-eq", pluginEnabled: false }];
const duplicateNativePreset = { ...preset, tracks: captureStudioOneTracks(duplicateNative) };
assert.equal(planStudioOnePreset(duplicateNativePreset, duplicateNative.slice().reverse()).missing.length, 0);
assert(planStudioOnePreset(duplicateNativePreset, duplicateNative.map(row => ({ ...row, token: `reloaded-${row.token}` }))).missing.length > 0,
  "Without remote insert identities, a reloaded pair of same-named native plugins must not guess which instance to control");

const noIds = original.map(item => ({ ...item, id: null }));
assert.equal(planStudioOnePreset({ ...preset, tracks: captureStudioOneTracks(noIds) }, noIds.slice().reverse()).missing.length, 0,
  "Tracks with duplicate names remain distinct by channel type and index");
const missing = planStudioOnePreset(preset, original.filter(item => item.id !== "b"));
assert(missing.missing.includes("Vocal"), "A missing saved track must be reported so the UI can reject incomplete application");
const incompatible = planStudioOnePreset(preset, original.map(item => ({ ...item, monitor: null })));
assert(incompatible.missing.length > 0, "Read-only controls must not be silently treated as restored");
assert.throws(() => captureStudioOneTracks([{ ...channel, id: null, name: null, index: null }]), /稳定标识/,
  "Do not persist an ephemeral plugin pointer as a reusable track identity");

storage.set(STUDIO_ONE_PRESETS_KEY, JSON.stringify([preset]));
assert.equal(readStudioOnePresets()[0].tracks.length, 2, "Named track presets survive reopening the console");
storage.set(STUDIO_ONE_PRESETS_KEY, JSON.stringify([{ ...preset, tracks: [{ ...tracks[0], volume: 99 }] }]));
assert.equal(readStudioOnePresets().length, 0, "Corrupt stored volume data must never become a host write");
console.log("PASS: Studio One presets capture track/insert states, survive reconnect, reject missing controls, order exclusive monitors and validate saved data");
