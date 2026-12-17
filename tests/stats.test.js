import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStats, failureKind, describeStats } from '../src/core/stats.js';

test('失敗原因歸類：空回覆、拒絕、超時、HTTP、使用者中止，其餘算連線錯誤', () => {
    assert.equal(failureKind('空回覆'), 'empty');
    assert.equal(failureKind('判定為拒絕『抱歉』'), 'refused');
    assert.equal(failureKind('超時'), 'timeout');
    assert.equal(failureKind('HTTP 429：rate limit'), 'http');
    assert.equal(failureKind('使用者中止'), 'user');
    assert.equal(failureKind('Failed to fetch'), 'network');
    assert.equal(failureKind(undefined), 'network');
});

test('累計：勝出者序號、平均秒數、避開的失敗、送出份數', () => {
    const s = createStats();
    s.add('main', { outcome: 'won', index: 2, seconds: 3, sent: 2, reasons: ['判定為拒絕『抱歉』'] });
    s.add('main', { outcome: 'won', index: 1, seconds: 5, sent: 2, reasons: [] });
    s.add('main', { outcome: 'failed', sent: 4, reasons: ['超時', '空回覆', '超時', 'HTTP 500'] });
    const d = s.snapshot().main;
    assert.deepEqual(
        { races: d.races, won: d.won, failed: d.failed, sent: d.sent, secTotal: d.secTotal, byIndex: d.byIndex },
        { races: 3, won: 2, failed: 1, sent: 8, secTotal: 8, byIndex: { 1: 1, 2: 1 } },
    );
    assert.deepEqual(d.avoided, { empty: 1, refused: 1, timeout: 2, http: 1, network: 0, user: 0 });
});

test('snapshot 是拷貝；reset 清空；訂閱者每次變動都會被通知', () => {
    const s = createStats();
    let n = 0;
    s.subscribe(() => n++);
    s.add('a', { outcome: 'won', index: 1, seconds: 1, sent: 2, reasons: [] });
    s.snapshot().a.races = 99;
    assert.equal(s.snapshot().a.races, 1);
    s.reset();
    assert.deepEqual(s.snapshot(), {});
    assert.equal(n, 2);
});

test('讀進存過的資料會累加；壞掉的欄位當 0，不拋錯', () => {
    const saved = { main: { races: 5, won: 4, failed: 1, sent: 10, secTotal: 12.5, byIndex: { 1: 3, 2: 1, x: 7, 999: 4 }, avoided: { refused: 2, empty: 'oops' } }, junk: 'zzz', n: null };
    const s = createStats(saved);
    s.add('main', { outcome: 'won', index: 1, seconds: 1.5, sent: 2, reasons: [] });
    const d = s.snapshot().main;
    assert.equal(d.races, 6);
    assert.equal(d.secTotal, 14);
    assert.deepEqual(d.byIndex, { 1: 4, 2: 1 }, '不合法的序號被丟掉');
    assert.deepEqual(d.avoided, { empty: 0, refused: 2, timeout: 0, http: 0, network: 0, user: 0 });
    assert.deepEqual(Object.keys(s.snapshot()).sort(), ['junk', 'main', 'n'], '不是物件的來源資料變成空白紀錄');
    assert.equal(createStats('not an object').snapshot().main, undefined);
});

test('describeStats：沒資料、有資料的文字', () => {
    assert.equal(describeStats({ races: 0 }), '尚無資料');
    const s = createStats();
    s.add('main', { outcome: 'won', index: 2, seconds: 4, sent: 3, reasons: ['空回覆', '判定為拒絕『x』'] });
    const text = describeStats(s.snapshot().main);
    for (const piece of ['併發 1 次', '平均 4.0 秒出字', '第 2 個 1 次', '避開 1 次拒絕、1 次空回覆', '共送出 3 個請求（比單發多 2 個）']) assert.ok(text.includes(piece), piece + ' ← ' + text);
});
