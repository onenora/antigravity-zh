'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const RUNTIME_DIR = path.join(__dirname, '..', 'runtime');
const readRuntime = (name) => fs.readFileSync(path.join(RUNTIME_DIR, name), 'utf8');

function createMockDom() {
    class MockNode {
        constructor(nodeType) {
            this.nodeType = nodeType;
            this.parentElement = null;
            this.childNodes = [];
            this.isConnected = false;
        }
        getRootNode() {
            let cur = this;
            while (cur.parentElement) cur = cur.parentElement;
            return cur;
        }
    }

    class MockText extends MockNode {
        constructor(value) {
            super(3);
            this.nodeValue = value;
        }
    }

    class MockElement extends MockNode {
        constructor(tagName, attrs = {}) {
            super(1);
            this.tagName = tagName.toUpperCase();
            this.attrs = new Map(Object.entries(attrs));
            this.isContentEditable = attrs.contenteditable === '' || attrs.contenteditable === 'true';
            this.shadowRoot = null;
            this.style = {
                _props: new Map(),
                cssText: '',
                display: '',
                setProperty(k, v) { this._props.set(k, v); },
                getPropertyValue(k) { return this._props.get(k) || ''; }
            };
            this.listeners = new Map();
            this.textContent = '';
            this.className = attrs.class || '';
            this.id = attrs.id || '';
        }
        get children() {
            return this.childNodes.filter((c) => c.nodeType === 1);
        }
        get firstChild() {
            return this.childNodes[0] || null;
        }
        get firstElementChild() {
            return this.children[0] || null;
        }
        appendChild(child) {
            child.parentElement = this;
            const setConnected = (node, connected) => {
                node.isConnected = connected;
                for (const c of node.childNodes || []) setConnected(c, connected);
            };
            setConnected(child, this.isConnected);
            this.childNodes.push(child);
            return child;
        }
        removeChild(child) {
            const idx = this.childNodes.indexOf(child);
            if (idx >= 0) {
                this.childNodes.splice(idx, 1);
                child.parentElement = null;
                const setDisconnected = (node) => {
                    node.isConnected = false;
                    for (const c of node.childNodes || []) setDisconnected(c);
                };
                setDisconnected(child);
            }
            return child;
        }
        remove() {
            if (this.parentElement) this.parentElement.removeChild(this);
        }
        contains(other) {
            let cur = other;
            while (cur) {
                if (cur === this) return true;
                cur = cur.parentElement;
            }
            return false;
        }
        getAttribute(name) {
            return this.attrs.has(name) ? this.attrs.get(name) : null;
        }
        setAttribute(name, val) {
            this.attrs.set(name, String(val));
            if (name === 'id') this.id = String(val);
            if (name === 'class') this.className = String(val);
        }
        matches(selector) {
            if (selector.includes('[data-file-uri]') && this.attrs.has('data-file-uri')) return true;
            if (selector.includes('[data-testid="context-usage-panel"]') && this.getAttribute('data-testid') === 'context-usage-panel') return true;
            if (selector.includes('[data-testid="model-quota-panel"]') && this.getAttribute('data-testid') === 'model-quota-panel') return true;
            if (selector.includes('.monaco-editor') && this.className.split(/\s+/).includes('monaco-editor')) return true;
            if (selector.includes('.google-symbols') && this.className.split(/\s+/).includes('google-symbols')) return true;
            if (selector.includes('[class*="material-symbols"]') && this.className.includes('material-symbols')) return true;
            if (selector.includes('pre') && this.tagName === 'PRE') return true;
            if (selector.includes('[translate="no"]') && this.getAttribute('translate') === 'no') return true;
            return false;
        }
        closest(selector) {
            let cur = this;
            while (cur) {
                if (cur.matches(selector)) return cur;
                cur = cur.parentElement;
            }
            return null;
        }
        attachShadow() {
            const sr = new MockElement('shadow-root');
            sr.host = this;
            this.shadowRoot = sr;
            return sr;
        }
        addEventListener(type, fn) {
            if (!this.listeners.has(type)) this.listeners.set(type, new Set());
            this.listeners.get(type).add(fn);
        }
        removeEventListener(type, fn) {
            if (this.listeners.has(type)) this.listeners.get(type).delete(fn);
        }
        querySelectorAll() { return []; }
        getBoundingClientRect() { return { left: 100, right: 600, top: 500, bottom: 560, width: 500, height: 60 }; }
    }

    const observers = [];
    class MockMutationObserver {
        constructor(cb) {
            this.cb = cb;
            this.disconnected = false;
            observers.push(this);
        }
        observe() {}
        disconnect() { this.disconnected = true; }
    }

    const root = new MockElement('html');
    root.isConnected = true;
    const head = new MockElement('head');
    const body = new MockElement('body');
    root.appendChild(head);
    root.appendChild(body);

    let canvasCreations = 0;
    const docListeners = new Map();
    const winListeners = new Map();

    const document = {
        documentElement: root,
        head,
        body,
        hidden: false,
        readyState: 'complete',
        createElement(tag) {
            if (tag === 'canvas') {
                canvasCreations++;
                return {
                    getContext() {
                        return {
                            _font: '',
                            set font(v) { this._font = v; },
                            get font() { return this._font; },
                            measureText() {
                                return { width: this._font.includes('InstalledFont') || this._font.includes('Bad\\"Font') ? 320 : 200 };
                            }
                        };
                    }
                };
            }
            return new MockElement(tag);
        },
        getElementById(id) {
            const find = (el) => {
                if (el.id === id) return el;
                for (const c of el.children) {
                    const hit = find(c);
                    if (hit) return hit;
                }
                return null;
            };
            return find(root);
        },
        querySelector(sel) {
            if (sel === '[data-testid="composer"]') {
                return body.children.find((c) => c.getAttribute('data-testid') === 'composer') || null;
            }
            return null;
        },
        querySelectorAll() { return []; },
        addEventListener(type, fn) {
            if (!docListeners.has(type)) docListeners.set(type, new Set());
            docListeners.get(type).add(fn);
        },
        removeEventListener(type, fn) {
            if (docListeners.has(type)) docListeners.get(type).delete(fn);
        },
        dispatchEvent(type, ev) {
            for (const fn of docListeners.get(type) || []) fn(ev);
        }
    };

    const window = {
        innerWidth: 1200,
        innerHeight: 800,
        addEventListener(type, fn) {
            if (!winListeners.has(type)) winListeners.set(type, new Set());
            winListeners.get(type).add(fn);
        },
        removeEventListener(type, fn) {
            if (winListeners.has(type)) winListeners.get(type).delete(fn);
        },
        matchMedia() {
            return { matches: true, addEventListener() {}, removeEventListener() {} };
        }
    };

    return {
        MockElement,
        MockText,
        MockMutationObserver,
        observers,
        document,
        window,
        Element: { prototype: MockElement.prototype },
        getCanvasCreations: () => canvasCreations
    };
}

