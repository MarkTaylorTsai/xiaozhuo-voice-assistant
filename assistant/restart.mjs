// 換新版程式時的重開（由外部腳本提出請求，這裡在小桌裡面配合）：
// 1. 腳本在資料夾寫 restart-request.json（{ id, at, deadline }）。
// 2. 小桌看到之後只等「前台」：正在講話、正在回答的那一輪、排著要唸的話。背景工作不等。
//    前台安靜 quietMs（預設 15 秒）就開始；就算一直有人在講話，過了 deadline（排定後最多 30 分鐘）就在下一個空檔開始。
// 3. 背景工作各自停在安全的地方（tasks.pauseAll：兩個工具呼叫之間），把工作階段和進度存進 resume-tasks.json。
// 4. 再等一次前台空檔，寫 restart-state.json 的 phase = 'ready'，停掉工作者（不算取消），結束程式。腳本看到程式結束就把新版開起來。
// 5. 新版啟動時讀 resume-tasks.json，用同一個工作階段把每件工作接著做（main.mjs → tasks.restore），讀過就標 consumedAt。
// 這個檔不引用 Electron，單元測試可以直接跑。
import fs from 'node:fs';
import path from 'node:path';

export const FILES = { request: 'restart-request.json', state: 'restart-state.json', resume: 'resume-tasks.json' };
export const DEFAULT_DELAY_MINUTES = 30;

export function readJson(file) { try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return null; } }
// 先寫暫存檔再換名字，讀的人不會讀到寫一半的檔
export function writeJson(file, data) {
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 1));
  fs.renameSync(tmp, file);
}

// 新版啟動時：拿到還沒接續過的清單（沒有就回 null）
export function loadResume(dir) {
  const r = readJson(path.join(dir, FILES.resume));
  if (!r || r.consumedAt || !Array.isArray(r.tasks)) return null;
  return r;
}
export function markResumed(dir, r, info = {}) {
  try { writeJson(path.join(dir, FILES.resume), { ...r, consumedAt: Date.now(), consumedBy: process.pid, ...info }); } catch {}
}

export class RestartCoordinator {
  // frontBusy() → true = 前台正在講話或正在回答；tasks：tasks.mjs 的 Tasks；exit()：停掉其他東西、結束程式（可以是 async）
  constructor({ dir, frontBusy, tasks, exit, log = () => {}, now = Date.now, quietMs = 15000, pollMs = 2000, pauseWaitMs = 10 * 60000, pid = process.pid, sleep }) {
    Object.assign(this, { dir, frontBusy, tasks, exit, log, now, quietMs, pollMs, pauseWaitMs, pid });
    this.sleep = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
    this.req = null;
    this.phase = 'idle';
    this.lastBusy = 0;
    this.ticking = false;
    const st = readJson(this.file('state'));
    this.handled = st?.id || '';     // 上一次處理過的請求（重開後不要再處理一次）
    this.startedAt = this.now();      // 這個程式開始之前就有的請求是舊的（上一個程式的），不處理
  }
  file(k) { return path.join(this.dir, FILES[k]); }
  state(phase, more = {}) {
    this.phase = phase;
    try { writeJson(this.file('state'), { id: this.req?.id || '', pid: this.pid, phase, at: this.now(), ...more }); } catch (e) { this.log('重開：狀態寫不進去：' + e.message); }
  }
  start() { this.timer = setInterval(() => { this.tick().catch((e) => this.log('重開：出錯了：' + e.message)); }, this.pollMs); this.timer.unref?.(); return this; }
  stop() { clearInterval(this.timer); }

  async tick() {
    if (this.ticking) return;
    this.ticking = true;
    try {
      if (!this.req) {
        const r = readJson(this.file('request'));
        if (!r?.id || r.id === this.handled) return;
        if (Number(r.at) && Number(r.at) < this.startedAt - 5000) { this.handled = r.id; return; }
        if (r.expires && this.now() > r.expires) return;
        this.req = { ...r, deadline: Number(r.deadline) || (Number(r.at) || this.now()) + DEFAULT_DELAY_MINUTES * 60000 };
        this.lastBusy = this.now();
        this.state('waiting', { deadline: this.req.deadline });
        this.log(`重開：收到請求（${r.by || '腳本'}），等前台講完就重開，最晚 ${new Date(this.req.deadline).toLocaleTimeString('zh-TW', { hour12: false })} 之後的第一個空檔；背景工作 ${this.tasks.running().length} 件會暫停、重開後接著做`);
      }
      if (this.phase !== 'waiting') return;
      const busy = !!this.frontBusy();
      const now = this.now();
      if (busy) { this.lastBusy = now; return; }
      const late = now >= this.req.deadline;
      if (now - this.lastBusy < this.quietMs && !late) return;
      await this.go(late);
    } finally { this.ticking = false; }
  }

  async go(late) {
    this.state('pausing');
    this.log(`重開：${late ? '已經延後到上限，趁這個空檔' : '前台空下來了，'}開始暫停背景工作（${this.tasks.running().length} 件）`);
    await this.tasks.pauseAll({ waitMs: this.pauseWaitMs });
    // 暫停的這段時間前台可能又開始講話：等到下一個空檔
    while (this.frontBusy()) await this.sleep(1000);
    // 現在還在清單上的（暫停好的、這段時間新交辦先記下來的）全部存起來
    const snaps = this.tasks.running().map((t) => this.tasks.snapshot(t));
    writeJson(this.file('resume'), { v: 1, id: this.req.id, at: this.now(), pid: this.pid, nextId: this.tasks.nextId, tasks: snaps, history: this.tasks.history() });
    const brief = snaps.map((s) => ({ id: s.id, title: s.title, session: !!s.sessionId, waiting: !!s.waiting, cut: s.cut || [] }));
    this.state('ready', { tasks: brief });
    this.handled = this.req.id;
    this.log(`重開：${snaps.length} 件背景工作已暫停並存好（${brief.map((b) => `#${b.id}「${b.title}」${b.cut.length ? '，有步驟被中斷' : ''}`).join('、') || '沒有'}），現在結束程式`);
    this.tasks.halt();
    await this.exit(snaps);
  }
}
