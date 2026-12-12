const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const paths = require('./paths');
const { loadConfig } = require('./config');
const { loadMessages } = require('./i18n/store');

const RUNTIME_DIR = path.join(paths.ROOT_DIR, 'runtime');
const readRuntime = (name) => fs.readFileSync(path.join(RUNTIME_DIR, name), 'utf8');
const HOOK_ENGINE_FILES = [
    path.join('runtime', 'main-hook.js'),
    path.join('lib', 'bundle.js'),
    path.join('lib', 'config.js'),
    path.join('lib', 'paths.js'),
    path.join('lib', 'metrics', 'index.js'),
    path.join('lib', 'metrics', 'source.js'),
    path.join('lib', 'metrics', 'compute.js'),
    path.join('lib', 'metrics', 'decode.js')
];

/** 计算主进程 Hook 常驻代码哈希，用于判断运行中的 Hook 是否需要重启加载新引擎 */
function hookEngineHash(rootDir = paths.ROOT_DIR) {
    const hash = crypto.createHash('sha1');
    for (const rel of HOOK_ENGINE_FILES) {
        hash.update(rel);
        try { hash.update(fs.readFileSync(path.join(rootDir, rel))); } catch {}
    }
    return hash.digest('hex').slice(0, 12);
}
const SIGNATURE_FILES = [
    paths.CONFIG_FILE,
    paths.USER_MESSAGES_FILE,
    path.join(paths.LOCALE_DIR, 'messages.json'),
    path.join(paths.LOCALE_DIR, 'native.json'),
    path.join(RUNTIME_DIR, 'translator.js'),
    path.join(RUNTIME_DIR, 'i18n.js'),
    path.join(RUNTIME_DIR, 'font.js'),
    path.join(RUNTIME_DIR, 'metrics.js'),
    path.join(RUNTIME_DIR, 'main-hook.js')
];

/** 运行时依赖文件（配置、词条与脚本）的 mtime 签名，供守护进程与主进程 Hook 判断是否需要热重载 */
function sourcesSignature() {
    return SIGNATURE_FILES.map((f) => {
        try { const s = fs.statSync(f); return `${f}:${s.mtimeMs}:${s.size}`; } catch { return `${f}:0`; }
    }).join('|');
}

function buildBody(config) {
    if (!config.enabled) return { body: '', entries: 0 };
    const messages = loadMessages({ brandTitle: config.brandTitle });
    const parts = [`const AGZH_MESSAGES = ${JSON.stringify(messages)};`, readRuntime('translator.js'), readRuntime('i18n.js')];
    const hasUiFont = Boolean(config.font && config.font.toLowerCase() !== 'none');
    const hasCustomCodeFont = typeof config.codeFont === 'string' && config.codeFont.length > 0;
    const hasActiveCodeFont = hasCustomCodeFont ? config.codeFont.toLowerCase() !== 'none' : hasUiFont;
    if (hasUiFont || hasActiveCodeFont) {
        parts.push(`const AGZH_FONT = ${JSON.stringify(hasUiFont ? config.font : 'none')};`);
        if (hasCustomCodeFont) {
            parts.push(`const AGZH_CODE_FONT = ${JSON.stringify(config.codeFont)};`);
        }
        parts.push(readRuntime('font.js'));
    }
    return { body: parts.join('\n'), entries: Object.keys(messages).length };
}

/**
 * 生成注入载荷。外层包装负责：
 * - 仅在 Antigravity 主界面（http(s)://127.0.0.1:* 顶层窗口且具备 Hub 运行时标识）与内置 Swarm 协作面板（plugin://swarm--*）执行；
 * - 相同版本幂等跳过，新版本先 teardown 旧观察器与样式（并还原原文）再加载。
 */
