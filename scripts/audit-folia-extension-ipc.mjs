import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const require = createRequire(path.join(root, 'folia-extension-host/package.json'));
const { unzipSync } = require('fflate');
const ts = createRequire(path.join(root, 'package.json'))('typescript');
const origin = 'https://folium-compound.cielaniska.top';
const catalog = await fetch(`${origin}/catalog.json`).then((response) => {
    if (!response.ok) throw new Error(`Catalog HTTP ${response.status}`);
    return response.json();
});
const output = path.join(root, 'folia-extension-host/audits');
const cache = path.join(root, 'folia-extension-host/dist/audit-cache');
fs.mkdirSync(output, { recursive: true });
fs.mkdirSync(cache, { recursive: true });
const upstreamChannels = new Set(Object.values(JSON.parse(fs.readFileSync(path.join(root, '_third_party/folia-web/electron/modSystem/foliumShared.json'), 'utf8')).channels));

function analyze(file, text, embedded = false) {
    const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const calls = [];
    const imports = new Set();
    const aliases = new Map([['ipcMain', 'ipcMain'], ['ipcRenderer', 'ipcRenderer']]);
    const embeddedSources = [];
    const constants = new Map();
    const collect = (node) => {
        if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer
            && ts.isVariableDeclarationList(node.parent) && node.parent.flags & ts.NodeFlags.Const) {
            const declarations = constants.get(node.name.text) ?? [];
            declarations.push(node.initializer);
            constants.set(node.name.text, declarations);
        }
        ts.forEachChild(node, collect);
    };
    collect(source);
    const evaluate = (node, seen = new Set()) => {
        if (!node) return undefined;
        if (ts.isStringLiteralLike(node)) return node.text;
        if (ts.isParenthesizedExpression(node)) return evaluate(node.expression, seen);
        if (ts.isIdentifier(node) && !seen.has(node.text)) {
            const next = new Set([...seen, node.text]);
            const values = (constants.get(node.text) ?? []).map((value) => evaluate(value, next));
            return values.length && values.every((value) => JSON.stringify(value) === JSON.stringify(values[0])) ? values[0] : undefined;
        }
        if (ts.isBinaryExpression(node) && node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
            const left = evaluate(node.left, seen);
            const right = evaluate(node.right, seen);
            return typeof left === 'string' && typeof right === 'string' ? left + right : undefined;
        }
        if (ts.isObjectLiteralExpression(node)) {
            const result = Object.create(null);
            for (const property of node.properties) {
                if (!ts.isPropertyAssignment(property)) continue;
                result[property.name.text] = evaluate(property.initializer, seen);
            }
            return result;
        }
        if (ts.isPropertyAccessExpression(node)) return evaluate(node.expression, seen)?.[node.name.text];
        return undefined;
    };
    const forwardedChannels = (call, argument) => {
        if (!argument || !ts.isIdentifier(argument)) return [];
        let owner = call.parent;
        while (owner && owner !== source) {
            if (ts.isFunctionLike(owner)) {
                const index = owner.parameters.findIndex((parameter) => parameter.name.getText(source) === argument.text);
                const name = ts.isFunctionDeclaration(owner) ? owner.name?.text
                    : ts.isVariableDeclaration(owner.parent) && ts.isIdentifier(owner.parent.name) ? owner.parent.name.text : null;
                if (index >= 0 && name) {
                    const channels = new Set();
                    const visit = (node) => {
                        if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === name) {
                            const value = evaluate(node.arguments[index]);
                            if (typeof value === 'string') channels.add(value);
                        }
                        ts.forEachChild(node, visit);
                    };
                    visit(source);
                    return [...channels];
                }
            }
            owner = owner.parent;
        }
        return [];
    };
    const walk = (node) => {
        if (ts.isVariableDeclaration(node) && node.initializer && ts.isCallExpression(node.initializer)
            && node.initializer.expression.getText(source) === 'require' && node.initializer.arguments[0]?.text === 'electron'
            && ts.isObjectBindingPattern(node.name)) {
            for (const item of node.name.elements) {
                const original = item.propertyName?.getText(source) ?? item.name.getText(source);
                if (['ipcMain', 'ipcRenderer'].includes(original)) aliases.set(item.name.getText(source), original);
            }
        }
        if (ts.isCallExpression(node)) {
            if (node.expression.getText(source) === 'require' && ts.isStringLiteralLike(node.arguments[0])) imports.add(node.arguments[0].text);
            if (ts.isPropertyAccessExpression(node.expression)) {
                const operation = node.expression.name.text;
                const target = node.expression.expression.getText(source);
                const identity = aliases.get(target) ?? (/\bipcMain$/.test(target) ? 'ipcMain' : /\bipcRenderer$/.test(target) ? 'ipcRenderer' : /\bwebContents$/.test(target) ? 'webContents' : null);
                if (identity && ['invoke', 'send', 'sendSync', 'on', 'once', 'handle', 'handleOnce', 'emit', 'removeHandler', 'removeListener'].includes(operation)) {
                    const argument = node.arguments[0];
                    const value = evaluate(argument);
                    const channel = typeof value === 'string' ? value : null;
                    const position = source.getLineAndCharacterOfPosition(node.getStart(source));
                    const channels = channel ? [channel] : forwardedChannels(node, argument);
                    for (const resolved of channels.length ? channels : [null]) {
                        calls.push({ file, line: position.line + 1, target: identity, operation, channel: resolved,
                            expression: argument?.getText(source) ?? '', ...(channel || !resolved ? {} : { forwarded: true }) });
                    }
                }
            }
        }
        if (!embedded && ts.isStringLiteralLike(node) && /ipcRenderer|ipcMain/.test(node.text) && node.text.length > 40) {
            embeddedSources.push(analyze(`${file}#embedded:${source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1}`, node.text, true));
        }
        ts.forEachChild(node, walk);
    };
    walk(source);
    return { calls: calls.concat(...embeddedSources.map((item) => item.calls)), imports: [...new Set([...imports, ...embeddedSources.flatMap((item) => item.imports)])] };
}

