import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStreamReader } from '../src/core/stream.js';
import { sse, oaiDelta, oaiExtract } from './helpers/sse.js';

test('依序餵入 SSE 事件，累積正文與可見字數', () => {
    const r = createStreamReader({ extractReply: oaiExtract });
    r.push(sse(oaiDelta('夜深了，'), oaiDelta('雨還在下。')));
    assert.equal(r.snapshot().text, '夜深了，雨還在下。');
    assert.equal(r.snapshot().visibleCount, 9); // 夜深了，雨還在下。逐字數＝9，標點也算可見字
});

test('事件被切在任意位置（含中文字的位元組中間）也能正確拼回', () => {
    const full = sse(oaiDelta('夜深了，'), oaiDelta('雨還在下。'));
    const bytes = new TextEncoder().encode(full);
    const r = createStreamReader({ extractReply: oaiExtract });
    for (let i = 0; i < bytes.length; i += 7) r.push(bytes.slice(i, i + 7)); // 7 byte 一塊，必然切到中文字中間
    assert.equal(r.snapshot().text, '夜深了，雨還在下。');
});

test('CRLF 換行的 SSE 也能解析', () => {
    const r = createStreamReader({ extractReply: oaiExtract });
    r.push('data: ' + JSON.stringify(oaiDelta('你好')) + '\r\n\r\n');
    assert.equal(r.snapshot().text, '你好');
});

test('[DONE] 標記結束；註解行與 event: 行被忽略；結束後的資料不再累積', () => {
    const r = createStreamReader({ extractReply: oaiExtract });
    r.push(': keep-alive\n\n');
    r.push('event: message\ndata: ' + JSON.stringify(oaiDelta('甲')) + '\n\n');
    assert.equal(r.snapshot().done, false);
    r.push(sse('[DONE]', oaiDelta('乙')));
    assert.equal(r.snapshot().done, true);
    assert.equal(r.snapshot().text, '甲');
});

test('思考內容保留（供勝出後回放），但不計入正文與可見字', () => {
    const r = createStreamReader({ extractReply: oaiExtract });
    r.push(sse(
        { choices: [{ index: 0, delta: { reasoning_content: '先想想使用者要什麼' } }] },
        oaiDelta('好的。'),
    ));
    const s = r.snapshot();
    assert.equal(s.reasoning, '先想想使用者要什麼');
    assert.equal(s.text, '好的。');
    assert.equal(s.visibleCount, 3);
});

const toolCases = {
    'OpenAI 系 delta.tool_calls': { choices: [{ index: 0, delta: { tool_calls: [{ index: 0, id: 'call_1', type: 'function', function: { name: 'f', arguments: '' } }] } }] },
    'OpenAI 舊式 delta.function_call': { choices: [{ index: 0, delta: { function_call: { name: 'f', arguments: '' } } }] },
    'Claude content_block tool_use': { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', id: 'toolu_1', name: 'f', input: {} } },
    'Gemini parts.functionCall': { candidates: [{ content: { parts: [{ functionCall: { name: 'f', args: {} } }] } }] },
    'Cohere tool-call-start': { type: 'tool-call-start', index: 0, delta: { message: { tool_calls: { id: 'x', type: 'function', function: { name: 'f', arguments: '' } } } } },
};
for (const [name, chunk] of Object.entries(toolCases)) {
    test(`偵測到工具呼叫：${name}`, () => {
        const r = createStreamReader({ extractReply: oaiExtract });
        r.push(sse(chunk));
        assert.equal(r.snapshot().hasToolCalls, true);
    });
}

test('一般文字、Claude 文字區塊、空的 tool_calls 陣列都不是工具呼叫', () => {
    const r = createStreamReader({ extractReply: oaiExtract });
    r.push(sse(
        oaiDelta('你好'),
        { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
        { choices: [{ index: 0, delta: { content: 'x', tool_calls: [] } }] },
        { candidates: [{ content: { parts: [{ text: 'hi' }] } }] },
    ));
    assert.equal(r.snapshot().hasToolCalls, false);
});

test('串流中出現 error 事件 → 記錄錯誤原因，之後的資料不再累積', () => {
    const r = createStreamReader({ extractReply: oaiExtract });
    r.push(sse(oaiDelta('甲'), { error: { message: 'Rate limit exceeded', type: 'rate_limit' } }, oaiDelta('乙')));
    const s = r.snapshot();
    assert.equal(s.error, 'Rate limit exceeded');
    assert.equal(s.text, '甲');
});

test('error 為純字串、或頂層 message／detail 為字串（沒有 choices）也算錯誤', () => {
    for (const chunk of [{ error: '上游炸了' }, { message: '上游炸了' }, { detail: '上游炸了' }]) {
        const r = createStreamReader({ extractReply: oaiExtract });
        r.push(sse(chunk));
        assert.equal(r.snapshot().error, '上游炸了');
    }
});

test('Claude 的 message_start（message 為物件）不是錯誤', () => {
    const r = createStreamReader({ extractReply: oaiExtract });
    r.push(sse({ type: 'message_start', message: { id: 'm1', role: 'assistant', content: [] } }));
    assert.equal(r.snapshot().error, null);
});

test('資料行不是合法 JSON → 記為錯誤而不是丟例外', () => {
    const r = createStreamReader({ extractReply: oaiExtract });
    assert.doesNotThrow(() => r.push(sse('<html>502 Bad Gateway</html>')));
    assert.match(r.snapshot().error, /無法解析/);
});

test('串流中的 quota_error（ST 會當成配額錯誤）算錯誤', () => {
    const r = createStreamReader({ extractReply: oaiExtract });
    r.push(sse({ quota_error: true }));
    assert.match(r.snapshot().error, /quota/i);
});

test('串流結束時，最後一個沒有空行收尾的事件也要處理（push("") 代表結束）', () => {
    const r = createStreamReader({ extractReply: oaiExtract });
    r.push(sse(oaiDelta('夜深了，')) + 'data: ' + JSON.stringify(oaiDelta('雨還在下。')) + '\n'); // 上游在最後一個事件後直接斷線
    assert.equal(r.snapshot().text, '夜深了，', '還沒結束前，半個事件不能先算');
    r.push('');
    assert.equal(r.snapshot().text, '夜深了，雨還在下。');
});

test('結束時尾端被切斷的中文位元組不會讓解碼器拋錯', () => {
    const r = createStreamReader({ extractReply: oaiExtract });
    const bytes = new TextEncoder().encode(sse(oaiDelta('夜深了')));
    r.push(bytes.slice(0, bytes.length - 6)); // 斷在事件中間
    assert.doesNotThrow(() => r.push(''));
});

test('可見字數以「字」計：emoji 不會被算成兩個字而提早通過門檻', async () => {
    const reader = createStreamReader({ extractReply: p => p?.choices?.[0]?.delta?.content ?? '' });
    reader.push(`data: ${JSON.stringify({ choices: [{ delta: { content: '😀'.repeat(15) } }] })}\n\n`);
    assert.equal(reader.snapshot().visibleCount, 15);
});
