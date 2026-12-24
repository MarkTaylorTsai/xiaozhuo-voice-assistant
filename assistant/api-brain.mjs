// 大腦：Claude（Anthropic Messages API）或任何 OpenAI 相容的模型，自己跑「模型要用工具 → 執行 → 把結果送回去」的迴圈。
// 對外：start、send、note、interrupt、stop，事件 text、break、tool、done、error、closed、standby。
import { EventEmitter } from 'node:events';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { toolList, interjection, persona, workerPersona, gateTool, turnStamp, addNote, PAUSE_REASON } from './brain.mjs';
import { builtinTools } from './builtin.mjs';
import { chatCompletion, toJsonSchema, parseArgs, ApiError } from './llm.mjs';
import { Retry } from './reconnect.mjs';
import { withoutThinking } from './anthropic.mjs';

const def = (name, description, inputSchema, handler) => ({ name, description, inputSchema, handler });
const sleep = (ms, signal) => new Promise((r) => { const t = setTimeout(r, ms); signal?.addEventListener?.('abort', () => { clearTimeout(t); r(); }, { once: true }); });
const KEEP_IMAGES = 2;          // 對話紀錄裡只留最近幾則訊息的圖片，舊的換成一行字（截圖很大）

export class ApiBrain extends EventEmitter {
  // opts.target：providers.mjs 的 resolveTarget() 結果；opts.fetch：測試用的假 fetch
  constructor(cfg, assist = null, opts = {}) {
    super();
    this.cfg = cfg;
    this.assist = assist;
    this.role = opts.role || 'main';
    this.tasks = opts.tasks || null;
    this.peer = opts.peer || null;
    this.phone = opts.phone || null;
    this.showPairing = opts.showPairing || (() => {});
    this.target = opts.target;
    this.fetchImpl = opts.fetch || ((...a) => fetch(...a));
    this.turn = null;
    this.notes = [];
    this.queue = [];
    this.history = [];
    this.busy = false;
    this.closed = false;
    this.running = false;
    this.confirm = null;
    this.control = null;
    this.ownSteps = 0;
    this.controlOk = false;
    this.abort = null;
    this.noTools = this.target?.tools === false;
    this.noVision = !this.target?.vision;
    this.noStream = false;
    this.noReasoning = false;
    this.toolNames = [];
    this.front = this.role === 'main' ? opts.front || null : null;   // 前台狀態（front.mjs）：一輪做太久時附上排隊訊息
  }

  interjection() { return interjection(this); }

  get pdf() { return this.target?.api === 'anthropic'; }
  get kit() { return this.noTools ? 'none' : 'basic'; }
  get via() { return this.target?.provider; }

  start() {
    // 小桌自己的工具（brain.mjs 的 toolList），再加上基本的檔案、指令工具。
    const own = toolList(this, def).map((d) => ({ ...d, full: 'mcp__xiaozhuo__' + d.name }));
    const basic = builtinTools({ make: def, getCwd: () => this.cfg.cwd || os.homedir(), signal: () => this.abort?.signal, canPdf: () => this.pdf,
      shellSeconds: this.role === 'main' ? Number(this.cfg.mainShellSeconds) || 30 : 300 }).map((d) => ({ ...d, full: d.name }));
    this.defs = [...own, ...basic];
    this.byName = new Map(this.defs.map((d) => [d.name, d]));
    this.toolNames = this.defs.map((d) => d.full);
    this.apiTools = this.defs.map((d) => ({ type: 'function', function: { name: d.name, description: d.description, parameters: toJsonSchema(d.inputSchema, this.target.schema) } }));
  }

  system() {
    const p = this.role === 'worker' ? workerPersona(this.assist, this.kit) : persona(this.cfg, this.assist, this.tasks, this.peer, this.kit);
    const where = `你在使用者的 ${process.platform === 'win32' ? 'Windows' : process.platform === 'darwin' ? 'macOS' : 'Linux'} 電腦上運作，工作資料夾是 ${this.cfg.cwd || os.homedir()}。你目前用的模型是 ${this.target.name} 的 ${this.target.model}。${this.noVision ? '這個模型看不到圖片：看螢幕的工具只會告訴你截圖拿到了，看不到內容，要照實告訴使用者。' : ''}`;
    return where + (this.target.api === 'anthropic' && this.target.search !== false ? '你有 web_search 可以搜尋網路。' : '') + '\n' + p;
  }

  note(text, tag) { addNote(this.notes, String(text).replace(/[\[\]\r\n]/g, ' ').slice(0, 200), tag); }

