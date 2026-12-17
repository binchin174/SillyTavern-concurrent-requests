// fetch 攔截層：薄薄一層，只負責「執行」。所有決策都交給已測試的核心（裁判、額度、來源分類）。
import { createRace } from '../core/race.js';
import { createQuota } from '../core/quota.js';
import { createStreamReader, readCompleteResponse } from '../core/stream.js';
import { resolveConfig, sourceSetting } from './config.js';
import { createMonitor } from './monitor.js';
import { describeRequest } from './describe.js';

export const GENERATE_PATH = '/api/backends/chat-completions/generate';
/** 對已出錯／已中止的串流呼叫 cancel() 會回傳被拒絕的 Promise，沒接住會在主控台噴 Uncaught (in promise) AbortError。 */
const quiet = p => { try { p?.catch?.(() => {}); } catch { /* ignore */ } };
const abortError = () => new DOMException('The user aborted a request.', 'AbortError');

/** body 已被讀完／出錯／被取消的回應不能再用，所以用新 Response 包原位元組；去掉已解碼才有意義的標頭。 */
function cleanHeaders(h) {
    const headers = new Headers(h);
    headers.delete('content-encoding'); headers.delete('content-length');
    return headers;
}

/** 包住回應本文，讓我們知道它何時結束（結束／出錯／被取消各呼叫一次 onEnd）。位元組原樣轉交。 */
function trackBody(resp, onEnd) {
    if (!resp.body) { onEnd(); return resp; }
    const reader = resp.body.getReader();
    const rs = new ReadableStream({
        async pull(c) {
            try {
                const { done, value } = await reader.read();
                if (done) { c.close(); onEnd(); } else c.enqueue(value);
            } catch (err) { c.error(err); onEnd(err); }
        },
        cancel(reason) { quiet(reader.cancel(reason)); onEnd(); },
    });
    return new Response(rs, { status: resp.status, statusText: resp.statusText, headers: cleanHeaders(resp.headers) });
}

const reportLines = (report, wasSent) => report.map(r => {
    const what = r.status === 'won' ? '勝出' : r.status === 'aborted' ? (wasSent(r) ? '被中斷' : '未送出') : r.status === 'failed' ? r.reason : '進行中';
    return `${r.round > 1 ? `第 ${r.round} 輪` : ''}第 ${r.index} 個：${what}`;
});

/**
 * @param {object} deps
 * @param {Window} deps.win
 * @param {() => object} deps.getConfig        每次請求時讀取最新設定
 * @param {(stack: string, o: {selfName: string}) => {category:string, key:string}} deps.classify
 * @param {(parsed: object, state: object, source: string|undefined) => string} deps.extractReply  ST 的 getStreamingReply 包裝
 * @param {(data: object) => string} deps.extractText   ST 的 extractMessageFromData 包裝
 * @param {string} deps.selfName               本擴充資料夾名（它的 frame 不算來源）
 * @param {() => void} [deps.stopGeneration]    ST 的 Stop（「全部中斷」時一併呼叫）
 * @param {(key: string) => void} [deps.onSource]  每次看到一個生成請求的來源（讓設定面板列出它）
 */
