'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const vm = require('node:vm');
const { writeFileAtomic, copyFileAtomic } = require('../lib/io');
const { loadConfig, saveConfig } = require('../lib/config');
const { hookEngineHash, buildBundle, buildMetricsBundle } = require('../lib/bundle');
const { rotateLog } = require('../lib/log');
const { readElectronFusesFromFile, readHookState } = require('../lib/app');
const { deployRuntime } = require('../lib/service');
const { launcherStatus, launcherSourceHash } = require('../lib/launcher');
const { BrowserSession, isAppUrl, isAppTarget } = require('../lib/cdp');

describe('core infrastructure', () => {
    it('writeFileAtomic & copyFileAtomic replace content cleanly without temp leftovers', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agzh-io-'));
        try {
            const target = path.join(tmpDir, 'data.json');
            writeFileAtomic(target, '{"a":1}\n');
            writeFileAtomic(target, '{"a":2}\n');
            assert.equal(fs.readFileSync(target, 'utf8'), '{"a":2}\n');

            const copyDst = path.join(tmpDir, 'copy.json');
            copyFileAtomic(target, copyDst);
            assert.equal(fs.readFileSync(copyDst, 'utf8'), '{"a":2}\n');
            const leftovers = fs.readdirSync(tmpDir).filter((f) => f.endsWith('.tmp'));
            assert.deepEqual(leftovers, []);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('loadConfig & saveConfig handle codeFont and corrupt config gracefully', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agzh-cfg-'));
        const cfgFile = path.join(tmpDir, 'config.json');
        try {
            fs.writeFileSync(cfgFile, '{broken');
            const fallback = loadConfig(cfgFile);
            assert.equal(fallback.enabled, true);
            assert.equal(fallback.metrics, true);
            assert.equal(fallback.codeFont, null);

            const saved = saveConfig({ font: 'PingFang SC', codeFont: 'JetBrains Mono', metrics: false }, cfgFile);
            assert.equal(saved.font, 'PingFang SC');
            assert.equal(saved.codeFont, 'JetBrains Mono');
            assert.equal(saved.metrics, false);
            assert.equal(loadConfig(cfgFile).codeFont, 'JetBrains Mono');
            assert.equal(loadConfig(cfgFile).metrics, false);

            // 旧版配置中遗留的 brandTitle: 'hidden' 自动回退为 'english'
            fs.writeFileSync(cfgFile, JSON.stringify({ brandTitle: 'hidden' }));
            assert.equal(loadConfig(cfgFile).brandTitle, 'english');
            assert.equal(saveConfig({ brandTitle: 'hidden' }, cfgFile).brandTitle, 'english');
            assert.match(hookEngineHash(), /^[0-9a-f]{12}$/);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('deployRuntime preserves directory inodes across updates and prunes stale files', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agzh-deploy-'));
        const src = path.join(tmpDir, 'src');
        const dst = path.join(tmpDir, 'dst');
        try {
            for (const dir of ['bin', 'lib', 'runtime', 'locale', 'launcher']) {
                fs.mkdirSync(path.join(src, dir), { recursive: true });
            }
            fs.writeFileSync(path.join(src, 'package.json'), '{"version":"1.0.0"}\n');
            fs.writeFileSync(path.join(src, 'locale', 'messages.json'), '{"A":"甲"}\n');
            fs.writeFileSync(path.join(src, 'locale', 'catalog.json'), '{"app":"1.0.0","strings":["A"]}\n');
            fs.writeFileSync(path.join(src, 'locale', 'old.json'), '{}');

            deployRuntime(src, dst);
            assert.equal(fs.existsSync(path.join(dst, 'locale', 'catalog.json')), false);
            const localeInoBefore = fs.statSync(path.join(dst, 'locale')).ino;

            // 删除旧文件并修改内容，再次部署后 locale 目录 inode 应保持不变（确保运行中 fs.watch 不失效）
            fs.rmSync(path.join(src, 'locale', 'old.json'));
            fs.writeFileSync(path.join(src, 'locale', 'messages.json'), '{"A":"乙"}\n');
            deployRuntime(src, dst);

            const localeInoAfter = fs.statSync(path.join(dst, 'locale')).ino;
            assert.equal(localeInoAfter, localeInoBefore);
            assert.equal(fs.existsSync(path.join(dst, 'locale', 'old.json')), false);
            assert.equal(fs.readFileSync(path.join(dst, 'locale', 'messages.json'), 'utf8'), '{"A":"乙"}\n');
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('reads Electron Fuse sentinel flags from binary file', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agzh-fuse-'));
        const bin = path.join(tmpDir, 'Electron');
        try {
            const sentinel = Buffer.from('dL7pKGdnNz796PbbjQWNKmHXBZaB9tsX');
            const payload = Buffer.concat([
                Buffer.alloc(64, 0x55),
                sentinel,
                Buffer.from([1, 6, 0x30, 0x30, 0x30, 0x31, 0x31, 0x30])
            ]);
            fs.writeFileSync(bin, payload);
            const fuses = readElectronFusesFromFile(bin);
            assert.equal(fuses.found, true);
            assert.equal(fuses.cliInspect, true);
            assert.equal(fuses.asarIntegrity, true);
            assert.equal(fuses.runAsNode, false);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('readHookState verifies PID process identity to prevent PID reuse false positives', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agzh-state-'));
        const stateFile = path.join(tmpDir, 'runtime-state.json');
        try {
            fs.writeFileSync(stateFile, JSON.stringify({ engine: 'hook', pid: process.pid, enabled: true }));
            // 当前测试进程是 node，不是 Antigravity.app，启用校验时应返回 null
            assert.equal(readHookState(stateFile, { verifyProcess: true }), null);
            assert.equal(readHookState(stateFile, { verifyProcess: false }).pid, process.pid);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('launcherStatus detects outdated Swift launcher via source hash', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agzh-launcher-'));
        const fakeApp = path.join(tmpDir, 'Antigravity-zh.app');
        const fakeSrc = path.join(tmpDir, 'main.swift');
        try {
            fs.writeFileSync(fakeSrc, 'print("v1")\n');
            const h1 = launcherSourceHash(fakeSrc);
            fs.mkdirSync(path.join(fakeApp, 'Contents'), { recursive: true });
            fs.writeFileSync(path.join(fakeApp, 'Contents', 'Info.plist'), `<dict>
                <key>CFBundleShortVersionString</key><string>2.35.0</string>
                <key>AGZHLauncherHash</key><string>${h1}</string>
            </dict>`);
            assert.equal(launcherStatus({ outputApp: fakeApp, sourceFile: fakeSrc }).outdated, false);

            fs.writeFileSync(fakeSrc, 'print("v2")\n');
            assert.equal(launcherStatus({ outputApp: fakeApp, sourceFile: fakeSrc }).outdated, true);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('matches both http and https loopback Hub URLs while isolating non-Hub localhost pages', () => {
        assert.equal(isAppUrl('http://127.0.0.1:55550/'), true);
        assert.equal(isAppUrl('https://127.0.0.1:53717/c/123'), true);
        assert.equal(isAppUrl('https://example.com/'), false);
        assert.equal(isAppUrl('devtools://devtools/bundled/inspector.html'), false);
        assert.equal(isAppTarget({ type: 'page', url: 'http://127.0.0.1:55550/', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/1' }), true);
        assert.equal(isAppTarget({ type: 'webview', url: 'http://127.0.0.1:55550/', webSocketDebuggerUrl: 'ws://127.0.0.1:9222/2' }), false);

        const i18nBundle = buildBundle({ enabled: false, metrics: false });
        const metricsBundle = buildMetricsBundle({ enabled: false, metrics: false });

        const runGuard = (source, { origin, href = `${origin}/`, readyState = 'complete', globals = {} }) => {
            const listeners = new Map();
            const doc = {
                readyState,
                addEventListener(type, fn) { listeners.set(type, fn); }
            };
            const win = { ...globals };
            win.top = win;
            const sandbox = { window: win, document: doc, location: { origin, href } };
            vm.runInNewContext(source, sandbox);
            return { win, doc, fireDomContentLoaded: () => listeners.get('DOMContentLoaded')?.() };
        };

        // 2.40.0 HTTP 主界面（含 __APP_CONFIG__）正常注入
        const httpHub = runGuard(i18nBundle.source, {
            origin: 'http://127.0.0.1:55550',
            globals: { __APP_CONFIG__: { productName: 'antigravity' } }
        });
        assert.equal(httpHub.win.__agzh?.version, i18nBundle.version);

        const httpMetrics = runGuard(metricsBundle.source, {
            origin: 'http://127.0.0.1:55550',
            globals: { __APP_CONFIG__: { productName: 'antigravity' } }
        });
        assert.equal(httpMetrics.win.__agzhMetrics?.version, metricsBundle.version);

        // 旧版 HTTPS 主界面（含 preload 暴露的 electronNative）正常注入
        const httpsHub = runGuard(i18nBundle.source, {
            origin: 'https://127.0.0.1:53717',
            globals: { electronNative: {} }
        });
        assert.equal(httpsHub.win.__agzh?.version, i18nBundle.version);

        // 内置浏览器打开的本地开发页 http://127.0.0.1:3000（无 Hub 标识）不应注入
        const userDevPage = runGuard(i18nBundle.source, { origin: 'http://127.0.0.1:3000' });
        assert.equal(userDevPage.win.__agzh, undefined);
        const userDevMetrics = runGuard(metricsBundle.source, { origin: 'http://127.0.0.1:3000' });
        assert.equal(userDevMetrics.win.__agzhMetrics, undefined);

        // CDP document_start 场景：loading 阶段延迟至 DOMContentLoaded 识别 __APP_CONFIG__ 后注入
        const deferred = runGuard(i18nBundle.source, {
            origin: 'http://127.0.0.1:55550',
            readyState: 'loading'
        });
        assert.equal(deferred.win.__agzh, undefined);
        deferred.win.__APP_CONFIG__ = { productName: 'antigravity' };
        deferred.fireDomContentLoaded();
        assert.equal(deferred.win.__agzh?.version, i18nBundle.version);

        // Swarm 子帧：仅注入汉化，不注入遥测胶囊
        const swarmI18n = runGuard(i18nBundle.source, { origin: 'plugin://swarm--board' });
        assert.equal(swarmI18n.win.__agzh?.version, i18nBundle.version);
        const swarmMetrics = runGuard(metricsBundle.source, { origin: 'plugin://swarm--board' });
        assert.equal(swarmMetrics.win.__agzhMetrics, undefined);
    });

    it('BrowserSession.enqueueSession serializes same-session operations', async () => {
        const bs = new BrowserSession('ws://127.0.0.1:0');
        const order = [];
        const p1 = bs.enqueueSession('s1', async () => {
            order.push('a-start');
            await new Promise((r) => setTimeout(r, 30));
            order.push('a-end');
        });
        const p2 = bs.enqueueSession('s1', async () => {
            order.push('b-start');
            order.push('b-end');
        });
        await Promise.all([p1, p2]);
        assert.deepEqual(order, ['a-start', 'a-end', 'b-start', 'b-end']);
        assert.equal(bs.pageQueues.size, 0);
    });

    it('rotateLog truncates in-place preserving inode and full tail lines', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agzh-log-'));
        const logFile = path.join(tmpDir, 'test.log');
        try {
            const lines = Array.from({ length: 100 }, (_, i) => `row-${i}-${'x'.repeat(20)}`).join('\n') + '\n';
            fs.writeFileSync(logFile, lines);
            const inoBefore = fs.statSync(logFile).ino;
            const rotated = rotateLog(logFile, 512, 200);
            assert.equal(rotated, true);
            assert.equal(fs.statSync(logFile).ino, inoBefore);
            const content = fs.readFileSync(logFile, 'utf8');
            assert.ok(content.length <= 200);
            assert.ok(content.startsWith('row-'));
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('CLI returns exit code 1 for unknown commands and 0 for --help', () => {
        const cli = path.join(__dirname, '..', 'bin', 'cli.js');
        const bad = spawnSync(process.execPath, [cli, 'nonexistent-cmd'], { encoding: 'utf8' });
        assert.equal(bad.status, 1);
        assert.match(bad.stderr, /未知命令/);

        const ok = spawnSync(process.execPath, [cli, '--help'], { encoding: 'utf8' });
        assert.equal(ok.status, 0);
        assert.match(ok.stdout, /doctor/);

        const rejected = spawnSync(process.execPath, [cli, 'config', '--brand-title', 'hidden'], { encoding: 'utf8' });
        assert.equal(rejected.status, 1);
        assert.match(rejected.stderr, /english \| translated/);
    });
});