async function inspect(mod) {
    const archivePath = path.join(cache, `${mod.download.sha256}.zip`);
    let bytes = fs.existsSync(archivePath) ? fs.readFileSync(archivePath) : null;
    if (!bytes) {
        const address = new URL(mod.download.url, origin);
        if (address.origin !== origin) throw new Error(`Unexpected download origin: ${address.href}`);
        const response = await fetch(address);
        if (!response.ok) throw new Error(`${mod.id} HTTP ${response.status}`);
        bytes = Buffer.from(await response.arrayBuffer());
    }
    if (bytes.length !== mod.download.size || crypto.createHash('sha256').update(bytes).digest('hex') !== mod.download.sha256) throw new Error(`${mod.id} archive hash/size mismatch`);
    fs.writeFileSync(archivePath, bytes);
    let entryCount = 0;
    let expandedSize = 0;
    const files = unzipSync(bytes, { filter(entry) {
        entryCount += 1;
        expandedSize += entry.originalSize;
        if (entryCount > 2000 || entry.originalSize > 32 * 1024 * 1024 || expandedSize > 64 * 1024 * 1024) {
            throw new Error(`${mod.id} archive exceeds audit limits`);
        }
        return /(?:\.(?:cjs|mjs|js)|(?:^|\/)mod\.json)$/.test(entry.name);
    } });
    const manifestFile = Object.keys(files).find((file) => /(^|\/)mod\.json$/.test(file));
    const manifest = JSON.parse(Buffer.from(files[manifestFile]).toString('utf8'));
    const sources = Object.entries(files).filter(([file]) => /\.(?:cjs|mjs|js)$/.test(file)).map(([file, content]) => analyze(file, Buffer.from(content).toString('utf8')));
    const calls = sources.flatMap((source) => source.calls);
    const ownRequests = new Set(calls.filter((call) => call.target === 'ipcMain' && ['on', 'once', 'handle', 'handleOnce'].includes(call.operation)).map((call) => call.channel).filter(Boolean));
    const ownEvents = new Set(calls.filter((call) => call.target === 'webContents' && call.operation === 'send').map((call) => call.channel).filter(Boolean));
    const externalRequests = calls.filter((call) => (call.target === 'ipcRenderer' && ['invoke', 'send', 'sendSync'].includes(call.operation) || call.target === 'ipcMain' && call.operation === 'emit') && call.channel && !ownRequests.has(call.channel) && !upstreamChannels.has(call.channel));
    const externalEvents = calls.filter((call) => call.target === 'ipcRenderer' && ['on', 'once'].includes(call.operation) && call.channel && !ownEvents.has(call.channel) && !upstreamChannels.has(call.channel));
    return { id: mod.id, name: mod.name, version: mod.version, category: mod.category,
        download: mod.download, main: manifest.main, imports: [...new Set(sources.flatMap((source) => source.imports))],
        ownRequests: [...ownRequests], ownEvents: [...ownEvents], externalRequests, externalEvents,
        dynamicCalls: calls.filter((call) => !call.channel), calls };
}

const queue = catalog.mods.filter((mod) => mod.hasMain);
const results = [];
const workers = Array.from({ length: 3 }, async () => {
    while (queue.length) {
        const mod = queue.shift();
        results.push(await inspect(mod));
        console.error(`Inspected ${mod.id}`);
    }
});
await Promise.all(workers);
results.sort((a, b) => a.id.localeCompare(b.id));
const report = { catalog: `${origin}/catalog.json`, commit: catalog.commit, auditedAt: new Date().toISOString(),
    note: 'Static AST audit, including literal embedded preload scripts and const string/object expressions. Dynamic forwarding helpers and target window identity need manual inspection; package-owned channels are separated from apparent external host requests/events. No community module was executed.',
    mainPackages: results.length,
    withApparentExternalRequests: results.filter((mod) => mod.externalRequests.length).length,
    withApparentExternalEvents: results.filter((mod) => mod.externalEvents.length).length,
    withDynamicCalls: results.filter((mod) => mod.dynamicCalls.length).length,
    modules: results };
const reportPath = path.join(output, 'community-main-ipc.json');
fs.writeFileSync(reportPath, JSON.stringify(report, null, 2) + '\n');
console.log(JSON.stringify({ reportPath, mainPackages: report.mainPackages,
    withApparentExternalRequests: report.withApparentExternalRequests,
    withApparentExternalEvents: report.withApparentExternalEvents, withDynamicCalls: report.withDynamicCalls }));
