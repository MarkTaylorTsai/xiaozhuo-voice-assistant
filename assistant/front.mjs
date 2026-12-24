// 前台（跟你對話的小桌自己）這一輪在做什麼：給手機、桌面版的狀態列看，也給「收到」那句自動回覆用。
//   begin()：ask() 開始一輪；step()：大腦每用一個工具；say()：大腦寫出來的話（取最近一句中文當說明）；end()：這一輪結束。
//   snapshot()：{ busy, trigger, source, steps, label, latest, startedAt, seconds, queued, queue, recent, statusText }
// 一輪做太久（預設 10 分鐘或 25 步）時，interjection() 會把排隊訊息的摘要交給大腦（brain.mjs 的 PostToolUse hook 附在工具結果後面），
// 讓前台可以先簡短回覆（reply_queued_messages）或改變優先順序。只附在「工具做完之後」，不擋、不改任何工具呼叫；重開前暫停時不附。
import { EventEmitter } from 'node:events';
import { phoneStepLabel } from './tasks.mjs';

const SCREEN = new Set(['look_at_screen', 'mouse_click', 'mouse_drag', 'mouse_scroll', 'press_keys', 'type_text']);
const SOURCE_TEXT = { phone: '手機 App', line: 'LINE', voice: '語音', proactive: '主動開口', overheard: '接著處理聽到的話', system: '系統通知', call: '手機通話' };
const CJK = /[㐀-鿿]/;
const clip = (s, n) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };
export const minutesOf = (ms) => Math.max(0, Math.floor(ms / 60000));
const ago = (ms) => (ms < 60000 ? `${Math.max(1, Math.round(ms / 1000))} 秒` : `${minutesOf(ms)} 分鐘`);

// 前台一步的中文說明：操作滑鼠鍵盤、看螢幕都算「操作畫面」，其他沿用背景工作的說法
export function frontStepLabel(name, input = {}) {
  const n = String(name || '').replace(/^mcp__.+__/, '');
  if (SCREEN.has(n)) return '操作畫面';
  if (n === 'reply_queued_messages') return '先回覆排隊的訊息';
  if (n === 'start_background_task') return '交給背景' + (input?.title ? '：' + clip(input.title, 20) : '');
  return phoneStepLabel(name, input);
}

export const DEFAULTS = { afterMinutes: 10, afterSteps: 25, everyMinutes: 5, everySteps: 15 };

export class FrontTracker extends EventEmitter {
  // queue()：排隊等前台處理的訊息（main.mjs 的 lineQueue）；busy()：前台是不是真的還在忙（turnDone、brain.busy）
  constructor({ queue = () => [], busy = null, now = Date.now, cfg = {} } = {}) {
    super();
    this.queue = queue;
    this.busyFn = busy;
    this.now = now;
    const c = { ...DEFAULTS, ...(cfg || {}) };
    this.cfg = { afterMs: Number(c.afterMinutes) * 60000, afterSteps: Number(c.afterSteps), everyMs: Number(c.everyMinutes) * 60000, everySteps: Number(c.everySteps), off: c.enabled === false };
    this.turn = null;
    this.seen = new WeakSet();   // 已經插進這一輪給大腦看過的排隊訊息
    this.seq = 0;
  }

  begin({ text = '', source = 'voice' } = {}) {
    this.turn = { id: ++this.seq, trigger: clip(text, 120), source, startedAt: this.now(), count: 0, steps: [], latest: '', said: '', injectedAt: 0, injectedStep: 0, injections: 0 };
    this.emit('change');
  }

  step(name, input) {
    const t = this.turn;
    if (!t) return;
    t.count++;
    t.steps.push({ at: this.now(), label: frontStepLabel(name, input) });
    if (t.steps.length > 30) t.steps.shift();
    t.said = '';             // 新的一步：之後寫的話才是這一步的說明
    this.emit('change');
  }

  // 大腦寫出來的字（串流片段）：留最近一句有中文的，當成「最近一步在做什麼」的補充說明
  say(delta) {
    const t = this.turn;
    if (!t) return;
    t.said = (t.said + String(delta || '')).slice(-400);
    const parts = t.said.split(/[。！？!?\n]/).map((s) => s.trim()).filter((s) => CJK.test(s) && s.length >= 4);
    if (parts.length) t.latest = clip(parts[parts.length - 1], 40);
  }

  end() {
    if (!this.turn) return;
    this.turn = null;
    this.emit('change');
  }

  get busy() { return !!this.turn && (this.busyFn ? !!this.busyFn() : true); }

  // 「操作畫面：先點開套件中心」這種一句話：最近一步 + 大腦最近說的那句
  activity() {
    const t = this.turn;
    if (!t) return '';
    const last = t.steps[t.steps.length - 1]?.label || '';
    if (!last) return t.latest || '想怎麼做';
    return t.latest && !last.includes('：') ? `${last}：${t.latest}` : last;
  }

  pending() { return (this.queue() || []).filter((m) => !m.handled); }

