'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { zipSync, strToU8 } = require('fflate');
const { ExtensionHostClient } = require('../client.cjs');

const host = path.resolve(__dirname, '..');
const appDirectory = path.join(host, 'dist/app');
const executable = path.join(host, 'dist/runtime', process.platform === 'win32' ? 'electron.exe' : 'electron');
const testRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'rustmusic-extension-smoke-'));
const userData = path.join(testRoot, 'user-data');
const zipPath = path.join(testRoot, 'fixture.zip');
const mediaPath = path.join(testRoot, 'large-fixture.mp4');
const media = Buffer.alloc(5 * 1024 * 1024 + 17, 0x5a);
media[0] = 0x11;
media[4 * 1024 * 1024] = 0x22;
fs.writeFileSync(mediaPath, media);
const grantId = 'e'.repeat(32);
fs.writeFileSync(zipPath, zipSync({
    'mod.json': strToU8(JSON.stringify({ folium: 1, id: 'bridge-fixture', name: 'Bridge fixture', version: '1.0.0',
        main: 'main.cjs', client: 'client.mjs', permissions: ['filesystem.data', 'playback.read'] })),
    'client.mjs': strToU8('export default () => () => {};'),
    'main.cjs': strToU8(`module.exports = function(api) {
        const fs = require('node:fs');
        const path = require('node:path');
        const electron = require('electron');
        api.rpc.handle('ping', () => ({electron: process.versions.electron, realBrowserWindow: typeof electron.BrowserWindow === 'function'}));
        api.rpc.handle('snapshot', () => api.runtime.getPlaybackSnapshot());
        api.rpc.handle('storage', key => api.storage.get(key));
        api.rpc.handle('event', () => {api.rpc.send('fixture-event', {ok:true}); return true;});
        api.onDispose(() => fs.writeFileSync(path.join(api.storage.paths.data, 'disposed.txt'), 'disposed'));
    };`),
}));

let client;
const launch = async () => {
    client = new ExtensionHostClient({ executable, appDirectory, userData });
    client.on('log', (text) => process.stderr.write(text));
    const hello = await client.start();
    assert.ok(hello.electron, 'The fixture must run under real Electron');
    return hello;
};
const successful = (result) => { assert.notEqual(result?.ok, false, JSON.stringify(result)); return result; };

