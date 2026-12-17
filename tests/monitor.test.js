import { test, mock, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import { createMonitor } from '../src/intercept/monitor.js';

afterEach(() => mock.timers.reset());

const setup = () => {
    mock.timers.enable({ apis: ['setTimeout'] });
    const monitor = createMonitor({ stats: () => ({ running: 0, queued: 0, limit: 6 }) });
    let calls = 0;
    monitor.subscribe(() => calls++);
    return { monitor, calls: () => calls };
};

test('第一次變動立刻通知（徽章要馬上出現）', () => {
    const { monitor, calls } = setup();
    monitor.changed();
    assert.equal(calls(), 1);
});

test('短時間內連續的變動合併成一次補發，不是每個串流分塊都重畫', () => {
    const { monitor, calls } = setup();
    monitor.changed();
    for (let i = 0; i < 500; i++) monitor.changed();
    assert.equal(calls(), 1, '節流視窗內不再通知');
    mock.timers.tick(100);
    assert.equal(calls(), 2, '視窗結束後補發一次，畫面才會是最新的');
    mock.timers.tick(1000);
    assert.equal(calls(), 2, '之後沒有新的變動就不再通知');
});

test('節流視窗過後的下一次變動又是立刻通知', () => {
    const { monitor, calls } = setup();
    monitor.changed();
    mock.timers.tick(100);
    monitor.changed();
    assert.equal(calls(), 2);
});

test('add／remove／record 都走同一個節流；snapshot 永遠是最新狀態', () => {
    const { monitor } = setup();
    const race = { source: 'main', items: () => [] };
    monitor.add(race);
    monitor.record('main', '第 1 個勝出');
    assert.equal(monitor.snapshot().races.length, 1);
    assert.equal(monitor.snapshot().log.length, 1, '日誌立刻可讀，不必等通知');
    monitor.remove(race);
    assert.equal(monitor.snapshot().races.length, 0);
});

test('單一請求的紀錄最多 20 筆，不會把併發紀錄擠出 50 筆上限', () => {
    const { monitor } = setup();
    for (let i = 0; i < 5; i++) monitor.record('main', `併發 ${i}`, { count: 2 });
    for (let i = 0; i < 100; i++) monitor.record('third-party:x', `單一 ${i}`, { count: 1, solo: true });
    const log = monitor.snapshot().log;
    assert.equal(log.filter(e => e.solo).length, 20);
    assert.equal(log.filter(e => !e.solo).length, 5, '併發紀錄還在');
    assert.equal(log[0].text, '單一 99', '最新的在最前面');
});

test('只有最近 10 筆保留發送內容，較舊的丟掉並標記', () => {
    const { monitor } = setup();
    for (let i = 0; i < 15; i++) monitor.record('main', `第 ${i} 筆`, { content: `內容 ${i}` });
    const log = monitor.snapshot().log;
    assert.equal(log.length, 15);
    assert.equal(log[0].content, '內容 14');
    assert.equal(log[9].content, '內容 5');
    assert.equal(log[10].content, undefined);
    assert.equal(log[10].contentDropped, true);
});
