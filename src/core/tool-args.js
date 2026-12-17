// 工具呼叫的參數 → 可判定的正文。抗截斷類預設把整段回覆放在合成工具的字串參數裡。純邏輯。

/** 取出（可能還沒收完的）JSON 裡所有字串「值」，不含鍵名。非 JSON 開頭則整段視為文字。 */
export function stringValues(raw) {
    if (!raw) return [];
    if (!/^\s*[{[]/.test(raw)) return [raw];
    const values = [];
    const stack = []; // '{' 或 '['
    let expectKey = false;
    for (let i = 0; i < raw.length; i++) {
        const c = raw[i];
        if (c === '{') { stack.push(c); expectKey = true; }
        else if (c === '[') { stack.push(c); expectKey = false; }
        else if (c === '}' || c === ']') { stack.pop(); expectKey = false; }
        else if (c === ',') expectKey = stack.at(-1) === '{';
        else if (c === ':') expectKey = false;
        else if (c === '"') {
            let end = i + 1;
            while (end < raw.length && raw[end] !== '"') end += raw[end] === '\\' ? 2 : 1;
            if (!expectKey) values.push(unescapeJson(raw.slice(i + 1, end)));
            i = end;
        }
    }
    return values;
}

const ESCAPES = { n: '\n', t: '\t', r: '\r', b: '\b', f: '\f' };
/** 解 JSON 字串跳脫；結尾收到一半的跳脫丟掉。 */
function unescapeJson(s) {
    return s.replace(/\\(u[0-9a-fA-F]{4}|u[0-9a-fA-F]{0,3}$|.|$)/gs, (_, e) => {
        if (e.length === 5) return String.fromCharCode(parseInt(e.slice(1), 16));
        if (e.startsWith('u')) return '';
        return ESCAPES[e] ?? e;
    });
}

function isJson(raw) {
    try { JSON.parse(raw); return true; } catch { return false; }
}

/**
 * 累積各家格式的工具呼叫參數。push(事件或完整回應)，read() → { toolText, emptyToolBody }。
 * emptyToolBody：有正文欄位但是空的，或參數 JSON 斷掉且沒有任何文字（{}、無參數的真工具不算）。
 */
export function createToolArgs() {
    const calls = new Map(); // key -> 參數字串
    let complete = 0; // 一次給完整物件的格式，每個各自一筆
    const append = (key, part) => { if (typeof part === 'string') calls.set(key, (calls.get(key) ?? '') + part); };
    const whole = obj => { if (obj && typeof obj === 'object') calls.set(`whole:${complete++}`, JSON.stringify(obj)); };

    return {
        push(p) {
            for (const [ci, choice] of (Array.isArray(p?.choices) ? p.choices : []).entries()) {
                const src = choice?.delta ?? choice?.message;
                const key = `${choice?.index ?? ci}`;
                for (const [ti, call] of (Array.isArray(src?.tool_calls) ? src.tool_calls : []).entries()) {
                    append(`${key}:${call?.index ?? ti}`, call?.function?.arguments);
                }
                append(`${key}:legacy`, src?.function_call?.arguments);
            }
            // Claude
            if (p?.delta?.type === 'input_json_delta') append(`block:${p.index ?? 0}`, p.delta.partial_json);
            if (Array.isArray(p?.content)) for (const b of p.content) if (b?.type === 'tool_use') whole(b.input);
            // Cohere
            if (p?.type === 'tool-call-start' || p?.type === 'tool-call-delta') {
                append(`cohere:${p.index ?? 0}`, p.delta?.message?.tool_calls?.function?.arguments);
            }
            // Gemini（串流在 candidates，ST 轉過的非串流在 responseContent）
            const parts = [...(Array.isArray(p?.candidates) ? p.candidates.flatMap(c => c?.content?.parts ?? []) : []),
                ...(p?.responseContent?.parts ?? [])];
            for (const part of parts) whole(part?.functionCall?.args);
        },
        read() {
            const texts = [];
            let emptyToolBody = false;
            for (const raw of calls.values()) {
                const values = stringValues(raw);
                texts.push(...values.filter(v => v.trim()));
                if (raw && (values.length > 0 || !isJson(raw))) emptyToolBody = true;
            }
            return { toolText: texts.join('\n'), emptyToolBody: emptyToolBody && texts.length === 0 };
        },
    };
}
