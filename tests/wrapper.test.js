// fetch 包裝的整合測試：真正的包裝＋假上游（沒有網路、沒有真實計時器）。
import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, delta, flush } from './helpers/wrapper-env.js';

afterEach(() => mock.timers.reset());

const MAIN = (count, extra = {}) => ({ sources: { main: { enabled: true, count } }, firstByteTimeoutMs: 0, stallTimeoutMs: 0, ...extra });
const REFUSAL = "I'm sorry, but I can't help.";

test('額度吃緊時，重試輪仍然發滿設定的份數（串流結束就先還名額再重試）', async () => {
    const env = makeEnv({ ...MAIN(2), limit: 2, retryRounds: 1 });
    env.generate().catch(() => {});
    await flush();
    assert.equal(env.calls.length, 2);
    for (const c of env.calls.slice(0, 2)) { c.headers(); await flush(); c.push(delta(REFUSAL)); c.end(); await flush(); }
    await flush();
    assert.equal(env.calls.length, 4, '第一輪 2 個＋重試輪 2 個');
    env.monitor.abortAll(); // 收掉第二輪的計時器，測試程序才會結束
    await flush();
});

test('停滯超時不誤殺：標頭到了但模型靜默思考 35 秒，請求仍活著；滿首包超時才中斷', async () => {
    mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
    const env = makeEnv({ ...MAIN(2), firstByteTimeoutMs: 60_000, stallTimeoutMs: 30_000, retryRounds: 0 });
    let result = 'pending';
    env.generate().then(r => { result = `resolved ${r.status}`; }, e => { result = `rejected ${e.name}`; });
    await flush();
    env.calls.forEach(c => c.headers());
    await flush();
    for (let i = 0; i < 35; i++) await env.advance(mock, 1000);
    assert.equal(result, 'pending');
    assert.equal(env.calls.filter(c => c.aborted).length, 0);
    for (let i = 0; i < 30; i++) await env.advance(mock, 1000);
    assert.equal(result, 'resolved 502', '標頭起算滿 60 秒仍沒有資料，全部超時');
});

test('勝出後中斷其他請求時，不會產生未處理的 Promise 拒絕（主控台的 Uncaught (in promise) AbortError）', async () => {
    const unhandled = [];
    const onUnhandled = e => unhandled.push(e);
    process.on('unhandledRejection', onUnhandled);
    try {
        const env = makeEnv(MAIN(3));
        const p = env.generate();
        await flush();
        env.calls.forEach(c => c.headers());
        await flush();
        env.calls[0].push(delta('這是一段足夠長的正常回覆內容用來通過三十個字的門檻測試測試測試測試測試。'));
        const resp = await p;
        await flush(); await flush();
        assert.equal(env.calls.filter(c => c.aborted).length, 2);
        env.calls[0].end();
        await resp.text();
        await flush();
    } finally { process.off('unhandledRejection', onUnhandled); }
    assert.deepEqual(unhandled.map(e => e?.name), []);
});

test('面板改了同時請求上限：不必等請求結束，排隊中的請求立刻開始', async () => {
    const cfg = { ...MAIN(2), limit: 1 };
    const env = makeEnv(cfg);
    env.generate().catch(() => {});
    await flush();
    env.generate().catch(() => {});
    await flush();
    assert.equal(env.calls.length, 1, '上限 1：第一個請求占滿，第二個請求排隊');
    assert.equal(env.monitor.snapshot().queued, 1);
    cfg.limit = 4;
    env.generate().catch(() => {}); // 下一次請求進來讀到新上限，排隊者馬上遞補
    await flush();
    assert.equal(env.monitor.snapshot().queued, 0, '排隊者已開始');
    assert.ok(env.calls.length >= 2);
    assert.equal(env.monitor.snapshot().limit, 4);
    env.monitor.abortAll();
    await flush();
});

const LONG = '這是一段足夠長的正常回覆內容用來通過三十個字的門檻測試測試測試測試測試。';

test('補發延遲：先送第 1 個，之後每隔設定的時間、還沒有勝出者才補發下一個', async () => {
    mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
    const env = makeEnv({ ...MAIN(3), staggerMs: 5000 });
    env.generate().catch(() => {});
    await flush();
    assert.equal(env.calls.length, 1, '一開始只送第 1 個');
    assert.deepEqual(env.monitor.snapshot().races[0].items.map(i => i.state), ['waiting', 'delayed', 'delayed']);
    await env.advance(mock, 4999);
    assert.equal(env.calls.length, 1);
    await env.advance(mock, 1);
    assert.equal(env.calls.length, 2, '滿 5 秒補發第 2 個');
    await env.advance(mock, 5000);
    assert.equal(env.calls.length, 3, '滿 10 秒補發第 3 個');
    env.monitor.abortAll();
    await flush();
});

