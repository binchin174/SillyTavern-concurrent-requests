// 來源分類：從呼叫堆疊（stack 字串）判斷一個生成請求是誰發的。純邏輯。
// 回傳 { category: 'main'|'stscript'|'builtin'|'third-party'|'unknown', name, key }。

/** 解析 Chrome（at fn (url:l:c)）與 Firefox／Safari（fn@url:l:c）格式。回傳最內層在前的 [{ fn, path }]。 */
function parseFrames(stack) {
    const frames = [];
    for (const line of String(stack ?? '').split('\n')) {
        // 一般是完整網址；經 module proxy 改寫的核心檔（實機：cocktail-plus 的 script.js）只剩 /路徑:行:列
        const url = line.match(/https?:\/\/[^/\s)]+(\/[^\s)?#:]*)/)
            ?? line.match(/(?:\(|@|^\s*at\s+(?:async\s+)?)(\/(?!\/)[^\s)?#:]*)(?:\?[^\s):]*)?:\d+:\d+\)?\s*$/);
        if (!url) continue;
        let fn = null;
        let m = line.match(/^\s*at\s+(?:async\s+)?(?:new\s+)?(.+?)\s+\(/);
        if (m) fn = m[1];
        else if ((m = line.match(/^\s*([^@\s]+)@/))) fn = m[1];
        if (fn) fn = fn.replace(/\/<.*$/, '').split('.').pop();
        frames.push({ fn, path: url[1] });
    }
    return frames;
}

const RAW_FNS = new Set(['generateRaw', 'generateRawData', 'generateQuietPrompt']);
// 正文生成管線。真實堆疊（ST 1.19.1 + Chromium）裡 `Generate` 常因非同步鏈被截斷而不見，
// 一般送出／重新生成／繼續／impersonate 只剩 finishGenerating、sendStreamingRequest 等。
const MAIN_FNS = new Set(['Generate', 'finishGenerating', 'sendGenerationRequest', 'sendStreamingRequest']);
const isSlash = f => /^\/scripts\/slash-commands(\.js$|\/)/.test(f.path);

/** frame 路徑若在擴充資料夾內，回傳 { category, name }；scripts/extensions.js 之類的單一檔案沒有資料夾，不算。 */
function extensionOf(path) {
    const tp = path.match(/^\/scripts\/extensions\/third-party\/([^/]+)\//);
    const bi = tp ? null : path.match(/^\/scripts\/extensions\/([^/]+)\//);
    const raw = (tp ?? bi)?.[1];
    if (raw === undefined) return null;
    let name = raw;
    try { name = decodeURIComponent(raw); } catch { /* 保留原樣 */ }
    return { category: tp ? 'third-party' : 'builtin', name };
}

/** 核心真正呼叫 fetch 的地方：openai.js 的 sendOpenAIRequest，或 custom-request.js（ChatCompletionService）。 */
const isCoreCallSite = f => (f.path === '/scripts/openai.js' && f.fn === 'sendOpenAIRequest') || f.path === '/scripts/custom-request.js';

/**
 * @param {string} stack  new Error().stack
 * @param {{ selfName?: string }} [options] 本擴充的資料夾名（它的 frame 不算來源）
 */
export function classifySource(stack, { selfName = 'concurrent-requests' } = {}) {
    let frames = parseFrames(stack).filter(f => {
        const ext = extensionOf(f.path);
        return !(ext && ext.category === 'third-party' && ext.name === selfName);
    });
    // 核心呼叫點內側的 frame 都是別人包的 fetch（呼叫點直接呼叫 fetch，中間不可能有別的程式），丟掉
    const site = frames.findIndex(isCoreCallSite);
    if (site > 0) frames = frames.slice(site);
    // 最外層的擴充 frame ＝ 發起這條呼叫鏈的擴充
    for (const f of [...frames].reverse()) {
        const ext = extensionOf(f.path);
        if (ext) return { ...ext, key: `${ext.category}:${ext.name}` };
    }
    const hasRaw = frames.some(f => f.path === '/script.js' && RAW_FNS.has(f.fn));
    if (frames.some(isSlash) && hasRaw) return { category: 'stscript', name: null, key: 'stscript' };
    if (!hasRaw && frames.some(f => f.path === '/script.js' && MAIN_FNS.has(f.fn))) {
        return { category: 'main', name: null, key: 'main' };
    }
    return { category: 'unknown', name: null, key: 'unknown' };
}
