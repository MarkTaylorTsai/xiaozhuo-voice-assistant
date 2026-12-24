// Claude（Anthropic API）：用使用者自己的 API 金鑰，走官方 SDK 的 Messages API。
// 對話紀錄在 api-brain.mjs 裡是 OpenAI 的樣子，這裡負責兩邊互轉，回傳的格式跟 llm.mjs 的 chatCompletion 一樣。
// 這個專案不提供 Claude 訂閱（claude.ai）登入：Anthropic 不允許第三方程式這樣做。
import Anthropic from '@anthropic-ai/sdk';

const THINKING = new Set(['thinking', 'redacted_thinking']);
const EFFORT = /^claude-(?:opus|sonnet|haiku|fable)-5/;
const SEARCH = /^claude-(?:opus|sonnet|fable)-5/;      // 官方網路搜尋（web_search_20260209）支援的模型

// 只明確給 API 金鑰：authToken 設成 null，環境裡就算有別的登入憑證也不會用到。
export const claudeClient = (target, fetchImpl) => new Anthropic({ apiKey: target.apiKey, authToken: null, baseURL: target.baseURL, maxRetries: 0, ...(fetchImpl ? { fetch: fetchImpl } : {}) });

function part(p) {
  if (typeof p === 'string') return { type: 'text', text: p };
  if (p?.type !== 'image_url') return { type: 'text', text: p?.text || '' };
  const m = String(p.image_url?.url || '').match(/^data:([^;]+);base64,(.*)$/s);
  if (!m) return { type: 'text', text: '（圖片格式不對）' };
  return { type: m[1] === 'application/pdf' ? 'document' : 'image', source: { type: 'base64', media_type: m[1], data: m[2] } };
}
const parts = (c) => (Array.isArray(c) ? c : c ? [c] : []).map(part).filter((b) => b.type !== 'text' || b.text.trim());

// 之前幾輪的思考內容不用送回去（只有目前這一輪、工具用到一半時一定要原樣帶著）。
export const withoutThinking = (blocks) => blocks.filter((b) => !THINKING.has(b.type));

export function toClaude(messages) {
  const system = [], out = [];
  const add = (role, blocks) => {
    if (!blocks.length) return;
    const last = out[out.length - 1];
    if (last?.role === role) last.content.push(...blocks); else out.push({ role, content: [...blocks] });
  };
  for (const m of messages) {
    if (m.role === 'system') system.push(...parts(m.content));
    else if (m.role === 'tool') add('user', [{ type: 'tool_result', tool_use_id: m.tool_call_id, content: String(m.content || '（沒有輸出）') }]);
    else if (m.role === 'assistant') {
      if (m.claude_content?.length) { add('assistant', m.claude_content); continue; }
      const calls = (m.tool_calls || []).map((c) => { let input = {}; try { input = JSON.parse(c.function.arguments || '{}'); } catch {} return { type: 'tool_use', id: c.id, name: c.function.name, input }; });
      add('assistant', [...parts(m.content), ...calls]);
    } else add('user', parts(m.content));
  }
  return { system, messages: out };
}

// 一次呼叫。回傳 { content, reasoning, toolCalls, usage, finish, raw }；raw 是原始的內容區塊，下一次要原樣送回去。
export async function claudeMessages({ target, messages, tools, signal, onText, fetchImpl, maxTokens = 32000, makeError }) {
  const c = toClaude(messages);
  if (c.system.length) c.system[c.system.length - 1] = { ...c.system[c.system.length - 1], cache_control: { type: 'ephemeral' } };
  const list = (tools || []).map((t) => ({ name: t.function.name, description: t.function.description, input_schema: t.function.parameters }));
  if (list.length && target.search !== false && SEARCH.test(target.model)) list.push({ type: 'web_search_20260209', name: 'web_search', max_uses: 5 });
  const body = {
    model: target.model, max_tokens: maxTokens, messages: c.messages, cache_control: { type: 'ephemeral' },
    ...(c.system.length ? { system: c.system } : {}), ...(list.length ? { tools: list } : {}),
    ...(EFFORT.test(target.model) ? { output_config: { effort: target.effort || 'medium' } } : {}),
  };
  let msg;
  try {
    const stream = claudeClient(target, fetchImpl).messages.stream(body, { signal });
    if (onText) stream.on('text', (d) => { if (d) onText(d); });
    msg = await stream.finalMessage();
  } catch (e) {
    if (e instanceof Anthropic.APIError && e.status) throw makeError(e.status, JSON.stringify(e.error || { message: e.message }));
    throw e;   // 斷線、被打斷：外面照原本的方式重試或收尾
  }
  if (msg.stop_reason === 'refusal') throw makeError(422, JSON.stringify({ message: 'Claude 基於安全規則拒絕回答這個要求' }));
  const cut = msg.stop_reason === 'max_tokens';     // 話講到一半被截斷：工具參數不完整，不能拿去執行
  return {
    content: msg.content.filter((b) => b.type === 'text').map((b) => b.text).join(''), reasoning: '',
    toolCalls: msg.content.filter((b) => b.type === 'tool_use').map((b) => ({ id: b.id, type: 'function', function: { name: b.name, arguments: cut ? '（截斷）' : JSON.stringify(b.input ?? {}) } })),
    usage: msg.usage, finish: msg.stop_reason, raw: msg.content,
  };
}

// 測金鑰對不對：列出模型，不花錢。
export async function claudeCheckKey(target, fetchImpl) {
  await claudeClient(target, fetchImpl).models.list({ limit: 1 }, { timeout: 20000 });
}
