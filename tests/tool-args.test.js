import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStreamReader, readCompleteResponse } from '../src/core/stream.js';
import { sse, oaiExtract } from './helpers/sse.js';

const read = (...events) => {
    const r = createStreamReader({ extractReply: oaiExtract });
    r.push(sse(...events));
    const { hasToolCalls, toolText, emptyToolBody, visibleCount } = r.snapshot();
    return { hasToolCalls, toolText, emptyToolBody, visibleCount };
};
const oai = args => ({ choices: [{ index: 0, delta: { tool_calls: [{ index: 0, function: { arguments: args } }] } }] });
const got = (toolText, visibleCount, emptyToolBody = false) => ({ hasToolCalls: true, toolText, emptyToolBody, visibleCount });

test('OpenAI 串流：分段的參數接起來，只取字串值（不算鍵名），解跳脫，未收完也讀得到', () => {
    assert.deepEqual(read(oai('{"resp'), oai('onse":"第一行\\'), oai('n引號\\"和'), oai('\\u4e00尾\\u4e')),
        got('第一行\n引號"和一尾', 9));
});

test('多個字串欄位、陣列、巢狀物件都取值', () => {
    assert.deepEqual(read(oai('{"a":"甲","n":3,"b":["乙",{"c":"丙"}]}')), got('甲\n乙\n丙', 3));
});

test('空正文欄位、斷掉的參數標成 emptyToolBody；{} 與沒有參數不算', () => {
    assert.deepEqual(read(oai('{"response":""}')), got('', 0, true));
    assert.deepEqual(read(oai('{"response":')), got('', 0, true));
    assert.deepEqual(read(oai('{}')), got('', 0));
    assert.deepEqual(read(oai('')), got('', 0));
});

test('Claude、Cohere、Gemini 的串流格式', () => {
    assert.deepEqual(read(
        { type: 'content_block_start', index: 1, content_block: { type: 'tool_use', name: 'f', input: {} } },
        { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '{"content":"哈' } },
        { type: 'content_block_delta', index: 1, delta: { type: 'input_json_delta', partial_json: '囉"}' } }), got('哈囉', 2));
    const cohere = (type, args) => ({ type, index: 0, delta: { message: { tool_calls: { function: { arguments: args } } } } });
    assert.deepEqual(read(cohere('tool-call-start', ''), cohere('tool-call-delta', '{"q":"哈囉"}')), got('哈囉', 2));
    assert.deepEqual(read({ candidates: [{ content: { parts: [{ functionCall: { name: 'f', args: { content: '哈囉' } } }] } }] }), got('哈囉', 2));
});

test('非串流：OpenAI、Claude、Gemini（responseContent）', () => {
    const whole = data => {
        const { hasToolCalls, toolText, emptyToolBody, visibleCount } = readCompleteResponse(JSON.stringify(data), { extractText: () => '' });
        return { hasToolCalls, toolText, emptyToolBody, visibleCount };
    };
    assert.deepEqual(whole({ choices: [{ message: { tool_calls: [{ function: { arguments: '{"response":"哈囉"}' } }] } }] }), got('哈囉', 2));
    assert.deepEqual(whole({ content: [{ type: 'tool_use', input: { content: '哈囉' } }] }), got('哈囉', 2));
    assert.deepEqual(whole({ choices: [{ message: { content: '' } }], responseContent: { parts: [{ functionCall: { args: { content: '哈囉' } } }] } }), got('哈囉', 2));
});
