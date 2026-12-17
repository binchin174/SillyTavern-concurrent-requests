// 給 UI 看的狀態登記處：進行中的請求、日誌、各來源最近一次的發送內容、中止指令。不做任何決策。
const LOG_MAX = 50;
const SOLO_LOG_MAX = 20;     // 沒併發的單一請求最多佔這麼多筆，頻繁呼叫的擴充才不會把併發紀錄擠光
const CONTENT_KEEP = 10;     // 只有最近這麼多筆保留完整發送內容（每筆可能數百 KB）
const THROTTLE_MS = 100;

/** stats：() => {running, queued, limit}；onAbortAll：全部中斷時先呼叫（例如 ST 的 Stop）。 */
export function createMonitor({ stats, onAbortAll }) {
    const races = new Set();
    const listeners = new Set();
    const contents = new Map(); // source key -> { at, text }（只留最近一次）
    let log = [];
    let nextNo = 0;

    const notify = () => {
        for (const fn of listeners) {
            try { fn(); } catch (e) { console.warn('[concurrent-requests] UI 更新失敗：', e); }
        }
    };
    // 節流：串流時每個分塊都會呼叫 changed()，N 個請求同時串流可達每秒數百次，徽章與面板不必每次都重畫。
    // 第一次立刻通知（徽章要馬上出現），之後 THROTTLE_MS 內的變動合併成視窗結束時的一次補發。
    let timer = null, dirty = false;
    const changed = () => {
        if (timer !== null) { dirty = true; return; }
        notify();
        timer = setTimeout(() => {
            timer = null;
            if (dirty) { dirty = false; changed(); }
        }, THROTTLE_MS);
    };

    return {
        /** race：{ source, items(), abort(id), abortAll() }。回傳編號。 */
        add(race) { race.no = ++nextNo; races.add(race); changed(); return race.no; },
        remove(race) { races.delete(race); changed(); },
        /** extra：{ count（併發數）, details（每份的結果文字陣列）, content（發送內容） } */
        record(source, text, extra = {}) {
            let next = [{ at: Date.now(), source, text, ...extra }, ...log];
            if (extra.solo) { let n = 0; next = next.filter(e => !e.solo || ++n <= SOLO_LOG_MAX); } // 新到舊，留最新的
            next = next.slice(0, LOG_MAX);
            next.forEach((e, i) => { if (i >= CONTENT_KEEP && e.content) { delete e.content; e.contentDropped = true; } });
            log = next;
            changed();
        },
        noteRequest(source, text) { contents.set(source, { at: Date.now(), text }); },
        getContent: source => contents.get(source) ?? null,
        changed,

        snapshot: () => ({
            ...stats(),
            races: [...races].map(r => ({ no: r.no, source: r.source, items: r.items() })),
            log,
        }),
        abort(no, id) { for (const r of races) if (r.no === no) r.abort(id); },
        /** 全部中斷：先呼叫 ST 的 Stop（正文），再中止所有經過我們的請求（含其他擴充發的、沒併發的）。 */
        abortAll() {
            try { onAbortAll?.(); } catch (e) { console.warn('[concurrent-requests] 呼叫 ST 的 Stop 失敗：', e); }
            for (const r of [...races]) r.abortAll();
        },
        clearLog() { log = []; changed(); },
        subscribe(fn) { listeners.add(fn); return () => listeners.delete(fn); },
    };
}
