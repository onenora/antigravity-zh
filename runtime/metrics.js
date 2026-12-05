(() => {
const ANCHOR_SELECTORS = [
    '[id="antigravity.agentSidePanelInputBox"]',
    '[data-testid="composer"]',
    'textarea'
];

const fmtMs = (ms) => {
    if (ms === null || ms === undefined || !Number.isFinite(ms)) return '—';
    if (ms >= 1000) return `${(ms / 1000).toFixed(1).replace(/\.0$/, '')}s`;
    return `${Math.round(ms)}ms`;
};

const fmtPct = (ratio) => {
    if (ratio === null || ratio === undefined || !Number.isFinite(ratio)) return '—';
    return `${(ratio * 100).toFixed(1).replace(/\.0$/, '')}%`;
};

const fmtRate = (rate) => {
    if (rate === null || rate === undefined || !Number.isFinite(rate)) return '—';
    return `${rate.toFixed(1).replace(/\.0$/, '')} tok/s`;
};

function parseRgba(str) {
    if (!str || typeof str !== 'string') return null;
    const m = /rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i.exec(str);
    if (!m) return null;
    return {
        r: Number(m[1]),
        g: Number(m[2]),
        b: Number(m[3]),
        a: m[4] === undefined ? 1 : Number(m[4]),
    };
}

const DEFAULT_FONT_STACK = '-apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif';
const fontInstallCache = new Map();

function isFontInstalled(name) {
    if (!name) return false;
    if (fontInstallCache.has(name)) return fontInstallCache.get(name);
    let ok = true;
    try {
        const canvas = document.createElement('canvas');
        const ctx = canvas && typeof canvas.getContext === 'function' ? canvas.getContext('2d') : null;
        if (ctx) {
            const sample = 'mmmmmmmmmmlli 汉化字体 0123456789';
            ok = ['monospace', 'serif', 'sans-serif'].some((base) => {
                ctx.font = `72px ${base}`;
                const width = ctx.measureText(sample).width;
                ctx.font = `72px "${name}", ${base}`;
                return ctx.measureText(sample).width !== width;
            });
        }
    } catch {
        ok = true;
    }
    fontInstallCache.set(name, ok);
    return ok;
}

function resolveFontStack(target, sampleEl) {
    const configured = (typeof AGZH_METRICS_FONT === 'string') ? AGZH_METRICS_FONT.trim() : '';
    if (configured && isFontInstalled(configured)) {
        const safeName = configured.replace(/["\\]/g, '\\$&');
        return `"${safeName}", "PingFang SC", -apple-system, BlinkMacSystemFont, monospace`;
    }
    try {
        if (typeof getComputedStyle === 'function') {
            const el = sampleEl || target || document.body;
            const computed = el ? getComputedStyle(el).fontFamily : '';
            if (computed && computed.trim()) return computed;
        }
    } catch {}
    return DEFAULT_FONT_STACK;
}

function parseHex(str) {
    if (!str || typeof str !== 'string') return null;
    const hex = str.trim().replace(/^#/, '');
    if (/^[0-9a-f]{6}$/i.test(hex)) {
        return {
            r: parseInt(hex.slice(0, 2), 16),
            g: parseInt(hex.slice(2, 4), 16),
            b: parseInt(hex.slice(4, 6), 16),
            a: 1,
        };
    }
    if (/^[0-9a-f]{3}$/i.test(hex)) {
        return {
            r: parseInt(hex[0] + hex[0], 16),
            g: parseInt(hex[1] + hex[1], 16),
            b: parseInt(hex[2] + hex[2], 16),
            a: 1,
        };
    }
    return null;
}

function parseColor(str) {
    return parseRgba(str) || parseHex(str);
}

function isChromatic(c) {
    if (!c || c.a < 0.25) return false;
    return Math.max(c.r, c.g, c.b) - Math.min(c.r, c.g, c.b) >= 18;
}

let cachedAccent = null;

function readCssVarColor(names) {
    try {
        if (typeof getComputedStyle !== 'function' || !document.documentElement) return null;
        const rootStyle = getComputedStyle(document.documentElement);
        for (const name of names) {
            const raw = rootStyle.getPropertyValue(name);
            const c = parseColor(raw);
            if (c && c.a > 0.2) return c;
        }
    } catch {}
    return null;
}

function firstBgColor(elements, minAlpha = 0.2) {
    for (const el of elements) {
        if (!el) continue;
        try {
            const c = parseRgba(getComputedStyle(el).backgroundColor);
            if (c && c.a >= minAlpha) return c;
        } catch {}
    }
    return null;
}

function detectTheme(target, gapInfo) {
    let dark = false;
    const leftEl = gapInfo ? gapInfo.leftEl : null;
    const sendEl = gapInfo ? gapInfo.sendEl : null;
    try {
        if (typeof getComputedStyle === 'function') {
            const surfaceEl = target && target.firstElementChild ? target.firstElementChild : null;
            const ancestors = [];
            let cur = target ? target.parentElement : null;
            while (cur) {
                ancestors.push(cur);
                cur = cur.parentElement;
            }
            if (document.body) ancestors.push(document.body);
            if (document.documentElement) ancestors.push(document.documentElement);

            // 优先采纳输入框内层表面与页面背景色，跟随 Dracula / 任意主题底色
            const surfaceBg = firstBgColor([surfaceEl], 0.5);
            const pageBg = firstBgColor(ancestors, 0.35);
            const bg = surfaceBg || pageBg || firstBgColor([target], 0.35);

            if (bg) {
                const lum = (0.2126 * bg.r + 0.7152 * bg.g + 0.0722 * bg.b) / 255;
                dark = lum < 0.5;
            } else if (typeof window.matchMedia === 'function') {
                dark = window.matchMedia('(prefers-color-scheme: dark)').matches;
            }

            const sampleFg = leftEl ? parseRgba(getComputedStyle(leftEl).color) : null;
            const mainFg = parseRgba(getComputedStyle(target || document.body).color)
                || (document.body ? parseRgba(getComputedStyle(document.body).color) : null);

            // 强调色：优先取发送按钮真实背景色（如 Dracula #BD93F9），其次读取常见主题 CSS 变量
            let accentC = null;
            if (sendEl) {
                const sc = parseRgba(getComputedStyle(sendEl).backgroundColor);
                if (isChromatic(sc)) accentC = sc;
            }
            if (!accentC) {
                const vc = readCssVarColor(['--primary', '--accent', '--vscode-focusBorder', '--vscode-button-background']);
                if (isChromatic(vc)) accentC = vc;
            }
            if (accentC) cachedAccent = `rgb(${accentC.r}, ${accentC.g}, ${accentC.b})`;

            const fgC = sampleFg || mainFg;
            return {
                dark,
                fg: fgC ? `rgba(${fgC.r}, ${fgC.g}, ${fgC.b}, 0.78)` : (dark ? 'rgba(216, 222, 234, 0.76)' : 'rgba(55, 65, 81, 0.82)'),
                divider: fgC ? `rgba(${fgC.r}, ${fgC.g}, ${fgC.b}, 0.22)` : (dark ? 'rgba(255, 255, 255, 0.18)' : 'rgba(15, 23, 42, 0.18)'),
                pillBg: bg ? `rgba(${bg.r}, ${bg.g}, ${bg.b}, 0.92)` : (dark ? 'rgba(24, 26, 32, 0.9)' : 'rgba(250, 251, 254, 0.94)'),
                accent: cachedAccent || '#34d399',
            };
        }
    } catch {}
    return {
        dark,
        fg: dark ? 'rgba(216, 222, 234, 0.76)' : 'rgba(55, 65, 81, 0.82)',
        divider: dark ? 'rgba(255, 255, 255, 0.18)' : 'rgba(15, 23, 42, 0.18)',
        pillBg: dark ? 'rgba(24, 26, 32, 0.9)' : 'rgba(250, 251, 254, 0.94)',
        accent: cachedAccent || '#34d399',
    };
}

let snapshot = (typeof AGZH_METRICS_INIT !== 'undefined' && AGZH_METRICS_INIT) ? AGZH_METRICS_INIT : null;
let anchor = null;
let observedLeft = null;
let observedRight = null;
let resizeObserver = null;
let themeObserver = null;
let colorSchemeQuery = null;
let themeDirty = true;
let lastThemeAnchor = null;
let lastThemeLeft = null;
const lastCssVars = Object.create(null);
let lastPosKey = '';
let rafId = 0;
let pollTimer = null;

const host = document.createElement('div');
host.id = 'agzh-metrics-host';
host.setAttribute('translate', 'no');
host.style.cssText = 'position:fixed;inset:auto;z-index:15;pointer-events:none;display:none;margin:0;padding:0;';

const shadow = host.attachShadow({ mode: 'open' });
const style = document.createElement('style');
style.textContent = `
:host {
  all: initial;
  --agzh-font: ${DEFAULT_FONT_STACK};
  font-family: var(--agzh-font);
  --agzh-fg: rgba(216, 222, 234, 0.78);
  --agzh-divider: rgba(255, 255, 255, 0.18);
  --agzh-pill-bg: rgba(24, 26, 32, 0.9);
  --agzh-pill-border: rgba(255, 255, 255, 0.14);
  --agzh-accent: #34d399;
}
:host([data-theme="light"]) {
  --agzh-fg: rgba(55, 65, 81, 0.82);
  --agzh-divider: rgba(15, 23, 42, 0.18);
  --agzh-pill-bg: rgba(250, 251, 254, 0.94);
  --agzh-pill-border: rgba(15, 23, 42, 0.14);
}
.agzh-pill {
  pointer-events: none;
  display: inline-flex;
  align-items: center;
  gap: 5px;
  height: 22px;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-family: inherit;
  font-size: 11.5px;
  line-height: 16px;
  font-weight: 450;
  font-variant-numeric: tabular-nums;
  user-select: none;
  box-sizing: border-box;
  border: 0;
  margin: 0;
  background: transparent;
  color: var(--agzh-fg);
  padding: 2px 6px 2px 10px;
  border-left: 1px solid var(--agzh-divider);
  border-radius: 0;
}
.agzh-pill[data-mode="floating"] {
  padding: 3px 9px;
  height: auto;
  border-radius: 999px;
  background: var(--agzh-pill-bg);
  border: 1px solid var(--agzh-pill-border);
  box-shadow: 0 2px 8px rgba(0, 0, 0, 0.18);
}
.agzh-dot {
  width: 5px;
  height: 5px;
  border-radius: 50%;
  background: var(--agzh-accent);
  flex-shrink: 0;
}
.agzh-pill[data-level="warn"] .agzh-dot { background: #fbbf24; }
.agzh-pill[data-level="muted"] .agzh-dot { background: #9ca3af; }
.agzh-text {
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
`;

const pill = document.createElement('div');
pill.className = 'agzh-pill';
pill.setAttribute('translate', 'no');

shadow.appendChild(style);
shadow.appendChild(pill);

function mountHost() {
    const parent = document.body || document.documentElement;
    if (parent && !host.isConnected) parent.appendChild(host);
}

function findAnchor() {
    for (const sel of ANCHOR_SELECTORS) {
        if (sel === 'textarea') {
            const list = document.querySelectorAll('textarea');
            let best = null;
            let bestTop = -1;
            for (const el of list) {
                const r = el.getBoundingClientRect();
                if (r.width >= 80 && r.height >= 20 && r.top >= bestTop) {
                    best = el;
                    bestTop = r.top;
                }
            }
            if (best) return best;
        } else {
            const el = document.querySelector(sel);
            if (el) {
                const r = el.getBoundingClientRect();
                if (r.width > 0 && r.height > 0) return el;
            }
        }
    }
    return null;
}

function findToolbarGap(target, ar) {
    if (!target || typeof target.querySelectorAll !== 'function') return null;
    const raw = [];
    const nodes = target.querySelectorAll('button, [role="button"], [aria-haspopup]');
    for (const el of nodes) {
        const r = el.getBoundingClientRect();
        if (r.width < 12 || r.height < 14 || r.height > 46) continue;
        if (r.width >= ar.width * 0.65) continue;
        if (r.bottom < ar.bottom - 52 || r.top < ar.bottom - 56 || r.bottom > ar.bottom + 2) continue;
        raw.push({ el, left: r.left, right: r.right, top: r.top, bottom: r.bottom });
    }
    if (raw.length < 2) return null;

    // 过滤被外层按钮包含的子元素
    const items = raw.filter((a, i) => !raw.some((b, j) => (
        i !== j &&
        b.left <= a.left + 1 &&
        b.right >= a.right - 1 &&
        b.top <= a.top + 1 &&
        b.bottom >= a.bottom - 1 &&
        (b.right - b.left) * (b.bottom - b.top) > (a.right - a.left) * (a.bottom - a.top)
    )));
    if (items.length < 2) return null;

    items.sort((a, b) => a.left - b.left);
    let bestIdx = -1;
    let maxGap = 0;
    for (let i = 0; i < items.length - 1; i++) {
        const gap = items[i + 1].left - items[i].right;
        if (gap > maxGap) {
            maxGap = gap;
            bestIdx = i;
        }
    }
    if (bestIdx < 0 || maxGap < 100) return null;

    const leftItem = items[bestIdx];
    const rightItem = items[bestIdx + 1];
    const sendItem = items[items.length - 1];
    return {
        leftEl: leftItem.el,
        rightEl: rightItem.el,
        sendEl: sendItem ? sendItem.el : rightItem.el,
        leftEdge: leftItem.right,
        rightEdge: rightItem.left,
        centerY: (leftItem.top + leftItem.bottom) / 2,
        gap: maxGap,
    };
}

function observeTargets(nextAnchor, nextLeft, nextRight) {
    if (nextAnchor === anchor && nextLeft === observedLeft && nextRight === observedRight) return;
    anchor = nextAnchor;
    observedLeft = nextLeft;
    observedRight = nextRight;
    if (typeof ResizeObserver !== 'function') return;
    if (!resizeObserver) resizeObserver = new ResizeObserver(() => schedulePosition());
    try { resizeObserver.disconnect(); } catch {}
    if (anchor) try { resizeObserver.observe(anchor); } catch {}
    if (observedLeft) try { resizeObserver.observe(observedLeft); } catch {}
    if (observedRight) try { resizeObserver.observe(observedRight); } catch {}
}

function ensureAnchor() {
    if (anchor && anchor.isConnected) {
        const r = anchor.getBoundingClientRect();
        if (r.width > 0 && r.height > 0) return anchor;
    }
    const next = findAnchor();
    observeTargets(next, null, null);
    return anchor;
}

function setHostVar(name, val) {
    if (lastCssVars[name] === val) return;
    lastCssVars[name] = val;
    host.style.setProperty(name, val);
}

function applyThemeIfNeeded(target, gapInfo) {
    const leftEl = gapInfo ? gapInfo.leftEl : null;
    if (!themeDirty && target === lastThemeAnchor && leftEl === lastThemeLeft) return;
    themeDirty = false;
    lastThemeAnchor = target;
    lastThemeLeft = leftEl;

    const theme = detectTheme(target, gapInfo);
    const nextThemeAttr = theme.dark ? 'dark' : 'light';
    if (host.getAttribute('data-theme') !== nextThemeAttr) {
        host.setAttribute('data-theme', nextThemeAttr);
    }
    setHostVar('--agzh-font', resolveFontStack(target, leftEl));
    setHostVar('--agzh-fg', theme.fg);
    setHostVar('--agzh-divider', theme.divider);
    setHostVar('--agzh-pill-bg', theme.pillBg);
    setHostVar('--agzh-accent', theme.accent);
}

function updatePosition() {
    rafId = 0;
    if (document.hidden) {
        if (host.style.display !== 'none') host.style.display = 'none';
        return;
    }
    mountHost();
    const target = ensureAnchor();
    if (!target) {
        if (host.style.display !== 'none') host.style.display = 'none';
        return;
    }
    const r = target.getBoundingClientRect();
    if (r.width <= 0 || r.height <= 0) {
        if (host.style.display !== 'none') host.style.display = 'none';
        return;
    }

    const gapInfo = findToolbarGap(target, r);
    observeTargets(target, gapInfo ? gapInfo.leftEl : null, gapInfo ? gapInfo.rightEl : null);
    applyThemeIfNeeded(target, gapInfo);

    if (host.style.display !== 'block') host.style.display = 'block';
    if (gapInfo) {
        const leftPx = Math.round(gapInfo.leftEdge + 10);
        const maxWidthPx = Math.max(80, Math.floor(gapInfo.rightEdge - leftPx - 10));
        const topPx = Math.max(4, Math.round(gapInfo.centerY - 11));
        const posKey = `i:${leftPx}:${topPx}:${maxWidthPx}`;
        if (posKey !== lastPosKey) {
            lastPosKey = posKey;
            pill.setAttribute('data-mode', 'inline');
            host.style.left = `${leftPx}px`;
            host.style.top = `${topPx}px`;
            host.style.right = 'auto';
            host.style.bottom = 'auto';
            host.style.maxWidth = `${maxWidthPx}px`;
        }
    } else {
        const rightPx = Math.max(8, Math.round(window.innerWidth - r.right + 2));
        const preferredBottom = Math.round(window.innerHeight - r.top + 6);
        const maxBottom = Math.max(8, window.innerHeight - 32);
        const bottomPx = Math.max(8, Math.min(preferredBottom, maxBottom));
        const maxWidthPx = Math.max(120, Math.round(r.width - 16));
        const posKey = `f:${rightPx}:${bottomPx}:${maxWidthPx}`;
        if (posKey !== lastPosKey) {
            lastPosKey = posKey;
            pill.setAttribute('data-mode', 'floating');
            host.style.left = 'auto';
            host.style.top = 'auto';
            host.style.right = `${rightPx}px`;
            host.style.bottom = `${bottomPx}px`;
            host.style.maxWidth = `${maxWidthPx}px`;
        }
    }
}

function schedulePosition() {
    if (rafId) return;
    rafId = requestAnimationFrame(updatePosition);
}

function clearEl(el) {
    while (el.firstChild) el.removeChild(el.firstChild);
}

function makeSpan(text, cls) {
    const s = document.createElement('span');
    if (cls) s.className = cls;
    s.textContent = text;
    return s;
}

function renderPill() {
    clearEl(pill);
    const dot = document.createElement('span');
    dot.className = 'agzh-dot';
    pill.appendChild(dot);

    if (!snapshot || snapshot.status === 'waiting') {
        pill.setAttribute('data-level', 'muted');
        pill.appendChild(makeSpan('遥测 · 等待响应', 'agzh-text'));
        return;
    }
    if (snapshot.status === 'unavailable') {
        pill.setAttribute('data-level', 'muted');
        pill.appendChild(makeSpan('遥测 · SQLite 不可用', 'agzh-text'));
        return;
    }
    if (snapshot.status === 'incompatible') {
        pill.setAttribute('data-level', 'warn');
        pill.appendChild(makeSpan('遥测 · 协议不兼容', 'agzh-text'));
        return;
    }

    pill.setAttribute('data-level', 'ok');

    const parts = [];
    const lc = snapshot.lastCall;
    if (lc && lc.tokPerSec !== null) {
        parts.push(fmtRate(lc.tokPerSec));
    }
    if (lc && lc.ttftMs !== null) {
        parts.push(`TTFT ${fmtMs(lc.ttftMs)}`);
    }
    if (lc && lc.cacheHitRate !== null) {
        parts.push(`缓存 ${fmtPct(lc.cacheHitRate)}`);
    }
    pill.appendChild(makeSpan(parts.length ? parts.join(' · ') : '遥测就绪', 'agzh-text'));
}

function renderAll() {
    renderPill();
    schedulePosition();
}

const onDocClick = () => {
    if (!anchor || !anchor.isConnected) schedulePosition();
};
const onScroll = (e) => {
    // 跳过与输入栏无关的内部滚动（对话流、Monaco 编辑器、终端），避免每帧触发布局重排
    if (anchor && anchor.isConnected && e && e.target && e.target !== document && e.target !== window) {
        if (typeof e.target.contains === 'function' && !e.target.contains(anchor)) return;
    }
    schedulePosition();
};
const markThemeDirty = () => {
    themeDirty = true;
    cachedAccent = null;
    schedulePosition();
};

document.addEventListener('click', onDocClick, true);
window.addEventListener('resize', schedulePosition);
document.addEventListener('scroll', onScroll, true);
document.addEventListener('visibilitychange', schedulePosition);

try {
    if (typeof MutationObserver === 'function') {
        themeObserver = new MutationObserver(markThemeDirty);
        const obsOpts = { attributes: true, attributeFilter: ['class', 'style', 'data-theme'] };
        if (document.documentElement) themeObserver.observe(document.documentElement, obsOpts);
        if (document.body) themeObserver.observe(document.body, obsOpts);
    }
    if (typeof window.matchMedia === 'function') {
        colorSchemeQuery = window.matchMedia('(prefers-color-scheme: dark)');
        if (typeof colorSchemeQuery.addEventListener === 'function') {
            colorSchemeQuery.addEventListener('change', markThemeDirty);
        }
    }
} catch {}

pollTimer = setInterval(() => {
    if (!document.hidden && (!anchor || !anchor.isConnected)) {
        schedulePosition();
    }
}, 1000);

if (typeof AGZH_METRICS_REGISTER === 'function') {
    AGZH_METRICS_REGISTER((next) => {
        snapshot = next || null;
        renderAll();
    });
}

renderAll();

AGZH_ONTEARDOWN(() => {
    if (rafId) cancelAnimationFrame(rafId);
    if (pollTimer) clearInterval(pollTimer);
    if (resizeObserver) {
        try { resizeObserver.disconnect(); } catch {}
    }
    if (themeObserver) {
        try { themeObserver.disconnect(); } catch {}
    }
    if (colorSchemeQuery && typeof colorSchemeQuery.removeEventListener === 'function') {
        try { colorSchemeQuery.removeEventListener('change', markThemeDirty); } catch {}
    }
    document.removeEventListener('click', onDocClick, true);
    window.removeEventListener('resize', schedulePosition);
    document.removeEventListener('scroll', onScroll, true);
    document.removeEventListener('visibilitychange', schedulePosition);
    host.remove();
});
})();
