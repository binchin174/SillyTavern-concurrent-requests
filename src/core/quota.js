// 額度與排隊：全域同時進行的請求上限。純邏輯，不碰網路與計時器。
export function createQuota({ limit }) {
    let nextId = 0;
    const running = new Set();
    const queue = []; // { id, priority }，到達順序

    const free = () => limit - running.size;

    /** 有空位就讓排隊者遞補：正文優先，其餘先到先服務。回傳新開始的 id。 */
    function drain() {
        const started = [];
        while (free() > 0 && queue.length) {
            const main = queue.findIndex(t => t.priority === 'main');
            const [next] = queue.splice(main < 0 ? 0 : main, 1);
            running.add(next.id);
            started.push(next.id);
        }
        return started;
    }

    return {
        /**
         * 一組請求想發 want 個：額度夠就全開；不夠就少發；完全沒額度時至少批准 1 個，讓它排隊。
         * 回傳 { started: id[], queued: id[] }；兩者長度加總即為 race.startRound 該用的 count。
         */
        admit({ priority, want }) {
            const started = [];
            const queued = [];
            const n = Math.max(1, Math.min(want, free()));
            for (let i = 0; i < n; i++) {
                const id = nextId++;
                if (free() > 0) {
                    running.add(id);
                    started.push(id);
                } else {
                    queue.push({ id, priority });
                    queued.push(id);
                }
            }
            return { started, queued };
        },

        /**
         * 沒併發的單一請求也用掉一條連線：占一個名額，但絕不排隊、也不被擋（我們不延遲別的擴充的請求）。
         * 占用可超過上限；這時併發請求會少發或排隊，直到有人 release。回傳 id（給 release／cancel）。
         */
        hold() {
            const id = nextId++;
            running.add(id);
            return id;
        },

        /** 釋放（完成或被中斷）一個執行中的請求，額度空出來就讓排隊者遞補：正文優先，其餘先到先服務。回傳新開始的 id。 */
        release(id) {
            if (!running.delete(id)) return [];
            return drain();
        },

        /** 改上限（使用者在面板改了設定）：不必等全部請求結束。調高時排隊者立刻遞補，回傳新開始的 id；調低時不中斷執行中的請求。 */
        setLimit(n) {
            limit = n;
            return drain();
        },

        /** 取消：排隊中的直接移除；執行中的等同釋放。回傳因此新開始的 id。 */
        cancel(id) {
            const i = queue.findIndex(t => t.id === id);
            if (i >= 0) {
                queue.splice(i, 1);
                return [];
            }
            return this.release(id);
        },

        stats() {
            return { running: running.size, queued: queue.length, limit };
        },
    };
}
