// 設定預設值與合併。純函式。
import { DEFAULT_RULES } from '../core/default-rules.js';

export const DEFAULT_CONFIG = {
    enabled: true, // 總開關：關掉時完全不碰任何請求
    threshold: 30,
    retryRounds: 1,
    rules: DEFAULT_RULES,
    firstByteTimeoutMs: 60_000,
    stallTimeoutMs: 30_000,
    staggerMs: 0, // 補發延遲：0＝N 個同時送出；>0＝先送第 1 個，之後每隔這麼久、還沒有勝出者才補發下一個（省錢，代價是慢一點）
    limit: 6, // HTTP/1.1 瀏覽器對同一來源的連線上限；偵測到 h2/h3 時由呼叫端改 20
    debug: false,
    // 各來源（key 見 source.js）：enabled + count。沒列出的來源一律不併發。拒絕偵測一律開啟（0.6.0 起不再有開關）。
    sources: { main: { enabled: true, count: 2 } },
};

export function resolveConfig(raw) {
    const r = raw && typeof raw === 'object' ? raw : {};
    return {
        ...DEFAULT_CONFIG, ...r,
        enabled: r.enabled !== false,
        rules: Array.isArray(r.rules) ? r.rules : DEFAULT_CONFIG.rules,
        sources: { ...DEFAULT_CONFIG.sources, ...(r.sources ?? {}) },
    };
}

export function sourceSetting(config, key) {
    const s = config.sources[key];
    const base = s && s.enabled && Number(s.count) >= 2 ? { enabled: true, count: Math.floor(Number(s.count)) } : { enabled: false, count: 1 };
    return base;
}
