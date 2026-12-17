// 魔法棒（擴充功能）選單裡的快速開關：不必打開設定面板就能開關併發。
import { h, SETTINGS_EVENT } from './dom.js';
import { resolveConfig } from '../intercept/config.js';

export function createWandToggle({ getSettings, save, doc = document }) {
    const menu = doc.getElementById('extensionsMenu');
    if (!menu || doc.getElementById('cr_wand')) return null;
    const label = h('span');
    const item = h('div', { id: 'cr_wand', className: 'list-group-item flex-container flexGap5', title: '開關併發請求；細節在「擴充功能」的設定面板' },
        h('div', { className: 'fa-solid fa-bolt extensionsMenuExtensionButton' }), label);
    const show = () => {
        const config = resolveConfig(getSettings());
        const main = config.sources.main;
        const detail = main?.enabled && Number(main.count) >= 2 ? `正文 ×${Math.floor(Number(main.count))}` : '正文未併發';
        label.textContent = config.enabled ? `併發請求：開（${detail}）` : '併發請求：關';
        item.classList.toggle('cr_wand_off', !config.enabled);
    };
    item.addEventListener('click', () => {
        getSettings().enabled = !resolveConfig(getSettings()).enabled;
        save();
        doc.dispatchEvent(new Event(SETTINGS_EVENT));
    });
    doc.addEventListener(SETTINGS_EVENT, show);
    show();
    menu.append(item);
    return { refresh: show };
}
