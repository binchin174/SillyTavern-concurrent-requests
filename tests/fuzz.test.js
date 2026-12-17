// 隨機情境壓測（固定種子，可重現）：隨機額度／併發數／補發延遲／重試輪／上游行為／使用者中止，
// 跑完要確認沒有請求卡住、名額沒有洩漏、計時器沒有殘留、沒有未處理的 Promise 拒絕。
import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { makeEnv, delta, flush } from './helpers/wrapper-env.js';

afterEach(() => mock.timers.reset());

function rng(seed) {
    return () => {
        seed |= 0; seed = (seed + 0x6D2B79F5) | 0;
        let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}
const LONG = '這是一段足夠長的正常回覆內容用來通過三十個字的門檻測試測試測試測試測試。';
const REFUSAL = "I'm sorry, but I can't help.";

async function scenario(seed) {
    const rand = rng(seed);
    const pick = (a) => a[Math.floor(rand() * a.length)];
    const count = 2 + Math.floor(rand() * 4);
    const cfg = {
        sources: { main: { enabled: true, count } },
        limit: 1 + Math.floor(rand() * 8), retryRounds: Math.floor(rand() * 3),
        staggerMs: pick([0, 0, 1000, 3000, 8000]),
        firstByteTimeoutMs: pick([0, 20_000, 60_000]), stallTimeoutMs: pick([0, 15_000]),
    };
    mock.timers.enable({ apis: ['setInterval', 'setTimeout'] });
    const env = makeEnv(cfg);
    const results = [];
    const bodies = [];
    const waves = 1 + Math.floor(rand() * 3);
    const startAt = Array.from({ length: waves }, () => Math.floor(rand() * 5) * 1000).sort((a, b) => a - b);
    let abortAllAt = rand() < 0.25 ? Math.floor(rand() * 40) * 1000 : -1;
    const plans = new Map(); // call -> { act(t) }
    let launched = 0, t = 0;

    for (let step = 0; step < 400; step++) { // 每步 500 ms，共 200 秒
        while (launched < waves && startAt[launched] <= t) {
            const ac = rand() < 0.15 ? new AbortController() : null;
            const slot = { state: 'pending' };
            results.push(slot);
            env.generate(ac?.signal).then(async r => {
                slot.state = `resolved ${r.status}`;
                bodies.push(r.text().catch(() => '').then(() => { slot.read = true; }));
            }, e => { slot.state = `rejected ${e.name}`; });
            if (ac) setTimeout(() => ac.abort(), 1000 + Math.floor(rand() * 20_000));
            launched++;
        }
        await flush();
        for (const c of env.calls) {
            if (plans.has(c)) continue;
            const kind = pick(['ok', 'ok', 'refuse', 'empty', 'http500', 'http400', 'neterr', 'never']);
            const delay = pick([0, 200, 1500, 5000, 20_000]);
            plans.set(c, { kind, at: t + delay, done: false, gap: pick([0, 500, 3000]) });
        }
        for (const [c, p] of plans) {
            if (p.done || p.at > t || c.aborted) continue;
            p.done = true;
            if (p.kind === 'http500') c.httpError(500);
            else if (p.kind === 'http400') c.httpError(400);
            else if (p.kind === 'neterr') c.networkError();
            else if (p.kind === 'never') { /* 永不回應 */ }
            else {
                c.headers(); await flush();
                const safe = fn => { try { fn(); } catch { /* 包裝層已經中止這個請求，串流關了 */ } };
                if (p.kind === 'ok') { safe(() => c.push(delta(LONG))); setTimeout(() => safe(() => c.end()), 1000 + p.gap); }
                else if (p.kind === 'refuse') { safe(() => c.push(delta(REFUSAL))); safe(() => c.end()); }
                else safe(() => c.end());
            }
        }
        if (abortAllAt >= 0 && t >= abortAllAt) { env.monitor.abortAll(); abortAllAt = -1; }
        await env.advance(mock, 500);
        t += 500;
    }
    // 收尾：還沒結束的一律中斷
    env.monitor.abortAll();
    await flush(); await flush();
    for (let i = 0; i < 5; i++) await env.advance(mock, 1000);
    await Promise.all(bodies);
    await flush();

    const snap = env.monitor.snapshot();
    const label = `seed ${seed} cfg ${JSON.stringify(cfg)}`;
    assert.deepEqual([snap.running, snap.queued, snap.races.length], [0, 0, 0], `名額或項目洩漏：${label}`);
    assert.ok(results.every(r => r.state !== 'pending'), `有請求卡住：${JSON.stringify(results)} ${label}`);
    assert.ok(env.calls.length <= waves * count * (cfg.retryRounds + 1), `送出的請求數超過上限：${env.calls.length} ${label}`);
}

test('隨機情境壓測：150 組（含補發延遲），結束後沒有卡住的請求、名額洩漏或未處理的拒絕', async () => {
    const unhandled = [];
    const on = e => unhandled.push(e);
    process.on('unhandledRejection', on);
    try { for (let seed = 1; seed <= 150; seed++) { await scenario(seed); mock.timers.reset(); } }
    finally { process.off('unhandledRejection', on); }
    assert.deepEqual(unhandled.map(e => e?.message ?? String(e)), []);
});
