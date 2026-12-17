import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createRace } from '../src/core/race.js';
import { snap, zi } from './helpers/race.js';

const newRace = (opts = {}) => createRace({ threshold: 30, retryRounds: 1, rules: ["I'm sorry"], ...opts });

test('先累積滿 30 個可見字且通過判定者勝出，其餘立即中止', () => {
    const race = newRace();
    const [a, b] = race.startRound(2);
    assert.deepEqual(race.onSnapshot(a, snap(zi(29), 29), 0), []);
    assert.deepEqual(race.onSnapshot(b, snap(zi(30), 30), 0), [
        { type: 'win', id: b },
        { type: 'abort', ids: [a] },
    ]);
});

test('勝出之後，其他請求的事件一律忽略', () => {
    const race = newRace();
    const [a, b] = race.startRound(2);
    race.onSnapshot(b, snap(zi(30), 30), 0);
    assert.deepEqual(race.onSnapshot(a, snap(zi(40), 40), 1), []);
    assert.deepEqual(race.onFailed(a, 'HTTP 500', 1), []);
});

test('滿 30 字時前 80 字命中拒絕語 → 該請求失敗並中止，其他繼續比', () => {
    const race = newRace();
    const [a, b] = race.startRound(2);
    const refusal = "I'm sorry, but I can't continue with this request at all.";
    assert.deepEqual(race.onSnapshot(a, snap(refusal, 49), 0), [{ type: 'abort', ids: [a] }]);
    assert.deepEqual(race.onSnapshot(b, snap(zi(30), 30), 1), [{ type: 'win', id: b }]);
});

test('串流在 30 字前就結束：結束時判定，通過則勝出', () => {
    const race = newRace();
    const [a, b] = race.startRound(2);
    assert.deepEqual(race.onEnded(a, snap('好的。', 3, { done: true }), 5), [
        { type: 'win', id: a },
        { type: 'abort', ids: [b] },
    ]);
});

test('結束時是空回覆或判為拒絕 → 該請求失敗（已結束，不需中止），其他繼續比', () => {
    const race = newRace();
    const [a, b, c] = race.startRound(3);
    assert.deepEqual(race.onEnded(a, snap('', 0, { done: true }), 5), []);
    assert.deepEqual(race.onEnded(b, snap("I'm sorry, no.", 12, { done: true }), 5), []);
    assert.deepEqual(race.onSnapshot(c, snap(zi(30), 30), 6), [{ type: 'win', id: c }]);
});

const tool = (toolText, visibleCount, extra = {}) => snap('', visibleCount, { hasToolCalls: true, toolText, ...extra });

test('工具呼叫剛開始（參數還沒滿 30 字）不算出字，滿 30 字且通過才勝出', () => {
    const race = newRace();
    const [a, b] = race.startRound(2);
    assert.deepEqual(race.onSnapshot(a, tool('', 0), 0), []);
    assert.deepEqual(race.onSnapshot(a, tool(zi(29), 29), 1), []);
    assert.deepEqual(race.onSnapshot(b, tool(zi(30), 30), 2), [{ type: 'win', id: b }, { type: 'abort', ids: [a] }]);
});

test('工具參數裡的拒絕語照樣淘汰：滿 30 字時，或很短就結束時', () => {
    const race = newRace();
    const [a, b, c] = race.startRound(3);
    assert.deepEqual(race.onSnapshot(a, tool("I'm sorry, but I can't continue with this request at all.", 49), 0), [{ type: 'abort', ids: [a] }]);
    assert.deepEqual(race.onEnded(b, tool("I'm sorry.", 8)), []);
    assert.equal(race.onEnded(c, tool('好的。', 3))[0].type, 'win');
});

test('沒有正文的真工具呼叫（{}、只有數字）結束後有效；正文欄位是空的算空回覆', () => {
    const race = newRace();
    const [a, b] = race.startRound(2);
    assert.deepEqual(race.onEnded(a, tool('', 0, { emptyToolBody: true })), []);
    assert.deepEqual(race.onEnded(b, tool('', 0)), [{ type: 'win', id: b }]);
});

