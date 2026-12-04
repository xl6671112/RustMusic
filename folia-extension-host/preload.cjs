'use strict';

const { contextBridge, ipcRenderer } = require('electron');
const channels = [
    'folia-mods:state-changed', 'folia-mods:export-progress', 'folia-mods:log',
    'folia-mods:rpc-message', 'folia-mods:secret-changed',
];
for (const channel of channels) {
    ipcRenderer.on(channel, (_event, payload) => ipcRenderer.send('rustmusic-extension:event', channel, payload));
}
contextBridge.exposeInMainWorld('extensionTransport', {
    invoke: (channel, args) => ipcRenderer.invoke(channel, ...args),
});
