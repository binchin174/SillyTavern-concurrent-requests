// 串流讀取器：吃 SSE 位元組／文字，吐出累積狀態。純邏輯，不碰 ST／瀏覽器。
import { stripNonContent, visibleLength } from './judge.js';
import { createToolArgs } from './tool-args.js';

/** 通用工具呼叫偵測：涵蓋 ST ToolManager.parseToolCalls 支援的各家格式。 */
export function hasToolCall(p) {
    if (!p || typeof p !== 'object') return false;
    for (const choice of Array.isArray(p.choices) ? p.choices : []) {
        const src = choice?.delta ?? choice?.message;
        if (Array.isArray(src?.tool_calls) && src.tool_calls.length > 0) return true;
        if (src?.function_call) return true;
    }
    if (p.content_block?.type === 'tool_use') return true;
    if (Array.isArray(p.content) && p.content.some(b => b?.type === 'tool_use')) return true; // Claude 非串流
    if (p.type === 'tool-call-start') return true;
    if (p.responseContent?.parts?.some(part => part?.functionCall)) return true; // ST 轉過的 Gemini 非串流
    for (const cand of Array.isArray(p.candidates) ? p.candidates : []) {
        if (cand?.content?.parts?.some(part => part?.functionCall)) return true;
    }
    return false;
}

/** 從單一事件／回應抽出錯誤訊息；不是錯誤則回傳 null。 */
export function errorOf(p) {
    if (p?.quota_error) return 'quota_error（配額不足）';
    if (p?.error) return typeof p.error === 'string' ? p.error : (p.error.message ?? JSON.stringify(p.error));
    const hasPayload = p?.choices || p?.candidates || p?.type || p?.content;
    if (!hasPayload) {
        for (const key of ['message', 'detail']) {
            if (typeof p?.[key] === 'string') return p[key];
        }
    }
    return null;
}

/** 可見字數：正文與工具參數文字各自去掉非正文後相加。 */
const countVisible = (...texts) => texts.reduce((n, t) => n + visibleLength(stripNonContent(t)), 0);

/** 非串流：解析完整回應本文。 */
export function readCompleteResponse(bodyText, { extractText }) {
    let parsed;
    try {
        parsed = JSON.parse(bodyText);
    } catch {
        return { text: '', visibleCount: 0, hasToolCalls: false, error: `回應無法解析：${String(bodyText).slice(0, 80)}` };
    }
    const error = errorOf(parsed);
    const text = error ? '' : (extractText(parsed) ?? '');
    const shown = typeof text === 'string' ? text : '';
    const args = createToolArgs();
    if (!error) args.push(parsed);
    const tool = args.read();
    return {
        text: shown,
        ...tool,
        visibleCount: countVisible(shown, tool.toolText),
        hasToolCalls: error ? false : hasToolCall(parsed),
        error,
    };
}

export function createStreamReader({ extractReply }) {
    const state = { text: '', reasoning: '', images: [], signature: '', toolSignatures: {} };

    let done = false;
    let toolCalls = false;
    const args = createToolArgs();
    let error = null;

    function handleData(data) {
        if (done || error) return;
        if (data === '[DONE]') {
            done = true;
            return;
        }
        let parsed;
        try {
            parsed = JSON.parse(data);
        } catch {
            error = `串流資料無法解析：${data.slice(0, 80)}`;
            return;
        }
        error = errorOf(parsed);
        if (error) return;
        if (hasToolCall(parsed)) toolCalls = true;
        args.push(parsed);
        state.text += extractReply(parsed, state) ?? '';
    }

    const decoder = new TextDecoder('utf-8');
    let buffer = '';

    return {
        /** 餵入位元組／文字；push('') 代表串流已結束，尾端沒有空行收尾的最後一個事件也要處理。 */
        push(chunk) {
            const ending = chunk === '';
            buffer += typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true });
            if (ending) buffer += decoder.decode(); // 沖出解碼器裡被切斷的尾巴
            const events = buffer.split(/\r\n\r\n|\r\r|\n\n/);
            buffer = events.pop(); // 尚未收完的半個事件留到下次
            if (ending && buffer) { events.push(buffer); buffer = ''; }
            for (const event of events) {
                const data = event
                    .split(/\r\n|\n|\r/)
                    .filter(line => line.startsWith('data:'))
                    .map(line => line.replace(/^data: ?/, ''))
                    .join('\n');
                if (data) handleData(data);
            }
        },
        snapshot() {
            const tool = args.read();
            return {
                text: state.text,
                done,
                error,
                hasToolCalls: toolCalls,
                reasoning: state.reasoning,
                ...tool,
                visibleCount: countVisible(state.text, tool.toolText),
            };
        },
    };
}
