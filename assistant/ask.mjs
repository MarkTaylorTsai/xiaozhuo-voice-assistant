// 一問一答的小工作（判斷插話、寫摘要、看一眼螢幕）：沒有工具、不留紀錄，用使用者目前選的那一家。
import path from 'node:path';
import { chatCompletion } from './llm.mjs';
import { brainChain, loadKeys } from './providers.mjs';

// 大腦用 Claude 時改用指定的小模型；其他家就用大腦同一個模型。
export function helperTarget(cfg, model) {
  const t = brainChain(cfg, { keys: cfg.file ? loadKeys(path.dirname(cfg.file)) : {}, env: process.env }).chain[0];
  return t.api === 'anthropic' ? { ...t, model: model || t.model, effort: 'low' } : t;
}

// content：字串，或 [{ type: 'text', text }, { type: 'image', source: { media_type, data } }]
export async function askOnce({ cfg, model, system = '', content, timeoutMs = 60000, fetchImpl }) {
  const target = helperTarget(cfg, model);
  const user = Array.isArray(content) ? content.map((b) => (b.type === 'image' ? { type: 'image_url', image_url: { url: `data:${b.source.media_type};base64,${b.source.data}` } } : b)) : content;
  const r = await chatCompletion({ target, stream: false, signal: AbortSignal.timeout(timeoutMs), maxTokens: 4000, ...(fetchImpl ? { fetchImpl } : {}),
    messages: [...(system ? [{ role: 'system', content: system }] : []), { role: 'user', content: user }] });
  return (r.content || '').trim();
}
