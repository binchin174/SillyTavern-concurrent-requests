// 右上角徽章：有請求進行中就出現；旁邊是「全部中斷」；點開徽章逐項看來源與已花秒數，可單獨中止。
import { h, keepDrawersOpen, sourceLabel } from './dom.js';

const stateText = ({ state, chars, until }, now) => ({
    queued: '排隊中',
    delayed: `${Math.max(0, Math.ceil((until - now) / 1000))} 秒後補發`,
    waiting: '等待首包',
    running: '進行中',
    receiving: `接收中 ${chars} 字`,
    streaming: '已勝出，輸出中',
})[state];

export function createBadge({ monitor, doc = document, now = () => Date.now() }) {
    const toggle = h('button', { type: 'button', className: 'menu_button', id: 'cr_badge_toggle' });
    toggle.setAttribute('aria-expanded', 'false');
    const list = h('div', { id: 'cr_badge_list' });
    const stopAll = h('button', { type: 'button', className: 'menu_button', id: 'cr_stop_all', textContent: '全部中斷' });
    const popup = h('div', { id: 'cr_badge_popup', hidden: true }, list);
    const root = h('div', { id: 'cr_badge', hidden: true }, h('div', { id: 'cr_badge_head' }, toggle, stopAll), popup);
    keepDrawersOpen(root);
    doc.body.append(root);

    toggle.addEventListener('click', () => {
        popup.hidden = !popup.hidden;
        toggle.setAttribute('aria-expanded', String(!popup.hidden));
    });
    stopAll.addEventListener('click', () => monitor.abortAll());

    // 列元素重複使用：串流中每秒更新很多次，整批重建會讓「中止」按鈕點不到。
    const rows = new Map(); // key -> { el, text }
    let ticker = null; // 可見時每秒重畫一次，已花秒數才會走
    function render() {
        const { running, queued, limit, races } = monitor.snapshot();
        root.hidden = races.length === 0;
        if (root.hidden) {
            popup.hidden = true;
            toggle.setAttribute('aria-expanded', 'false');
            if (ticker) { clearInterval(ticker); ticker = null; }
        } else if (!ticker) {
            ticker = setInterval(render, 1000);
        }
        const head = `進行中 ${running}/${limit}${queued ? ` · 排隊 ${queued}` : ''}`;
        if (toggle.textContent !== head) toggle.textContent = head;

        const seen = new Set();
        for (const race of races) {
            for (const item of race.items) {
                const key = `${race.no}:${item.id}`;
                seen.add(key);
                let row = rows.get(key);
                if (!row) {
                    const text = h('span');
                    const button = h('button', { type: 'button', className: 'menu_button cr_abort', textContent: '中止' });
                    button.addEventListener('click', () => monitor.abort(race.no, item.id));
                    row = { el: h('div', { className: 'cr_item' }, text, button), text };
                    rows.set(key, row);
                    list.append(row.el);
                }
                const secs = Math.max(0, Math.floor((now() - item.since) / 1000));
                const label = `${sourceLabel(race.source)}${item.solo ? '' : ` #${item.index}`}　${stateText(item, now())}　${secs} 秒`;
                if (row.label !== label) { row.label = label; row.text.textContent = label; }
            }
        }
        for (const [key, row] of rows) {
            if (!seen.has(key)) { row.el.remove(); rows.delete(key); }
        }
    }

    monitor.subscribe(render);
    render();
}
