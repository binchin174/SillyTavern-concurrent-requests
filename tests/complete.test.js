import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readCompleteResponse } from '../src/core/stream.js';

// 非串流：extractText 由 ST 的 extractMessageFromData 注入；此處用最小 OpenAI 形狀
const extractText = d => d?.choices?.[0]?.message?.content ?? '';

test('非串流：取出完整正文', () => {
    const body = JSON.stringify({ choices: [{ message: { role: 'assistant', content: '夜深了。' } }] });
    const r = readCompleteResponse(body, { extractText });
    assert.deepEqual({ text: r.text, visibleCount: r.visibleCount, hasToolCalls: r.hasToolCalls, error: r.error },
        { text: '夜深了。', visibleCount: 4, hasToolCalls: false, error: null });
});

test('非串流：message.tool_calls 算工具呼叫（即使正文為空）', () => {
    const body = JSON.stringify({ choices: [{ message: { content: null, tool_calls: [{ id: 'c1', type: 'function', function: { name: 'f', arguments: '{}' } }] } }] });
    const r = readCompleteResponse(body, { extractText });
    assert.equal(r.hasToolCalls, true);
    assert.equal(r.text, '');
});

test('非串流：error／quota_error／非 JSON 都回報錯誤而不丟例外', () => {
    assert.equal(readCompleteResponse(JSON.stringify({ error: { message: 'bad key' } }), { extractText }).error, 'bad key');
    assert.match(readCompleteResponse(JSON.stringify({ quota_error: true }), { extractText }).error, /quota/i);
    assert.match(readCompleteResponse('<html>502</html>', { extractText }).error, /無法解析/);
});
