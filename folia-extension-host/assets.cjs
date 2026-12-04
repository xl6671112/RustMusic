'use strict';

const MAX_ASSET_CHUNK_BYTES = 512 * 1024;

function assetAddress(url) {
    const address = new URL(url);
    if (address.protocol !== 'folia-mod:') throw new Error('Only enabled folia-mod assets may be read');
    return address.href;
}

async function readBoundedBody(response, limit) {
    if (Number(response.headers.get('content-length')) > limit) {
        await response.body?.cancel();
        throw new Error('Asset exceeds bridge limit');
    }
    const chunks = [];
    let size = 0;
    const reader = response.body?.getReader();
    if (reader) {
        try {
            while (true) {
                const chunk = await reader.read();
                if (chunk.done) break;
                size += chunk.value.byteLength;
                if (size > limit) { await reader.cancel(); throw new Error('Asset exceeds bridge limit'); }
                chunks.push(Buffer.from(chunk.value));
            }
        } finally { reader.releaseLock(); }
    }
    return Buffer.concat(chunks, size);
}

async function readAssetChunk(fetchAsset, url, start, end) {
    const address = assetAddress(url);
    if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || end < start
        || end - start >= MAX_ASSET_CHUNK_BYTES) throw new Error('Invalid asset range: expected 0 <= start <= end and at most 512 KiB');
    const response = await fetchAsset(address, { headers: { Range: `bytes=${start}-${end}` } });
    const bytes = await readBoundedBody(response, MAX_ASSET_CHUNK_BYTES);
    return { status: response.status, base64: bytes.toString('base64'),
        contentType: response.headers.get('content-type'),
        contentRange: response.headers.get('content-range'),
        contentLength: response.headers.get('content-length') };
}

module.exports = { MAX_ASSET_CHUNK_BYTES, assetAddress, readBoundedBody, readAssetChunk };
