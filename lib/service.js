const fs = require('fs');
const path = require('path');
const os = require('os');
const { spawnSync } = require('child_process');
const paths = require('./paths');
const launcher = require('./launcher');
const { writeFileAtomic, copyFileAtomic } = require('./io');

const RUNTIME_ENTRIES = ['bin', 'lib', 'runtime', 'locale', 'launcher', 'package.json'];
const target = () => `gui/${os.userInfo().uid}/${paths.AGENT_LABEL}`;
const launchctl = (...args) => spawnSync('launchctl', args, { encoding: 'utf8' });
const loaded = () => launchctl('print', target()).status === 0;
const pause = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
const xml = (s) => String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

/**
 * 递归同步目录树：逐文件原子替换并清理过时文件，保留已有目录的 inode。
 * 这样运行中的主进程 Hook 对 locale/ 与 runtime/ 的 fs.watch 不会因重装而失效，也无 ENOENT 间隙。
 */
function syncEntry(srcPath, dstPath) {
    const stat = fs.statSync(srcPath);
    if (!stat.isDirectory()) {
        copyFileAtomic(srcPath, dstPath);
        return;
    }
    fs.mkdirSync(dstPath, { recursive: true });
    const srcItems = fs.readdirSync(srcPath, { withFileTypes: true });
    const kept = new Set();
    for (const item of srcItems) {
        if (item.name === '.DS_Store' || item.name.endsWith('.tmp') || item.name === 'catalog.json') continue;
        kept.add(item.name);
        syncEntry(path.join(srcPath, item.name), path.join(dstPath, item.name));
    }
    for (const existing of fs.readdirSync(dstPath)) {
        if (!kept.has(existing)) {
            fs.rmSync(path.join(dstPath, existing), { recursive: true, force: true });
        }
    }
}

/** 复制运行时到 ~/.antigravity-zh/app，仓库目录移动或删除后守护进程仍可运行 */
function deployRuntime(srcRoot = paths.ROOT_DIR, dstRoot = paths.RUNTIME_DIR) {
    if (path.resolve(srcRoot) === path.resolve(dstRoot)) return;
    fs.mkdirSync(dstRoot, { recursive: true });
    const allowedTop = new Set([...RUNTIME_ENTRIES, path.basename(paths.AGENT_APP)]);
    for (const entry of RUNTIME_ENTRIES) {
        const src = path.join(srcRoot, entry);
        if (fs.existsSync(src)) syncEntry(src, path.join(dstRoot, entry));
    }
    for (const existing of fs.readdirSync(dstRoot)) {
        if (!allowedTop.has(existing)) {
            fs.rmSync(path.join(dstRoot, existing), { recursive: true, force: true });
        }
    }
}

const shellQuote = (s) => `'${String(s).replace(/'/g, `'\\''`)}'`;
const EXECUTABLE = 'antigravity-zh';

/**
 * 最小后台应用包：Info.plist 提供显示名称，可执行文件为启动守护进程的脚本。
 * 直接以 node 为程序时，系统设置只会显示 node 的签名者 "Node.js Foundation"。
 */
function buildApp(nodePath) {
    const contents = path.join(paths.AGENT_APP, 'Contents');
    const executable = path.join(contents, 'MacOS', EXECUTABLE);
    fs.mkdirSync(path.dirname(executable), { recursive: true });
    fs.writeFileSync(path.join(contents, 'Info.plist'), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>CFBundleIdentifier</key><string>${paths.AGENT_LABEL}</string>
    <key>CFBundleName</key><string>${xml(paths.AGENT_NAME)}</string>
    <key>CFBundleDisplayName</key><string>${xml(paths.AGENT_NAME)}</string>
    <key>CFBundleExecutable</key><string>${EXECUTABLE}</string>
    <key>CFBundlePackageType</key><string>APPL</string>
    <key>CFBundleShortVersionString</key><string>${require('../package.json').version}</string>
    <key>LSBackgroundOnly</key><true/>
</dict>
</plist>
`);
    fs.writeFileSync(executable, `#!/bin/sh
exec ${shellQuote(nodePath)} ${shellQuote(path.join(paths.RUNTIME_DIR, 'bin', 'cli.js'))} daemon
`, { mode: 0o755 });
    // ad-hoc 签名使应用包身份完整；失败不影响运行
    spawnSync('codesign', ['--force', '--sign', '-', paths.AGENT_APP]);
    return executable;
}

function buildPlist(executable) {
    const argv = [executable];
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key><string>${paths.AGENT_LABEL}</string>
    <key>ProgramArguments</key>
    <array>
${argv.map((a) => `        <string>${xml(a)}</string>`).join('\n')}
    </array>
    <key>RunAtLoad</key><true/>
    <key>KeepAlive</key><true/>
    <key>ThrottleInterval</key><integer>10</integer>
    <key>ProcessType</key><string>Background</string>
    <key>StandardOutPath</key><string>${xml(paths.LOG_FILE)}</string>
    <key>StandardErrorPath</key><string>${xml(paths.LOG_FILE)}</string>
</dict>
</plist>
`;
}

/** bootout 异步完成；旧服务未移除前 bootstrap 会报 "5: Input/output error" */
function unload() {
    launchctl('bootout', target());
    for (let i = 0; i < 50 && loaded(); i++) pause(100);
}

function load() {
    launchctl('enable', target());
    let res;
    for (let i = 0; i < 3; i++) {
        res = launchctl('bootstrap', `gui/${os.userInfo().uid}`, paths.AGENT_PLIST);
        if (res.status === 0) return;
        pause(500);
    }
    throw new Error(`LaunchAgent 加载失败: ${(res.stderr || res.stdout).trim()}`);
}

function install(nodePath = process.execPath, { engine = 'auto' } = {}) {
    unload();
    deployRuntime();

    if (engine === 'hook') {
        fs.rmSync(paths.AGENT_PLIST, { force: true });
        fs.rmSync(paths.AGENT_APP, { recursive: true, force: true });
        return { daemon: false };
    }

    fs.mkdirSync(path.dirname(paths.AGENT_PLIST), { recursive: true });
    fs.mkdirSync(path.dirname(paths.LOG_FILE), { recursive: true });
    writeFileAtomic(paths.AGENT_PLIST, buildPlist(buildApp(nodePath)));
    load();
    return { daemon: true };
}

function uninstall() {
    unload();
    fs.rmSync(paths.AGENT_PLIST, { force: true });
    launcher.uninstallLauncher();
    fs.rmSync(paths.RUNTIME_DIR, { recursive: true, force: true });
    fs.rmSync(paths.RUNTIME_STATE_FILE, { force: true });
}

function status() {
    const res = launchctl('print', target());
    if (res.status !== 0) return { loaded: false, pid: null };
    const pid = /\bpid = (\d+)/.exec(res.stdout);
    return { loaded: true, pid: pid ? Number(pid[1]) : null };
}

module.exports = { deployRuntime, install, uninstall, status };
