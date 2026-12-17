import { test } from 'node:test';
import assert from 'node:assert/strict';
import { classifySource } from '../src/core/source.js';
import { at, ff, stack } from './helpers/stack.js';

const OAI = at('sendOpenAIRequest', '/scripts/openai.js');
const SEND = at('sendGenerationRequest', '/script.js', { async: true });
const GEN = at('Generate', '/script.js', { async: true });
const RAWDATA = at('generateRawData', '/script.js', { async: true });
const RAW = at('generateRaw', '/script.js', { async: true });
const QUIET = at('generateQuietPrompt', '/script.js', { async: true });
const SLASH = at('generateCallback', '/scripts/slash-commands.js', { async: true });
const CLICK = at('sendTextareaMessage', '/script.js', { async: true });

const MAIN = { category: 'main', name: null, key: 'main' };
const UNKNOWN = { category: 'unknown', name: null, key: 'unknown' };

test('一般聊天生成（Generate 經 sendGenerationRequest 到 sendOpenAIRequest）→ 正文', () => {
    assert.deepEqual(classifySource(stack(OAI, SEND, GEN, CLICK)), MAIN);
});

test('STscript 的 /gen（slash-commands 經 generateRaw 或 generateQuietPrompt）→ STscript 指令', () => {
    const stscript = { category: 'stscript', name: null, key: 'stscript' };
    assert.deepEqual(classifySource(stack(OAI, RAWDATA, RAW, SLASH, CLICK)), stscript);
    assert.deepEqual(classifySource(stack(OAI, SEND, GEN, QUIET, SLASH, CLICK)), stscript);
});

test('STscript 的 /trigger、/continue 這類直接呼叫 Generate 的指令，本質是正文生成 → 正文', () => {
    const SLASH_TRIGGER = at('triggerGenerationCallback', '/scripts/slash-commands.js', { async: true });
    assert.deepEqual(classifySource(stack(OAI, SEND, GEN, SLASH_TRIGGER, CLICK)), MAIN);
});

test('認不出來的 → 未知來源：空字串、沒有可辨識的 frame、核心自己的 quiet 生成（測試連線等）', () => {
    assert.deepEqual(classifySource(''), UNKNOWN);
    assert.deepEqual(classifySource(undefined), UNKNOWN);
    assert.deepEqual(classifySource(stack('    at <anonymous>:1:1')), UNKNOWN);
    assert.deepEqual(classifySource(stack(OAI, RAWDATA, RAW)), UNKNOWN);
});

// ---- 擴充 ----
const TP = name => `/scripts/extensions/third-party/${name}/index.js`;

test('第三方擴充直接發請求 → 第三方擴充，名稱取資料夾名', () => {
    assert.deepEqual(classifySource(stack(at('callModel', TP('st-npc-life')))), {
        category: 'third-party', name: 'st-npc-life', key: 'third-party:st-npc-life',
    });
});

test('第三方擴充透過核心的 generateRaw／generateQuietPrompt 發請求，仍算該擴充（不算正文、不算 STscript）', () => {
    const expected = { category: 'third-party', name: 'Veridis-Rewrite', key: 'third-party:Veridis-Rewrite' };
    assert.deepEqual(classifySource(stack(OAI, RAWDATA, RAW, at('run', TP('Veridis-Rewrite'), { async: true }))), expected);
    assert.deepEqual(classifySource(stack(OAI, SEND, GEN, QUIET, at('run', TP('Veridis-Rewrite'), { async: true }))), expected);
});

test('內建擴充 → 內建擴充，名稱取資料夾名（scripts/extensions.js 與 shared.js 不是擴充）', () => {
    assert.deepEqual(classifySource(stack(OAI, RAWDATA, RAW, at('summarize', '/scripts/extensions/memory/index.js', { async: true }))), {
        category: 'builtin', name: 'memory', key: 'builtin:memory',
    });
    assert.deepEqual(classifySource(stack(at('x', '/scripts/extensions.js'), at('y', '/scripts/extensions/shared.js'))), UNKNOWN);
});

test('資料夾名稱有 URL 編碼時要解碼', () => {
    assert.deepEqual(classifySource(stack(at('go', TP('My%20Ext')))), {
        category: 'third-party', name: 'My Ext', key: 'third-party:My Ext',
    });
});

test('多個擴充疊在一起：歸給最外層（一開始發起這條呼叫鏈的那個）', () => {
    const s = stack(OAI, at('inner', TP('B-ext'), { async: true }), at('outer', TP('A-ext'), { async: true }));
    assert.equal(classifySource(s).key, 'third-party:A-ext');
});

