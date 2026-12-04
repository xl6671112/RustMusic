'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { dispatch, METHODS } = require('../protocol.cjs');
const { ExtensionHostClient } = require('../client.cjs');

test('disabled extensions allocate no process and cannot send requests', async () => {
    const client = new ExtensionHostClient({ userData: 'unused' });
    assert.equal(client.child, null);
    await assert.rejects(client.call('listMods'), /not running/);
    await client.stop();
});

test('native confirmation and permissions stay behind the original named IPC methods', async () => {
    assert.equal(METHODS.setModEnabled, 'setEnabled');
    assert.equal(METHODS.invokeModStorage, 'storage');
    const response = await dispatch('{"jsonrpc":"2.0","id":9,"method":"setModEnabled","params":["known",true]}', async (method, args) => {
        assert.equal(method, 'setModEnabled');
        assert.deepEqual(args, ['known', true]);
        return { ok: false, error: 'enable-cancelled' };
    });
    assert.deepEqual(response.result, { ok: false, error: 'enable-cancelled' });
});

test('malformed requests never reach the original privileged mod system', async () => {
    for (const line of ['{', 'null', '[]', '{"jsonrpc":"2.0","method":"installModFromZip"}', '{"jsonrpc":"2.0","id":1,"method":"listMods","params":{}}']) {
        const response = await dispatch(line, () => assert.fail('Invalid input reached privileged code'));
        assert.ok(response.error);
    }
});

test('host exceptions preserve the request identity and surface a failure', async () => {
    const response = await dispatch('{"jsonrpc":"2.0","id":"r1","method":"read","params":[]}', () => { throw new Error('not-enabled'); });
    assert.equal(response.id, 'r1');
    assert.equal(response.error.message, 'not-enabled');
    assert.equal(response.error.code, -32000);
});
