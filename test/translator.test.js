'use strict';

const { describe, it } = require('node:test');
const assert = require('node:assert/strict');
const { normalize, createTranslator, isPattern } = require('../runtime/translator');

describe('runtime/translator', () => {
    it('normalizes whitespace, smart quotes, and ellipsis', () => {
        assert.equal(normalize('  Don’t  “panic”…  '), 'Don\'t "panic"...');
        assert.equal(normalize(''), '');
        assert.equal(normalize(null), '');
    });

    it('detects pattern syntax accurately', () => {
        assert.equal(isPattern('Show {#n} more'), true);
        assert.equal(isPattern('Open {0} now'), true);
        assert.equal(isPattern('Settings'), false);
    });

    it('matches exact, case-insensitive multi-word, numeric and text patterns', () => {
        const { translate } = createTranslator({
            'Settings': '设置',
            'New Conversation': '新建对话',
            'Show {#count} more': '显示另外 {count} 项',
            'Worktree from {branch}': '基于 {branch} 的工作树',
            'Search conversations with {0} in the top left.': '使用左上角的 {0} 搜索对话。',
            'Antigravity': ''
        });

        assert.equal(translate('Settings'), '设置');
        assert.equal(translate('settings'), null); // single-word stays case-sensitive
        assert.equal(translate('new conversation'), '新建对话'); // multi-word case-insensitive
        assert.equal(translate('Show 12 more'), '显示另外 12 项');
        assert.equal(translate('show 3 more'), '显示另外 3 项'); // sentence-initial lowercase tolerance
        assert.equal(translate('Worktree from main'), '基于 main 的工作树');
        assert.equal(translate('Search conversations with {0} in the top left.'), '使用左上角的 {0} 搜索对话。');
        assert.equal(translate('Antigravity'), '');
    });

    it('handles shortcut suffix, colon suffix, list splitting, and ellipsis truncation', () => {
        const longKey = 'This is a very long informational banner message shown inside settings';
        const { translate } = createTranslator({
            'Settings': '设置',
            'Antigravity': '',
            'Read': '读取',
            'Write': '写入',
            'Execute': '执行',
            [longKey]: '这是一条显示在设置中的超长提示横幅'
        });

        assert.equal(translate('Settings (⌘,)'), '设置 (⌘,)');
        // 空译文（如品牌名隐藏模式）不应拼出孤立快捷键
        assert.equal(translate('Antigravity (⌘K)'), null);
        assert.equal(translate('Settings:'), '设置：');
        assert.equal(translate('Read, Write'), '读取，写入');
        assert.equal(translate('Read and Execute'), '读取和执行');
        assert.equal(translate(`${longKey.slice(0, 36)}...`), '这是一条显示在设置中的超长提示横幅');
    });

    it('picks more specific pattern by literal weight and supports fallback()', () => {
        const { translate, fallback } = createTranslator({
            'Settings': '设置',
            'Settings:': '设置：',
            'Delete {item}': '删除 {item}',
            'Delete {item} permanently': '永久删除 {item}'
        });

        assert.equal(translate('Delete file permanently'), '永久删除 file');
        assert.equal(fallback('Settings:'), '设置：');
        assert.equal(fallback('Settings'), null);
    });
});
