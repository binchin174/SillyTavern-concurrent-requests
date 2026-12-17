// 效益統計：每個來源累計「併發了幾次、誰先出字、避開了多少次拒絕／空回覆／超時」。純邏輯，不碰 ST 與瀏覽器。
// 只存計數（不含任何內容），可以安全地存進設定檔。

/** 失敗原因（race.js 產生的字串）歸類。 */
export function failureKind(reason) {
    const r = String(reason ?? '');
    if (r.startsWith('空回覆')) return 'empty';
    if (r.startsWith('判定為拒絕')) return 'refused';
    if (r.startsWith('超時')) return 'timeout';
    if (/^HTTP \d/.test(r)) return 'http';
    if (r.startsWith('使用者中止')) return 'user';
    return 'network';
}

const KINDS = ['empty', 'refused', 'timeout', 'http', 'network', 'user'];
const MAX_SOURCES = 100;      // 設定檔裡最多留這麼多個來源的統計
const MAX_INDEX = 20;         // 勝出序號最多記到第幾個

const num = v => (Number.isFinite(Number(v)) && Number(v) > 0 ? Math.floor(Number(v)) : 0);
const blank = () => ({ races: 0, won: 0, failed: 0, sent: 0, secTotal: 0, byIndex: {}, avoided: Object.fromEntries(KINDS.map(k => [k, 0])) });

/** 讀進存過的資料：壞掉的、型別不對的欄位一律當 0，不讓設定檔裡的垃圾影響程式。 */
function clean(raw) {
    const out = blank();
    if (!raw || typeof raw !== 'object') return out;
    for (const k of ['races', 'won', 'failed', 'sent']) out[k] = num(raw[k]);
    out.secTotal = Number.isFinite(Number(raw.secTotal)) && Number(raw.secTotal) > 0 ? Number(raw.secTotal) : 0;
    for (const [i, n] of Object.entries(raw.byIndex ?? {})) if (/^\d+$/.test(i) && Number(i) >= 1 && Number(i) <= MAX_INDEX && num(n)) out.byIndex[i] = num(n);
    for (const k of KINDS) out.avoided[k] = num(raw.avoided?.[k]);
    return out;
}

export function createStats(saved) {
    const data = new Map(); // source key -> blank() 形狀
    const listeners = new Set();
    const notify = () => { for (const fn of listeners) { try { fn(); } catch { /* 介面更新失敗不影響統計 */ } } };

    function merge(into, from) {
        for (const k of ['races', 'won', 'failed', 'sent', 'secTotal']) into[k] += from[k];
        for (const [i, n] of Object.entries(from.byIndex)) into.byIndex[i] = (into.byIndex[i] ?? 0) + n;
        for (const k of KINDS) into.avoided[k] += from.avoided[k];
    }

    function load(raw) {
        if (!raw || typeof raw !== 'object') return;
        for (const [key, value] of Object.entries(raw).slice(0, MAX_SOURCES)) {
            if (!data.has(key)) data.set(key, blank());
            merge(data.get(key), clean(value));
        }
        notify();
    }
    load(saved);

    return {
        load,
        /**
         * 一場競賽結束。e：{ outcome: 'won'|'failed', index（勝出者在該輪的序號，從 1 起）, seconds（從發起到結果）,
         * sent（實際送出幾個請求）, reasons（勝出前失敗的請求各自的原因）}。使用者自己中止的競賽不要呼叫。
         */
        add(source, e) {
            if (!data.has(source)) {
                if (data.size >= MAX_SOURCES) return;
                data.set(source, blank());
            }
            const d = data.get(source);
            d.races++;
            d.sent += num(e.sent);
            if (e.outcome === 'won') {
                d.won++;
                d.secTotal += Number(e.seconds) > 0 ? Number(e.seconds) : 0;
                const i = Math.min(MAX_INDEX, Math.max(1, num(e.index) || 1));
                d.byIndex[i] = (d.byIndex[i] ?? 0) + 1;
            } else d.failed++;
            for (const reason of e.reasons ?? []) d.avoided[failureKind(reason)]++;
            notify();
        },
        /** { [source]: {...} }，深拷貝，可直接存進設定檔。 */
        snapshot: () => Object.fromEntries([...data].map(([k, v]) => [k, structuredClone(v)])),
        reset() { data.clear(); notify(); },
        subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    };
}

/** 面板用的文字：一個來源的一行摘要。 */
export function describeStats(d) {
    if (!d.races) return '尚無資料';
    const parts = [`併發 ${d.races} 次`];
    if (d.won) parts.push(`平均 ${(d.secTotal / d.won).toFixed(1)} 秒出字`);
    const idx = Object.entries(d.byIndex).sort((a, b) => Number(a[0]) - Number(b[0])).map(([i, n]) => `第 ${i} 個 ${n} 次`);
    if (idx.length) parts.push(`先出字：${idx.join('、')}`);
    const label = { refused: '拒絕', empty: '空回覆', timeout: '超時', http: 'HTTP 錯誤', network: '連線錯誤' };
    const avoided = Object.entries(label).filter(([k]) => d.avoided[k]).map(([k, t]) => `${d.avoided[k]} 次${t}`);
    if (avoided.length) parts.push(`避開 ${avoided.join('、')}`);
    if (d.failed) parts.push(`全部失敗 ${d.failed} 次`);
    parts.push(`共送出 ${d.sent} 個請求（比單發多 ${Math.max(0, d.sent - d.races)} 個）`);
    return parts.join('；');
}
