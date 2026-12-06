const fs = require('fs');
const paths = require('./paths');
const { writeFileAtomic } = require('./io');

const DEFAULT_CONFIG = { enabled: true, font: 'JKaiMono', codeFont: null, brandTitle: 'english', engine: 'auto', metrics: true };
const BRAND_TITLE_MODES = ['english', 'translated'];
const ENGINES = ['auto', 'hook', 'cdp'];

function loadConfig(configFile = paths.CONFIG_FILE) {
    let saved = {};
    try {
        const parsed = JSON.parse(fs.readFileSync(configFile, 'utf8'));
        if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) saved = parsed;
    } catch {}
    const config = { ...DEFAULT_CONFIG, ...saved };
    if (!BRAND_TITLE_MODES.includes(config.brandTitle)) config.brandTitle = DEFAULT_CONFIG.brandTitle;
    return config;
}

function saveConfig(patch, configFile = paths.CONFIG_FILE) {
    const next = { ...loadConfig(configFile), ...patch };
    if (!BRAND_TITLE_MODES.includes(next.brandTitle)) next.brandTitle = DEFAULT_CONFIG.brandTitle;
    writeFileAtomic(configFile, JSON.stringify(next, null, 2) + '\n');
    return next;
}

module.exports = { DEFAULT_CONFIG, BRAND_TITLE_MODES, ENGINES, loadConfig, saveConfig };
