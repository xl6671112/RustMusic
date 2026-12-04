import { createRequire } from 'node:module';
import { readFile, mkdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { gzipSync } from 'node:zlib';

// One self-contained JS bundle and compressed Node executable are embedded by the Rust host.
const root = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const directory = resolve(root, 'music-platforms');
const lockBytes = await readFile(resolve(directory, 'package-lock.json'));
const lock = JSON.parse(lockBytes);
const lockDigest = createHash('sha256').update(lockBytes).digest('hex');
const installedMarker = resolve(directory, 'node_modules/.rustmusic-lock-sha256');
let dependenciesReady = false;
try {
  dependenciesReady = (await readFile(installedMarker, 'utf8')) === lockDigest;
  for (const [name, version] of Object.entries({ ...lock.packages[''].dependencies, ...lock.packages[''].devDependencies })) {
    const installed = JSON.parse(await readFile(resolve(directory, 'node_modules', name, 'package.json'), 'utf8'));
    if (installed.version !== version) dependenciesReady = false;
  }
} catch {}
if (!dependenciesReady) {
  const npmCli = process.env.npm_execpath || resolve(dirname(process.execPath), 'node_modules/npm/bin/npm-cli.js');
  const options = { cwd: directory, stdio: 'inherit', windowsHide: true };
  const args = ['ci', '--include=dev', '--ignore-scripts', '--no-audit', '--no-fund'];
  if (existsSync(npmCli)) execFileSync(process.execPath, [npmCli, ...args], options);
  else if (process.platform === 'win32') execFileSync('cmd.exe', ['/d', '/s', '/c', 'npm ci --include=dev --ignore-scripts --no-audit --no-fund'], options);
  else execFileSync('npm', args, options);
  await writeFile(installedMarker, lockDigest);
}
const require = createRequire(resolve(directory, 'package.json'));
const { build } = require('esbuild');
const dist = resolve(directory, 'dist');
await mkdir(dist, { recursive: true });
await build({
  entryPoints: [resolve(directory, 'runner.cjs')], outfile: resolve(dist, 'platforms.cjs'),
  bundle: true, platform: 'node', target: 'node26', format: 'cjs', minify: true,
  nodePaths: [resolve(directory, 'node_modules')],
  external: ['bufferutil', 'utf-8-validate'], logLevel: 'warning',
});
const binary = process.env.RUSTMUSIC_NODE_BINARY || process.execPath;
const version = execFileSync(binary, ['--version'], { encoding: 'utf8', windowsHide: true }).trim();
if (version !== 'v26.1.0') throw new Error(`Platform runtime requires Node v26.1.0; found ${version}`);
const bytes = await readFile(binary);
const digest = createHash('sha256').update(bytes).digest('hex');
if (process.platform === 'win32' && process.arch === 'x64'
  && digest !== '35ebb74da6acb56fdf570de64f1ae510d6d18ca09da494a3e1ac87edd32d263b') {
  throw new Error('Bundled Node executable does not match the official v26.1.0 Windows x64 SHA256');
}
const archive = resolve(dist, 'node.exe.gz');
let previous;
try { previous = JSON.parse(await readFile(resolve(dist, 'runtime.json'), 'utf8')); } catch {}
if (!existsSync(archive) || previous?.sha256 !== digest) await writeFile(archive, gzipSync(bytes, { level: 9 }));
await writeFile(resolve(dist, 'runtime.json'), `${JSON.stringify({ version, sha256: digest, size: bytes.length, platform: process.platform, arch: process.arch })}\n`);
const notices = [await readFile(resolve(directory, 'NODE-LICENSE.txt'), 'utf8')];
for (const [path, entry] of Object.entries(lock.packages || {})) {
  if (!path || entry.dev) continue;
  const packageDirectory = resolve(directory, path);
  const metadata = JSON.parse(await readFile(resolve(packageDirectory, 'package.json'), 'utf8'));
  for (const filename of ['LICENSE', 'LICENSE.md', 'LICENSE.txt', 'license', 'license.md', 'NOTICE', 'ATTRIBUTION.md']) {
    try {
      const notice = await readFile(resolve(packageDirectory, filename), 'utf8');
      notices.push(`\n\n${metadata.name}@${metadata.version} (${filename})\n${notice}`);
    } catch (error) { if (error.code !== 'ENOENT') throw error; }
  }
}
await writeFile(resolve(dist, 'licenses.txt'), notices.join('\n'));
console.log('Music platform libraries and bundled runtime are ready.');