test('擴充在前、STscript 在後（例如 Quick Reply 執行 /gen）：歸給擴充', () => {
    const s = stack(OAI, RAWDATA, RAW, SLASH, at('exec', '/scripts/extensions/quick-reply/index.js', { async: true }));
    assert.equal(classifySource(s).key, 'builtin:quick-reply');
});

test('Firefox／Safari 格式（fn@url:行:列）也能解析', () => {
    assert.deepEqual(classifySource(['sendOpenAIRequest@' + 'http://127.0.0.1:8000/scripts/openai.js:1:1',
        ff('Generate', '/script.js')].join('\n')), MAIN);
    assert.equal(classifySource(ff('callModel', TP('st-api-switcher'))).key, 'third-party:st-api-switcher');
});

// ---- 包裝 fetch 的 frame ----
const SELF = at('wrappedFetch', TP('concurrent-requests'));
const JSR_WRAP = at('fetch', '/scripts/extensions/third-party/JS-Slash-Runner/dist/index.js');
const CUSTOM_REQ = at('sendRequest', '/scripts/custom-request.js', { async: true });

test('我們自己的擴充 frame 不算來源（資料夾名可指定）', () => {
    assert.deepEqual(classifySource(stack(SELF, OAI, SEND, GEN, CLICK)), MAIN);
    const renamed = at('wrappedFetch', TP('SillyTavern-ConcurrentRequests'));
    assert.deepEqual(classifySource(stack(renamed, OAI, SEND, GEN, CLICK), { selfName: 'SillyTavern-ConcurrentRequests' }), MAIN);
});

test('夾在我們與核心呼叫點（sendOpenAIRequest）之間的其他擴充 frame 是別人包的 fetch，不算來源', () => {
    assert.deepEqual(classifySource(stack(SELF, JSR_WRAP, OAI, SEND, GEN, CLICK)), MAIN);
    const s = stack(SELF, JSR_WRAP, CUSTOM_REQ, at('ask', TP('st-api-vault'), { async: true }));
    assert.equal(classifySource(s).key, 'third-party:st-api-vault'); // 呼叫點是 custom-request.js，真正的發起者在外層
});

test('同一個擴充若在呼叫點的外層，仍算來源（它不是 fetch 包裝，而是發起者）', () => {
    const s = stack(SELF, OAI, SEND, GEN, at('generate', '/scripts/extensions/third-party/JS-Slash-Runner/dist/index.js', { async: true }));
    assert.equal(classifySource(s).key, 'third-party:JS-Slash-Runner');
});

test('沒有核心呼叫點（擴充自己直接呼叫 fetch）：中間有別人的包裝也不影響，歸給最外層的擴充', () => {
    const s = stack(SELF, JSR_WRAP, at('callModel', TP('st-npc-life'), { async: true }));
    assert.equal(classifySource(s).key, 'third-party:st-npc-life');
});

// ---- 以真實 ST 1.19.1 + Chromium 擷取的堆疊為準 ----
const REAL = {
    send: [
        '    at sendOpenAIRequest (http://127.0.0.1:8000/scripts/openai.js:3149:28)',
        '    at async sendStreamingRequest (http://127.0.0.1:8000/script.js:6154:20)',
        '    at async finishGenerating (http://127.0.0.1:8000/script.js:5393:44)',
        '    at async sendTextareaMessage (http://127.0.0.1:8000/script.js:1764:22)',
    ],
    genCmd: [
        '    at sendOpenAIRequest (http://127.0.0.1:8000/scripts/openai.js:3149:28)',
        '    at async sendGenerationRequest (http://127.0.0.1:8000/script.js:6118:20)',
        '    at async finishGenerating (http://127.0.0.1:8000/script.js:5393:44)',
        '    at async generateQuietPrompt (http://127.0.0.1:8000/script.js:5000:12)',
        '    at async SlashCommand.generateCallback [as callback] (http://127.0.0.1:8000/scripts/slash-commands.js:4514:24)',
        '    at async SlashCommandClosure.executeStep (http://127.0.0.1:8000/scripts/slash-commands/SlashCommandClosure.js:800:20)',
    ],
    genrawCmd: [
        '    at sendOpenAIRequest (http://127.0.0.1:8000/scripts/openai.js:3149:28)',
        '    at async generateRawData (http://127.0.0.1:8000/script.js:4077:20)',
        '    at async generateRaw (http://127.0.0.1:8000/script.js:4000:12)',
        '    at async SlashCommand.generateRawCallback [as callback] (http://127.0.0.1:8000/scripts/slash-commands.js:4468:24)',
    ],
    triggerCmd: [ // /trigger、重新生成(swipe)、/impersonate：非同步鏈被截斷，只剩 finishGenerating
        '    at sendOpenAIRequest (http://127.0.0.1:8000/scripts/openai.js:3149:28)',
        '    at async sendStreamingRequest (http://127.0.0.1:8000/script.js:6154:20)',
        '    at async finishGenerating (http://127.0.0.1:8000/script.js:5393:44)',
    ],
    continueCmd: [ // /continue：外層是 slash-commands.js 裡沒有名字的 callback
        '    at sendOpenAIRequest (http://127.0.0.1:8000/scripts/openai.js:3149:28)',
        '    at async sendStreamingRequest (http://127.0.0.1:8000/script.js:6154:20)',
        '    at async finishGenerating (http://127.0.0.1:8000/script.js:5393:44)',
        '    at async http://127.0.0.1:8000/scripts/slash-commands.js:5627:13',
    ],
};
const real = (k, withSelf = true) => stack('    at window.fetch (<anonymous>:6:91)', ...REAL[k]);

