/** 設定有變動（面板、魔法棒選單都會發）：彼此同步用。 */
export const SETTINGS_EVENT = 'cr:settings';

// 小工具：建立元素（一律用 textContent，第三方擴充資料夾名不會被當成 HTML）。
export function h(tag, props = {}, ...children) {
    const el = document.createElement(tag);
    Object.assign(el, props);
    el.append(...children.filter(c => c !== null && c !== undefined));
    return el;
}

// 掛在 body 上的浮層用：酒館在 <html> 監聽 mousedown／touchstart，點在抽屜外就收起抽屜。
// 只擋這兩個事件往上傳，click 照常運作。
export function keepDrawersOpen(el) {
    for (const type of ['mousedown', 'touchstart']) el.addEventListener(type, e => e.stopPropagation(), { passive: true });
}

export function sourceLabel(key) {
    if (key === 'main') return '正文';
    if (key === 'stscript') return 'STscript 指令（/gen、/genraw）';
    if (key === 'unknown') return '未知來源';
    const [category, ...rest] = key.split(':');
    return `${category === 'builtin' ? '內建擴充' : '擴充'}：${rest.join(':')}`;
}

/** 來源 key 的分類（面板分組、日誌篩選用）。 */
export function categoryOf(key) {
    if (key === 'main' || key === 'stscript' || key === 'unknown') return key;
    return key.startsWith('builtin:') ? 'builtin' : 'third-party';
}

export const CATEGORIES = [
    ['main', '正文'],
    ['stscript', 'STscript 指令'],
    ['builtin', '內建擴充'],
    ['third-party', '第三方擴充'],
    ['unknown', '未知來源'],
];
