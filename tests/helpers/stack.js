// 測試用：組 Chrome 格式的 stack 字串（最內層在前）。路徑與函式名稱對照 ST release 1.19.1 原始碼。
const ORIGIN = 'http://127.0.0.1:8000';
export const at = (fn, path, { async = false } = {}) => `    at ${async ? 'async ' : ''}${fn} (${ORIGIN}${path}:10:5)`;
export const stack = (...frames) => ['Error', ...frames].join('\n');
// Firefox／Safari 格式：fn@url:line:col
export const ff = (fn, path) => `${fn}@${ORIGIN}${path}:10:5`;