export function installFetchWrapper({ win, getConfig, classify, extractReply, extractText, selfName, onSource, stopGeneration, now = () => Date.now() }) {
    if (win.__concurrentRequestsWrapper) return win.__concurrentRequestsWrapper; // 已安裝（模組重複載入時不重複包；別的擴充包在外層也認得出來）
    if (win.fetch.__concurrentRequests) return win.fetch;
    const prevFetch = win.fetch.bind(win);
    let quota = null;
    // 額度是全域共用的，所以「名額輪到誰」的啟動表也必須是全域的（排隊者可能屬於另一場競賽）。
    const launchers = new Map(); // quota ticket -> 啟動函式
    const grant = tickets => { for (const t of tickets) launchers.get(t)?.(); };
    // 使用者在面板改了上限：馬上套用（調高時排隊者立刻遞補），不必等所有請求結束
    const getQuota = limit => {
        if (!quota) quota = createQuota({ limit });
        else if (quota.stats().limit !== limit) grant(quota.setLimit(limit));
        return quota;
    };
    const monitor = createMonitor({
        stats: () => quota?.stats() ?? { running: 0, queued: 0, limit: resolveConfig(getConfig()).limit },
        onAbortAll: stopGeneration,
    });

    function isGenerate(url) {
        try { return new URL(url, win.location.href).pathname === GENERATE_PATH; } catch { return false; }
    }

    function wrapped(input, init) {
        let config, source, setting, body, content;
        try {
            if (typeof input !== 'string' || String(init?.method ?? 'GET').toUpperCase() !== 'POST'
                || !isGenerate(input) || typeof init?.body !== 'string') return prevFetch(input, init);
            config = resolveConfig(getConfig());
            if (!config.enabled) return prevFetch(input, init);
            body = JSON.parse(init.body);
            // 預設只留 10 層；別的擴充多包幾層 fetch 就會把發起者擠掉
            const prevDepth = Error.stackTraceLimit;
            Error.stackTraceLimit = 50;
            const stack = new Error().stack;
            Error.stackTraceLimit = prevDepth;
            source = classify(stack, { selfName });
            onSource?.(source.key);
            setting = sourceSetting(config, source.key);
            if (config.debug) console.log('[concurrent-requests] source =', source.key, setting, stack);
            content = describeRequest(body);
            monitor.noteRequest(source.key, content);
        } catch (e) {
            console.warn('[concurrent-requests] 攔截判斷失敗，退回原始 fetch：', e);
            return prevFetch(input, init);
        }
        // 沒勾併發的來源也登記：才能套首包超時、被「全部中斷」停掉，並出現在徽章與日誌裡
        return setting.enabled ? race(input, init, config, source, setting, body, content) : solo(input, init, config, source, body, content);
    }

    /** 沒併發的單一請求：原樣轉發，只多了追蹤、首包超時與可中止。 */
    function solo(input, init, config, source, body, content) {
        const ext = init.signal;
        if (ext?.aborted) return prevFetch(input, init);
        const q = getQuota(config.limit);
        const ticket = q.hold();
        const controller = new AbortController();
        const startedAt = now();
        const seconds = () => ((now() - startedAt) / 1000).toFixed(1);
        let gotHeaders = false, timedOut = false, finished = false, outcome = '完成';
        const onExt = () => controller.abort(ext.reason);
        ext?.addEventListener('abort', onExt);
        const timer = config.firstByteTimeoutMs > 0
            ? setTimeout(() => { if (!gotHeaders) { timedOut = true; controller.abort(); } }, config.firstByteTimeoutMs) : null;
        const entry = {
            source: source.key,
            items: () => (finished ? [] : [{ id: 0, index: 1, round: 1, chars: 0, solo: true, since: startedAt, state: gotHeaders ? 'running' : 'waiting' }]),
            abort() { controller.abort(); },
            abortAll() { controller.abort(); },
        };
        const finish = () => {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            ext?.removeEventListener('abort', onExt);
            grant(q.release(ticket));
            monitor.record(source.key, `單一請求（未併發）：${outcome}（${seconds()} 秒）`, { count: 1, content, solo: true });
            monitor.remove(entry);
        };
        const describeError = err => (err?.name === 'AbortError' ? '已中止' : err?.message ?? String(err));
        monitor.add(entry);
        return prevFetch(input, { ...init, signal: controller.signal }).then(resp => {
            gotHeaders = true;
            clearTimeout(timer);
            if (!resp.ok) outcome = `HTTP ${resp.status}`;
            monitor.changed();
            return trackBody(resp, err => { if (err) outcome = describeError(err); finish(); });
        }, err => {
            const secs = Math.round(config.firstByteTimeoutMs / 1000);
            outcome = timedOut ? `首包超時（${secs} 秒）` : describeError(err);
            finish();
            throw timedOut ? new DOMException(`首包超時：${secs} 秒內沒有收到回應`, 'TimeoutError') : err;
        });
    }

    function race(input, init, config, source, setting, body, content) {
        const stream = Boolean(body.stream);
        const extSignal = init.signal;
        if (extSignal?.aborted) return Promise.reject(abortError());
        const q = getQuota(config.limit);
        const core = createRace({
            threshold: config.threshold, retryRounds: config.retryRounds, rules: config.rules,
            firstByteTimeoutMs: config.firstByteTimeoutMs, stallTimeoutMs: config.stallTimeoutMs, concurrent: true,
        });

        return new Promise((resolve, reject) => {
            const racers = new Map(); // raceId -> 狀態
            const startedAt = now();
            let round = 0;
            let winnerId = null;
            let settled = false;
            const stagger = config.staggerMs > 0 ? config.staggerMs : 0; // 補發延遲（0＝同時送出）
            let roundStartedAt = 0;
            const timer = setInterval(() => apply(core.tick(now())), 1000);
            const dbg = (...a) => { if (config.debug) console.log('[concurrent-requests]', ...a); };
            const wasSent = r => [...racers.values()].some(x => x.round === r.round && x.index === r.index && x.controller);
            const logExtra = () => ({ count: setting.count, details: reportLines(core.report(), wasSent), content });

            const entry = {
                source: source.key,
                items: () => [...racers.values()].filter(r => !r.dead).map(r => ({
                    id: r.id, index: r.index, round: r.round, chars: r.chars, since: r.sentAt ?? r.createdAt,
                    state: r.id === winnerId ? 'streaming' : !r.controller ? (r.delayTimer ? 'delayed' : 'queued') : r.chunks.length ? 'receiving' : 'waiting',
                    until: r.delayUntil,
                })),
                abort(id) { if (id === winnerId) abortWinner(); else apply(core.cancel(id)); sync(); },
                abortAll() { onExtAbort(); sync(); },
            };
            // 競賽有結果且沒有任何活著的請求，才從清單移除
            function sync() {
                if (settled && [...racers.values()].every(r => r.dead)) monitor.remove(entry);
                else monitor.changed();
            }

            const finish = () => {
                clearInterval(timer);
                for (const r of racers.values()) { clearTimeout(r.delayTimer); r.delayTimer = null; }
                extSignal?.removeEventListener('abort', onExtAbort);
            };
            const settle = (fn, v) => { if (settled) return; settled = true; fn(v); };

            function release(r) {
                launchers.delete(r.ticket);
                grant(q.cancel(r.ticket)); // 排隊中的直接移除；執行中的歸還名額
                sync();
            }

            function startRound() {
                const adm = q.admit({ priority: source.category === 'main' ? 'main' : 'other', want: setting.count });
                const tickets = [...adm.started, ...adm.queued];
                const ids = core.startRound(tickets.length);
                if (ids.length === 0) { tickets.forEach(t => grant(q.cancel(t))); return; } // 已 stop
                round++;
                roundStartedAt = now();
                dbg(`第 ${round} 輪：送出 ${tickets.length} 個（想發 ${setting.count}，額度 ${adm.started.length} 個立即、${adm.queued.length} 個排隊${stagger ? `，每隔 ${stagger / 1000} 秒補發一個` : ''}）`);
                ids.forEach((id, i) => {
                    racers.set(id, { id, index: i + 1, round, ticket: tickets[i], createdAt: now(), sentAt: null, dead: false, chars: 0, chunks: [], streamDone: false, sink: null, controller: null, reader: null, delayTimer: null, delayUntil: null });
                    launchers.set(tickets[i], () => begin(id));
                });
                grant(adm.started);
                sync();
            }

            /** 名額輪到這一份：同時送出模式立刻送；補發模式下第 k 個要等到本輪開始後 (k-1)×間隔（前面還有活著的請求時）。 */
            function begin(id) {
                const r = racers.get(id);
                if (!r || r.dead || r.controller) return;
                const wait = stagger > 0 && r.index > 1 ? roundStartedAt + (r.index - 1) * stagger - now() : 0;
                if (wait > 0 && [...racers.values()].some(x => !x.dead && x.controller)) {
                    r.delayUntil = now() + wait;
                    r.delayTimer = setTimeout(() => { r.delayTimer = null; launch(id); }, wait);
                    sync();
                } else launch(id);
            }

            /** 補發模式：送出去的請求全都失敗了，不必乾等間隔，馬上補發下一個。 */
            function launchIdle() {
                if (settled || winnerId !== null) return;
                const all = [...racers.values()];
                if (all.some(x => !x.dead && x.controller)) return;
                const active = new Set(core.report().filter(x => x.status === 'active').map(x => `${x.round}:${x.index}`));
                const next = all.filter(x => x.delayTimer && !x.dead && active.has(`${x.round}:${x.index}`))
                    .sort((a, b) => a.round - b.round || a.index - b.index)[0];
                if (!next) return;
                dbg(`送出去的請求都失敗了，提早補發第 ${next.round} 輪第 ${next.index} 個`);
                launch(next.id);
            }

            function launch(id) {
                const r = racers.get(id);
                if (!r || r.dead || r.controller) return;
                clearTimeout(r.delayTimer); r.delayTimer = null;
                r.controller = new AbortController();
                r.sentAt = now();
                core.onSent(id, now());
                prevFetch(input, { ...init, signal: r.controller.signal })
                    .then(resp => onResponse(r, resp))
                    .catch(err => onError(r, err));
                sync();
            }

            function kill(r) {
                if (r.dead) return;
                r.dead = true;
                clearTimeout(r.delayTimer); r.delayTimer = null;
                try { r.controller?.abort(); } catch { /* ignore */ }
                quiet(r.reader?.cancel());
                release(r);
            }

            async function onResponse(r, resp) {
                if (r.dead) { quiet(resp.body?.cancel()); return; }
                r.response = resp;
                apply(core.onHeaders(r.id, now()));
                if (!resp.ok) {
                    // 保留原始回應（狀態碼、標頭、本文）：全部失敗且都是 HTTP 錯誤時要原樣還給 ST
                    let bytes = new Uint8Array(0), detail = '';
                    try {
                        bytes = new Uint8Array(await resp.arrayBuffer());
                        detail = JSON.parse(new TextDecoder().decode(bytes))?.error?.message ?? '';
                    } catch { /* 本文讀不到或不是 JSON：照樣算 HTTP 錯誤，只是沒有細節 */ }
                    if (r.dead) return;
                    r.dead = true; release(r);
                    const upstream = { status: resp.status, statusText: resp.statusText, headers: [...resp.headers.entries()], body: bytes };
                    return apply(core.onHttpError(r.id, `HTTP ${resp.status}${detail ? `：${String(detail).slice(0, 80)}` : ''}`, upstream));
                }
                return stream ? readStream(r) : readWhole(r);
            }

            function onError(r, err) {
                if (r.dead) return;
                r.dead = true; release(r);
                if (r.id === winnerId) { try { r.sink?.error(err); } catch { /* ignore */ } return; }
                apply(core.onFailed(r.id, err?.message ?? String(err)));
            }

            async function readStream(r) {
                const sr = createStreamReader({ extractReply: (p, s) => extractReply(p, s, body.chat_completion_source) });
                r.reader = r.response.body.getReader();
                try {
                    for (;;) {
                        const { done, value } = await r.reader.read();
                        if (r.dead) return;
                        if (done) break;
                        if (r.sink) { r.sink.enqueue(value); continue; } // 已勝出：直接轉發，不再留存
                        r.chunks.push(value); // 勝出前的原始位元組，勝出時原樣回放
                        sr.push(value);
                        const snap = sr.snapshot();
                        r.chars = snap.visibleCount;
                        apply(core.onSnapshot(r.id, snap, now()));
                        monitor.changed();
                    }
                } catch (err) { return onError(r, err); }
                if (r.dead) return;
                r.streamDone = true;
                if (r.id === winnerId) { r.sink?.close(); r.dead = true; release(r); finish(); return; }
                sr.push('');
                // 串流已經結束：不論勝負都要歸還名額（短回覆是在這裡才勝出的）。
                // 必須在套用決策之前：這一份若是該輪最後一個失敗者，緊接著的重試輪要看得到完整額度。
                r.dead = true; release(r);
                apply(core.onEnded(r.id, sr.snapshot()));
            }

            async function readWhole(r) {
                try {
                    r.bytes = new Uint8Array(await r.response.arrayBuffer());
                } catch (err) { return onError(r, err); }
                if (r.dead) return;
                const res = readCompleteResponse(new TextDecoder().decode(r.bytes), { extractText });
                r.dead = true; release(r); // 同上：先還名額，重試輪才拿得到完整額度
                apply(core.onEnded(r.id, { ...res, done: true }));
            }

            function onWin(id) {
                winnerId = id;
                clearInterval(timer);
                const r = racers.get(id);
                dbg(`勝出者：第 ${r.round} 輪第 ${r.index} 個（${((now() - startedAt) / 1000).toFixed(1)} 秒）`);
                monitor.record(source.key, `${r.round > 1 ? `第 ${r.round} 輪` : ''}第 ${r.index} 個勝出（${((now() - startedAt) / 1000).toFixed(1)} 秒）`, logExtra());
                const { status, statusText } = r.response;
                if (stream) {
                    const rs = new ReadableStream({
                        start(controller) {
                            r.sink = controller;
                            for (const c of r.chunks) controller.enqueue(c);
                            r.chunks = []; // 已回放完，之後的分塊直接轉發
                            if (r.streamDone) { controller.close(); finish(); }
                        },
                        cancel() { kill(r); finish(); }, // ST 不讀了（例如它自己 abort）：中斷勝出者
                    });
                    settle(resolve, new Response(rs, { status, statusText, headers: cleanHeaders(r.response.headers) }));
                } else {
                    settle(resolve, new Response(r.bytes, { status, statusText, headers: cleanHeaders(r.response.headers) }));
                    finish(); // 非串流的勝出者已完整收完，不必再監聽外部 signal
                }
            }

            function apply(actions) {
                for (const a of actions) {
                    dbg('決策', a.type, a.ids ?? a.id ?? a.message ?? '');
                    if (a.type === 'win') onWin(a.id);
                    else if (a.type === 'abort') a.ids.forEach(id => kill(racers.get(id)));
                    else if (a.type === 'retry') startRound();
                    else if (a.type === 'fail') {
                        finish();
                        if (a.upstream) { // 全是上游 HTTP 錯誤：原樣還給 ST（它與其他擴充靠狀態碼判斷怎麼降級）
                            monitor.record(source.key, `全部失敗（原樣回傳上游 HTTP ${a.upstream.status}）：${a.summary}`, logExtra());
                            settle(resolve, new Response(a.upstream.body, {
                                status: a.upstream.status, statusText: a.upstream.statusText, headers: cleanHeaders(a.upstream.headers),
                            }));
                            continue;
                        }
                        monitor.record(source.key, `全部失敗：${a.summary}`, logExtra());
                        settle(resolve, new Response(JSON.stringify({ error: { message: `所有併發請求都失敗：${a.summary}` } }),
                            { status: 502, headers: { 'content-type': 'application/json' } }));
                    } else if (a.type === 'stopped') {
                        finish();
                        monitor.record(source.key, '已中止', logExtra());
                        settle(reject, abortError());
                    }
                }
                launchIdle();
                if (settled) sync();
            }

            function onExtAbort() {
                if (winnerId === null) return apply(core.stop());
                abortWinner();
            }
            function abortWinner() {
                const r = racers.get(winnerId);
                if (r.dead) return;
                monitor.record(source.key, '輸出中被中止', logExtra());
                try { r.sink?.error(abortError()); } catch { /* ignore */ }
                kill(r); finish();
            }
            extSignal?.addEventListener('abort', onExtAbort);

            monitor.add(entry);
            startRound();
        });
    }

    wrapped.__concurrentRequests = true;
    wrapped.monitor = monitor;
    win.__concurrentRequestsWrapper = wrapped;
    win.fetch = wrapped;
    return wrapped;
}
