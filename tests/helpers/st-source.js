// 從 ST 原始碼載入真正的 getStreamingReply，作為各家格式的對照基準。
// 用環境變數 ST_DIR 指向 ST 資料夾；沒設定則回傳 null，相關測試會被略過。
import { readFileSync } from 'node:fs';

export function loadStreamingReply(stDir = process.env.ST_DIR) {
    if (!stDir) return null;
    const src = readFileSync(`${stDir}/public/scripts/openai.js`, 'utf8');
    const grab = (startMarker, endMarker) => {
        const a = src.indexOf(startMarker);
        const b = src.indexOf(endMarker, a);
        if (a < 0 || b < 0) throw new Error(`在 openai.js 找不到：${startMarker}`);
        return src.slice(a, b);
    };
    const sources = grab('export const chat_completion_sources', '\n};\n') + '\n};';
    const fn = grab('export function getStreamingReply', '\n}\n') + '\n}';
    const factory = new Function('oai_settings', 'isDataURL', `
        ${sources.replace('export ', '')}
        ${fn.replace('export ', '')}
        return getStreamingReply;`);
    return factory({ chat_completion_source: 'openai', show_thoughts: true }, s => typeof s === 'string' && s.startsWith('data:'));
}
