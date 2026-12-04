'use strict';

const fs = require('node:fs');
const path = require('node:path');
const util = require('node:util');
const nodeNet = require('node:net');
const { app, BrowserWindow, ipcMain, protocol, net } = require('electron');
const { METHODS, MAX_LINE_BYTES, dispatch } = require('./protocol.cjs');
const { assetAddress, readBoundedBody, readAssetChunk } = require('./assets.cjs');

// The private pipe is separate from module and Chromium console output.
for (const level of ['log', 'info', 'warn', 'error', 'debug']) {
    console[level] = (...values) => process.stderr.write(util.format(...values) + '\n');
}
if (!process.env.RUSTMUSIC_EXTENSION_PIPE) throw new Error('RUSTMUSIC_EXTENSION_PIPE is required');
let connection;
let acceptConnection;
let rejectConnection;
const connected = new Promise((resolve, reject) => {
    acceptConnection = resolve;
    rejectConnection = reject;
});
const server = nodeNet.createServer((socket) => {
    if (connection) { socket.destroy(); return; }
    connection = socket;
    socket.on('close', () => app.quit());
    socket.on('error', (error) => { console.error(error); app.quit(); });
    server.close();
    acceptConnection(socket);
});
server.on('error', rejectConnection);
server.listen(process.env.RUSTMUSIC_EXTENSION_PIPE);
const connectDeadline = setTimeout(() => app.quit(), 30000);
connected.then(() => clearTimeout(connectDeadline), () => clearTimeout(connectDeadline));
const send = (message) => connection.write(JSON.stringify(message) + '\n');
const vendor = path.join(__dirname, 'vendor', 'folia');
const { createModSystem, IPC } = require(path.join(vendor, 'electron/modSystem/modSystem.cjs'));
const { MOD_PROTOCOL_PRIVILEGED_SCHEME } = require(path.join(vendor, 'electron/modSystem/modProtocol.cjs'));

if (!process.env.RUSTMUSIC_EXTENSION_USER_DATA || !path.isAbsolute(process.env.RUSTMUSIC_EXTENSION_USER_DATA)) {
    throw new Error('RUSTMUSIC_EXTENSION_USER_DATA must be an absolute, dedicated directory');
}
fs.mkdirSync(process.env.RUSTMUSIC_EXTENSION_USER_DATA, { recursive: true });
app.setPath('userData', process.env.RUSTMUSIC_EXTENSION_USER_DATA);
protocol.registerSchemesAsPrivileged([MOD_PROTOCOL_PRIVILEGED_SCHEME]);

let transport;
let modSystem;
let disposed = false;
const dispose = () => {
    if (disposed) return;
    disposed = true;
    modSystem?.noteNormalQuit();
    modSystem?.dispose();
};
app.on('before-quit', dispose);
app.on('window-all-closed', () => {});

const ready = app.whenReady().then(async () => {
    await connected;
    transport = new BrowserWindow({
        show: false, width: 1, height: 1, skipTaskbar: true,
        webPreferences: { preload: path.join(__dirname, 'preload.cjs'), sandbox: true,
            contextIsolation: true, nodeIntegration: false, backgroundThrottling: false },
    });
    transport.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    transport.webContents.on('render-process-gone', (_event, details) => console.error('Extension transport renderer exited', details));
    ipcMain.on('rustmusic-extension:event', (event, channel, payload) => {
        if (event.sender === transport.webContents) send({ jsonrpc: '2.0', method: 'host.event', params: [channel, payload] });
    });
    modSystem = createModSystem({ app, BrowserWindow, getMainWindow: () => transport,
        getLocaleKey: () => process.env.RUSTMUSIC_EXTENSION_LOCALE || 'zh-CN',
        isFeatureEnabled: () => true });
    modSystem.registerIpc();
    modSystem.start();
    await transport.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<meta charset="utf-8"><title>RustMusic Extension Transport</title>'));
    transport.webContents.on('will-navigate', (event) => event.preventDefault());
    send({ jsonrpc: '2.0', method: 'host.ready', params: [{ protocol: 1, pid: process.pid, electron: process.versions.electron }] });
});
ready.catch((error) => { console.error(error); app.exit(1); });

async function handle(method, args) {
    await ready;
    if (method === 'host.hello') return { protocol: 1, pid: process.pid, electron: process.versions.electron,
        folia: require(path.join(vendor, 'package.json')).version,
        folium: require(path.join(vendor, 'electron/modSystem/foliumShared.json')).version,
        methods: [...Object.keys(METHODS), 'host.hello', 'host.readAsset', 'host.readAssetChunk', 'host.shutdown'],
        clientRuntimeAttached: false, videoExportRendererBundled: false };
    if (method === 'host.shutdown') {
        setImmediate(() => app.quit());
        return { ok: true };
    }
    if (method === 'host.readAssetChunk') return readAssetChunk((...options) => net.fetch(...options), ...args);
    if (method === 'host.readAsset') {
        const response = await net.fetch(assetAddress(args[0]));
        const bytes = await readBoundedBody(response, MAX_LINE_BYTES / 2);
        return { status: response.status, base64: bytes.toString('base64'), contentType: response.headers.get('content-type') };
    }
    if (!Object.hasOwn(METHODS, method)) {
        const error = new Error(`Unknown method: ${method}`);
        error.code = -32601;
        throw error;
    }
    const channel = IPC[METHODS[method]];
    return transport.webContents.executeJavaScript(`window.extensionTransport.invoke(${JSON.stringify(channel)},${JSON.stringify(args)})`);
}

let pending = Buffer.alloc(0);
connected.then((socket) => socket.on('data', (chunk) => {
    pending = Buffer.concat([pending, chunk]);
    let end;
    while ((end = pending.indexOf(10)) >= 0) {
        const line = pending.subarray(0, end);
        pending = pending.subarray(end + 1);
        if (line.length > MAX_LINE_BYTES) { app.exit(2); return; }
        if (line.toString('utf8').trim()) dispatch(line.toString('utf8'), handle).then(send);
    }
    if (pending.length > MAX_LINE_BYTES) app.exit(2);
})).catch((error) => { console.error(error); app.exit(1); });
