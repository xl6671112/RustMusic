import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const host = path.join(root, 'folia-extension-host');
const app = path.join(host, 'dist/app');
const upstream = path.join(root, '_third_party/folia-web');
fs.mkdirSync(app, { recursive: true });
for (const file of ['main.cjs', 'preload.cjs', 'protocol.cjs', 'assets.cjs', 'client.cjs', 'package.json', 'package-lock.json', 'README.md']) {
    fs.copyFileSync(path.join(host, file), path.join(app, file));
}
const vendor = path.join(app, 'vendor/folia');
fs.mkdirSync(path.join(vendor, 'electron'), { recursive: true });
fs.cpSync(path.join(upstream, 'electron/modSystem'), path.join(vendor, 'electron/modSystem'), { recursive: true });
fs.copyFileSync(path.join(upstream, 'electron/ffmpeg.cjs'), path.join(vendor, 'electron/ffmpeg.cjs'));
fs.copyFileSync(path.join(upstream, 'LICENSE'), path.join(vendor, 'LICENSE'));
fs.copyFileSync(path.join(upstream, 'package.json'), path.join(vendor, 'package.json'));
const upstreamPackage = JSON.parse(fs.readFileSync(path.join(upstream, 'package.json'), 'utf8'));
const hostPackage = JSON.parse(fs.readFileSync(path.join(host, 'package.json'), 'utf8'));
fs.writeFileSync(path.join(app, 'package.json'), JSON.stringify({ ...hostPackage, version: upstreamPackage.version }, null, 2) + '\n');
const lock = JSON.parse(fs.readFileSync(path.join(host, 'package-lock.json'), 'utf8'));
for (const [name, entry] of Object.entries(lock.packages)) {
    if (name.startsWith('node_modules/') && !entry.dev) {
        fs.cpSync(path.join(host, name), path.join(app, name), { recursive: true });
    }
}
const runtime = path.join(host, 'dist/runtime');
fs.cpSync(path.join(host, 'node_modules/electron/dist'), runtime, { recursive: true });
console.log(JSON.stringify({ app, runtime, executable: path.join(runtime, process.platform === 'win32' ? 'electron.exe' : 'electron') }));