describe('runtime/i18n DOM engine', () => {
    it('protects isolated element attributes, translates input placeholders, handles removedNodes, and restores on teardown', () => {
        const dom = createMockDom();
        const { MockElement, MockText, document } = dom;

        const btn = new MockElement('button', { title: 'Settings' });
        const btnText = new MockText('Settings');
        btn.appendChild(btnText);

        const input = new MockElement('input', { placeholder: 'Search' });

        const isolatedFile = new MockElement('div', { 'data-file-uri': 'file:///tmp/a', title: 'Settings' });
        const isolatedText = new MockText('Settings');
        isolatedFile.appendChild(isolatedText);

        const contextCard = new MockElement('div', { 'data-testid': 'context-usage-panel' });
        const contextText = new MockText('Context Window');
        contextCard.appendChild(contextText);

        const quotaCard = new MockElement('div', { 'data-testid': 'model-quota-panel' });
        const quotaText = new MockText('Usage');
        quotaCard.appendChild(quotaText);

        const iconGlyph = new MockElement('span', { class: 'google-symbols' });
        const iconText = new MockText('notifications');
        iconGlyph.appendChild(iconText);

        const group = new MockElement('div');
        const g1 = new MockText('Show ');
        const g2 = new MockText('3');
        const g3 = new MockText(' more');
        group.appendChild(g1);
        group.appendChild(g2);
        group.appendChild(g3);

        document.body.appendChild(btn);
        document.body.appendChild(input);
        document.body.appendChild(isolatedFile);
        document.body.appendChild(contextCard);
        document.body.appendChild(quotaCard);
        document.body.appendChild(iconGlyph);
        document.body.appendChild(group);

        const teardowns = [];
        const sandbox = {
            document,
            window: dom.window,
            Element: dom.Element,
            MutationObserver: dom.MockMutationObserver,
            AGZH_MESSAGES: {
                Settings: '设置',
                Search: '搜索',
                'Context Window': '上下文窗口',
                Usage: '用量',
                notifications: '通知',
                'Show {#n} more': '显示另外 {n} 项',
                Show: '显示'
            },
            AGZH_ONTEARDOWN: (fn) => teardowns.push(fn)
        };
        vm.runInNewContext(`${readRuntime('translator.js')}\n${readRuntime('i18n.js')}`, sandbox);

        assert.equal(btnText.nodeValue, '设置');
        assert.equal(btn.getAttribute('title'), '设置');
        assert.equal(input.getAttribute('placeholder'), '搜索');
        // 回归验证：孤立元素自身及其属性、官方上下文/用量卡片均不应被翻译
        assert.equal(isolatedText.nodeValue, 'Settings');
        assert.equal(isolatedFile.getAttribute('title'), 'Settings');
        assert.equal(contextText.nodeValue, 'Context Window');
        assert.equal(quotaText.nodeValue, 'Usage');
        assert.equal(iconText.nodeValue, 'notifications');
        // 分组翻译
        assert.equal(g1.nodeValue, '显示另外 3 项');
        assert.equal(g2.nodeValue, '');
        assert.equal(g3.nodeValue, '');

        // 模拟分组中移除子节点后重新评估
        group.removeChild(g2);
        group.removeChild(g3);
        dom.observers[0].cb([{ type: 'childList', target: group, addedNodes: [], removedNodes: [g2, g3] }]);
        assert.equal(g1.nodeValue, '显示 ');

        // 热还原
        while (teardowns.length) teardowns.pop()();
        assert.equal(btnText.nodeValue, 'Settings');
        assert.equal(btn.getAttribute('title'), 'Settings');
        assert.equal(input.getAttribute('placeholder'), 'Search');
    });
});