function buildBundle(config = loadConfig()) {
    const { body, entries } = buildBody(config);
    const version = crypto.createHash('sha1').update(body).digest('hex').slice(0, 12);
    const source = `(() => {
const isLoopbackMain = /^https?:\\/\\/127\\.0\\.0\\.1:\\d+$/.test(location.origin) && window.top === window;
const isSwarm = /^plugin:\\/\\/swarm--[^/]+$/i.test(location.origin) && location.href !== 'about:srcdoc';
if (!isLoopbackMain && !isSwarm) return;
const isHubPage = () => Boolean((window.__APP_CONFIG__ && window.__APP_CONFIG__.productName) || window.electronNative || window.nativeStorage);
const VERSION = ${JSON.stringify(version)};
window.__agzhBoot = VERSION;
const boot = () => {
if (window.__agzhBoot !== VERSION) return;
if (!isSwarm && !isHubPage()) return;
const prev = window.__agzh;
if (prev && prev.version === VERSION) return;
if (prev) { try { prev.teardown(); } catch (e) {} }
const teardowns = [];
const AGZH_ONTEARDOWN = (fn) => teardowns.push(fn);
const self = {
  version: VERSION,
  teardown() {
    while (teardowns.length) { try { teardowns.pop()(); } catch (e) {} }
    if (window.__agzh === self) delete window.__agzh;
  }
};
window.__agzh = self;
${body}
};
if (isSwarm || isHubPage()) boot();
else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
})();`;
    return { version, source, entries, config };
}

/**
 * 生成独立遥测胶囊载荷，与 buildBundle 完全解耦：
 * 开关 config.metrics 不会改变 window.__agzh.version，不会触发汉化重注或原文闪烁。
 */
function buildMetricsBundle(config = loadConfig(), initialSnapshot = null) {
    const enabled = Boolean(config.metrics);
    const font = config.font && config.font.toLowerCase() !== 'none' ? config.font : '';
    const body = enabled ? readRuntime('metrics.js') : '';
    const version = crypto.createHash('sha1').update(`metrics:${enabled}:${font}:${body}`).digest('hex').slice(0, 12);
    const source = `(() => {
const isLoopbackMain = /^https?:\\/\\/127\\.0\\.0\\.1:\\d+$/.test(location.origin) && window.top === window;
if (!isLoopbackMain) return;
const isHubPage = () => Boolean((window.__APP_CONFIG__ && window.__APP_CONFIG__.productName) || window.electronNative || window.nativeStorage);
const VERSION = ${JSON.stringify(version)};
const initSnap = ${JSON.stringify(initialSnapshot)};
window.__agzhMetricsBoot = VERSION;
const boot = () => {
if (window.__agzhMetricsBoot !== VERSION) return;
if (!isHubPage()) return;
const prev = window.__agzhMetrics;
if (prev && prev.version === VERSION) {
  if (initSnap && typeof prev.update === 'function') { try { prev.update(initSnap); } catch (e) {} }
  return;
}
if (prev) { try { prev.teardown(); } catch (e) {} }
const teardowns = [];
const AGZH_ONTEARDOWN = (fn) => teardowns.push(fn);
let updater = null;
const AGZH_METRICS_REGISTER = (fn) => { updater = fn; };
const AGZH_METRICS_INIT = initSnap;
const AGZH_METRICS_FONT = ${JSON.stringify(font)};
const self = {
  version: VERSION,
  update(snapshot) {
    if (typeof updater === 'function') updater(snapshot);
  },
  teardown() {
    while (teardowns.length) { try { teardowns.pop()(); } catch (e) {} }
    if (window.__agzhMetrics === self) delete window.__agzhMetrics;
  }
};
window.__agzhMetrics = self;
${body}
};
if (isHubPage()) boot();
else if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot, { once: true });
})();`;
    return { version, source, enabled, config };
}

function buildMetricsUpdateScript(snapshot) {
    return `(() => { const m = window.__agzhMetrics; if (m && typeof m.update === 'function') m.update(${JSON.stringify(snapshot)}); })();`;
}

module.exports = { sourcesSignature, hookEngineHash, buildBundle, buildMetricsBundle, buildMetricsUpdateScript };
