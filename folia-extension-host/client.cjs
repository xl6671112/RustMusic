'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const net = require('node:net');
const { randomUUID } = require('node:crypto');
const { EventEmitter } = require('node:events');
const { MAX_LINE_BYTES } = require('./protocol.cjs');

class ExtensionHostClient extends EventEmitter {
    constructor({ executable, appDirectory, userData, locale = 'zh-CN' }) {
        super();
        this.options = { executable, appDirectory, userData, locale };
        this.pending = new Map();
        this.nextId = 0;
        this.child = null;
        this.stream = null;
    }

    async start() {
        if (this.child) return this.call('host.hello');
        const { executable, appDirectory, userData, locale } = this.options;
        if (!path.isAbsolute(userData)) throw new Error('A dedicated absolute userData path is required');
        const pipe = process.platform === 'win32'
            ? `\\\\.\\pipe\\rustmusic-folia-extension-${randomUUID()}`
            : path.join(os.tmpdir(), `rustmusic-folia-extension-${randomUUID()}.sock`);
        const env = { ...process.env, ELECTRON_NO_ATTACH_CONSOLE: '1',
            RUSTMUSIC_EXTENSION_PIPE: pipe,
            RUSTMUSIC_EXTENSION_USER_DATA: userData, RUSTMUSIC_EXTENSION_LOCALE: locale };
        delete env.ELECTRON_RUN_AS_NODE;
        const child = spawn(executable, [appDirectory], { env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe'] });
        this.child = child;
        let startupError;
        child.once('error', (error) => { startupError = error; this.fail(error); });
        child.stdout.on('data', (bytes) => this.emit('log', bytes.toString('utf8')));
        child.stderr.on('data', (bytes) => this.emit('log', bytes.toString('utf8')));
        child.once('exit', (code, signal) => {
            if (this.child === child) this.child = null;
            this.stream?.destroy();
            this.stream = null;
            this.fail(new Error(`Extension host exited (${code ?? signal})`));
            this.emit('exit', code, signal);
        });
        let stream;
        const deadline = Date.now() + 30000;
        try {
            while (!stream) {
                if (startupError) throw startupError;
                if (child.exitCode !== null || child.signalCode !== null) throw new Error('Extension host exited before connecting');
                if (Date.now() > deadline) throw new Error('Extension host connection timed out');
                try {
                    stream = await new Promise((resolve, reject) => {
                        const candidate = net.createConnection(pipe);
                        candidate.once('connect', () => resolve(candidate));
                        candidate.once('error', (error) => { candidate.destroy(); reject(error); });
                    });
                } catch (error) {
                    if (!['ENOENT', 'EBUSY', 'ECONNREFUSED'].includes(error.code)) throw error;
                    await new Promise((resolve) => setTimeout(resolve, 50));
                }
            }
        } catch (error) {
            child.kill();
            throw error;
        }
        this.stream = stream;
        let buffer = Buffer.alloc(0);
        stream.on('data', (bytes) => {
            buffer = Buffer.concat([buffer, bytes]);
            let end;
            while ((end = buffer.indexOf(10)) >= 0) {
                const line = buffer.subarray(0, end);
                buffer = buffer.subarray(end + 1);
                if (!line.toString('utf8').trim()) continue;
                if (line.length > MAX_LINE_BYTES) { this.fail(new Error('Extension host response too large')); child.kill(); return; }
                try {
                    const message = JSON.parse(line.toString('utf8'));
                    if (message.jsonrpc !== '2.0') throw new Error('Invalid extension host response');
                    if (Object.hasOwn(message, 'id')) {
                        const waiting = this.pending.get(message.id);
                        if (!waiting) continue;
                        this.pending.delete(message.id);
                        clearTimeout(waiting.timer);
                        if (message.error) waiting.reject(Object.assign(new Error(message.error.message), { code: message.error.code }));
                        else waiting.resolve(message.result);
                    } else this.emit('notification', message.method, message.params);
                } catch (error) {
                    this.fail(error);
                    child.kill();
                    return;
                }
            }
            if (buffer.length > MAX_LINE_BYTES) { this.fail(new Error('Extension host response too large')); child.kill(); }
        });
        stream.on('error', (error) => this.fail(error));
        stream.on('close', () => this.fail(new Error('Extension host connection closed')));
        try { return await this.call('host.hello'); }
        catch (error) { child.kill(); throw error; }
    }

    call(method, params = [], timeoutMs = 30000) {
        if (!this.child || !this.stream) return Promise.reject(new Error('Extension host is not running'));
        const id = ++this.nextId;
        const line = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
        if (Buffer.byteLength(line) > MAX_LINE_BYTES) return Promise.reject(new Error('Extension request too large'));
        return new Promise((resolve, reject) => {
            const timer = setTimeout(() => { this.pending.delete(id); reject(new Error(`Extension request timed out: ${method}`)); }, timeoutMs);
            this.pending.set(id, { resolve, reject, timer });
            this.stream.write(line, (error) => {
                if (error) { clearTimeout(timer); this.pending.delete(id); reject(error); }
            });
        });
    }

    fail(error) {
        for (const waiting of this.pending.values()) {
            clearTimeout(waiting.timer);
            waiting.reject(error);
        }
        this.pending.clear();
    }

    async stop() {
        const child = this.child;
        if (!child) return;
        const exited = new Promise((resolve) => child.once('exit', resolve));
        const force = setTimeout(() => child.kill(), 5000);
        try { await this.call('host.shutdown', [], 3000); }
        catch { this.stream?.end(); }
        await exited;
        clearTimeout(force);
    }
}

module.exports = { ExtensionHostClient };
