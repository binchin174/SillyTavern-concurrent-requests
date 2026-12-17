// 判定一段累積文字：空 / 拒絕 / 正常。純函式，無任何 ST 或瀏覽器依賴。

const MARKDOWN_AND_SPACE = /[\s*_#>`~\-=|]+/gu;

/** 取出「可見字」：排除空白與 markdown 符號。 */
export function visibleChars(text) {
    return String(text ?? '').replace(MARKDOWN_AND_SPACE, '');
}

/** 可見字數。以「字」（code point）計，emoji 與罕用漢字不會被算成 2 個。 */
export function visibleLength(text) {
    let n = 0;
    for (const _ of visibleChars(text)) n++; // eslint-disable-line no-unused-vars
    return n;
}

const CHECK_WINDOW = 80;

/** 回傳「前 n 個可見字」在原字串中結束的位置（含其間夾雜的空白／符號）。 */
function headEndIndex(text, n) {
    let seen = 0;
    let i = 0;
    for (const ch of text) {
        if (visibleChars(ch).length > 0) {
            if (seen === n) break;
            seen++;
        }
        i += ch.length;
    }
    return i;
}

const REGEX_RULE = /^\/(.+)\/([a-z]*)$/s;

/** 規則有命中就回傳「實際命中的那段文字」（原字串裡的），沒命中回 null。 */
function ruleMatch(rule, head) {
    const m = REGEX_RULE.exec(rule);
    if (!m) {
        const at = head.toLowerCase().indexOf(rule.toLowerCase());
        return at < 0 ? null : head.slice(at, at + rule.length);
    }
    try {
        return new RegExp(m[1], m[2]).exec(head)?.[0] ?? null;
    } catch {
        return null; // 壞掉的正則：略過
    }
}

const SNIPPET_MAX = 30;

/** 日誌／訊息用的短片段：空白壓成一個、最多 30 字（以字計）。 */
export function shortSnippet(text) {
    const chars = [...String(text ?? '').replace(/\s+/g, ' ').trim()];
    return chars.length > SNIPPET_MAX ? `${chars.slice(0, SNIPPET_MAX).join('')}…` : chars.join('');
}

/**
 * 檢查使用者寫的拒絕詞，回傳有問題的行：[{ index（從 1 起）, rule, problem }]。
 * 壞掉的正則在判定時會被靜默略過，所以編輯時要讓使用者看得到。
 */
export function checkRules(rules) {
    const problems = [];
    (rules ?? []).forEach((rule, i) => {
        const m = REGEX_RULE.exec(rule);
        if (m) {
            try { new RegExp(m[1], m[2]); } catch (e) { problems.push({ index: i + 1, rule, problem: `不是有效的正則（${e.message.replace(/^Invalid regular expression: /, '')}），判定時會被略過` }); }
        } else if (rule.startsWith('/') && rule.length > 1) {
            problems.push({ index: i + 1, rule, problem: '開頭是 / 但沒有收尾的 /旗標，會被當成一般文字比對；要用正則請寫成 /…/' });
        }
    });
    return problems;
}

/** 移除 <think>…</think>（含尚未關閉的結尾部分）與開頭引號，得到「正文」。 */
export function stripNonContent(text) {
    return String(text ?? '')
        .replace(/<think>[\s\S]*?<\/think>/gi, '')
        .replace(/<think>[\s\S]*$/i, '')
        .replace(/^[\s"'“”‘’「」『』«»]+/u, '');
}

export function judgeText(rawText, rules) {
    const text = stripNonContent(rawText);
    if (visibleLength(text) === 0) {
        return { verdict: 'empty', matched: null };
    }
    const head = String(text).slice(0, headEndIndex(String(text), CHECK_WINDOW));
    const list = rules ?? [];
    for (let i = 0; i < list.length; i++) {
        const hit = ruleMatch(list[i], head);
        // matched＝命中的規則原文；snippet＝回覆裡實際命中的那一小段；ruleIndex 從 1 起（給人看的）
        if (hit !== null) return { verdict: 'refused', matched: list[i], snippet: shortSnippet(hit), ruleIndex: i + 1 };
    }
    return { verdict: 'ok', matched: null };
}
