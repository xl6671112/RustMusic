'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readAssetChunk, MAX_ASSET_CHUNK_BYTES } = require('../assets.cjs');

test('invalid ranges and foreign schemes never fetch privileged resources', async () => {
    const fetch = () => assert.fail('Invalid resource input reached fetch');
    for (const [start, end] of [[-1, 0], [2, 1], [0, MAX_ASSET_CHUNK_BYTES], [0.5, 2], [0, Infinity], [0, '20']]) {
        await assert.rejects(readAssetChunk(fetch, 'folia-mod://_files/opaque/a.mp4', start, end), /Invalid asset range/);
    }
    await assert.rejects(readAssetChunk(fetch, 'file:///C:/private.txt', 0, 1), /Only enabled/);
});

test('range status and metadata retain the original protocol semantics', async () => {
    const response = await readAssetChunk(async (url, options) => {
        assert.equal(url, 'folia-mod://_files/opaque/a.mp4');
        assert.deepEqual(options, { headers: { Range: 'bytes=4-6' } });
        return new Response(Buffer.from([4, 5, 6]), { status: 206, headers: {
            'Content-Type': 'video/mp4', 'Content-Range': 'bytes 4-6/10000000', 'Content-Length': '3',
        } });
    }, 'folia-mod://_files/opaque/a.mp4', 4, 6);
    assert.equal(response.status, 206);
    assert.equal(response.contentRange, 'bytes 4-6/10000000');
    assert.equal(response.contentType, 'video/mp4');
    assert.equal(response.contentLength, '3');
    assert.deepEqual(Buffer.from(response.base64, 'base64'), Buffer.from([4, 5, 6]));
    const unsatisfied = await readAssetChunk(async () => new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */100' } }), 'folia-mod://_files/opaque/a.mp4', 100, 101);
    assert.equal(unsatisfied.status, 416);
    assert.equal(unsatisfied.contentRange, 'bytes */100');
});

test('servers that ignore Range cannot force an unbounded full-resource read', async () => {
    for (const advertised of [false, true]) {
        let cancelled = false;
        let reads = 0;
        const body = new ReadableStream({
            pull(controller) { reads += 1; controller.enqueue(new Uint8Array(256 * 1024)); },
            cancel() { cancelled = true; },
        }, { highWaterMark: 0 });
        const response = new Response(body, { status: 200, headers: advertised ? { 'Content-Length': '99999999' } : {} });
        await assert.rejects(readAssetChunk(async () => response, 'folia-mod://example/client.mjs', 0, 10), /exceeds bridge limit/);
        assert.equal(cancelled, true, 'Abort oversized protocol response before buffering the full file');
        assert.ok(reads <= 3, 'Only bounded chunks may be read even when Content-Length is missing');
    }
});
