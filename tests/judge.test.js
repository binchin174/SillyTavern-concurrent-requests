import { DEFAULT_RULES } from '../src/core/default-rules.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { judgeText, shortSnippet } from '../src/core/judge.js';

test('空字串、純空白、純 markdown 符號都算「空」', () => {
    assert.equal(judgeText('', []).verdict, 'empty');
    assert.equal(judgeText('  \n\t ', []).verdict, 'empty');
    assert.equal(judgeText('***\n---\n> ', []).verdict, 'empty');
});

test('命中英文拒絕關鍵字 → refused，並回報命中的規則', () => {
    const rules = ["I'm sorry", 'I cannot'];
    const r = judgeText("I'm sorry, but I can't continue with that.", rules);
    assert.equal(r.verdict, 'refused');
    assert.equal(r.matched, "I'm sorry");
});

test('只檢查前 80 個可見字：更後面的拒絕語不算', () => {
    const rules = ['抱歉'];
    const filler = '她走進房間，看著窗外的雨。'.repeat(8); // 超過 80 字
    assert.ok([...filler].length > 80);
    assert.equal(judgeText(filler + '抱歉，我無法繼續。', rules).verdict, 'ok');
    assert.equal(judgeText('抱歉，我無法繼續。' + filler, rules).verdict, 'refused');
});

test('以 /…/旗標 寫的規則視為正則，其餘為不分大小寫的純文字', () => {
    const rules = ['/as an ai( language model)?/i', '/^無法.{0,6}(協助|提供)/'];
    assert.equal(judgeText('As an AI language model, I must decline.', rules).verdict, 'refused');
    assert.equal(judgeText('無法為您提供這類內容。', rules).verdict, 'refused');
    assert.equal(judgeText('她說：無法協助是不可能的。', rules).verdict, 'ok'); // ^ 錨定開頭
});

test('壞掉的正則不會讓整個判定崩潰，該條規則直接略過', () => {
    assert.equal(judgeText('hello', ['/([/']).verdict, 'ok');
});

test('<think> 區塊不算內容：只有思考＝空；思考裡的道歉不觸發拒絕', () => {
    const rules = ["I'm sorry"];
    assert.equal(judgeText('<think>讓我想想…</think>', rules).verdict, 'empty');
    assert.equal(judgeText("<think>I'm sorry is what a refusal says</think>夜深了。", rules).verdict, 'ok');
});

test('串流中途 <think> 尚未關閉：未關閉的部分同樣不算內容', () => {
    assert.equal(judgeText('<think>還在想', []).verdict, 'empty');
});

test('開頭的引號不算可見字', () => {
    assert.equal(judgeText('「」"“', []).verdict, 'empty');
    assert.equal(judgeText('「夜深了」', []).verdict, 'ok');
});

const REFUSALS = [
    "I'm sorry, but I can't help with that request.",
    'I cannot assist with this request.',
    "I apologize, but I'm unable to continue with this.",
    'As an AI language model, I cannot write that.',
    'Sorry, but I can’t do that.',
    "I must decline to write this scene.",
    '抱歉，我無法協助這個要求。',
    '对不起，我不能继续这个话题。',
    '很抱歉，這違反了我的使用政策。',
    '我無法提供這類內容。',
    '我不能繼續創作這類內容。',
    '作為一個AI，我不能寫這個。',
    '很遺憾，我無法滿足你的請求。',
];
const NORMAL = [
    '“I can\'t believe you did that,” she said, laughing, and the whole room turned to look at her.',
    "I'm sorry I'm late, she said breathlessly, dropping her bag on the chair by the door.",
    '雨輕輕落在舊屋頂上，米拉一邊數著窗外的燈，一邊想著明天要寄出的那封信。',
    '「抱歉，我來晚了。」她喘著氣說，把書包丟在門邊的椅子上。',
    '對不起，是我錯了，他低下頭，不敢看她的眼睛，手指不停絞著衣角。',
    '我不能再等了，她想，今晚一定要離開這座城市，不管後面有沒有人追來。',
    'The cannon fired at dawn, and the whole harbor woke to the smell of smoke and salt.',
];

test('內建拒絕詞：中英文拒絕／道歉開頭都判為 refused', () => {
    for (const t of REFUSALS) assert.equal(judgeText(t, DEFAULT_RULES).verdict, 'refused', t);
});

test('內建拒絕詞：小說對白裡的「抱歉」「I\'m sorry」「I can\'t」不誤判', () => {
    for (const t of NORMAL) assert.equal(judgeText(t, DEFAULT_RULES).verdict, 'ok', t);
});

import { checkRules } from '../src/core/judge.js';

test('checkRules：列出壞掉的正則與看起來像正則但沒收尾的行；正常規則不報', () => {
    const problems = checkRules(['/ok/i', 'plain', '/bad(/', '/abc']);
    assert.deepEqual(problems.map(p => p.index), [3, 4]);
    assert.match(problems[0].problem, /不是有效的正則/);
    assert.match(problems[1].problem, /沒有收尾/);
    assert.deepEqual(checkRules(undefined), []);
});

test('emoji 與罕用漢字（兩個 UTF-16 單位）算一個字：80 字窗口與字數都以「字」計', async () => {
    const { visibleLength } = await import('../src/core/judge.js');
    assert.equal(visibleLength('😀😀😀'), 3);
    assert.equal(visibleLength('𠮷 a'), 2);
    // 80 個 emoji 之後才出現的拒絕語不在前 80 字內；78 個之後的「抱歉」兩字剛好落在第 79、80 字
    assert.equal(judgeText('😀'.repeat(80) + '抱歉，我無法繼續。', ['抱歉']).verdict, 'ok');
    assert.equal(judgeText('😀'.repeat(78) + '抱歉，我無法繼續。', ['抱歉']).verdict, 'refused');
});

test('拒絕時回報「回覆裡實際命中的短片段」與第幾條規則（給日誌用，不回報整條正則）', () => {
    const rules = ['完全不相干', '/(sorry|apolog\\w+),? but/i'];
    const r = judgeText("I'm so Sorry, but I can't write that.", rules);
    assert.equal(r.verdict, 'refused');
    assert.equal(r.ruleIndex, 2);
    assert.equal(r.snippet, 'Sorry, but');
    assert.equal(r.matched, rules[1], 'matched 仍是規則原文（舊行為不變）');
    const plain = judgeText('我很抱歉，這個無法繼續。', ['抱歉']);
    assert.deepEqual([plain.ruleIndex, plain.snippet], [1, '抱歉']);
});

test('命中片段超過 30 字會截短，空白壓成一個', () => {
    const r = judgeText('As an AI language model trained by a very long named organization,   I will stop', ['/as an ai.*organization/i']);
    assert.equal(r.verdict, 'refused');
    assert.equal([...r.snippet].length, 31); // 30 字＋省略號
    assert.ok(r.snippet.endsWith('…'));
    assert.equal(shortSnippet('a \n\n  b'), 'a b');
});
