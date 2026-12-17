// 擴充設定面板。直接讀寫 extension_settings，改了就存；攔截層每次請求都會重讀，所以立即生效。
import { h, keepDrawersOpen, sourceLabel, categoryOf, CATEGORIES, SETTINGS_EVENT } from './dom.js';
import { DEFAULT_CONFIG, resolveConfig, sourceSetting } from '../intercept/config.js';
import { judgeText, checkRules } from '../core/judge.js';

const FIXED_SOURCES = ['main', 'stscript', 'unknown'];
// 這幾個分類只有一個來源，不做可收合的分組，直接一列；說明放在名稱右邊的小問號裡（null＝沒有說明）
const SINGLE = {
    main: '你按發送、重新生成、滑動、繼續、代言時發出的生成請求。',
    stscript: null,
    unknown: '無法判斷是誰發的請求。開了之後，判斷不出來源的其他擴充請求也會跟著乘 N 倍，通常保持關閉。',
};

export function createPanel({ container, getSettings, save, monitor, detectedLimit, protocol, showHelp = () => {} }) {
    const changed = () => document.dispatchEvent(new Event(SETTINGS_EVENT));
    const set = (key, value) => {
        if (value === undefined) delete getSettings()[key];
        else getSettings()[key] = value;
        save();
        changed();
    };

    /** 標題右邊的小問號：點了跳出說明（酒館的彈窗，按確定只關掉彈窗，不會收起擴充功能列）。 */
    function help(title, text) {
        const icon = h('span', { className: 'cr_help fa-solid fa-circle-question note-link-span', role: 'button', tabIndex: 0, title: '說明' });
        icon.setAttribute('aria-label', `${title}的說明`);
        const open = e => { e.preventDefault(); e.stopPropagation(); showHelp(title, text); }; // 擋掉：放在 summary／label 裡時不要連帶展開或勾選
        icon.addEventListener('click', open);
        icon.addEventListener('keydown', e => { if (e.key === 'Enter' || e.key === ' ') open(e); });
        return icon;
    }

    // ---- 展開狀態：每個可收合的區塊都記在設定檔，預設收起；下次打開保持上次的樣子 ----
    const isOpen = key => Boolean(getSettings().ui?.open?.[key]);
    function rememberOpen(key, open) {
        if (isOpen(key) === open) return; // 載入時 toggle 事件也會觸發一次，狀態沒變就不存
        const settings = getSettings();
        settings.ui = { ...settings.ui, open: { ...settings.ui?.open, [key]: open } };
        save();
    }
    /** 讓一個 <details> 預設收起、並記住使用者的展開狀態。 */
    function remember(key, details) {
        details.open = isOpen(key);
        details.addEventListener('toggle', () => rememberOpen(key, details.open));
        return details;
    }

    /** 數字欄位：離開欄位時夾進範圍並寫回。scale 用於「畫面是秒、存的是毫秒」。 */
    function numberField(label, key, { min, max, scale = 1, placeholder = '', optional = false, onChange, helpText }) {
        const input = h('input', { type: 'number', className: 'text_pole cr_number', min, max, placeholder, id: `cr_${key}` });
        const show = () => {
            const v = optional ? getSettings()[key] : resolveConfig(getSettings())[key];
            input.value = v === undefined ? '' : v / scale;
        };
        input.addEventListener('change', () => {
            const empty = input.value.trim() === '';
            if (empty) set(key, optional ? undefined : DEFAULT_CONFIG[key]);
            else set(key, Math.round(Math.min(max, Math.max(min, Number(input.value)))) * scale);
            show();
            onChange?.();
        });
        show();
        return h('label', { className: 'cr_field' }, h('span', { className: 'cr_field_name' }, label, ...(helpText ? [help(label, helpText)] : [])), input);
    }

    // ---- 總開關 ----
    const enabled = h('input', { type: 'checkbox', id: 'cr_enabled', checked: resolveConfig(getSettings()).enabled });
    enabled.addEventListener('change', () => set('enabled', enabled.checked));
    document.addEventListener(SETTINGS_EVENT, () => { enabled.checked = resolveConfig(getSettings()).enabled; }); // 魔法棒選單那顆開關改了也要同步

    // ---- 全部中斷（常駐；沒有請求時反灰）----
    const stopAll = h('button', { type: 'button', className: 'menu_button', id: 'cr_panel_stop_all', textContent: '全部中斷' });
    stopAll.addEventListener('click', () => monitor.abortAll());
    const showStopAll = () => { stopAll.disabled = monitor.snapshot().races.length === 0; };

    // ---- 發送內容檢視 ----
    const viewTitle = h('b');
    const viewBody = h('pre', { id: 'cr_content_text' });
    const viewClose = h('button', { type: 'button', className: 'menu_button', textContent: '關閉' });
    const view = h('div', { id: 'cr_content_view', hidden: true }, h('div', { className: 'cr_content_head' }, viewTitle, viewClose), viewBody);
    viewClose.addEventListener('click', () => { view.hidden = true; });
    keepDrawersOpen(view);
    document.body.append(view);
    document.addEventListener('keydown', e => { if (e.key === 'Escape' && !view.hidden) view.hidden = true; });
    function showContent(key) {
        const c = monitor.getContent(key);
        viewTitle.textContent = `${sourceLabel(key)}　最近一次發送的內容${c ? `（${new Date(c.at).toLocaleTimeString()}）` : ''}`;
        viewBody.textContent = c ? c.text : '這個來源還沒有發過請求。';
        view.hidden = false;
    }

    // ---- 來源清單（依分類分組，每組可收合）----
    const sourceList = h('div', { id: 'cr_sources' });

    function writeSource(key, patch) {
        const settings = getSettings();
        const { enabled, count } = { ...(resolveConfig(settings).sources[key] ?? { enabled: false, count: 2 }), ...patch };
        settings.sources = { ...settings.sources, [key]: { enabled, count } };
        save();
        changed();
        refreshGroupTitles();
    }

    function sourceRow(config, key) {
        const s = config.sources[key] ?? { enabled: false, count: 2 };
        const box = h('input', { type: 'checkbox', checked: sourceSetting(config, key).enabled });
        const count = h('input', {
            type: 'number', className: 'text_pole cr_count_input', min: 2, max: 20,
            value: Math.max(2, Number(s.count) || 2), title: '同時發幾個（2–20）',
        });
        count.setAttribute('aria-label', `${sourceLabel(key)}：同時發幾個`);
        const clamp = () => Math.min(20, Math.max(2, Math.floor(Number(count.value) || 2)));
        box.addEventListener('change', () => { row.classList.toggle('cr_on', box.checked); writeSource(key, { enabled: box.checked, count: clamp() }); });
        count.addEventListener('change', () => { count.value = clamp(); writeSource(key, { enabled: box.checked, count: clamp() }); });
        const peek = h('button', { type: 'button', className: 'menu_button cr_peek', textContent: '查看發送內容' });
        peek.addEventListener('click', () => showContent(key));
        const hint = SINGLE[key];
        const row = h('div', { className: 'cr_source' },
            h('span', { className: 'cr_source_name' },
                h('label', { className: 'checkbox_label' }, box, h('span', { textContent: sourceLabel(key) })),
                ...(hint ? [help(sourceLabel(key), hint)] : [])),
            h('label', { className: 'cr_count' }, h('span', { textContent: '同時發' }), count, h('span', { textContent: '個' })),
            peek);
        row.dataset.key = key;
        row.classList.toggle('cr_on', box.checked);
        return row;
    }

    // 新來源第一次出現時要重畫清單；使用者正在清單裡輸入時先等他離開欄位，不然會被打斷
    let refreshPending = false;
    function refreshSources() {
        if (!sourceList.contains(document.activeElement)) { renderSources(); return; }
        if (refreshPending) return;
        refreshPending = true;
        const retry = () => setTimeout(() => {
            if (sourceList.contains(document.activeElement)) return; // 還在編輯，等下一次離開欄位
            sourceList.removeEventListener('focusout', retry);
            refreshPending = false;
            renderSources();
        }, 0);
        sourceList.addEventListener('focusout', retry);
    }

    let groups = []; // [{ summary, title, keys }]
    const groupText = ({ title, keys }, config) => {
        const on = keys.filter(k => sourceSetting(config, k).enabled).length;
        return `${title}（${keys.length}${on ? `，選中 ${on}` : ''}）`; // 清單很長時，收合的分組也看得出哪裡選了
    };
    function refreshGroupTitles() {
        const config = resolveConfig(getSettings());
        for (const g of groups) g.summary.textContent = groupText(g, config);
    }
    function renderSources() {
        const config = resolveConfig(getSettings());
        const keys = [...new Set([...FIXED_SOURCES, ...Object.keys(config.sources)])];
        groups = [];
        sourceList.replaceChildren(...CATEGORIES.map(([cat, title]) => {
            const inCat = keys.filter(k => categoryOf(k) === cat);
            if (!inCat.length) return null;
            if (cat in SINGLE) return sourceRow(config, inCat[0]); // 只有一個來源：不分組，直接一列
            const g = { title, keys: inCat, summary: h('summary') };
            g.summary.textContent = groupText(g, config);
            groups.push(g);
            const d = remember(`group:${cat}`, h('details', { className: 'cr_group' },
                g.summary, ...inCat.map(k => sourceRow(config, k))));
            d.dataset.cat = cat;
            return d;
        }).filter(Boolean)); // replaceChildren 會把 null 印成文字
    }

    // ---- 拒絕詞 ----
    const rules = h('textarea', { id: 'cr_rules', className: "text_pole", rows: 6 });
    const showRules = () => { const list = resolveConfig(getSettings()).rules; rules.value = list.join('\n'); showRulesWarn(list); };
    const rulesWarn = h('small', { id: 'cr_rules_warn', hidden: true });
    function showRulesWarn(list) {
        const problems = checkRules(list);
        rulesWarn.hidden = problems.length === 0;
        rulesWarn.textContent = problems.map(p => `第 ${p.index} 條 ${p.rule.slice(0, 40)}：${p.problem}`).join('\n');
    }
    rules.addEventListener('input', () => {
        const list = rules.value.split('\n').map(x => x.trim()).filter(Boolean);
        set('rules', list); showRulesWarn(list); runTest();
    });
    const resetRules = h('button', { type: 'button', className: 'menu_button', textContent: '還原內建拒絕詞' });
    resetRules.addEventListener('click', () => { set('rules', undefined); showRules(); runTest(); });

    const testInput = h('input', { type: 'text', id: 'cr_rule_test', className: 'text_pole', placeholder: '貼一段回覆開頭，看會不會被判成拒絕' });
    const testResult = h('small', { id: 'cr_rule_result' });
    function runTest() {
        const text = testInput.value;
        if (!text.trim()) { testResult.textContent = ''; return; }
        const { verdict, snippet, ruleIndex } = judgeText(text, resolveConfig(getSettings()).rules);
        testResult.textContent = verdict === 'ok' ? '判定：正常（會算出字）'
            : verdict === 'empty' ? '判定：空回覆（不算出字）' : `判定：拒絕（命中第 ${ruleIndex} 條：「${snippet}」）`;
    }
    testInput.addEventListener('input', runTest);

    const debug = h('input', { type: 'checkbox', id: 'cr_debug', checked: Boolean(getSettings().debug) });
    debug.addEventListener('change', () => set('debug', debug.checked));

    // ---- 連線資訊 ----
    const protoInfo = h('small', { id: 'cr_protocol' });
    function showProtocol() {
        const effective = resolveConfig(getSettings()).limit === DEFAULT_CONFIG.limit && getSettings().limit === undefined
            ? detectedLimit : resolveConfig(getSettings()).limit;
        protoInfo.textContent = `偵測到的 HTTP 協定：${protocol || '未知'}　目前有效上限：${effective}${getSettings().limit === undefined ? '（自動）' : '（手動）'}`;
        limitWarn.hidden = !(protocol === 'http/1.1' && effective > 6 && getSettings().limit !== undefined);
    }

    const limitWarn = h('small', {
        id: 'cr_limit_warn', hidden: true,
        textContent: '手動設定的上限大於 6，但目前是 HTTP/1.1：瀏覽器仍只會同時開 6 條連線，多出來的請求會卡在瀏覽器裡排隊，首包超時還會把這段等待也算進去。',
    });

    // HTTP/1.1 才顯示：已經啟用高併發的人直接點過去（怎麼啟用寫在「連線」標題的小問號裡）
    const h2Help = h('div', { id: 'cr_h2_help', hidden: protocol !== 'http/1.1' },
        h('small', {}, h('a', { href: 'https://localhost:8443', textContent: '已經啟用了高併發？前往 https://localhost:8443' })));

    // ---- 紀錄 ----
    const filter = h('select', { id: 'cr_log_filter', className: 'text_pole' },
        h('option', { value: '', textContent: '全部分類' }), ...CATEGORIES.map(([v, t]) => h('option', { value: v, textContent: t })));
    const logList = h('ul', { id: 'cr_log' });
    const clear = h('button', { type: 'button', className: 'menu_button', textContent: '清除紀錄' });
    clear.addEventListener('click', () => monitor.clearLog());
    const rowCache = new WeakMap(); // 日誌項目 -> li（保留使用者展開的狀態）
    let shownLog, shownFilter;
    function logRow(e) {
        let li = rowCache.get(e);
        if (li) return li;
        const lines = [...(e.details ?? [])];
        const body = h('div', { className: 'cr_log_body' }, ...lines.map(t => h('div', { textContent: t })));
        if (e.contentDropped) body.append(h('small', { textContent: '（較舊的紀錄不保留發送內容，以節省記憶體；只保留最近 10 筆）' }));
        if (e.content) {
            const peek = h('details', { className: 'cr_log_content' }, h('summary', { textContent: '發送內容' }));
            peek.addEventListener('toggle', () => { if (peek.open && peek.childElementCount === 1) peek.append(h('pre', { textContent: e.content })); });
            body.append(peek);
        }
        li = h('li', {}, h('details', {},
            h('summary', { textContent: `${new Date(e.at).toLocaleTimeString()}　${sourceLabel(e.source)}${e.count ? `（${e.count} 個）` : ''}　${e.text}` }), body));
        rowCache.set(e, li);
        return li;
    }
    function renderLog() {
        const { log } = monitor.snapshot();
        if (log === shownLog && filter.value === shownFilter) return;
        shownLog = log; shownFilter = filter.value;
        const rows = filter.value ? log.filter(e => categoryOf(e.source) === filter.value) : log;
        clear.hidden = log.length === 0;
        logList.replaceChildren(...(rows.length
            ? rows.map(logRow)
            : [h('li', { textContent: log.length ? '這個分類沒有紀錄。' : '還沒有請求。經過本擴充的生成請求會列在這裡。' })]));
    }
    filter.addEventListener('change', renderLog);

    // ---- 組裝（每個區塊標題可收合，預設收起，狀態會記住）----
    const section = (key, title, helpText, ...children) => remember(`section:${key}`, h('details', { className: 'cr_section' },
        h('summary', {}, title, ...(helpText ? [help(title, helpText)] : [])), h('div', { className: 'cr_section_body' }, ...children)));
    /** 勾選框＋文字＋右邊的小問號。 */
    const checkRow = (input, label, helpText) => h('div', { className: 'cr_check_row' },
        h('label', { className: 'checkbox_label' }, input, h('span', { textContent: label })), help(label, helpText));

    const rootIcon = h('div', { className: 'inline-drawer-icon fa-solid fa-circle-chevron-down down' });
    const rootHeader = h('div', { className: 'inline-drawer-toggle inline-drawer-header' }, h('b', { textContent: '併發請求' }), rootIcon);
    const rootContent = h('div', { className: 'inline-drawer-content' },
        checkRow(enabled, '啟用', '關閉後本擴充完全不處理任何請求（連日誌都不記）。\n也可以用魔法棒選單裡的「併發請求」快速開關。'),
        stopAll,
        section('sources', '要併發的來源',
            '勾選後，數字是同時發幾個請求（每個都會計費）。\n其他擴充第一次發請求後會出現在這裡，預設不併發。\n拒絕偵測一律開啟：空回覆、拒絕、道歉（中英文）都不算出字。',
            sourceList,
            numberField('補發延遲（秒）', 'staggerMs', {
                min: 0, max: 600, scale: 1000,
                helpText: '0＝同時送出。\n省錢用：設成 5 就是先送第 1 個，5 秒內沒有任何一個出字才補發第 2 個，依此類推；送出去的都失敗時會立刻補發下一個。\n多數時候第 1 個就夠快，重複的費用大多省下來，代價是第 1 個太慢時要多等一段。',
            })),
        section('judge', '勝出判定', null,
            numberField('累積幾個字才判定', 'threshold', { min: 1, max: 2000 }),
            h('div', { className: 'cr_check_row' },
                h('label', { htmlFor: 'cr_rules', textContent: '拒絕詞（一行一條）' }),
                help('拒絕詞', '一行一條。用 / 包起來（例如 /as an ai/i）是正則，其餘是不分大小寫的包含比對。\n只檢查回覆開頭的 80 個字。\n命中的回覆不算出字，該請求會被淘汰。下方輸入框可以貼一段回覆來測試。')),
            rules, rulesWarn, resetRules,
            testInput, testResult),
        section('fail', '失敗與超時', null,
            numberField('全部失敗後重試幾輪', 'retryRounds', { min: 0, max: 5 }),
            numberField('首包超時（秒）', 'firstByteTimeoutMs', {
                min: 0, max: 3600, scale: 1000,
                helpText: '0 為關閉。送出後等回應標頭的時間，套用所有經過本擴充的生成請求；併發請求在標頭到了、第一筆資料還沒來時（模型靜默思考）會再給同樣長的時間。\n非串流請求要等整個回應回來才算收到首包，秒數設太短會被誤中斷。',
            }),
            numberField('停滯超時（秒）', 'stallTimeoutMs', {
                min: 0, max: 3600, scale: 1000,
                helpText: '0 為關閉。第一筆資料之後，某個併發請求這麼久沒有新資料就中斷。不套用在單一請求。',
            })),
        section('conn', '連線',
            '瀏覽器對 HTTP/1.1 的同一個網址最多同時開 6 條連線，所以上限填再大也沒用。\n要超過 6 個併發：到本擴充的資料夾雙擊「啟用高併發.bat」（Windows），再改用它開啟的網址（https://localhost:8443）。已經是 HTTP/2 就不用做任何事，預設上限是 20。',
            numberField('同時請求上限', 'limit', { min: 1, max: 100, optional: true, placeholder: `自動（${detectedLimit}）`, onChange: showProtocol }),
            protoInfo,
            limitWarn,
            h2Help,
            checkRow(debug, '除錯模式', '在瀏覽器主控台印出每個請求的來源、決策與勝出者。')),
        section('log', '紀錄（最近 50 筆，只存在記憶體）', null, filter, logList, clear));
    const root = h('div', { id: 'cr_panel', className: 'inline-drawer' }, rootHeader, rootContent);

    // 外層的擴充抽屜也記住：上次關掉時是開著的，下次就直接開著
    if (isOpen('root')) {
        rootIcon.classList.replace('down', 'up');
        rootIcon.classList.replace('fa-circle-chevron-down', 'fa-circle-chevron-up');
        rootContent.style.display = 'block';
    }
    // 酒館的點擊處理在 document 上（冒泡到最後），等它切完 class 再讀
    rootHeader.addEventListener('click', () => setTimeout(() => rememberOpen('root', rootIcon.classList.contains('up')), 0));

    container.append(root);
    renderSources();
    showRules();
    showProtocol();
    renderLog();
    monitor.subscribe(renderLog);
    showStopAll();
    monitor.subscribe(showStopAll);
    return { refreshSources, refreshEnabled: () => { enabled.checked = resolveConfig(getSettings()).enabled; } };
}
