// 把送出的請求本文整理成人看得懂的文字（給「查看發送內容」與日誌用）。只取訊息與少數欄位，不含金鑰、代理密碼等。
const hideData = s => String(s).replace(/data:[^;,\s]+;base64,[A-Za-z0-9+/=]+/g, '[內嵌資料]');

function contentText(c) {
    if (typeof c === 'string') return hideData(c);
    if (Array.isArray(c)) {
        return c.map(p => (p?.type === 'text' ? hideData(p.text ?? '') : p?.type === 'image_url' ? '[圖片]' : hideData(JSON.stringify(p)))).join('\n');
    }
    return hideData(JSON.stringify(c ?? ''));
}

export function describeRequest(body) {
    const lines = [`API：${body.chat_completion_source ?? '?'}　模型：${body.model ?? '?'}　串流：${body.stream ? '是' : '否'}`];
    if (Array.isArray(body.tools) && body.tools.length) {
        const names = body.tools.map(t => t?.function?.name ?? t?.name ?? '?').join('、');
        lines.push(`工具：${names}　tool_choice：${typeof body.tool_choice === 'string' ? body.tool_choice : JSON.stringify(body.tool_choice ?? null)}`);
    }
    if (Array.isArray(body.messages)) {
        for (const m of body.messages) lines.push(`\n--- ${m?.role ?? '?'}${m?.name ? `（${m.name}）` : ''} ---\n${contentText(m?.content)}`);
    } else {
        lines.push(`\n${contentText(body.prompt ?? '')}`);
    }
    return lines.join('\n');
}
