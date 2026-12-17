// 測試用：把真正的 fetch 包裝裝在一個假的 window 上，上游由測試手動控制。
import { installFetchWrapper } from '../../src/intercept/fetch-wrapper.js';

const enc = new TextEncoder();
export const delta = text => enc.encode(`data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: text } }] })}\n\n`);
export const flush = () => new Promise(r => setImmediate(r));

export function makeEnv(config = {}) {
    const calls = [];
    let clock = 0;
    const fakeFetch = (url, init) => new Promise((resolve, reject) => {
        const call = { aborted: false, ctl: null };
        call.headers = () => resolve(new Response(new ReadableStream({ start(c) { call.ctl = c; } }), { status: 200 }));
        call.httpError = (status = 500) => resolve(new Response(JSON.stringify({ error: { message: 'upstream ' + status } }), { status, headers: { 'content-type': 'application/json' } }));
        call.networkError = () => reject(new TypeError('Failed to fetch'));
        call.push = bytes => call.ctl.enqueue(bytes);
        call.end = () => call.ctl.close();
        init.signal?.addEventListener('abort', () => {
            call.aborted = true;
            const err = new DOMException('aborted', 'AbortError');
            try { call.ctl?.error(err); } catch { /* 已關閉 */ }
            reject(err);
        });
        calls.push(call);
    });
    const win = { fetch: fakeFetch, location: { href: 'http://127.0.0.1:8000/' } };
    const wrapper = installFetchWrapper({
        win,
        getConfig: () => ({ limit: 6, ...config }),
        classify: () => ({ category: 'main', name: null, key: 'main' }),
        extractReply: p => p?.choices?.[0]?.delta?.content ?? '',
        extractText: () => '',
        selfName: 'concurrent-requests',
        stopGeneration: () => {},
        now: () => clock,
    });
    const generate = signal => win.fetch('/api/backends/chat-completions/generate', {
        method: 'POST', body: JSON.stringify({ stream: true, messages: [] }), signal,
    });
    return {
        calls, generate, monitor: wrapper.monitor,
        advance: async (mock, ms) => { clock += ms; mock.timers.tick(ms); await flush(); },
    };
}