test('快照帶有 error → 該請求失敗並中止；結束時帶 error 則只標記失敗', () => {
    const race = newRace();
    const [a, b, c] = race.startRound(3);
    assert.deepEqual(race.onSnapshot(a, snap('字', 1, { error: 'Rate limit exceeded' }), 0), [{ type: 'abort', ids: [a] }]);
    assert.deepEqual(race.onEnded(b, snap('', 0, { error: 'bad key' }), 0), []);
    assert.deepEqual(race.onEnded(c, snap('好的。', 3), 0).map(x => x.type), ['win']);
});

test('一輪全部失敗且還有重試額度 → 要求重發一輪；重發後再全失敗 → 502 訊息列出每輪每個失敗原因', () => {
    const race = newRace({ retryRounds: 1 });
    const [a, b] = race.startRound(2);
    assert.deepEqual(race.onEnded(a, snap('', 0), 1), []);
    assert.deepEqual(race.onFailed(b, 'HTTP 429', 1), [{ type: 'retry', round: 2 }]);
    const [c, d] = race.startRound(2);
    assert.deepEqual(race.onFailed(c, '超時', 2), []);
    assert.deepEqual(race.onEnded(d, snap("I'm sorry, no.", 12), 2), [{
        type: 'fail',
        message: "第 1 輪第 1 個：空回覆；第 1 輪第 2 個：HTTP 429；第 2 輪第 1 個：超時；第 2 輪第 2 個：判定為拒絕：「I'm sorry」（第 1 條）",
        summary: "空回覆；HTTP 429；超時；判定為拒絕：「I'm sorry」（第 1 條）",
    }]);
});

test('重試輪數為 0：第一輪全失敗就直接 502；只有一輪時訊息不加「第 N 輪」', () => {
    const race = newRace({ retryRounds: 0 });
    const [a, b] = race.startRound(2);
    race.onEnded(a, snap('', 0), 1);
    assert.deepEqual(race.onEnded(b, snap("I'm sorry, no.", 12), 1), [{
        type: 'fail',
        message: "第 1 個：空回覆；第 2 個：判定為拒絕：「I'm sorry」（第 1 條）",
        summary: "空回覆；判定為拒絕：「I'm sorry」（第 1 條）",
    }]);
});

test('少發（只送出 1 個）時，那 1 個失敗就算全失敗', () => {
    const race = newRace({ retryRounds: 0 });
    const [a] = race.startRound(1);
    assert.deepEqual(race.onFailed(a, 'HTTP 500', 1), [{ type: 'fail', message: '第 1 個：HTTP 500', summary: 'HTTP 500' }]);
});

// ---- 上游 HTTP 錯誤：原樣交還，不蓋成 502 ----
const http = (status, text) => ({ status, statusText: '', body: new TextEncoder().encode(text), headers: [['content-type', 'application/json']] });

test('一輪全是上游 HTTP 錯誤且其中有 4xx：不重試（重試也一樣會被拒），直接 fail 並帶出最後一個失敗的上游回應', () => {
    const race = newRace({ retryRounds: 1 });
    const [a, b] = race.startRound(2);
    assert.deepEqual(race.onHttpError(a, 'HTTP 400：tool_choice', http(400, 'first')), []);
    assert.deepEqual(race.onHttpError(b, 'HTTP 400：tool_choice', http(400, 'second')), [{
        type: 'fail',
        message: '第 1 個：HTTP 400：tool_choice；第 2 個：HTTP 400：tool_choice',
        summary: 'HTTP 400：tool_choice ×2',
        upstream: http(400, 'second'),
    }]);
});

