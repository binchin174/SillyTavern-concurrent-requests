// 入口：把 ST 的函式接進攔截層，載入時安裝一次 fetch 包裝。
import { extension_settings } from '../../../extensions.js';
import { getStreamingReply } from '../../../openai.js';
import { extractMessageFromData, saveSettingsDebounced, stopGeneration } from '../../../../script.js';
import { callGenericPopup, POPUP_TYPE } from '../../../popup.js';
import { classifySource } from './src/core/source.js';
import { installFetchWrapper } from './src/intercept/fetch-wrapper.js';
import { createPanel } from './src/ui/panel.js';
import { createBadge } from './src/ui/badge.js';
import { createWandToggle } from './src/ui/wand.js';

const EXT = 'concurrent-requests';
const selfName = decodeURIComponent(new URL(import.meta.url).pathname.split('/').slice(-2, -1)[0] || EXT);

// 有效連線上限：HTTP/1.1 同一來源 6 條；h2／h3 多工，取 20。使用者在設定裡明確指定 limit 時以設定為準。
const proto = performance.getEntriesByType?.('navigation')?.[0]?.nextHopProtocol;
const detectedLimit = proto === 'h2' || proto === 'h3' ? 20 : 6;

const getSettings = () => (extension_settings[EXT] ??= {});
let panel = null;

/** 第一次看到的來源記進設定（預設不併發），使用者才有得勾。 */
function onSource(key) {
    const settings = getSettings();
    if (key === 'main' || settings.sources?.[key]) return;
    settings.sources = { ...settings.sources, [key]: { enabled: false, count: 2 } };
    saveSettingsDebounced();
    panel?.refreshSources();
}

const wrapped = installFetchWrapper({
    win: window,
    onSource,
    getConfig: () => ({ limit: detectedLimit, ...(extension_settings[EXT] ?? {}) }),
    classify: classifySource,
    extractReply: (parsed, state, source) => getStreamingReply(parsed, state, { chatCompletionSource: source, overrideShowThoughts: true }),
    extractText: data => extractMessageFromData(data, 'openai'),
    selfName,
    stopGeneration,
});
console.log(`[${EXT}] fetch wrapper installed`);

// 熱重載時 wrapper 已存在（拿到的是舊的），介面只建一次
jQuery(() => {
    if (document.getElementById('cr_panel') || !wrapped.monitor) return;
    createBadge({ monitor: wrapped.monitor });
    createWandToggle({ getSettings, save: saveSettingsDebounced });
    // 舊版（0.5.x）存過的效益統計與各來源的拒絕偵測開關：功能已移除，把殘留的設定清掉
    const settings = getSettings();
    let dirty = false;
    if ('stats' in settings) { delete settings.stats; dirty = true; }
    for (const s of Object.values(settings.sources ?? {})) if (s && 'refusal' in s) { delete s.refusal; dirty = true; }
    if (dirty) saveSettingsDebounced();
    // 說明用酒館自己的彈窗：它在酒館的「不收起抽屜」白名單裡，按確定不會連帶收起擴充功能列
    const showHelp = (title, text) => {
        const body = document.createElement('div');
        body.className = 'cr_help_popup';
        const head = document.createElement('h3');
        head.textContent = title;
        body.append(head, ...String(text).split('\n').filter(Boolean).map(line => Object.assign(document.createElement('p'), { textContent: line })));
        return callGenericPopup(body, POPUP_TYPE.TEXT, '', { okButton: '確定', allowVerticalScrolling: true });
    };
    const container = document.getElementById('extensions_settings2') ?? document.getElementById('extensions_settings');
    if (container) panel = createPanel({ container, getSettings, save: saveSettingsDebounced, monitor: wrapped.monitor, detectedLimit, protocol: proto, showHelp });
});
