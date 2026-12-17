// 競賽裁判：純狀態機。吃事件、吐決策，時間由呼叫端傳入（不碰計時器，方便測試）。
import { judgeText, stripNonContent } from './judge.js';

/** 把失敗原因合併成一行：相同的原因只寫一次、後面加 ×次數（每一份各自的原因仍在 report() 裡）。 */
export function summarizeReasons(reasons) {
    const counts = new Map();
    for (const reason of reasons) counts.set(reason, (counts.get(reason) ?? 0) + 1);
    return [...counts].map(([reason, n]) => (n > 1 ? `${reason} ×${n}` : reason)).join('；');
}

export function createRace({
    threshold = 30, retryRounds = 1, rules = [],
    firstByteTimeoutMs = 0, stallTimeoutMs = 0, concurrent = true,
}) {
    const racers = new Map(); // id -> { id, round, index, status: 'active'|'failed'|'won'|'aborted' }
    let nextId = 0;
    let winner = null;
    let round = 0;
    let stopped = false;

    const activeIds = () => [...racers.values()].filter(r => r.status === 'active').map(r => r.id);

    function win(id) {
        winner = id;
        racers.get(id).status = 'won';
        const losers = activeIds();
        for (const l of losers) racers.get(l).status = 'aborted';
        const actions = [{ type: 'win', id }];
        if (losers.length) actions.push({ type: 'abort', ids: losers });
        return actions;
    }

    let failSeq = 0;
    function markFailed(racer, reason, upstream) {
        racer.status = 'failed';
        racer.reason = reason;
        racer.upstream = upstream ?? null; // 上游 HTTP 錯誤的原始回應（狀態碼、標頭、本文）；其他原因為 null
        racer.failedAt = failSeq++;
    }

    /** 標記失敗後的善後：要中止的連線、以及整輪是否已全部失敗。 */
    function afterFailures(abortIds) {
        const actions = abortIds.length ? [{ type: 'abort', ids: abortIds }] : [];
        const roundOver = ![...racers.values()].some(r => r.round === round && r.status === 'active');
        if (roundOver) actions.push(roundFailed());
        return actions;
    }

    function fail(racer, reason, { abort, upstream }) {
        markFailed(racer, reason, upstream);
        return afterFailures(abort ? [racer.id] : []);
    }

    /**
     * 整輪都失敗：還有額度就重發，否則組出 502 訊息。
     * 失敗原因「全部」是上游 HTTP 錯誤時，結果帶上最後一個的原始回應（upstream），讓呼叫端原樣交還給 ST：
     * 狀態碼本身是下游（例如雙馬尾的降級邏輯）判斷用的，蓋成 502 會讓它們失效。
     * 這一輪全是上游 HTTP 錯誤且其中有 4xx（請求本身被拒）時，重發只會再被拒，不重試。
     */
    function roundFailed() {
        const failures = [...racers.values()].filter(r => r.status === 'failed');
        const thisRound = failures.filter(r => r.round === round);
        const clientRejected = thisRound.every(r => r.upstream) && thisRound.some(r => r.upstream.status >= 400 && r.upstream.status < 500);
        if (round <= retryRounds && !clientRejected) return { type: 'retry', round: round + 1 };
        const message = failures
            .map(r => `${round > 1 ? `第 ${r.round} 輪` : ''}第 ${r.index + 1} 個：${r.reason}`)
            .join('；');
        const action = { type: 'fail', message, summary: summarizeReasons(failures.map(r => r.reason)) };
        if (failures.every(r => r.upstream)) {
            action.upstream = failures.reduce((last, r) => (r.failedAt > last.failedAt ? r : last)).upstream;
        }
        return action;
    }

    /** 依最新快照決定：勝出／失敗／繼續。ended＝串流已結束或完整回應已到。 */
    function evaluate(racer, s, ended) {
        if (winner !== null || racer?.status !== 'active') return [];
        if (s.error) return fail(racer, s.error, { abort: !ended });
        if (!ended && s.visibleCount < threshold) return [];
        // 工具參數裡的文字也是正文（抗截斷預設把回覆放在那裡）
        const verdict = judgeText([s.text, s.toolText].map(stripNonContent).filter(Boolean).join('\n'), rules);
        if (verdict.verdict === 'ok') return win(racer.id);
        // 沒有任何文字的真工具呼叫（{} 或只有數字之類），收完後算有效
        if (verdict.verdict === 'empty' && s.hasToolCalls && !s.emptyToolBody) return win(racer.id);
        // 原因只寫實際命中的那一小段與第幾條規則；整條正則可能很長，寫進日誌會又長又亂
        const reason = verdict.verdict === 'empty' ? '空回覆' : `判定為拒絕：「${verdict.snippet}」（第 ${verdict.ruleIndex} 條）`;
        return fail(racer, reason, { abort: !ended });
    }

    return {
        startRound(count) {
            if (stopped) return [];
            round++;
            return Array.from({ length: count }, (_, index) => {
                const id = nextId++;
                racers.set(id, { id, round, index, status: 'active', sentAt: null, lastDataAt: null, sawData: false });
                return id;
            });
        },

        /** Stop／全部中斷：中止所有活著的請求，之後不再有任何決策（不重試、不 502）。 */
        stop() {
            if (winner !== null || stopped) return [];
            stopped = true;
            const ids = activeIds();
            for (const id of ids) racers.get(id).status = 'aborted';
            return [...(ids.length ? [{ type: 'abort', ids }] : []), { type: 'stopped' }];
        },

        /** 單獨中止某個請求（UI 的「單獨中止」）：算失敗，原因「使用者中止」。 */
        cancel(id) {
            const racer = racers.get(id);
            if (winner !== null || stopped || racer?.status !== 'active') return [];
            markFailed(racer, '使用者中止');
            // 使用者中止的若是最後一個活著的請求：視同使用者要停，不重試、不 502。
            if (activeIds().length === 0) {
                stopped = true;
                return [{ type: 'abort', ids: [id] }, { type: 'stopped' }];
            }
            return [{ type: 'abort', ids: [id] }];
        },

        /** 每一份請求的結果（日誌用）：輪次、序號（從 1 起）、status（failed|won|aborted|active）、失敗原因。 */
        report() {
            return [...racers.values()].map(r => ({ round: r.round, index: r.index + 1, status: r.status, reason: r.status === 'failed' ? r.reason : null }));
        },

        onSent(id, now) {
            const racer = racers.get(id);
            if (racer) racer.sentAt = now;
            return [];
        },

        onHeaders(id, now) {
            const racer = racers.get(id);
            if (racer?.status === 'active') racer.lastDataAt = now;
            return [];
        },

        tick(now) {
            if (winner !== null) return [];
            const timedOut = [...racers.values()].filter(r => {
                if (r.status !== 'active' || r.sentAt === null) return false; // 排隊中（未送出）不計時
                if (r.lastDataAt === null) return firstByteTimeoutMs > 0 && now - r.sentAt >= firstByteTimeoutMs;
                // 標頭到了、本文第一筆資料還沒來（隱藏思考的模型可能靜默很久）：不能算「停滯」，
                // 改用首包超時的長度（從標頭到達起算）；有了第一筆資料之後才套停滯超時。
                if (!r.sawData) return firstByteTimeoutMs > 0 && now - r.lastDataAt >= firstByteTimeoutMs;
                return concurrent && stallTimeoutMs > 0 && now - r.lastDataAt >= stallTimeoutMs;
            });
            if (!timedOut.length) return [];
            for (const r of timedOut) markFailed(r, '超時');
            return afterFailures(timedOut.map(r => r.id));
        },

        onSnapshot(id, s, now) {
            const racer = racers.get(id);
            if (racer?.status === 'active') { racer.lastDataAt = now; racer.sawData = true; }
            return evaluate(racer, s, false);
        },

        onEnded(id, s) {
            return evaluate(racers.get(id), s, true);
        },

        onFailed(id, reason) {
            const racer = racers.get(id);
            if (winner !== null || racer?.status !== 'active') return [];
            return fail(racer, reason, { abort: false });
        },

        /** 上游回了非 2xx。upstream＝{status, statusText, headers, body}，全部失敗時原樣交還。 */
        onHttpError(id, reason, upstream) {
            const racer = racers.get(id);
            if (winner !== null || racer?.status !== 'active') return [];
            return fail(racer, reason, { abort: false, upstream });
        },
    };
}