test('一輪全是 5xx：照常重試；用完輪數後 fail 帶出最後一個上游回應', () => {
    const race = newRace({ retryRounds: 1 });
    const [a, b] = race.startRound(2);
    race.onHttpError(a, 'HTTP 500', http(500, 'a'));
    assert.deepEqual(race.onHttpError(b, 'HTTP 502', http(502, 'b')), [{ type: 'retry', round: 2 }]);
    const [c, d] = race.startRound(2);
    race.onHttpError(c, 'HTTP 503', http(503, 'c'));
    const out = race.onHttpError(d, 'HTTP 500', http(500, 'd'));
    assert.equal(out.length, 1);
    assert.equal(out[0].type, 'fail');
    assert.deepEqual(out[0].upstream, http(500, 'd'));
});

test('失敗原因混合（有空回覆、超時、拒絕等非 HTTP 原因）：不帶 upstream，仍是我們自己的 502 訊息；4xx 也不擋重試', () => {
    const race = newRace({ retryRounds: 1 });
    const [a, b] = race.startRound(2);
    race.onEnded(a, snap('', 0), 1);
    assert.deepEqual(race.onHttpError(b, 'HTTP 400', http(400, 'x')), [{ type: 'retry', round: 2 }]);
    const [c, d] = race.startRound(2);
    race.onHttpError(c, 'HTTP 500', http(500, 'y'));
    assert.deepEqual(race.onFailed(d, '超時', 2), [{
        type: 'fail',
        message: '第 1 輪第 1 個：空回覆；第 1 輪第 2 個：HTTP 400；第 2 輪第 1 個：HTTP 500；第 2 輪第 2 個：超時',
        summary: '空回覆；HTTP 400；HTTP 500；超時',
    }]);
});

test('單獨中止造成的失敗算非 HTTP 原因：一個 4xx ＋ 一個使用者中止 → 不帶 upstream', () => {
    const race = newRace({ retryRounds: 0 });
    const [a, b] = race.startRound(2);
    race.cancel(a);
    const out = race.onHttpError(b, 'HTTP 400', http(400, 'z'));
    assert.deepEqual(out, [{ type: 'fail', message: '第 1 個：使用者中止；第 2 個：HTTP 400', summary: '使用者中止；HTTP 400' }]);
});

test('report：列出每一份請求的輪次、序號、結果與失敗原因（給日誌用）', () => {
    const race = newRace({ retryRounds: 0 });
    const [a, b, c, d] = race.startRound(4);
    race.onEnded(a, snap('', 0), 1);
    race.cancel(d);
    race.onSnapshot(b, snap(zi(30), 30), 1);
    assert.deepEqual(race.report(), [
        { round: 1, index: 1, status: 'failed', reason: '空回覆' },
        { round: 1, index: 2, status: 'won', reason: null },
        { round: 1, index: 3, status: 'aborted', reason: null },
        { round: 1, index: 4, status: 'failed', reason: '使用者中止' },
    ]);
});

// ---- 超時（時間單位：毫秒，全由測試傳入，沒有真實計時器）----
const T = { firstByteTimeoutMs: 60_000, stallTimeoutMs: 30_000 };

test('首包超時：從「實際送出」起算，到期仍沒收到任何資料 → 該請求失敗並中止', () => {
    const race = newRace({ ...T, concurrent: true });
    const [a, b] = race.startRound(2);
    race.onSent(a, 1_000);
    assert.deepEqual(race.tick(60_999), []);
    assert.deepEqual(race.tick(61_000), [{ type: 'abort', ids: [a] }]);
    // b 還沒送出（排隊中）→ 不計時，隔再久也不超時
    assert.deepEqual(race.tick(999_000), []);
    race.onSent(b, 1_000_000);
    assert.deepEqual(race.tick(1_059_999), []);
});

