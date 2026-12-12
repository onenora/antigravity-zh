'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { extractStrings, skeleton } = require('../lib/i18n/extract');
const { lint, fix, missing } = require('../lib/i18n/check');
const store = require('../lib/i18n/store');
const { binaryText, lsOriginFromLog } = require('../lib/i18n/catalog');

describe('lib/i18n extract, check & store', () => {
    it('extracts UI strings, template ternaries, concatenations, and skips regexes/code', () => {
        const js = `
            const re = /\`not a template/;
            const props = {
                label: "Open Settings",
                title: \`Showing \${n} \${n === 1 ? "item" : "items"}\`,
                tooltip: "Send feedback as " + user.email,
                subtitle: "Thinking (" + String(n) + "s)\\u2026",
                detail: "Allow the " + (a?.name ?? "") + " plugin to " + action + "?",
                note: "Added " + n + " " + (n === 1 ? "agent" : "agents") + " to sidebar",
                className: "flex items-center bg-red-500"
            };
            React.createElement("p", null, "No ", plural, " yet");
        `;
        const strings = extractStrings(js);
        assert.ok(strings.includes('Open Settings'));
        assert.ok(strings.includes('Showing {0} item'));
        assert.ok(strings.includes('Showing {0} items'));
        assert.ok(strings.includes('Send feedback as {0}'));
        assert.ok(strings.includes('Thinking ({0}s)...'));
        assert.ok(strings.includes('Allow the {0} plugin to {1}?'));
        assert.ok(strings.includes('Added {0} agent to sidebar'));
        assert.ok(strings.includes('Added {0} agents to sidebar'));
        assert.ok(!strings.includes('Thinking ('));
        assert.ok(!strings.includes('Thinking ({0}'));
        assert.ok(strings.includes('No {0} yet'));
        assert.ok(!strings.some((s) => s.includes('not a template')));
        assert.ok(!strings.some((s) => s.includes('flex items-center')));
        assert.equal(skeleton('1 tool excluded'), skeleton('{0} tool excluded'));
    });

    it('flags lint errors/warnings and auto-fixes fixable issues', () => {
        const glossary = { Agent: { zh: '智能体', avoid: ['代理'] } };
        const catalog = { app: '2.35.0', strings: ['Settings', 'Open {0} now', 'Run Agent', 'Count 5 items'] };
        const raw = {
            '  Settings  ': ' 设置 ',
            'Open {0} now': '打开 {1} 并且 {0}',
            'Run Agent': '运行代理',
            'Count 5 items': '共若干项',
            'Noop': 'Noop',
            'Bad {x}': '太泛了 {x}',
            'Obsolete key': '过期词条'
        };
        const issues = lint(raw, { glossary, catalog });
        const rules = new Set(issues.map((i) => i.rule));
        assert.ok(rules.has('normalize'));
        assert.ok(rules.has('whitespace'));
        assert.ok(rules.has('placeholder'));
        assert.ok(rules.has('glossary'));
        assert.ok(rules.has('number'));
        assert.ok(rules.has('noop'));
        assert.ok(rules.has('generic'));
        assert.ok(rules.has('stale'));

        const fixed = fix({ '  Settings  ': ' 设置 ', 'Settings:': '设置：', 'Noop': 'Noop' }, { glossary, catalog });
        assert.deepEqual(fixed, { Settings: '设置' });

        const todo = missing({ Settings: '设置' }, catalog, ['Run Agent']);
        assert.ok(todo.includes('Open {0} now'));
        assert.ok(!todo.includes('Settings'));
        assert.ok(!todo.includes('Run Agent'));
    });

    it('merges user overrides and applies brandTitle modes', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agzh-store-'));
        const override = path.join(tmpDir, 'messages.json');
        fs.writeFileSync(override, JSON.stringify({ Settings: '偏好设置', Antigravity: '反重力' }));
        try {
            const eng = store.loadMessages({ brandTitle: 'english', overrideFile: override });
            assert.equal(eng.Settings, '偏好设置');
            assert.equal(eng.Antigravity, undefined);

            const legacyHidden = store.loadMessages({ brandTitle: 'hidden', overrideFile: override });
            assert.equal(legacyHidden.Antigravity, undefined);

            const tr = store.loadMessages({ brandTitle: 'translated', overrideFile: override });
            assert.equal(tr.Antigravity, '反重力');

            fs.writeFileSync(override, JSON.stringify({ Antigravity: '' }));
            const blankBrand = store.loadMessages({ brandTitle: 'translated', overrideFile: override });
            assert.equal(blankBrand.Antigravity, undefined);
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('prefers HTTP origin from 2.40.0+ language_server.log and falls back to legacy HTTPS', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agzh-lslog-'));
        try {
            const log240 = path.join(tmpDir, 'ls_240.log');
            fs.writeFileSync(log240, [
                'Language server listening on random port at 55549 for HTTPS (gRPC)',
                'Language server listening on random port at 55550 for HTTP'
            ].join('\n'));
            assert.equal(lsOriginFromLog(log240), 'http://127.0.0.1:55550');

            const log239 = path.join(tmpDir, 'ls_239.log');
            fs.writeFileSync(log239, 'Language server listening on random port at 53717 for HTTPS\n');
            assert.equal(lsOriginFromLog(log239), 'https://127.0.0.1:53717');
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('scans binary text in chunks without splitting boundary strings', () => {
        const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'agzh-bin-'));
        const binFile = path.join(tmpDir, 'fake.bin');
        const payload = Buffer.concat([
            Buffer.alloc(1000, 0x00),
            Buffer.from('BoundaryErrorMessageAcrossChunks', 'utf8'),
            Buffer.alloc(1000, 0x00)
        ]);
        fs.writeFileSync(binFile, payload);
        try {
            const out = binaryText(binFile, 1012);
            assert.ok(out.includes('boundaryerrormessageacrosschunks'));
        } finally {
            fs.rmSync(tmpDir, { recursive: true, force: true });
        }
    });

    it('validates repository locale/messages.json and locale/native.json have zero errors', () => {
        const glossary = store.read('glossary');
        const catalog = store.read('catalog');
        const messages = store.read('messages');
        const msgErrors = lint(messages, { glossary, catalog }).filter((i) => i.level === 'error');
        const noCatalogIssues = lint(messages, { glossary, catalog: { app: null, strings: [] } });
        const nativeErrors = lint(store.read('native'), { glossary }).filter((i) => i.level === 'error');
        assert.deepEqual(msgErrors, []);
        assert.deepEqual(noCatalogIssues.filter((i) => i.level === 'error' || i.rule === 'stale'), []);
        assert.deepEqual(nativeErrors, []);

        const emptyBrand = lint({ Antigravity: '' }, { glossary });
        assert.ok(emptyBrand.some((i) => i.rule === 'empty' && i.level === 'error'));
    });
});
