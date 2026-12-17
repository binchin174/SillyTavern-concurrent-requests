import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createStreamReader } from '../src/core/stream.js';
import { loadStreamingReply } from './helpers/st-source.js';
import { sse } from './helpers/sse.js';

const getStreamingReply = loadStreamingReply();
const skip = getStreamingReply ? false : '未設定 ST_DIR，略過與 ST 原始碼的對照測試';

// 以 ST 自己的提取函式為準：show_thoughts 強制開啟，才能把思考內容一併保留
const readerFor = source => createStreamReader({
    extractReply: (p, state) => getStreamingReply(p, state, { chatCompletionSource: source, overrideShowThoughts: true }),
});

const fixtures = {
    claude: {
        events: [
            { type: 'message_start', message: { id: 'm', role: 'assistant', content: [] } },
            { type: 'content_block_delta', index: 0, delta: { type: 'thinking_delta', thinking: '先想' } },
            { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: '夜深了，' } },
            { type: 'content_block_delta', index: 1, delta: { type: 'text_delta', text: '雨還在下。' } },
        ],
        text: '夜深了，雨還在下。', reasoning: '先想',
    },
    makersuite: {
        events: [
            { candidates: [{ content: { parts: [{ text: '先想', thought: true }] } }] },
            { candidates: [{ content: { parts: [{ text: '夜深了，' }] } }] },
            { candidates: [{ content: { parts: [{ text: '雨還在下。' }] } }] },
        ],
        text: '夜深了，雨還在下。', reasoning: '先想',
    },
    deepseek: {
        events: [
            { choices: [{ index: 0, delta: { reasoning_content: '先想' } }] },
            { choices: [{ index: 0, delta: { content: '夜深了，雨還在下。' } }] },
        ],
        text: '夜深了，雨還在下。', reasoning: '先想',
    },
    openrouter: {
        events: [
            { choices: [{ index: 0, delta: { reasoning: '先想' } }] },
            { choices: [{ index: 0, delta: { content: '夜深了，雨還在下。' } }] },
        ],
        text: '夜深了，雨還在下。', reasoning: '先想',
    },
    custom: {
        events: [
            { choices: [{ index: 0, delta: { reasoning_content: '先想' } }] },
            { choices: [{ index: 0, delta: { content: '夜深了，' } }] },
            { choices: [{ index: 0, delta: { content: '雨還在下。' } }] },
        ],
        text: '夜深了，雨還在下。', reasoning: '先想',
    },
    cohere: {
        events: [{ type: 'content-delta', delta: { message: { content: { text: '夜深了，雨還在下。' } } } }],
        text: '夜深了，雨還在下。', reasoning: '',
    },
    openai: {
        events: [{ choices: [{ index: 0, delta: { content: '夜深了，雨還在下。' } }] }],
        text: '夜深了，雨還在下。', reasoning: '',
    },
};

for (const [source, fx] of Object.entries(fixtures)) {
    test(`與 ST 原始碼對照：${source} 的正文與思考內容分離正確`, { skip }, () => {
        const r = readerFor(source);
        r.push(sse(...fx.events));
        const s = r.snapshot();
        assert.equal(s.text, fx.text);
        assert.equal(s.reasoning, fx.reasoning);
        assert.equal(s.visibleCount, 9);
    });
}
