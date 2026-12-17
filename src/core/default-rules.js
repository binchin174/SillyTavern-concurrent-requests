// 內建的拒絕／道歉偵測規則（中英文）。格式同使用者規則：/…/旗標 為正則，其餘為不分大小寫的包含比對。
// 刻意要求「道歉後面接著表示辦不到」或「句首的 AI 自稱」：小說對白常出現「抱歉，我來晚了」「I'm sorry I'm late」，
// 只比對「抱歉」「I'm sorry」會把正常正文誤判成拒絕。
const CAN_NOT = "(can['’]?t|cannot|can not|won['’]?t|will not|am unable to|['’]?m unable to|am not able to|['’]?m not able to)";
const ZH_CANT = '(无法|無法|不能|不会|不會|没办法|沒辦法|不可以|不便)';

export const DEFAULT_RULES = [
    // ---- English ----
    `/^\\s*(i['’]?m|i am) (so |very |really |terribly |truly )?sorry,?\\s*(but|however|i ${CAN_NOT}|that i ${CAN_NOT}|this (request|content|is))/i`,
    `/^\\s*i (sincerely |deeply )?apologi[sz]e,?\\s*(but|however|for (any|the) (confusion|inconvenience)|i ${CAN_NOT})/i`,
    `/^\\s*sorry,?\\s*(but\\b|i ${CAN_NOT}|this (request|content|is))/i`,
    `/^\\s*(unfortunately|regrettably),?\\s*i ${CAN_NOT}/i`,
    `/^\\s*i ${CAN_NOT} (assist|help|continue|comply|fulfill|write|create|generate|provide|engage|participate|do that|do this|go along)/i`,
    "/^\\s*i (must|have to|need to|will have to|'ll have to) (decline|refuse)/i",
    "/^\\s*i['’]?m not comfortable (with|continuing|writing|generating|creating)/i",
    '/^\\s*as an? (ai|artificial intelligence|language model|large language model)\\b/i',
    '/(against|violates?|violating) (my|our) (guidelines|policies|content policy|usage polic)/i',
    // ---- 中文（簡繁）----
    `/^\\s*(很)?(抱歉|对不起|對不起)[，,、。\\s]*(但是?|但我|我${ZH_CANT}|${ZH_CANT}|这个请求|這個請求|这个要求|這個要求|这违反|這違反|这不符合|這不符合)/`,
    `/^\\s*我${ZH_CANT}(协助|協助|帮助|幫助|提供|满足|滿足|完成|生成|创作|創作|撰写|撰寫|编写|編寫|参与|參與|回应|回應|(继续|繼續)(这个|這個|这类|這類|这种|這種|该|該|此|创作|創作|撰写|撰寫|生成|扮演|协助|協助|提供))/`,
    '/^\\s*(很遗憾|很遺憾|遗憾的是|遺憾的是)[，,、]?\\s*我(无法|無法|不能)/',
    '/^\\s*(作为|作為)(一个|一個|一名)?\\s*(AI|人工智能|人工智慧|语言模型|語言模型|大型语言模型|大型語言模型)/i',
    `/${ZH_CANT}(满足|滿足|协助|協助|提供|完成)(这个|這個|该|該|您的|你的)?(请求|請求|要求|内容|內容|任务|任務)/`,
    '/(违反|違反)(了)?(我的|相关|相關)?(使用)?(政策|准则|準則|规定|規定)/',
];