describe('runtime/font CSS injection', () => {
    it('escapes quotes, supports independent UI/code fonts, and narrows icon reset rules', () => {
        const dom = createMockDom();
        const teardowns = [];
        const sandbox = {
            document: dom.document,
            window: dom.window,
            setTimeout,
            clearTimeout,
            AGZH_FONT: 'Bad"Font',
            AGZH_CODE_FONT: 'InstalledFont',
            AGZH_ONTEARDOWN: (fn) => teardowns.push(fn)
        };
        vm.runInNewContext(readRuntime('font.js'), sandbox);
        const styleEl = dom.document.getElementById('antigravity-mac-custom-font');
        assert.ok(styleEl);
        assert.ok(styleEl.textContent.includes('Bad\\"Font'));
        assert.ok(styleEl.textContent.includes('InstalledFont'));
        assert.ok(!styleEl.textContent.includes('[class*="symbol"],'));
        assert.ok(styleEl.textContent.includes('[class*="material-symbols"]'));
        assert.ok(styleEl.textContent.includes('[class*="google-symbols"]'));
        assert.ok(!styleEl.textContent.includes('revert !important'));

        while (teardowns.length) teardowns.pop()();
        assert.equal(dom.document.getElementById('antigravity-mac-custom-font'), null);
    });
});

describe('runtime/metrics capsule & performance guards', () => {
    function collectText(node) {
        if (!node) return '';
        let out = node.textContent || '';
        for (const c of node.childNodes || []) out += collectText(c);
        return out;
    }

    it('renders streamlined pill without hover card, caches font check, and ignores unrelated scroll', () => {
        const dom = createMockDom();
        const composer = new dom.MockElement('div', { 'data-testid': 'composer' });
        const unrelatedScrollBox = new dom.MockElement('div');
        dom.document.body.appendChild(composer);
        dom.document.body.appendChild(unrelatedScrollBox);

        const rafQueue = [];
        const teardowns = [];
        let updater = null;
        const sandbox = {
            document: dom.document,
            window: dom.window,
            MutationObserver: dom.MockMutationObserver,
            getComputedStyle: () => ({ backgroundColor: 'rgb(24, 26, 32)', color: 'rgb(220, 224, 232)', fontFamily: 'sans-serif', getPropertyValue: () => '' }),
            requestAnimationFrame: (fn) => { rafQueue.push(fn); return rafQueue.length; },
            cancelAnimationFrame: () => {},
            setTimeout,
            clearTimeout,
            setInterval: () => 1,
            clearInterval: () => {},
            AGZH_METRICS_FONT: 'InstalledFont',
            AGZH_METRICS_INIT: null,
            AGZH_METRICS_REGISTER: (fn) => { updater = fn; },
            AGZH_ONTEARDOWN: (fn) => teardowns.push(fn)
        };
        vm.runInNewContext(readRuntime('metrics.js'), sandbox);
        while (rafQueue.length) rafQueue.shift()();
        assert.equal(dom.getCanvasCreations(), 1);

        // 推送就绪快照，验证仅渲染胶囊且无悬停详情卡
        updater({
            status: 'ready',
            model: 'gemini-3-pro',
            lastCall: {
                tokPerSec: 45.2,
                streamTokPerSec: 68.4,
                ttftMs: 1200,
                thinkingTokens: 300,
                responseTokens: 500,
                cacheHitRate: 0.924,
            }
        });
        while (rafQueue.length) rafQueue.shift()();

        const host = dom.document.getElementById('agzh-metrics-host');
        assert.ok(host && host.shadowRoot);
        const pill = host.shadowRoot.children.find((el) => el.className === 'agzh-pill');
        const card = host.shadowRoot.children.find((el) => el.className === 'agzh-card');
        assert.ok(pill);
        assert.equal(card, undefined);

        const pillText = collectText(pill);
        assert.equal(pillText, '45.2 tok/s · TTFT 1.2s · 缓存 92.4%');
        assert.ok(!pillText.includes('上下文'));

        // 模拟无关容器（如对话流/代码区）滚动 10 次：不应触发重定位或重建 canvas
        for (let i = 0; i < 10; i++) {
            dom.document.dispatchEvent('scroll', { target: unrelatedScrollBox });
        }
        assert.equal(rafQueue.length, 0);
        assert.equal(dom.getCanvasCreations(), 1);

        while (teardowns.length) teardowns.pop()();
    });
});