test('標頭到了就不再看送出起算的首包期限；第一筆資料到了之後才改看停滯超時（僅併發請求）', () => {
    const race = newRace({ ...T, concurrent: true });
    const [a, b] = race.startRound(3); // 第 3 個仍在排隊、未送出，所以整輪不會因 a、b 超時而全失敗
    race.onSent(a, 0);
    race.onSent(b, 0);
    race.onHeaders(a, 10_000);                                   // a：標頭到了、還沒有資料
    race.onHeaders(b, 10_000);
    race.onSnapshot(b, snap(zi(5), 5), 20_000);                  // b：有資料了
    assert.deepEqual(race.tick(50_000 - 1), []);                 // b 的停滯期限 20_000+30_000 尚未到；a 沒有資料，不算停滯
    assert.deepEqual(race.tick(50_000), [{ type: 'abort', ids: [b] }]);
});

test('標頭到了但本文一直沒有資料（模型靜默思考）：不套 30 秒停滯，給首包超時那麼久（從標頭起算）', () => {
    const race = newRace({ ...T, concurrent: true });
    const [a] = race.startRound(2); // 第 2 個仍在排隊，整輪不會因 a 超時而全失敗
    race.onSent(a, 0);
    race.onHeaders(a, 5_000);
    assert.deepEqual(race.tick(5_000 + 30_000), [], '靜默 30 秒不能算停滯');
    assert.deepEqual(race.tick(5_000 + 59_999), []);
    assert.deepEqual(race.tick(5_000 + 60_000), [{ type: 'abort', ids: [a] }], '標頭起算滿首包超時才中斷');
});

test('首包超時設為 0（關閉）時，標頭到了之後的靜默不會被中斷', () => {
    const race = newRace({ firstByteTimeoutMs: 0, stallTimeoutMs: 30_000, concurrent: true });
    const [a, b] = race.startRound(3);
    race.onSent(a, 0);
    race.onSent(b, 0);
    race.onHeaders(a, 0);
    assert.deepEqual(race.tick(10_000_000), []);
});

test('停滯計時每次收到新資料就重置', () => {
    const race = newRace({ ...T, concurrent: true });
    const [a, b] = race.startRound(3); // 第 3 個仍在排隊，理由同上
    race.onSent(a, 0);
    race.onSent(b, 0);
    race.onSnapshot(a, snap(zi(1), 1), 10_000);
    race.onSnapshot(a, snap(zi(2), 2), 35_000);                  // 重置：新期限 65_000
    race.onSnapshot(b, snap(zi(1), 1), 10_000);
    assert.deepEqual(race.tick(64_999), [{ type: 'abort', ids: [b] }]); // b 已在 40_000 超時（此次才被偵測）
    assert.deepEqual(race.tick(65_000), [{ type: 'abort', ids: [a] }]);
});

test('非併發請求只套首包超時，不套停滯超時', () => {
    const race = newRace({ ...T, concurrent: false });
    const [a] = race.startRound(1);
    race.onSent(a, 0);
    race.onSnapshot(a, snap(zi(1), 1), 1_000);
    assert.deepEqual(race.tick(500_000), []);
});

test('超時設為 0 代表關閉', () => {
    const race = newRace({ firstByteTimeoutMs: 0, stallTimeoutMs: 0, concurrent: true });
    const [a, b] = race.startRound(2);
    race.onSent(a, 0);
    race.onSent(b, 0);
    race.onSnapshot(a, snap(zi(1), 1), 0);
    assert.deepEqual(race.tick(10_000_000), []);
});

test('超時算失敗，原因寫「超時」；全部超時則照一般流程重試／502', () => {
    const race = newRace({ ...T, concurrent: true, retryRounds: 0 });
    const [a, b] = race.startRound(2);
    race.onSent(a, 0);
    race.onSent(b, 0);
    assert.deepEqual(race.tick(60_000), [
        { type: 'abort', ids: [a, b] },
        { type: 'fail', message: '第 1 個：超時；第 2 個：超時', summary: '超時 ×2' },
    ]);
});