(async () => {
    const hello = await launch();
    await assert.rejects(client.call('not-an-ipc-channel'), (error) => error.code === -32601);
    await assert.rejects(client.call('host.readAsset', ['https://example.invalid/file.mjs']), /Only enabled/);
    successful(await client.call('installModFromZip', [zipPath]));
    const initial = (await client.call('listMods')).mods.find((mod) => mod.id === 'bridge-fixture');
    assert.equal(initial.enabled, false, 'Importing third-party code must not execute it');
    assert.equal((await client.call('host.readAsset', ['folia-mod://bridge-fixture/client.mjs'])).status, 404);
    await client.stop();

    // Only this known fixture in an isolated test profile is preapproved. Production keeps the native trust dialog.
    const { computeModDigest } = require(path.join(appDirectory, 'vendor/folia/electron/modSystem/modDigest.cjs'));
    const digest = computeModDigest(path.join(userData, 'mods/bridge-fixture'));
    assert.equal(typeof digest, 'string');
    fs.writeFileSync(path.join(userData, 'mod-system.json'), JSON.stringify({
        mods: { enabled: { 'bridge-fixture': { enabled: true, digest } },
            fileGrants: { 'bridge-fixture': { [grantId]: { path: mediaPath, grantedAt: Date.now() } } } },
    }));

    await launch();
    const notifications = [];
    client.on('notification', (method, params) => notifications.push({ method, params }));
    const active = (await client.call('listMods')).mods.find((mod) => mod.id === 'bridge-fixture');
    assert.equal(active.status, 'loaded', JSON.stringify(active));
    const ping = successful(await client.call('invokeModRpc', ['bridge-fixture', 'ping', []])).result;
    assert.equal(ping.realBrowserWindow, true, 'Native module receives Electron, not an API imitation');
    successful(await client.call('invokeModStorage', ['bridge-fixture', 'set', 'value', { saved: 42 }]));
    assert.deepEqual(successful(await client.call('invokeModRpc', ['bridge-fixture', 'storage', ['value']])).result, { saved: 42 });
    successful(await client.call('pushRuntimeSnapshot', [{ capturedAt: Date.now(), public: {
        song: null, state: 'paused', position: 12, duration: 100, lines: [],
    } }]));
    assert.equal(successful(await client.call('invokeModRpc', ['bridge-fixture', 'snapshot', []])).result.position, 12);
    const asset = await client.call('host.readAsset', [active.clientUrl]);
    assert.equal(asset.status, 200);
    assert.match(Buffer.from(asset.base64, 'base64').toString(), /export default/);
    const picked = successful(await client.call('invokeModRestoreFile', ['bridge-fixture', grantId])).result;
    assert.equal(picked.size, media.length);
    await assert.rejects(client.call('host.readAsset', [picked.url]), /exceeds bridge limit/);
    const received = [];
    for (let start = 0; start < media.length; start += 512 * 1024) {
        const end = Math.min(media.length - 1, start + 512 * 1024 - 1);
        const part = await client.call('host.readAssetChunk', [picked.url, start, end]);
        assert.equal(part.status, 206);
        assert.equal(part.contentType, 'video/mp4');
        assert.equal(part.contentRange, `bytes ${start}-${end}/${media.length}`);
        assert.equal(Number(part.contentLength), end - start + 1);
        received.push(Buffer.from(part.base64, 'base64'));
    }
    assert.deepEqual(Buffer.concat(received), media, 'Large picked media must arrive byte-for-byte using bounded range requests');
    const beyond = await client.call('host.readAssetChunk', [picked.url, media.length, media.length + 10]);
    assert.equal(beyond.status, 416);
    assert.equal(beyond.contentRange, `bytes */${media.length}`);
    for (const range of [[-1, 1], [2, 1], [0, 512 * 1024]]) {
        await assert.rejects(client.call('host.readAssetChunk', [picked.url, ...range]), /Invalid asset range/);
    }
    successful(await client.call('invokeModRpc', ['bridge-fixture', 'event', []]));
    await new Promise((resolve) => setTimeout(resolve, 100));
    assert.ok(notifications.some((message) => message.method === 'host.event' && message.params[0] === 'folia-mods:rpc-message'), 'RPC events must reach the parent transport');
    successful(await client.call('setModEnabled', ['bridge-fixture', false]));
    const disabled = (await client.call('listMods')).mods.find((mod) => mod.id === 'bridge-fixture');
    assert.equal(disabled.enabled, false);
    assert.equal(disabled.clientUrl, null, 'Disabled modules must stop serving client code');
    assert.equal(fs.readFileSync(path.join(userData, 'mods-data/bridge-fixture/files/disposed.txt'), 'utf8'), 'disposed');
    await client.stop();
    assert.equal(client.child, null, 'Closing the component must reclaim its process');
    await launch();
    const disconnected = new Promise((resolve, reject) => {
        const timer = setTimeout(() => reject(new Error('Host survived the parent pipe closing')), 5000);
        client.once('exit', (code) => { clearTimeout(timer); assert.equal(code, 0); resolve(); });
    });
    client.stream.destroy();
    await disconnected;
    assert.equal(client.child, null, 'An interrupted parent must not leave an orphan extension host');
    console.log(JSON.stringify({ ok: true, electron: hello.electron, checks: ['real-main', 'install-disabled', 'trusted-start', 'storage', 'snapshot', 'asset', 'large-picked-range', 'invalid-range', 'events', 'disable-dispose', 'shutdown', 'parent-disconnect'], testRoot }));
})().catch((error) => { console.error(error); process.exitCode = 1; }).finally(async () => {
    await client?.stop();
});
