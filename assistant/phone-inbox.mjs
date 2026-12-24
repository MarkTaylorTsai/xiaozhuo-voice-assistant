// 「待你決定」收件匣：所有等使用者拍板的事集中在手機 App 的一個分頁。
//   來源：小桌執行刪除、推送、對外發送前要問的確認（口頭、LINE、手機聊天、背景工作）。
//   每一件有一行白話背景說明，可以回「同意」「不同意」或「回一句話」，回覆會送回原來的流程（由加進來的人給 onReply）。
//   新增一件時推播一次；同一件（同一個 key）不管加幾次都只推一次。
//
// API（phone.mjs 的 routes，簽章驗過才會到這裡）：
//   GET  /phone/inbox                → { now, open, items }
//   POST /phone/inbox/<id>/reply     { action: 'yes' | 'no' | 'text', text } → { ok, message }
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { EventEmitter } from 'node:events';

const KEEP_DONE = 40;                  // 處理完的留幾件給 App 看
const KEEP_DONE_MS = 3 * 86400e3;      // 處理完的留多久
const MAX_TEXT = 2000;
const clip = (s, n) => { s = String(s ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

export const SOURCE_TEXT = { voice: '電腦前口頭確認', chat: '手機或 LINE 交代的事', task: '背景工作', peer: '另一台電腦派來的工作' };

export class Inbox extends EventEmitter {
  // push(item)：新的一件要推播時呼叫（只會呼叫一次）
  constructor({ dir, now = Date.now, log = () => {}, push = () => {} }) {
    super();
    this.file = path.join(dir, 'phone', 'inbox.json');
    fs.mkdirSync(path.dirname(this.file), { recursive: true });
    this.now = now;
    this.log = log;
    this.push = push;
    this.handlers = new Map();         // 件的編號 → onReply（只在這次執行有效）
    this.kinds = new Map();            // 種類 → onReply（重開後也接得回去）
    this.items = [];
    this.pushed = [];                  // 推過的 key
    this.load();
  }

  load() {
    let d = {};
    try { d = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch {}
    this.items = Array.isArray(d.items) ? d.items : [];
    this.pushed = Array.isArray(d.pushed) ? d.pushed : [];
    this.loaded = true;
  }
  save() {
    const t = this.now();
    const open = this.items.filter((x) => x.status === 'open');
    const done = this.items.filter((x) => x.status !== 'open' && t - (x.doneAt || x.at) < KEEP_DONE_MS).slice(-KEEP_DONE);
    this.items = [...open, ...done].sort((a, b) => a.at - b.at);
    if (this.pushed.length > 500) this.pushed = this.pushed.slice(-500);
    try {
      const tmp = this.file + '.tmp';
      fs.writeFileSync(tmp, JSON.stringify({ items: this.items, pushed: this.pushed }, null, 1));
      fs.renameSync(tmp, this.file);
    } catch (e) { this.log('收件匣存不進去：' + e.message); }
  }

  // 重開之後：還開著、但原本的流程已經不在了的（例如口頭確認），標成失效。能接回去的種類（kinds 有登記）留著。
  expireOrphans() {
    let n = 0;
    for (const x of this.items) if (x.status === 'open' && !this.handlers.has(x.id) && !this.kinds.has(x.kind)) { this.finish(x, 'expired', '小桌重新啟動過，原本等你回答的流程已經結束了'); n++; }
    if (n) { this.save(); this.emit('change'); }
    return n;
  }

  onKind(kind, fn) { this.kinds.set(kind, fn); }

  // 加一件。key 一樣而且還開著：只更新內容和回覆方式，不再推播。回傳那一件。
  add({ key, kind, title, background = '', detail = '', source = '', meta, onReply }) {
    key = String(key || crypto.randomUUID());
    let x = this.items.find((i) => i.key === key && i.status === 'open');
    if (!x) {
      x = { id: crypto.randomBytes(6).toString('hex'), key, kind: String(kind || 'other'), at: this.now(), status: 'open' };
      this.items.push(x);
    }
    Object.assign(x, { title: clip(title, 200), background: clip(background, 240), detail: clip(detail, 600), source: SOURCE_TEXT[source] || clip(source, 30) });
    if (meta !== undefined) x.meta = meta;
    if (onReply) this.handlers.set(x.id, onReply);
    this.save();
    this.emit('change');
    if (!this.pushed.includes(key)) {
      this.pushed.push(key);
      this.save();
      try { const r = this.push(x); r?.catch?.((e) => this.log('收件匣推播失敗（不重送）：' + e.message)); } catch (e) { this.log('收件匣推播失敗（不重送）：' + e.message); }
    }
    return x;
  }

  get(idOrKey) { return this.items.find((x) => x.id === idOrKey) || this.items.find((x) => x.key === idOrKey && x.status === 'open') || null; }
  open() { return this.items.filter((x) => x.status === 'open'); }
  openCount() { return this.open().length; }

  finish(x, status, why = '') {
    x.status = status;
    x.doneAt = this.now();
    if (why) x.why = clip(why, 200);
    this.handlers.delete(x.id);
  }

  // 原本的流程自己結束了（例如你在電腦前口頭回答了、等太久當作不要）：從待決定移掉。
  close(idOrKey, why = '已經在別的地方處理了') {
    const x = this.get(idOrKey);
    if (!x || x.status !== 'open') return false;
    this.finish(x, 'closed', why);
    this.save();
    this.emit('change');
    return true;
  }

  // 從手機回覆。回傳 { ok, message } 或 { ok:false, error, code }。
  async reply(id, { action, text } = {}) {
    const x = this.items.find((i) => i.id === id);
    if (!x) return { ok: false, code: 404, error: '找不到這一件，可能已經過期被清掉了' };
    if (x.status !== 'open') return { ok: false, code: 409, error: x.status === 'answered' ? '這件已經回覆過了' : '這件已經結束了：' + (x.why || '不用再決定') };
    if (!['yes', 'no', 'text'].includes(action)) return { ok: false, code: 400, error: '回覆的種類不對' };
    text = String(text || '').trim().slice(0, MAX_TEXT);
    if (action === 'text' && !text) return { ok: false, code: 400, error: '要回的那句話是空的' };
    const fn = this.handlers.get(x.id) || this.kinds.get(x.kind);
    if (!fn) { this.finish(x, 'expired', '原本等你回答的流程已經結束了'); this.save(); this.emit('change'); return { ok: false, code: 410, error: '這件已經失效了（原本的流程已經結束）' }; }
    let message = '';
    try { message = (await fn({ action, text, item: x })) || ''; }
    catch (e) { this.log('收件匣：回覆送不回去：' + e.message); return { ok: false, code: 500, error: '回覆送不回去：' + e.message }; }
    if (x.status === 'open') this.finish(x, 'answered');
    x.answer = action;
    if (action === 'text') x.answerText = clip(text, 300);
    this.save();
    this.emit('change');
    this.log(`收件匣：「${clip(x.title, 40)}」回覆了${action === 'yes' ? '同意' : action === 'no' ? '不同意' : '一句話'}`);
    return { ok: true, message: message || '已經送回去了' };
  }

  list() {
    const pub = (x) => ({ id: x.id, kind: x.kind, title: x.title, background: x.background, detail: x.detail, source: x.source, at: x.at, status: x.status,
      statusText: { open: '等你決定', answered: '已回覆', closed: '已處理', expired: '已失效' }[x.status] || x.status,
      answer: x.answer || '', answerText: x.answerText || '', doneAt: x.doneAt || 0, why: x.why || '' });
    const open = this.open().map(pub).sort((a, b) => b.at - a.at);
    const done = this.items.filter((x) => x.status !== 'open').map(pub).sort((a, b) => b.doneAt - a.doneAt).slice(0, 20);
    return { now: this.now(), open: open.length, items: [...open, ...done] };
  }

  routes() {
    return async (method, p, query, dev, body) => {
      if (method === 'GET' && p === '/phone/inbox') return { code: 200, body: this.list() };
      const m = /^\/phone\/inbox\/([0-9a-f]{12})\/reply$/.exec(p);
      if (method === 'POST' && m) {
        let b = {};
        try { b = JSON.parse(Buffer.from(body || '').toString('utf8') || '{}'); } catch { return { code: 400, body: { error: '格式不對' } }; }
        const r = await this.reply(m[1], { action: String(b.action || ''), text: b.text });
        return r.ok ? { code: 200, body: { ok: true, message: r.message, open: this.openCount() } } : { code: r.code || 400, body: { error: r.error } };
      }
      return null;
    };
  }
}

// 「回一句話」裡看得出是同意或不同意的，照那個意思；其他的當作不同意，並把那句話轉給原來的流程。
export function textMeaning(text) {
  const s = String(text || '').trim();
  // 開頭是「好」但後面有「不要、先別、沒有」的（好，但先不要刪）不算同意：拿不準就當作不同意，那句話會轉給原來的流程
  if (/^(好(?!像)|可以|同意|沒問題|ok|okay|yes|做吧|去做|照做|行)/i.test(s) && !/不|別|沒|等一下|等等|先停|\b(?:no|not|don'?t|stop|wait)\b/i.test(s.replace(/沒問題|沒關係|沒意見|不客氣|不用問(?:我)?|特別|分別|別的/g, ''))) return 'yes';
  return 'no';
}