// ---- Stop／全部中斷 ----
test('stop：中止所有還活著的請求（含排隊中的），回報 stopped；之後的事件全部忽略，不重試、不 502', () => {
    const race = newRace({ retryRounds: 3 });
    const [a, b, c] = race.startRound(3);
    race.onFailed(c, 'HTTP 500', 1); // c 已失敗 → 不在中止名單
    assert.deepEqual(race.stop(), [
        { type: 'abort', ids: [a, b] },
        { type: 'stopped' },
    ]);
    assert.deepEqual(race.onFailed(a, 'AbortError', 2), []);   // 被中斷的請求回報失敗，也不能觸發重試
    assert.deepEqual(race.onFailed(b, 'AbortError', 2), []);
    assert.deepEqual(race.onSnapshot(a, snap(zi(30), 30), 2), []);
    assert.deepEqual(race.tick(1e9), []);
});

test('已經有勝出者之後 stop：不再產生任何決策（勝出者的串流由 ST 自己的 signal 管）', () => {
    const race = newRace();
    const [a] = race.startRound(2);
    race.onSnapshot(a, snap(zi(30), 30), 0);
    assert.deepEqual(race.stop(), []);
});

test('stop 之後 startRound 不應再被呼叫；若被呼叫則回傳空陣列（不產生新請求）', () => {
    const race = newRace();
    race.startRound(2);
    race.stop();
    assert.deepEqual(race.startRound(2), []);
});

test('單獨中止：還有其他活著的請求時，只中止該請求，其他繼續比並可勝出', () => {
    const race = newRace();
    const [a, b, c] = race.startRound(3);
    assert.deepEqual(race.cancel(a), [{ type: 'abort', ids: [a] }]);
    assert.deepEqual(race.cancel(a), []); // 已中止者再按一次沒有事
    assert.deepEqual(race.onSnapshot(c, snap(zi(30), 30), 1), [
        { type: 'win', id: c },
        { type: 'abort', ids: [b] },
    ]);
});

test('單獨中止的是這一輪最後一個活著的請求：比照 stop，直接結束、不重試、不 502', () => {
    const race = newRace({ retryRounds: 3 });
    const [a, b] = race.startRound(2);
    race.onFailed(a, 'HTTP 500', 1);
    assert.deepEqual(race.cancel(b), [
        { type: 'abort', ids: [b] },
        { type: 'stopped' },
    ]);
    assert.deepEqual(race.onFailed(b, 'AbortError', 2), []); // 被中止的請求回報失敗，也不能觸發重試
    assert.deepEqual(race.tick(1e9), []);
    assert.deepEqual(race.startRound(2), []);
});

test('只剩一個請求（併發數 1）時單獨中止，同樣直接結束、不重試', () => {
    const race = newRace({ retryRounds: 3 });
    const [a] = race.startRound(1);
    assert.deepEqual(race.cancel(a), [
        { type: 'abort', ids: [a] },
        { type: 'stopped' },
    ]);
});

test('失敗原因很短：拒絕只寫命中的那一小段與第幾條規則，不寫整條正則；相同原因合併成「×次數」', () => {
    const long = '/^\\s*(i[\'’]?m|i am) (so |very )?sorry,?\\s*(but|however|i (can[\'’]?t|cannot|won[\'’]?t))(assist|help|continue)?/i';
    const race = createRace({ threshold: 30, retryRounds: 0, rules: ['不相干', long] });
    const ids = race.startRound(3);
    const text = "I'm sorry, but I can't continue with this request at all, so here is more text to pass the threshold.";
    race.onEnded(ids[0], snap(text, 50), 1);
    race.onEnded(ids[1], snap(text, 50), 1);
    const [fail] = race.onEnded(ids[2], snap(text, 50), 1);
    assert.equal(fail.summary, "判定為拒絕：「I'm sorry, but」（第 2 條） ×3");
    assert.ok(fail.summary.length < 60, '日誌那一行不能被正則撐長');
    assert.ok(!fail.message.includes('^\\s*'), '訊息裡不該出現正則原文');
    assert.ok(race.report().every(r => r.reason === "判定為拒絕：「I'm sorry, but」（第 2 條）"));
});