  send(text, opts = {}) {
    this.busy = true;
    const stamp = turnStamp(opts, this.notes);
    this.notes = [];
    this.queue.push({ text, stamp, opts });
    if (!this.running) this.pump();
  }

  async pump() {
    this.running = true;
    while (this.queue.length && !this.closed) await this.runTurn(this.queue.shift());
    this.running = false;
  }

  userMessage(text, images, extra = {}) {
    if (!images.length) return { role: 'user', content: text, ...extra };
    return { role: 'user', ...extra, content: [{ type: 'text', text }, ...images.map((i) => ({ type: 'image_url', image_url: { url: `data:${i.mime};base64,${i.data}` } }))] };
  }

  async runTurn({ text, stamp, opts }) {
    this.busy = true;
    this.ownSteps = 0;
    this.controlOk = false;
    this.remote = !!opts.line;
    this.turn = { user: text, reply: '', tools: [] };
    this.partial = '';
    const ac = new AbortController();
    this.abort = ac;
    const start = this.history.length;
    const images = (opts.line?.images || []).map((x) => ({ mime: x.mediaType, data: x.data }));
    // 其他家模型不一定能直接看 PDF：附上的 PDF 改成請它用工具讀本機檔案。
    const docs = (opts.line?.files || []).filter((f) => f.doc);
    if (this.pdf) images.push(...docs.map((f) => ({ mime: f.doc.mediaType, data: f.doc.data })));
    const pdfs = this.pdf ? [] : docs;
    const pdfNote = pdfs.length ? '\n（這個模型沒辦法直接看附件：' + pdfs.map((f) => `「${f.name}」在 ${f.path}`).join('、') + '，需要內容請用工具讀檔。）' : '';
    this.sys = this.system();     // 這一輪裡系統提示固定不變（快取才有用，思考內容也才接得上）
    this.history.push(this.userMessage(`${stamp}\n${text}${pdfNote}`, images, { _turn: true }));
    let ok = true, error = null, usage = null, result = '', steps = 0, auth = false;
    const max = this.role === 'worker' ? 150 : 40;
    try {
      for (;;) {
        if (++steps > max) { ok = false; error = '步驟太多，先停下來了'; break; }
        this.partial = '';
        const r = await this.complete(ac.signal);
        if (ac.signal.aborted) throw new Error('aborted');
        usage = r.usage || usage;
        const msg = { role: 'assistant', content: r.content || (r.toolCalls.length ? null : '') };
        if (r.toolCalls.length) msg.tool_calls = r.toolCalls;
        if (r.reasoning) msg.reasoning_content = r.reasoning;
        if (r.raw?.length) msg.claude_content = r.raw;
        this.history.push(msg);
        this.partial = '';
        if (r.content) { result = r.content; this.emit('break'); }
        if (r.finish === 'pause_turn') continue;        // Claude 的網路搜尋還沒做完，接著跑
        if (!r.toolCalls.length) break;
        const pics = [];
        for (const call of r.toolCalls) {
          const out = ac.signal.aborted ? { text: '（被打斷，沒有執行）', images: [] } : await this.runTool(call);
          this.history.push({ role: 'tool', tool_call_id: call.id, content: out.text, _name: call.function.name });
          pics.push(...out.images);
        }
        if (ac.signal.aborted) throw new Error('aborted');
        if (pics.length) this.history.push(this.userMessage('（這是上面工具回傳的畫面）', pics));
      }
    } catch (e) {
      ok = false;
      if (ac.signal.aborted) error = '被打斷了';
      else {
        auth = e instanceof ApiError && e.auth;
        error = auth ? `${this.target.name} 的金鑰不對或沒有權限（${e.message.slice(0, 120)}）` : e.message;
      }
      if (this.partial) this.history.push({ role: 'assistant', content: this.partial + '（被打斷）' });
      // 什麼都沒回到就失敗：把這一輪拿掉，免得紀錄裡留下沒人回答的話（備援模型會接手回答）
      if (this.history.length === start + 1 && !this.partial) this.history.length = start;
    }
    this.partial = '';
    this.repair();
    this.trim();
    if (this.abort === ac) this.abort = null;
    this.busy = false;
    if (this.turn && this.assist?.journal) {
      try { this.assist.journal.add({ user: this.turn.user, reply: this.turn.reply, tools: this.turn.tools }); } catch {}
    }
    this.turn = null;
    this.emit('done', { ok, login: auth, auth, error, usage, result, via: this.target.provider });
  }

