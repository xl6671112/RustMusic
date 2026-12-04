const readline = require('node:readline');

// stdout is reserved for the private parent-process protocol; upstream logging must not expose accounts.
for (const method of ['log', 'info', 'warn', 'error', 'debug']) console[method] = () => {};
const { createCatalogAdapter } = require('./catalog.cjs');
const { createQqAdapter } = require('./qq.cjs');
const parent = process.ppid;
setInterval(() => {
  try { process.kill(parent, 0); } catch { process.exit(0); }
}, 2000).unref();
const adapters = new Map();
const stores = new Map();
const MAX_LINE = 4 * 1024 * 1024;
async function dispatch(input) {
  const { id, provider, operation, params, storage } = input;
  if (!Number.isSafeInteger(id) || !['qq', 'bodian', 'qishui'].includes(provider)
    || typeof operation !== 'string' || !params || typeof params !== 'object' || Array.isArray(params)
    || !storage || typeof storage !== 'object' || Array.isArray(storage)) {
    throw new Error('Invalid platform request');
  }
  let current = stores.get(provider);
  if (!current) { current = { ...storage }; stores.set(provider, current); }
  const context = {
    getStorage: () => current,
    setStorage: value => {
      const next = { ...value };
      for (const key of Object.keys(current)) delete current[key];
      Object.assign(current, next);
    },
  };
  try {
    let adapter = adapters.get(provider);
    if (!adapter) {
      adapter = provider === 'qq' ? createQqAdapter(context) : createCatalogAdapter(provider, context);
      adapters.set(provider, adapter);
    }
    return { id, ok: true, data: await adapter(operation, params), storage: current };
  } catch (error) {
    return { id, ok: false, error: { code: /^[a-z-]{1,40}$/.test(error.code || '') ? error.code : 'unavailable',
      message: typeof error.publicMessage === 'string' ? error.publicMessage : 'Music platform operation failed' }, storage: current };
  }
}
let queue = Promise.resolve();
const lines = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
lines.on('line', line => {
  queue = queue.then(async () => {
    try {
      if (Buffer.byteLength(line) > MAX_LINE) throw new Error('Request exceeds size limit');
      const reply = await dispatch(JSON.parse(line));
      process.stdout.write(`${JSON.stringify(reply)}\n`);
    } catch {
      process.stdout.write(`${JSON.stringify({ id: null, ok: false, error: { code: 'invalid-request', message: 'Invalid platform request' } })}\n`);
    }
  });
});
lines.on('close', () => { queue.finally(() => process.exit(0)); });
