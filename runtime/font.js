/**
 * 自定义字体样式注入：支持全局 UI 与代码/终端字体独立或统一配置，并排除图标字体类避免覆盖。
 * 可用作用域变量：AGZH_FONT（UI 字体名）、AGZH_CODE_FONT（可选，代码/终端字体名）、AGZH_ONTEARDOWN。
 */
(() => {
  const UI_FONT = typeof AGZH_FONT === 'string' && AGZH_FONT && AGZH_FONT.toLowerCase() !== 'none' ? AGZH_FONT : '';
  const CODE_FONT = typeof AGZH_CODE_FONT === 'string'
    ? (AGZH_CODE_FONT && AGZH_CODE_FONT.toLowerCase() !== 'none' ? AGZH_CODE_FONT : '')
    : UI_FONT;

  const escapeCss = (s) => String(s).replace(/["\\\r\n]/g, '\\$&');

  // 字体未安装时不注入，界面保持应用默认的系统字体。
  // 以字体名 + 通用族测宽，与仅通用族时宽度全部相同即视为未安装。
  const checkInstalled = (fontName) => {
    if (!fontName) return false;
    try {
      const ctx = document.createElement('canvas').getContext('2d');
      if (!ctx) return true;
      const sample = 'mmmmmmmmmmlli 汉化字体 0123456789';
      return ['monospace', 'serif', 'sans-serif'].some((base) => {
        ctx.font = `72px ${base}`;
        const width = ctx.measureText(sample).width;
        ctx.font = `72px "${escapeCss(fontName)}", ${base}`;
        return ctx.measureText(sample).width !== width;
      });
    } catch (e) {
      return true;
    }
  };

  const activeUi = checkInstalled(UI_FONT) ? UI_FONT : '';
  const activeCode = CODE_FONT === UI_FONT ? activeUi : (checkInstalled(CODE_FONT) ? CODE_FONT : '');
  if (!activeUi && !activeCode) return;

  const ICON_SELECTORS = [
    '[class*="codicon"]',
    '[class*="icon-"]',
    '[class*="material-symbols"]',
    '[class*="google-symbols"]',
    '[class*="symbol-icon"]',
    '[class*="symbolIcon"]'
  ].join(', ');
  const NOT_ICON = `:not(${ICON_SELECTORS})`;

  const rules = [];
  if (activeUi && activeCode && activeUi === activeCode) {
    const safe = escapeCss(activeUi);
    rules.push(`
    /* 全局 UI、Monaco 编辑器、终端与代码块统一应用字体（排除图标字体类，避免破坏其自身 font-family） */
    body, html,
    .monaco-editor, .monaco-editor .view-lines, .monaco-editor .view-line,
    .cm-editor, .cm-editor *${NOT_ICON},
    .terminal, .terminal *${NOT_ICON},
    .xterm, .xterm *${NOT_ICON},
    pre, code, kbd,
    .font-mono${NOT_ICON}, [class*="mtk"]${NOT_ICON} {
      font-family: "${safe}", "PingFang SC", -apple-system, BlinkMacSystemFont, monospace !important;
    }`);
  } else {
    if (activeUi) {
      const safeUi = escapeCss(activeUi);
      rules.push(`
    /* 全局 UI 字体 */
    body, html {
      font-family: "${safeUi}", "PingFang SC", -apple-system, BlinkMacSystemFont, sans-serif !important;
    }`);
    }
    if (activeCode) {
      const safeCode = escapeCss(activeCode);
      rules.push(`
    /* 编辑器、终端与代码块字体（排除图标字体类，避免破坏其自身 font-family） */
    .monaco-editor, .monaco-editor .view-lines, .monaco-editor .view-line,
    .cm-editor, .cm-editor *${NOT_ICON},
    .terminal, .terminal *${NOT_ICON},
    .xterm, .xterm *${NOT_ICON},
    pre, code, kbd,
    .font-mono${NOT_ICON}, [class*="mtk"]${NOT_ICON} {
      font-family: "${safeCode}", "PingFang SC", -apple-system, BlinkMacSystemFont, monospace !important;
    }`);
    }
  }

  const CSS = rules.join('\n');

  const inject = () => {
    try {
      if (document.getElementById('antigravity-mac-custom-font')) return;
      const target = document.head || document.documentElement;
      if (!target) return;
      const style = document.createElement('style');
      style.id = 'antigravity-mac-custom-font';
      style.textContent = CSS;
      target.appendChild(style);
    } catch (e) {}
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', inject);
  } else {
    inject();
  }
  window.addEventListener('load', inject);
  const timers = [200, 1000].map((ms) => setTimeout(inject, ms));

  if (typeof AGZH_ONTEARDOWN === 'function') {
    AGZH_ONTEARDOWN(() => {
      timers.forEach(clearTimeout);
      document.removeEventListener('DOMContentLoaded', inject);
      window.removeEventListener('load', inject);
      const el = document.getElementById('antigravity-mac-custom-font');
      if (el) el.remove();
    });
  }
})();
