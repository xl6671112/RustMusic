const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const { createInterface } = require('node:readline');
const { resolve } = require('node:path');

test('the actual bundled host preserves account state across RPCs and exits when its parent closes the pipe', { timeout: 15000 }, async () => {
  const child = spawn(process.execPath, ['--use-env-proxy', resolve(__dirname, 'dist/platforms.cjs')], {
    windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'],
    env: { ...process.env, NODE_OPTIONS: '', NODE_PATH: '', ELECTRON_RUN_AS_NODE: '' },
  });
  const lines = createInterface({ input: child.stdout });
  let diagnostic = '';
  child.stderr.on('data', value => { diagnostic += value; });
  let sequence = 0;
  async function status(provider, storage) {
    const id = ++sequence;
    const next = once(lines, 'line');
    child.stdin.write(`${JSON.stringify({ id, provider, operation: 'status', params: {}, storage })}\n`);
    const [line] = await next;
    const reply = JSON.parse(line);
    assert.equal(reply.id, id, 'upstream logging must never corrupt the private response pipe');
    assert.equal(reply.ok, true);
    assert.equal(reply.data.loggedIn, false);
    return reply.storage;
  }
  try {
    for (const provider of ['bodian', 'qishui', 'qq']) {
      const initial = await status(provider, { marker: provider });
      const later = await status(provider, { marker: 'stale Rust snapshot' });
      assert.deepEqual(later, initial, 'later RPC snapshots must not overwrite asynchronously renewed account state');
      assert.equal(later.marker, provider);
    }
    const closed = once(child, 'close');
    child.stdin.end();
    const [code] = await closed;
    assert.equal(code, 0, diagnostic);
  } finally {
    lines.close();
    if (child.exitCode === null) child.kill();
  }
});
