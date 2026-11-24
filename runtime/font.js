/**
 * 自定义字体样式注入：支持全局 UI 与代码/终端字体独立或统一配置，并精确复位图标字体。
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

  const rules = [];
  if (activeUi && activeCode && activeUi === activeCode) {
    const safe = escapeCss(activeUi);
    rules.push(`
    /* 全局 UI、Monaco 编辑器、终端与代码块统一应用字体 */
    body, html,
    .monaco-editor, .monaco-editor .view-lines, .monaco-editor .view-line,
    .cm-editor, .cm-editor *,
    .terminal, .terminal *,
    .xterm, .xterm *,
    pre, code, kbd,
    .font-mono, [class*="mtk"] {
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
    /* 编辑器、终端与代码块字体 */
    .monaco-editor, .monaco-editor .view-lines, .monaco-editor .view-line,
    .cm-editor, .cm-editor *,
    .terminal, .terminal *,
    .xterm, .xterm *,
    pre, code, kbd,
    .font-mono, [class*="mtk"] {
      font-family: "${safeCode}", "PingFang SC", -apple-system, BlinkMacSystemFont, monospace !important;
    }`);
    }
  }

  rules.push(`
    /* 精准复位图标字体，杜绝图标变方块或缺失 */
    [class*="codicon"], [class*="codicon"]::before, [class*="codicon"]::after,
    .monaco-editor [class*="codicon"], .monaco-editor [class*="codicon"]::before, .monaco-editor [class*="codicon"]::after,
    [class*="icon-"], [class*="icon-"]::before, [class*="icon-"]::after,
    [class*="material-symbols"], [class*="material-symbols"]::before, [class*="material-symbols"]::after,
    [class*="symbol-icon"], [class*="symbol-icon"]::before, [class*="symbol-icon"]::after,
    [class*="symbolIcon"], [class*="symbolIcon"]::before, [class*="symbolIcon"]::after {
      font-family: revert !important;
    }`);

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
