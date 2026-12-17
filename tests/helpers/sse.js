// 測試用：組 SSE 文字
export const sse = (...objs) => objs.map(o => `data: ${typeof o === 'string' ? o : JSON.stringify(o)}\n\n`).join('');
export const oaiDelta = (content, extra = {}) => ({ choices: [{ index: 0, delta: { content, ...extra } }] });
// 最小的 OpenAI 形狀提取器（真實提取器的對照測試在後面的 cycle）
export const oaiExtract = (p, state) => {
    state.reasoning += p?.choices?.[0]?.delta?.reasoning_content ?? '';
    return p?.choices?.[0]?.delta?.content ?? '';
};