  snapshot() {
    const at = this.now();
    const q = this.pending();
    const queue = q.slice(0, 10).map((m) => ({ from: m.call ? '手機通話' : String(m.userId || '').startsWith('phone:') ? '手機 App' : 'LINE', preview: clip((m.voice ? '〔語音〕' : '') + (m.text || (m.images?.length ? '〔圖片〕' : m.files?.length ? '〔檔案〕' : '')), 60), at: m.at || 0 }));
    if (!this.busy) {
      return { busy: false, trigger: '', source: '', sourceText: '', steps: 0, label: '', latest: '', startedAt: 0, seconds: 0, minutes: 0, queued: q.length, queue, recent: [],
        statusText: q.length ? `小桌有 ${q.length} 則訊息準備處理` : '' };
    }
    const t = this.turn;
    const seconds = Math.max(0, Math.round((at - t.startedAt) / 1000));
    const label = this.activity();
    const minutes = minutesOf(at - t.startedAt);
    let statusText = `小桌正在處理：${t.trigger || label || '手上的事'}（${t.count ? `第 ${t.count} 步，` : ''}已 ${minutes ? minutes + ' 分鐘' : seconds + ' 秒'}）`;
    if (q.length) statusText += `，另有 ${q.length} 則訊息排隊中`;
    return { busy: true, trigger: t.trigger, source: t.source, sourceText: SOURCE_TEXT[t.source] || '', steps: t.count, label, latest: t.latest, startedAt: t.startedAt, seconds, minutes,
      queued: q.length, queue, recent: t.steps.slice(-10).map((s) => ({ at: s.at, label: s.label })), statusText };
  }

  // 「收到」那句自動回覆：說清楚手上在做什麼、做多久了
  autoReply(background = 0) {
    const bg = background ? `（背景還有 ${background} 件工作在跑，不受影響）` : '';
    if (!this.busy) return '收到，我馬上處理這則。' + bg;
    const t = this.turn;
    const m = minutesOf(this.now() - t.startedAt);
    const what = t.trigger ? `「${clip(t.trigger, 30)}」` : '手上的事';
    const where = this.activity();
    const detail = [where && where !== '想怎麼做' ? `目前在${where}` : '', t.count ? `第 ${t.count} 步` : '', m ? `已 ${m} 分鐘` : '剛開始'].filter(Boolean).join('，');
    return `收到，我正在處理${what}（${detail}），做完馬上處理這則。` + bg;
  }

  // 大腦先回覆排隊的訊息（reply_queued_messages）：傳給大腦看過的那幾則的傳送者（還沒插話過就全部）。
  // handled = 已經處理完，那幾則從排隊拿掉（queueArr 是 main.mjs 的 lineQueue 本身）；沒看過的新訊息照樣留著。
  async replyQueued(text, handled, send) {
    const all = this.queue() || [];
    const seenList = all.filter((m) => this.seen.has(m));
    const list = seenList.length ? seenList : all.slice();
    if (!list.length) return { count: 0, to: [], text: '現在沒有排隊的訊息，不用回覆。' };
    const to = [...new Map(list.map((m) => [m.userId, m])).values()];
    for (const m of to) await send(m, String(text).trim());
    for (const m of list) m.replied = true;
    if (handled) { for (const m of list) { const i = all.indexOf(m); if (i >= 0) all.splice(i, 1); } this.emit('change'); }
    return { count: list.length, to, text: handled ? `這 ${list.length} 則已經從排隊拿掉。` : '這幾則還在排隊，這一輪結束後會照常處理。' };
  }

  // 這一輪做太久而且有新的排隊訊息：回傳要插給大腦看的摘要（沒有就回空字串）。呼叫一次就算插過了。
  interjection() {
    const t = this.turn;
    if (!t || this.cfg.off) return '';
    const at = this.now();
    const long = at - t.startedAt >= this.cfg.afterMs || t.count >= this.cfg.afterSteps;
    if (!long) return '';
    if (t.injections && at - t.injectedAt < this.cfg.everyMs && t.count - t.injectedStep < this.cfg.everySteps) return '';
    const q = this.pending();
    const fresh = q.filter((m) => !this.seen.has(m));
    if (!fresh.length) return '';
    for (const m of q) this.seen.add(m);
    t.injectedAt = at; t.injectedStep = t.count; t.injections++;
    const lines = q.slice(0, 8).map((m, i) => {
      const from = String(m.userId || '').startsWith('phone:') ? '手機 App' : 'LINE';
      const body = clip((m.voice ? '〔語音〕' : '') + (m.text || '') + (m.images?.length ? `〔附 ${m.images.length} 張圖〕` : '') + (m.files?.length ? `〔附 ${m.files.length} 個檔案〕` : ''), 200);
      return `${i + 1}. （${from}，${ago(at - (m.at || at))}前${this.seen.has(m) && !fresh.includes(m) ? '，之前提過' : ''}）${body}`;
    });
    this.emit('injected', { count: q.length, fresh: fresh.length });
    return `〔系統插話，不是工具結果〕你這一輪（「${clip(t.trigger, 40)}」）已經做了 ${t.count} 步、${minutesOf(at - t.startedAt)} 分鐘。這段時間使用者另外傳來 ${q.length} 則訊息在排隊，原本要等這一輪結束才處理：
${lines.join('\n')}${q.length > 8 ? `\n…還有 ${q.length - 8} 則` : ''}
先看一眼再決定：
- 很快就能回答的（問進度、簡單問題）：用 reply_queued_messages 先簡短回覆；真的處理完了才設 handled: true，否則這一輪結束後還是會照常處理。
- 比手上的事急的：把手上的事停在安全的地方（正在做到一半的那個畫面操作先做完，不要留下半套的設定），簡短說明停在哪裡就結束這一輪，系統會接著處理排隊的訊息。
- 都不急：不用回，繼續手上的事。
不要因為這段提示重做或跳過正在進行的步驟。`;
  }
}
