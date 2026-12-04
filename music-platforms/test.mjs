import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
const directory = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { build } = require('esbuild');
const output = resolve(directory, 'dist/catalog.test.cjs');
await build({ entryPoints: [resolve(directory, 'catalog.test.cjs')], outfile: output,
  bundle: true, platform: 'node', format: 'cjs', target: 'node26',
  nodePaths: [resolve(directory, 'node_modules')], logLevel: 'warning' });
execFileSync(process.execPath, ['--test', output, resolve(directory, 'qishui-audio.test.cjs'), resolve(directory, 'qq.test.cjs'), resolve(directory, 'runner.test.cjs')], { stdio: 'inherit', windowsHide: true });