  // 一次模型呼叫：遇到「這個模型不支援某功能」就關掉那個功能重試；暫時性錯誤（429、5xx、網路）等一下再試。
  // 快速重試兩次還不行、而且是網路或伺服器暫時的問題：指數退避一直等（至少 30 分鐘），網路回來從同一步接著做。
  // longRetry 設成 false（備援鏈裡後面還有別的模型）就照原本快速放棄，讓下一個模型接手。
  async complete(signal) {
    const retry = this.longRetry === false ? null : new Retry(this.cfg);
    let waiting = null;
    const back = () => {
      if (!waiting) return;
      this.netWait = null;
      this.emit('reconnected', { since: waiting.since, ms: Date.now() - waiting.since, attempts: waiting.attempt });
      waiting = null;
    };
    for (let attempt = 0; ; attempt++) {
      let spoke = false;
      const useTools = !this.noTools && this.apiTools.length > 0;
      const stream = !this.noStream && (this.target.streamTools || !useTools);
      try {
        const r = await chatCompletion({
          target: this.target, messages: this.payload(), tools: useTools ? this.apiTools : undefined, stream, signal, fetchImpl: this.fetchImpl,
          onText: (t) => { spoke = true; back(); this.partial += t; if (this.turn) this.turn.reply += t; this.emit('text', t); },
        });
        back();
        return r;
      } catch (e) {
        if (signal.aborted || spoke) throw e;
        if (e instanceof ApiError) {
          const u = e.unsupported;
          if (u === 'tools' && !this.noTools) { this.noTools = true; this.sys = null; this.emit('notice', `${this.target.model} 不支援工具呼叫，改成只能聊天`); continue; }
          if (u === 'vision' && !this.noVision) { this.noVision = true; this.sys = null; this.emit('notice', `${this.target.model} 看不到圖片，圖片改成文字說明`); continue; }
          if (u === 'reasoning' && !this.noReasoning) { this.noReasoning = true; continue; }
          if (u === 'stream' && !this.noStream) { this.noStream = true; continue; }
          if (e.retryable && attempt < 2) { await sleep(1000 * 3 ** attempt, signal); continue; }
        } else if (attempt < 1 && e?.name !== 'AbortError') { await sleep(1000, signal); continue; }   // 網路斷一下
        const net = e instanceof ApiError ? e.retryable && !/quota|billing|insufficient|credit/i.test(e.message) : e?.name !== 'AbortError';
        const s = net && retry ? retry.schedule() : null;
        if (s) {
          waiting = this.netWait = { since: s.since, attempt: s.attempt, delay: s.delay, why: String(e?.message || '').slice(0, 160) };
          this.emit('reconnecting', { ...waiting, first: s.attempt === 1 });
          await sleep(s.delay, signal);
          if (!signal.aborted) continue;
        }
        this.netWait = null;
        throw e;
      }
    }
  }

  // 對話紀錄 → 這一次要送的訊息。依模型目前的能力轉換：看不到圖就換成文字、不能用工具就把工具紀錄改寫成一般文字。
  payload() {
    const out = [{ role: 'system', content: this.sys || this.system() }];
    const now = this.history.findLastIndex((m) => m._turn);
    for (const [i, m] of this.history.entries()) {
      let x = {};
      for (const [k, v] of Object.entries(m)) if (!k.startsWith('_')) x[k] = v;
      if (this.noReasoning) delete x.reasoning_content;
      if (x.claude_content && i < now) x.claude_content = withoutThinking(x.claude_content);
      if (Array.isArray(x.content) && this.noVision) {
        const n = x.content.filter((p) => p.type === 'image_url').length;
        x.content = x.content.filter((p) => p.type === 'text').map((p) => p.text).join('\n') + `\n（這裡有 ${n} 張圖，但目前的模型看不到圖片）`;
      }
      if (this.noTools) {
        if (x.role === 'tool') x = { role: 'user', content: `〔工具 ${m._name || ''} 的結果〕\n${x.content}` };
        else if (x.tool_calls) {
          const names = x.tool_calls.map((c) => c.function.name).join('、');
          x = { role: 'assistant', content: `${x.content || ''}（用了工具：${names}）` };
        }
      }
      out.push(x);
    }
    return out;
  }

