import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createQuota } from '../src/core/quota.js';

test('額度夠：想發幾個就批准幾個，全部立即開始', () => {
    const q = createQuota({ limit: 6 });
    const r = q.admit({ priority: 'main', want: 3 });
    assert.equal(r.started.length, 3);
    assert.deepEqual(r.queued, []);
    assert.deepEqual(q.stats(), { running: 3, queued: 0, limit: 6 });
});

test('額度不夠：少發，只批准剩下的額度，不為多出來的排隊', () => {
    const q = createQuota({ limit: 6 });
    q.admit({ priority: 'main', want: 3 });
    const r = q.admit({ priority: 'other', want: 5 });
    assert.equal(r.started.length, 3);
    assert.deepEqual(r.queued, []);
    assert.deepEqual(q.stats(), { running: 6, queued: 0, limit: 6 });
});

test('額度全滿：至少批准 1 個，這 1 個排隊等待', () => {
    const q = createQuota({ limit: 6 });
    q.admit({ priority: 'main', want: 6 });
    const r = q.admit({ priority: 'other', want: 4 });
    assert.deepEqual(r.started, []);
    assert.equal(r.queued.length, 1);
    assert.deepEqual(q.stats(), { running: 6, queued: 1, limit: 6 });
});

test('釋放一個額度：排隊中的請求遞補開始，並回報哪些開始了', () => {
    const q = createQuota({ limit: 2 });
    const { started } = q.admit({ priority: 'other', want: 2 });
    const { queued } = q.admit({ priority: 'other', want: 1 });
    assert.deepEqual(q.release(started[0]), queued);
    assert.deepEqual(q.stats(), { running: 2, queued: 0, limit: 2 });
});

test('排隊順序：正文優先，其餘先到先服務', () => {
    const q = createQuota({ limit: 1 });
    const { started: [run] } = q.admit({ priority: 'other', want: 1 });
    const [a] = q.admit({ priority: 'other', want: 1 }).queued;
    const [b] = q.admit({ priority: 'other', want: 1 }).queued;
    const [m] = q.admit({ priority: 'main', want: 1 }).queued; // 最後到，但是正文
    assert.deepEqual(q.release(run), [m]);
    assert.deepEqual(q.release(m), [a]);
    assert.deepEqual(q.release(a), [b]);
});

test('釋放不存在或已釋放的 id：沒有任何事，不多給額度', () => {
    const q = createQuota({ limit: 1 });
    const { started: [x] } = q.admit({ priority: 'main', want: 1 });
    assert.deepEqual(q.release(999), []);
    q.release(x);
    assert.deepEqual(q.release(x), []);
    assert.deepEqual(q.stats(), { running: 0, queued: 0, limit: 1 });
});

test('取消排隊中的請求：它從佇列移除，之後永遠不會開始，也不占額度', () => {
    const q = createQuota({ limit: 1 });
    const { started: [run] } = q.admit({ priority: 'other', want: 1 });
    const [x] = q.admit({ priority: 'other', want: 1 }).queued;
    const [y] = q.admit({ priority: 'other', want: 1 }).queued;
    assert.deepEqual(q.cancel(x), []);
    assert.deepEqual(q.stats(), { running: 1, queued: 1, limit: 1 });
    assert.deepEqual(q.release(run), [y]); // 跳過被取消的 x
});

test('取消執行中的請求：等同釋放，排隊者遞補；取消不存在的 id 沒有任何事', () => {
    const q = createQuota({ limit: 1 });
    const { started: [run] } = q.admit({ priority: 'other', want: 1 });
    const [w] = q.admit({ priority: 'main', want: 1 }).queued;
    assert.deepEqual(q.cancel(999), []);
    assert.deepEqual(q.cancel(run), [w]);
    assert.deepEqual(q.stats(), { running: 1, queued: 0, limit: 1 });
});

test('hold：沒併發的單一請求也占一個名額但絕不排隊（可超過上限）；占滿時併發請求少發並排隊，釋放後遞補', () => {
    const q = createQuota({ limit: 2 });
    const h1 = q.hold(), h2 = q.hold(), h3 = q.hold();
    assert.deepEqual(q.stats(), { running: 3, queued: 0, limit: 2 });
    const adm = q.admit({ priority: 'main', want: 2 });
    assert.equal(adm.started.length, 0);
    assert.equal(adm.queued.length, 1);
    assert.deepEqual(q.release(h1), []); // 還有 2 個占著，額度仍是滿的
    assert.deepEqual(q.release(h2), adm.queued);
    assert.deepEqual(q.stats(), { running: 2, queued: 0, limit: 2 });
    assert.deepEqual(q.release(h3), []);
});

test('setLimit：調高時排隊者立刻遞補；調低不中斷執行中的請求，之後釋放也不遞補', () => {
    const q = createQuota({ limit: 1 });
    const a = q.admit({ priority: 'other', want: 1 }).started[0];
    const queued = q.admit({ priority: 'other', want: 2 }).queued;
    assert.equal(queued.length, 1);
    assert.deepEqual(q.setLimit(3), queued, '調高後空位讓排隊者開始');
    assert.deepEqual(q.stats(), { running: 2, queued: 0, limit: 3 });
    assert.deepEqual(q.setLimit(1), [], '調低不動執行中的');
    assert.deepEqual(q.stats(), { running: 2, queued: 0, limit: 1 });
    const more = q.admit({ priority: 'other', want: 1 }).queued;
    assert.deepEqual(q.release(a), [], '仍然超過新上限，不遞補');
    assert.equal(more.length, 1);
});
