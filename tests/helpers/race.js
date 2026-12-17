// 測試用：組快照。visibleCount 一律明寫，不讓測試依賴實作的算法。
export const snap = (text, visibleCount, extra = {}) => ({
    text, visibleCount, done: false, error: null, hasToolCalls: false, reasoning: '', ...extra,
});
export const zi = n => '字'.repeat(n); // n 個可見字
