'use strict';

const METHODS = Object.freeze({
    listMods: 'list', setModEnabled: 'setEnabled', reloadMods: 'reload',
    invokeModRpc: 'rpc', invokeModStorage: 'storage', invokeModSecrets: 'secrets',
    invokeModNetFetch: 'netFetch', invokeModPickFile: 'pickFile',
    invokeModRestoreFile: 'restoreFile', invokeModReleaseFile: 'releaseFile',
    pushRuntimeSnapshot: 'pushRuntimeSnapshot', cancelExport: 'exportCancel',
    getFfmpegStatus: 'ffmpegStatus', openModsDirectory: 'openDirectory',
    installModFromZip: 'installZip', getModStorageUsage: 'storageUsage',
    clearModCache: 'clearCache', getModCallStats: 'callStats',
    reportModsStartSettled: 'startSettled', reportModsStartAlive: 'startAlive',
});
const MAX_LINE_BYTES = 8 * 1024 * 1024;

const errorResponse = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } });

async function dispatch(line, handler) {
    let request;
    try { request = JSON.parse(line); }
    catch { return errorResponse(null, -32700, 'Invalid JSON'); }
    if (!request || request.jsonrpc !== '2.0' || !Object.hasOwn(request, 'id')
        || !(typeof request.id === 'string' || Number.isSafeInteger(request.id))
        || typeof request.method !== 'string' || !Array.isArray(request.params ?? [])) {
        return errorResponse(null, -32600, 'Expected a JSON-RPC request with an id and array params');
    }
    try {
        const result = await handler(request.method, request.params ?? []);
        return { jsonrpc: '2.0', id: request.id, result: result ?? null };
    } catch (error) {
        return errorResponse(request.id, error.code ?? -32000, error.message ?? String(error));
    }
}

module.exports = { METHODS, MAX_LINE_BYTES, dispatch };