test('補發延遲：第 1 個先出字就不會再送後面的（省下的請求）', async () => {
    mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
    const env = makeEnv({ ...MAIN(3), staggerMs: 5000 });
    const p = env.generate();
    await flush();
    env.calls[0].headers(); await flush();
    env.calls[0].push(delta(LONG));
    const resp = await p;
    await env.advance(mock, 20_000);
    assert.equal(env.calls.length, 1, '勝出後不再補發');
    const log = env.monitor.snapshot().log[0];
    assert.deepEqual(log.details, ['第 1 個：勝出', '第 2 個：未送出', '第 3 個：未送出']);
    env.calls[0].end();
    await resp.text();
});

test('補發延遲：送出去的請求全都失敗了，馬上補發下一個，不必乾等間隔', async () => {
    mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
    const env = makeEnv({ ...MAIN(2), staggerMs: 30_000, retryRounds: 0 });
    const p = env.generate();
    await flush();
    env.calls[0].headers(); await flush();
    env.calls[0].push(delta(REFUSAL)); env.calls[0].end(); await flush(); await flush();
    assert.equal(env.calls.length, 2, '第 1 個被判拒絕，第 2 個立刻補發（沒有等滿 30 秒）');
    env.calls[1].headers(); await flush();
    env.calls[1].push(delta(LONG));
    const resp = await p;
    assert.equal(resp.status, 200);
    env.calls[1].end();
    await resp.text();
});

test('補發延遲：等待補發的期間按「全部中斷」，之後不會再有請求送出', async () => {
    mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
    const env = makeEnv({ ...MAIN(3), staggerMs: 5000 });
    const p = env.generate().catch(e => e.name);
    await flush();
    env.monitor.abortAll();
    assert.equal(await p, 'AbortError');
    await env.advance(mock, 60_000);
    assert.equal(env.calls.length, 1);
    assert.equal(env.monitor.snapshot().running, 0);
    assert.equal(env.monitor.snapshot().races.length, 0);
});

test('補發延遲 0（預設）：N 個同時送出，行為不變', async () => {
    const env = makeEnv(MAIN(3));
    env.generate().catch(() => {});
    await flush();
    assert.equal(env.calls.length, 3);
    env.monitor.abortAll();
    await flush();
});

test('拒絕偵測一律開啟：舊版設定裡存的 refusal:false 不再有作用', async () => {
    const env = makeEnv({ sources: { main: { enabled: true, count: 2, refusal: false } }, firstByteTimeoutMs: 0, stallTimeoutMs: 0, retryRounds: 0 });
    const p = env.generate();
    await flush();
    env.calls[0].headers(); await flush();
    env.calls[0].push(delta(REFUSAL)); env.calls[0].end(); await flush();
    env.calls[1].headers(); await flush();
    env.calls[1].push(delta('夜深了，米拉把窗簾拉上，聽著遠處傳來的鐘聲慢慢睡去，這是很長的一段正文。'));
    const resp = await p;
    assert.equal(resp.status, 200, '第 1 個的道歉被淘汰，第 2 個勝出');
    assert.deepEqual(env.monitor.snapshot().log[0].details.slice(0, 2), ['第 1 個：判定為拒絕：「I\'m sorry, but」（第 1 條）', '第 2 個：勝出']);
    env.calls[1].end();
    await resp.text();
});

test('全部都是道歉：日誌那一行只寫短原因（×次數），不含整條正則；502 訊息也一樣', async () => {
    const env = makeEnv({ ...MAIN(3), retryRounds: 0 });
    const p = env.generate();
    await flush();
    for (const c of env.calls) { c.headers(); await flush(); c.push(delta(REFUSAL)); c.end(); await flush(); }
    const resp = await p;
    assert.equal(resp.status, 502);
    const entry = env.monitor.snapshot().log[0];
    assert.equal(entry.text, "全部失敗：判定為拒絕：「I'm sorry, but」（第 1 條） ×3");
    assert.ok(entry.text.length < 60);
    assert.ok(!entry.text.includes('^\\s*'));
    const body = await resp.json();
    assert.equal(body.error.message, "所有併發請求都失敗：判定為拒絕：「I'm sorry, but」（第 1 條） ×3");
    assert.equal(entry.details.length, 3, '每一份各自的結果仍在展開的細節裡');
});