test('真實堆疊：一般送出、重新生成、/trigger、/impersonate、/continue 都是正文', () => {
    for (const k of ['send', 'triggerCmd', 'continueCmd']) assert.deepEqual(classifySource(real(k)), MAIN, k);
});

test('真實堆疊：/gen、/genraw 是 STscript 指令', () => {
    for (const k of ['genCmd', 'genrawCmd']) assert.equal(classifySource(real(k)).key, 'stscript', k);
});

// ---- 實機堆疊（2026-12-11，裝了 cocktail-plus）：script.js 的 frame 沒有 origin，只剩根相對路徑 ----
const FIELD_HEAD = [
    'Error',
    '    at wrapped (http://127.0.0.1:8000/scripts/extensions/third-party/concurrent-requests/src/intercept/fetch-wrapper.js:49:27)',
    '    at win.fetch (about:srcdoc:1155:41)',
    '    at interceptor (about:srcdoc:29749:43)',
    '    at forward (https://gcore.jsdelivr.net/gh/AlbusKen/shujuku@naiv2.1.2/index.js:19:171801)',
    '    at wrapper (https://gcore.jsdelivr.net/gh/AlbusKen/shujuku@naiv2.1.2/index.js:19:172370)',
    '    at interceptor (about:srcdoc:29749:43)',
    '    at window.fetch (http://127.0.0.1:8000/scripts/extensions/third-party/vertin-tips/index.js:434:50)',
    '    at about:srcdoc:29687:52',
    '    at runGuarded (about:srcdoc:29667:31)',
    '    at forward (about:srcdoc:29687:24)',
    '    at executeWithCsrfRetry (about:srcdoc:10213:39)',
    '    at handleGeneration (about:srcdoc:28961:30)',
    '    at async sendOpenAIRequest (http://127.0.0.1:8000/scripts/openai.js:3149:22)',
    '    at async sendStreamingRequest (/script.js:6223:20)',
    '    at async finishGenerating (/script.js:5462:44)',
];

test('實機堆疊：一般送出（/script.js 沒有 origin）→ 正文', () => {
    const s = [...FIELD_HEAD,
        '    at async SimpleMutex.sendTextareaMessage [as callback] (/script.js:1833:22)',
        '    at async SimpleMutex.update (http://127.0.0.1:8000/scripts/util/SimpleMutex.js:38:13)',
        '    at async HTMLDivElement.<anonymous> (/script.js:11231:9)',
    ].join('\n');
    assert.deepEqual(classifySource(s), MAIN);
});

test('根相對路徑：STscript、匿名 frame、Firefox 格式、擴充資料夾、帶查詢字串都認得', () => {
    const OAI_FULL = '    at sendOpenAIRequest (http://127.0.0.1:8000/scripts/openai.js:3149:22)';
    const key = (...lines) => classifySource(lines.join('\n')).key;
    assert.equal(key(OAI_FULL,
        '    at async generateRawData (/script.js:4077:20)',
        '    at async /scripts/slash-commands.js:5627:13'), 'stscript');
    assert.equal(key('sendOpenAIRequest@/scripts/openai.js:1:1', '@/script.js?v=2:5462:44', 'finishGenerating@/script.js?v=2:5462:44'), 'main');
    assert.equal(key(OAI_FULL, '    at async run (/scripts/extensions/third-party/Veridis-Rewrite/index.js:1:1)'),
        'third-party:Veridis-Rewrite');
});