  // 執行一個工具：檢查參數 → 危險動作把關→ 執行 → 整理成文字和圖片。
  async runTool(call) {
    const name = call.function.name;
    const d = this.byName.get(name);
    const full = d ? d.full : name;
    const args = parseArgs(call.function.arguments);
    if (this.turn) this.turn.tools.push(full.replace('mcp__xiaozhuo__', ''));
    this.emit('tool', full, args || {});
    const text = (t) => ({ text: t, images: [] });
    if (!d) return text(`沒有叫做「${name}」的工具。`);
    if (args === null) return text('參數不是合法的 JSON，請重新呼叫一次。');
    const parsed = z.object(d.inputSchema || {}).safeParse(args);
    if (!parsed.success) return text('參數不對：' + parsed.error.issues.map((i) => `${i.path.join('.') || '參數'} ${i.message}`).join('；'));
    if (this.pausing) { this.pauseHit = true; return text('沒有執行：' + PAUSE_REASON); }   // 重開前暫停
    const seen = parsed.data.file_path ? { ...parsed.data, file_path: path.resolve(this.cfg.cwd || os.homedir(), parsed.data.file_path) } : parsed.data;
    const g = await gateTool(this, full, seen);
    if (g?.decision === 'deny') return text('沒有執行：' + g.reason);
    let out;
    try {
      out = this.toolOutput(await d.handler(parsed.data, {}));
    } catch (e) {
      out = text('工具出錯：' + e.message);
    }
    const extra = this.interjection();   // 一輪做太久、有訊息在排隊：附在工具結果後面（front.mjs）
    if (extra) out.text += '\n\n' + extra;
    return out;
  }

  toolOutput(r) {
    const texts = [], images = [];
    for (const c of r?.content || []) {
      if (c.type === 'text') texts.push(c.text);
      else if (c.type === 'image') {
        if (c.mimeType === 'application/pdf') { images.push({ mime: c.mimeType, data: c.data }); texts.push('（PDF 附在下一則訊息）'); continue; }
        if (this.noVision) texts.push('（拿到一張截圖，但目前的模型看不到圖片內容）');
        else { images.push({ mime: c.mimeType || 'image/jpeg', data: c.data }); texts.push(`（截圖 ${images.length} 附在下一則訊息）`); }
      }
    }
    const body = texts.join('\n') || '（完成，沒有輸出）';
    return { text: r?.isError ? '錯誤：' + body : body, images };
  }

  // 模型要了工具卻沒拿到結果（被打斷）：補上「沒有執行」，不然下一次呼叫會被 API 拒絕。
  repair() {
    const h = this.history;
    for (let i = 0; i < h.length; i++) {
      const calls = h[i].tool_calls;
      if (!calls) continue;
      let j = i + 1;
      const got = new Set();
      while (j < h.length && h[j].role === 'tool') got.add(h[j++].tool_call_id);
      const missing = calls.filter((c) => !got.has(c.id)).map((c) => ({ role: 'tool', tool_call_id: c.id, content: '（被打斷，沒有執行）', _name: c.function.name }));
      if (missing.length) h.splice(j, 0, ...missing);
    }
  }

  // 對話太長就從最舊的一輪開始丟（一定從使用者開口的那一則切，才不會留下沒頭沒尾的工具結果）。
  trim() {
    const maxMsgs = Math.max(10, Number(this.cfg.historyMessages) || 80);
    const maxChars = Math.max(20000, Number(this.cfg.historyChars) || 300000);
    const size = () => this.history.reduce((n, m) => n + (typeof m.content === 'string' ? m.content.length : JSON.stringify(m.content || '').length) + JSON.stringify(m.tool_calls || '').length, 0);
    while (this.history.length > maxMsgs || size() > maxChars) {
      const next = this.history.findIndex((m, i) => i > 0 && m._turn);
      if (next <= 0) break;
      this.history.splice(0, next);
    }
    let seen = 0;
    for (let i = this.history.length - 1; i >= 0; i--) {
      const m = this.history[i];
      if (!Array.isArray(m.content) || !m.content.some((p) => p.type === 'image_url')) continue;
      if (++seen <= KEEP_IMAGES) continue;
      const n = m.content.filter((p) => p.type === 'image_url').length;
      m.content = m.content.filter((p) => p.type === 'text').map((p) => p.text).join('\n') + `（這裡原本有 ${n} 張圖，已經從紀錄裡拿掉）`;
    }
  }

  // 重開前暫停：之後的工具呼叫一律不執行（brain.mjs 的 Brain 也有同樣的方法）
  pause() { this.pausing = true; }

  async interrupt() {
    if (!this.busy) return;
    this.abort?.abort();
  }

  stop() {
    this.closed = true;
    this.queue = [];
    this.abort?.abort();
  }
}
