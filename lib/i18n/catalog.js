/**
 * 生成原文清单 locale/catalog.json：Antigravity 当前版本中真实存在的英文界面文本。
 *
 * 来源（均来自本机已安装的官方版本，不修改应用）：
 *   - 前端 bundle：由 language_server 内嵌并在 http(s)://127.0.0.1:<port>/ 提供，需应用运行中，经 Hook 状态、CDP 或日志发现地址后下载
 *   - language_server 二进制：后端下发的提示、错误与配额文案
 * 清单 = 前端提取出的界面文本 ∪ 在上述来源中能找到原文的现有词条。
 */
const fs = require('fs');
const os = require('os');
const path = require('path');
const http = require('http');
const https = require('https');
const { listAppTargets } = require('../cdp');
const app = require('../app');
const { extractStrings, skeleton } = require('./extract');
const { PLACEHOLDER } = require('../../runtime/translator');

const LS_LOG_FILE = path.join(os.homedir(), 'Library', 'Logs', 'Antigravity', 'language_server.log');
const BINARY_CHUNK = 8 * 1024 * 1024;
const BINARY_OVERLAP = 256;

function get(url) {
    return new Promise((resolve, reject) => {
        const isHttps = String(url).startsWith('https://');
        const client = isHttps ? https : http;
        const opts = isHttps ? { rejectUnauthorized: false, timeout: 15000 } : { timeout: 15000 };
        client.get(url, opts, (res) => {
            if (res.statusCode !== 200) { res.resume(); return reject(new Error(`${url} HTTP ${res.statusCode}`)); }
            const chunks = [];
            res.on('data', (c) => chunks.push(c));
            res.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
        }).on('error', reject).on('timeout', function () { this.destroy(new Error(`${url} 超时`)); });
    });
}

/** 从 language_server.log 兜底读取本地界面端口（2.40.0+ 优先 HTTP，兼容旧版 HTTPS） */
function lsOriginFromLog(logFile = LS_LOG_FILE) {
    try {
        const text = fs.readFileSync(logFile, 'utf8');
        const httpMatches = [...text.matchAll(/listening on \w+ port at (\d+) for HTTP\b/gi)];
        const lastHttp = httpMatches.at(-1);
        if (lastHttp) return `http://127.0.0.1:${lastHttp[1]}`;
        const httpsMatches = [...text.matchAll(/listening on \w+ port at (\d+) for HTTPS\b/gi)];
        const lastHttps = httpsMatches.at(-1);
        return lastHttps ? `https://127.0.0.1:${lastHttps[1]}` : null;
    } catch {
        return null;
    }
}

/** 从运行中的 Antigravity 下载主界面全部同源脚本（优先复用 Hook 状态或 CDP，再回退日志端口） */
async function fetchFrontend() {
    const hookState = app.readHookState();
    const hookOrigin = hookState && Array.isArray(hookState.windows) && hookState.windows.length
        ? new URL(hookState.windows[0]).origin
        : null;
    const { targets } = hookOrigin ? { targets: [] } : await listAppTargets();
    const origin = hookOrigin || (targets.length ? new URL(targets[0].url).origin : lsOriginFromLog());
    if (!origin) throw new Error('未发现 Antigravity 主窗口，请先启动应用');
    let html;
    try {
        html = await get(`${origin}/`);
    } catch (e) {
        if (!hookOrigin && !targets.length) throw new Error('未发现运行中的 Antigravity 主窗口，请先启动应用');
        throw e;
    }
    const srcs = [...html.matchAll(/<script\b[^>]*\bsrc="([^"]+)"/g)]
        .map((m) => new URL(m[1], `${origin}/`))
        .filter((u) => u.origin === origin);
    if (!srcs.length) throw new Error('主界面未包含脚本');
    return (await Promise.all(srcs.map((u) => get(u.href)))).join('\n');
}

/** 分块提取二进制中的可打印文本段（≥ 6 字符），避免一次性将百 MB 文件全部转大字符串 */
function binaryText(file, chunkSize = BINARY_CHUNK) {
    const parts = [];
    const overlap = Math.min(BINARY_OVERLAP, Math.floor(chunkSize / 4));
    const fd = fs.openSync(file, 'r');
    try {
        const size = fs.fstatSync(fd).size;
        const buf = Buffer.allocUnsafe(chunkSize);
        let offset = 0;
        while (offset < size) {
            const read = fs.readSync(fd, buf, 0, chunkSize, offset);
            if (!read) break;
            const text = buf.subarray(0, read).toString('utf8');
            const matches = text.match(/[^\x00-\x1f\x7f\ufffd]{6,}/g);
            if (matches) parts.push(matches.join('\n').toLowerCase());
            if (offset + read >= size) break;
            offset += read - overlap;
        }
    } finally {
        try { fs.closeSync(fd); } catch {}
    }
    return parts.join('\n');
}

/**
 * 词条原文能否在来源中找到：占位符两侧的字面片段需全部出现。
 * 紧贴占位符的单位（{#n}m）与片段两端标点不参与比对。
 */
function found(corpus, key) {
    const chunks = key.replace(/(\{#?\w+\})[a-z]{1,2}\b/gi, '$1').split(PLACEHOLDER).filter((_, i) => i % 3 === 0)
        .map((c) => c.toLowerCase().replace(/^[^a-z0-9]+|[^a-z0-9.]+$/g, ''))
        .filter((c) => /[a-z]{2,}/.test(c));
    if (!chunks.length) return true;
    return chunks.every((c) => {
        const forms = new Set([c, c.replace(/'/g, '’'), c.replace(/\.\.\.$/, '…'), c.replace(/"/g, '\\"'), c.replace(/\.\.\.$/, '')]);
        return corpus.some((text) => [...forms].some((f) => text.includes(f)));
    });
}

async function buildCatalog(messageKeys, { bundleFile } = {}) {
    const info = app.inspect();
    if (!info) throw new Error('未找到 Antigravity.app');
    const frontend = bundleFile ? fs.readFileSync(bundleFile, 'utf8') : await fetchFrontend();
    const strings = new Set(extractStrings(frontend));

    const lsPath = path.join(info.path, 'Contents', 'Resources', 'bin', 'language_server');
    const corpus = [frontend.toLowerCase(), fs.existsSync(lsPath) ? binaryText(lsPath) : ''];
    const known = new Set([...strings].map(skeleton));
    for (const key of messageKeys) {
        if (!known.has(skeleton(key)) && found(corpus, key)) strings.add(key);
    }
    return { app: info.version, strings: [...strings] };
}

module.exports = { buildCatalog, fetchFrontend, binaryText, lsOriginFromLog };
