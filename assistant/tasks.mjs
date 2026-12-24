// 背景工作：比較花時間的事交給另一個獨立的大腦在背後做，小桌可以繼續跟你聊天。
// 做完會發出 'finished'，主程式等小桌有空時把結果唸出來。
import { EventEmitter } from 'node:events';
import { WAITING_TEXT } from './reconnect.mjs';

export const TASK_MAX_DEFAULT = 20;
// config.json 的 taskMax → 實際用的上限（1 到 50，沒設或設錯就用預設 20）
export const taskMaxOf = (v) => { const n = Math.floor(Number(v)); return n >= 1 ? Math.min(50, n) : TASK_MAX_DEFAULT; };

export class Tasks extends EventEmitter {
  // makeWorker(task) → 一個像 Brain 的物件：start(resume)、send(text)、interrupt()、stop()、pause()，會發出 text／tool／tool-done／done／error／closed。
  // max：同時最多幾件（前台交辦、外部 agent 交辦的共用這個上限），主程式從 config.json 的 taskMax 帶進來
  // replyWaitMinutes：等外部 agent 回覆最多等幾分鐘，過了就用工作者最後寫的內容結束成「完成」
  constructor({ makeWorker, max = TASK_MAX_DEFAULT, timeoutMinutes = 30, keep = 20, replyWaitMinutes = REPLY_WAIT_MINUTES, now = Date.now }) {
    super();
    this.makeWorker = makeWorker;
    this.max = max;
    this.timeout = timeoutMinutes * 60000;
    this.replyWait = replyWaitMinutes * 60000;
    this.keep = keep;
    this.now = now;
    this.list = [];       // 由舊到新
    this.nextId = 1;
    this.pausing = false; // 重開前暫停中：新的工作先記下來，重開後才開始
  }

  running() { return this.list.filter((t) => t.status === 'running'); }

  // 正在等外部 agent 回覆（needs_input）的工作不佔「同時幾件」的名額
  active() { return this.list.filter((t) => t.status === 'running' && !t.waiting); }

  make(f) {
    return { id: f.id || this.nextId++, title: f.title, instructions: f.instructions, topic: f.topic || '', canAsk: !!f.canAsk, waiting: null, status: 'running',
      started: f.started || this.now(), ended: 0, result: '', error: '', steps: f.steps || [], latest: f.latest || '', changes: f.changes || 0,
      files: f.files || [], commands: f.commands || [], bg: f.bg || [], resumes: f.resumes || 0 };
  }
  add(task) {
    this.list.push(task);
    while (this.list.length > this.keep) {
      const i = this.list.findIndex((t) => t.status !== 'running');
      if (i < 0) break;
      this.list.splice(i, 1);
    }
  }

  // opts.canAsk：外部 agent 交辦的工作可以停下來問對方（最後回覆第一行是 ASK_MARK），不算做完，等 resume() 接著做
  start(title, instructions, opts = {}) {
    title = String(title || '').replace(/\s+/g, ' ').trim().slice(0, 40) || '背景工作';
    instructions = String(instructions || '').trim();
    if (!instructions) throw new Error('沒有寫要做什麼。');
    if (this.active().length >= this.max) throw new Error(`背景已經有 ${this.max} 件工作在跑，等其中一件做完，或先取消一件。`);
    const topic = String(opts.topic || '').replace(/\s+/g, ' ').trim().slice(0, 30);   // 待驗收的主題（資料夾），沒給就由待驗收自己歸類
    const task = this.make({ title, instructions, topic, canAsk: opts.canAsk });
    this.add(task);
    if (this.pausing) {
      // 正在準備重開：先不開工作者（開了也馬上要停），記下來，重開後從頭開始
      task.held = true;
      const w = this.makeWorker(task);   // 讓主程式照樣標好來源（LINE、外部 agent…），重開後才接得回去
      try { w?.stop?.(); } catch {}
      mark(task, HELD_STEP, this.now());
      this.emit('change', this.running().length);
      return task;
    }
    this.launch(task, { send: instructions });
    return task;
  }

  // 開工作者、接上事件、開始計時。resume：接回原本的工作階段；send：第一則訊息（沒有就等著，例如在等外部 agent 回覆）
  launch(task, { resume = null, send = null, armMs } = {}) {
    const worker = this.makeWorker(task);
    task.worker = worker;
    this.wire(task, worker);
    task.arm(armMs);
    worker.start(resume);
    if (send) worker.send(send);
    this.emit('change', this.running().length);
    return task;
  }

  wire(task, worker) {
    let text = '';
    const live = () => task.worker === worker && !task.halted;
    const finish = (status, result, error) => {
      if (task.status !== 'running' || task.halted) return;
      clearTimeout(task.timer);
      task.status = status;
      let out = String(result || '').trim();
      // 重開時有指令被打斷：結果裡照實標出來
      if (task.cut?.length && status === 'done') out += `\n\n（附註：小桌重開時，這件工作有步驟被中斷：${task.cut.join('；').slice(0, 300)}。已經請它重開後檢查並補做。）`;
      task.result = out;
      task.error = error ? String(error) : '';
      task.ended = this.now();
      task.worker = null;
      task.net = null;
      task.pause = null;
      try { worker.stop(); } catch {}
      this.emit('finished', task);
      this.emit('change', this.running().length);
      task.pauseDone?.();
    };
    worker.on('text', (d) => { if (!live()) return; text += d; task.latest = text.slice(-240); });
    // 進度：記下最近做的幾步，使用者問「做到哪了」時答得出來。
    // 留最近 60 步：大腦看最後 5 步就夠，手機 App 的工作詳情要看整串。
    worker.on('tool', (name, input) => {
      if (!live()) return;
      task.steps.push({ at: this.now(), label: stepLabel(name, input), phone: phoneStepLabel(name, input) }); if (task.steps.length > 60) task.steps.shift();
      trackOutput(task, name, input);
      this.emit('step', task);
    });
    worker.on('done', (r) => {
      if (!live()) return;
      if (task.swallow) { task.swallow = false; return; }     // 中途改指示時被打斷的那一輪：不算做完
      // 重開前暫停：被系統擋在兩個工具之間（或等太久被打斷）而結束的這一輪，不算做完，等重開後接著做
      if (task.pause && (worker.pauseHit || r.interrupted || task.pause.forced)) {
        task.pause.state = 'paused';
        text = '';
        task.pauseDone?.();
        return;
      }
      const out = r.result || text;
      const ask = task.canAsk && r.ok ? askOf(out) : '';
      if (ask) {                                                // 真的要問對方：工作階段留著，等回覆再接著做
        // 等回覆的這段時間工作者沒有在跑（那一輪已經結束），不會呼叫模型；只留一個計時器：
        // 時間到還沒人回，就用它最後寫的內容結束成「完成」，不讓工作一直掛著。
        text = '';
        this.askWait(task, { question: ask, since: this.now() }, this.replyWait);
        task.steps.push({ at: this.now(), label: '等對方回覆：' + ask.replace(/\s+/g, ' ').slice(0, 40) }); if (task.steps.length > 60) task.steps.shift();
        this.emit('waiting', task);
        this.emit('step', task);
        task.pauseDone?.();                                     // 在等回覆 = 安全的停點
        return;
      }
      // 外部 agent 交辦的工作：開頭寫了記號但其實是結果報告（例如「〔需要回覆〕不需要——以下是結果報告」），算做完，記號拿掉
      finish(r.ok ? 'done' : 'failed', task.canAsk ? stripAskMark(out) : out, r.ok ? '' : r.error);
    });
    worker.on('error', (e) => { if (live()) finish('failed', text, e.message); });
    // 斷線自動重連：等網路的這段時間不算在工作時限裡，清單和手機上顯示「等網路重連中」。
    worker.on('reconnecting', (w) => {
      if (!live() || task.status !== 'running') return;
      if (!task.net) { clearTimeout(task.timer); mark(task, WAITING_TEXT, this.now()); }
      task.net = { since: w.since, attempt: w.attempt, next: this.now() + (w.delay || 0) };
      this.emit('step', task);
    });
    worker.on('reconnected', (w) => {
      if (!live() || task.status !== 'running' || !task.net) return;
      task.net = null;
      mark(task, `網路恢復，接著做（等了 ${ago(w.ms || 0)}）`, this.now());
      task.arm();
      this.emit('step', task);
    });
    worker.on('closed', () => { if (live()) finish('failed', text, '背景工作階段意外結束了'); });
    task.finish = finish;
    task.arm = (ms) => {
      clearTimeout(task.timer);
      task.timer = setTimeout(async () => {
        try { await worker.interrupt(); } catch {}
        finish('failed', text, `超過 ${Math.round(this.timeout / 60000)} 分鐘還沒做完，先停下來了`);
      }, ms > 0 ? ms : this.timeout);
      task.timer.unref?.();
    };
  }

  // 等外部 agent 回覆：清掉工作時限，只留「等太久就用最後寫的內容結束」的計時器
  askWait(task, waiting, ms) {
    clearTimeout(task.timer);
    task.waiting = waiting;
    task.timer = setTimeout(() => {
      if (task.status !== 'running' || !task.waiting || task.halted) return;
      const q = task.waiting.question;
      task.waiting = null;
      task.expired = true;
      task.finish('done', `${q}\n\n${REPLY_TIMEOUT_NOTE}（${Math.round(this.replyWait / 60000)} 分鐘內沒有收到回覆）`, '');
    }, Math.max(10, ms));
    task.timer.unref?.();
  }

  get(id) { return this.list.find((t) => t.id === id) || null; }

  async cancel(id) {
    const t = this.get(id);
    if (!t || t.status !== 'running') return false;
    const w = t.worker;
    clearTimeout(t.timer);
    t.status = 'cancelled';
    t.ended = this.now();
    t.worker = null;
    t.waiting = null;
    t.pause = null;
    try { await w?.interrupt(); } catch {}
    try { w?.stop(); } catch {}
    this.emit('cancelled', t);       // 外部 agent 交辦的：主程式拿這個把那邊的狀態也改成 cancelled（不然會一直顯示等回覆）
    this.emit('change', this.running().length);
    t.pauseDone?.();
    return true;
  }

  // 中途補充或更改：背景那邊先停下手邊的步驟，照新的指示接著做（同一個工作階段，前面做過的它都記得）。
  // 外部 agent 回覆問題（工作在等回覆）或主動補充資料（工作正在跑）：同一個工作階段接著做，不重頭來。
  // message 是整段要送給工作者的文字（呼叫的人負責標明來源），回傳 'answered' / 'added' / false
  async resume(id, message) {
    const t = this.get(id);
    message = String(message || '').trim();
    if (!t || t.status !== 'running' || !message) return false;
    if (t.held || t.pause) {                                   // 準備重開中：先記下來，重開後一起交給它
      t.queued = [...(t.queued || []), message];
      if (t.waiting) { t.waiting = null; mark(t, '收到對方回覆，重開後接著做', this.now()); this.emit('step', t); return 'answered'; }
      return 'added';
    }
    if (!t.worker) return false;
    if (t.waiting) {
      t.waiting = null;
      t.steps.push({ at: this.now(), label: '收到對方回覆，接著做' });
      this.emit('step', t);
      t.arm();
      t.worker.send(message);
      return 'answered';
    }
    return (await this.tell(id, message, { raw: true })) ? 'added' : false;
  }

  async tell(id, message, { raw = false } = {}) {
    const t = this.get(id);
    message = String(message || '').trim();
    if (!t || t.status !== 'running' || !message) return false;
    const full = raw ? message : `使用者中途有新的指示（你剛才做到一半的步驟已經先停下來了）：\n${message}\n\n前面已經做好的部分保留，照這個新的指示調整之後繼續把工作做完；新的指示跟原本的要求衝突時，以新的為準。`;
    if (t.held || t.pause) { t.queued = [...(t.queued || []), full]; t.changes++; mark(t, '收到新的指示（重開後照做）', this.now()); this.emit('step', t); return true; }
    if (!t.worker) return false;
    const w = t.worker;
    t.swallow = true;
    try { await w.interrupt(); } catch {}
    for (const until = Date.now() + 4000; w.busy === true && Date.now() < until;) await new Promise((r) => setTimeout(r, 50));   // 等被打斷的那一輪真的結束
    if (w.busy === false) t.swallow = false;
    if (t.status !== 'running') return false;
    t.changes++;
    t.net = null;
    t.steps.push({ at: this.now(), label: '收到新的指示：' + message.replace(/\s+/g, ' ').slice(0, 40) });
    this.emit('step', t);
    t.arm();
    w.send(full);
    return true;
  }

  stopAll() { for (const t of this.running()) this.cancel(t.id); }

  // ── 重開時接續（restart.mjs）──────────────────────────────────────────
  // 每件進行中的工作停在安全的地方：兩個工具呼叫之間（工作者的下一個工具會被擋下、這一輪結束），
  // 或本來就在等外部 agent 回覆。waitMs 內等不到（有指令一直在跑）就打斷，並記下被打斷的是哪一步。
  // 等的這段時間有工作自己做完了，就照常算完成（不會被存起來）。回傳要存進接續檔的清單。
  async pauseAll({ waitMs = 10 * 60000, graceMs = 20000 } = {}) {
    this.pausing = true;
    const snaps = await Promise.all(this.running().map((t) => this.pauseOne(t, waitMs, graceMs)));
    return snaps.filter(Boolean);
  }

  async pauseOne(t, waitMs, graceMs) {
    if (t.status !== 'running') return null;
    if (t.held) return this.snapshot(t);
    const w = t.worker;
    t.pause = { state: 'pausing', since: this.now() };
    const paused = new Promise((r) => { t.pauseDone = r; });
    clearTimeout(t.timer);
    mark(t, PAUSING_STEP, this.now());
    this.emit('step', t);
    if (t.waiting || !w || w.busy === false) t.pause.state = 'paused';   // 本來就停著（在等回覆，或這一輪剛好結束）
    else if (w.retryTimer) { try { await w.interrupt(); } catch {} }        // 在等網路重試：直接停掉這次等待
    else {
      try { w.pause?.(); } catch {}
      const ok = await Promise.race([paused.then(() => true), sleep(waitMs).then(() => false)]);
      if (!ok && t.status === 'running' && t.pause?.state !== 'paused') {
        // 等不到安全的停點：多半是有一個指令一直在跑。記下來，打斷它（重開後請它檢查並補做，結果裡也會標出來）
        t.pause.forced = true;
        t.cut = [...(t.cut || []), ...[...(w.inflight?.values?.() || [])].map((x) => describeCall(x.name, x.input))];
        if (!t.cut.length) t.cut.push('（正在想下一步，沒有指令在跑）');
        try { await w.interrupt(); } catch {}
        await Promise.race([paused, sleep(graceMs)]);
      }
    }
    if (t.status !== 'running') return null;   // 等的時候自己做完了（或失敗、被取消），照常回報
    t.pause.state = 'paused';
    return this.snapshot(t);
  }

  // 存成 JSON 的樣子（不含工作者、計時器）
  snapshot(t) {
    const w = t.worker;
    return {
      v: 1, id: t.id, title: t.title, instructions: t.instructions, topic: t.topic, canAsk: t.canAsk, started: t.started,
      steps: t.steps.slice(-60), latest: t.latest, changes: t.changes, files: t.files, commands: t.commands, bg: t.bg || [], todo: t.todo || null,
      sessionId: t.held ? null : (w?.sessionId || t.sessionId || null), held: !!t.held,
      waiting: t.waiting ? { question: t.waiting.question, since: t.waiting.since } : null,
      queued: t.queued || [], cut: t.cut || [], resumes: t.resumes || 0, pausedAt: this.now(),
      owner: { lineTo: t.lineTo || '', peer: t.peer ? { ref: t.peer.ref, from: t.peer.from, external: !!t.peer.external } : null,
        },
    };
  }
  // 已經結束的工作也存一份，重開後手機清單上照樣看得到「完成」「沒有完成」，不會不見或卡在進行中
  history(n = 15) {
    return this.list.filter((t) => t.status !== 'running').slice(-n).map((t) => ({
      id: t.id, title: t.title, status: t.status, started: t.started, ended: t.ended, result: String(t.result || '').slice(0, 20000), error: t.error || '',
      topic: t.topic || '', instructions: String(t.instructions || '').slice(0, 4000), steps: (t.steps || []).slice(-60), changes: t.changes || 0, resumes: t.resumes || 0,
    }));
  }
  // 停掉所有工作者，但不算取消、不發任何事件（重開前最後一步；工作者的工作階段留在磁碟上，重開後接回去）
  halt() {
    for (const t of this.running()) {
      t.halted = true;
      clearTimeout(t.timer);
      const w = t.worker;
      t.worker = null;
      try { w?.stop(); } catch {}
    }
  }

  // 重開後：把結束的工作放回清單（只給人看）
  restoreHistory(list = []) {
    for (const h of list) {
      if (!h || !h.id || this.get(h.id)) continue;
      this.list.push({ ...this.make({ ...h, id: h.id }), status: h.status, ended: h.ended || 0, result: h.result || '', error: h.error || '' });
      this.nextId = Math.max(this.nextId, h.id + 1);
    }
    this.list.sort((a, b) => a.id - b.id);
  }

  // 重開後：用同一個工作階段接著做。prepare(task, snap) 在開工作者之前呼叫（主程式標好來源：LINE、外部 agent…），可以回傳收尾的函式。
  restore(s, prepare = () => {}) {
    if (!s || !s.id || !s.instructions) return null;
    if (this.get(s.id)?.status === 'running') return this.get(s.id);
    const task = this.make({ ...s, id: s.id, resumes: (s.resumes || 0) + 1 });
    task.todo = s.todo || undefined;
    task.cut = s.cut?.length ? s.cut : undefined;
    task.resumed = { at: this.now(), from: s.pausedAt || 0, count: task.resumes };
    this.nextId = Math.max(this.nextId, s.id + 1);
    mark(task, s.sessionId ? RESUMED_STEP : (s.held ? '重開好了，開始做' : '重開好了，接不回原本的進度，從頭開始做'), this.now());
    const old = this.get(s.id);
    if (old) this.list.splice(this.list.indexOf(old), 1);
    this.add(task);
    this.list.sort((a, b) => a.id - b.id);
    const used = Math.max(0, (s.pausedAt || this.now()) - (s.started || this.now()));
    const armMs = Math.max(15 * 60000, this.timeout - used);
    const after = [...(s.queued || [])];
    const cleanup = prepare(task, s);
    try {
      if (!s.sessionId) this.launch(task, { send: [s.instructions, ...after].join('\n\n') });
      else if (s.waiting && !after.length) {
        this.launch(task, { resume: s.sessionId, armMs });
        this.askWait(task, { ...s.waiting }, Math.max(60000, this.replyWait - (this.now() - (s.waiting.since || this.now()))));
        this.emit('waiting', task);
      } else this.launch(task, { resume: s.sessionId, send: [resumeNote(s), ...after].join('\n\n'), armMs });
    } finally { if (typeof cleanup === 'function') cleanup(); }
    this.emit('step', task);
    return task;
  }
}

const sleep = (ms) => new Promise((r) => { const t = setTimeout(r, ms); t.unref?.(); });
function mark(task, label, at = Date.now()) { task.steps.push({ at, label }); if (task.steps.length > 60) task.steps.shift(); }

export const PAUSING_STEP = '準備重開：先在兩個步驟之間暫停';
export const HELD_STEP = '小桌準備重開，重開後才開始';
export const RESUMED_STEP = '小桌重開了，從暫停的地方接著做';
export const RESUMED_TEXT = '重開後接續中';
export const PAUSED_TEXT = '重開前暫停中';

// 被打斷的那一步，用一句話記下來（給工作者和回報看）
export function describeCall(name, input = {}) {
  const n = String(name || '').replace(/^mcp__[^_]+__/, '');
  const s = (x) => String(x || '').replace(/\s+/g, ' ').trim().slice(0, 160);
  if (n === 'Bash' || n === 'PowerShell') return `${n} 指令「${s(input.description) || s(input.command)}」${input.description ? `（${s(input.command)}）` : ''}`;
  if (n === 'Agent' || n === 'Task') return `小幫手「${s(input.description)}」`;
  return stepLabel(name, input);
}

// 重開後送給工作者的第一則訊息：接著做，不要重做；被打斷的步驟、背景指令要先檢查。
export function resumeNote(s = {}) {
  let extra = '';
  if (s.cut?.length) extra += `重開時這些步驟還在跑，被中斷了（可能沒做完）：${s.cut.join('；')}。先檢查它們做到哪裡，沒完成就補做（下載、傳檔能續傳就續傳，不要整個重來）。`;
  const bg = (s.bg || []).slice(-5);
  if (bg.length) extra += `你之前用 run_in_background 在背景跑過這些指令：${bg.map((b) => `「${b.description || b.command}」`).join('、')}。原本的背景 shell 編號重開後不能用了，那些指令可能被停掉：先看它們的輸出檔或目標檔案確認進度，還沒做完就改用獨立程序（Start-Process 或 nohup，輸出導到檔案）接著跑，能續傳就續傳。`;
  return `[系統通知：小桌剛才為了換上新版程式重開了一次。你這件工作先在兩個步驟之間暫停，現在用同一個工作階段接著做。剛才因為暫停被系統擋下的工具呼叫並沒有執行，需要的話重新呼叫；已經做完的步驟（改過的檔案、執行過的指令、送出的訊息、派出去的工作）不要重做，不確定做到哪裡就先檢查目前狀態。你之前用獨立程序（Start-Process、nohup）跑的長指令應該還在跑，去讀它的輸出檔接上進度，不要重跑。${extra}如果其實已經全部做完，就直接寫最後的完整回報。回報照原本的規則寫，不用特別解釋重開的事。]`;
}

const STATUS = { running: '進行中', done: '完成', failed: '沒有完成', cancelled: '已取消' };
const ago = (ms) => (ms < 60000 ? Math.round(ms / 1000) + ' 秒' : Math.round(ms / 60000) + ' 分鐘');

// 記下工作寫過哪些檔案、跑過哪些指令（手機「待驗收」用來找成果）。各留最近的 60 筆。
export function trackOutput(task, name, input = {}) {
  const n = String(name || '').replace(/^mcp__[^_]+__/, '');
  if (n === 'Write' || n === 'Edit' || n === 'NotebookEdit') {
    const p = String(input?.file_path || input?.notebook_path || '');
    if (p && !task.files.includes(p)) { task.files.push(p); if (task.files.length > 60) task.files.shift(); }
  } else if (n === 'Bash' || n === 'PowerShell') {
    const c = String(input?.command || '').slice(0, 2000);
    if (c) { task.commands.push(c); if (task.commands.length > 60) task.commands.shift(); }
    // 用 run_in_background 跑的指令：重開時可能被停掉，記下來，重開後請工作者檢查
    if (c && input?.run_in_background) { (task.bg ||= []).push({ command: c.slice(0, 300), description: String(input?.description || '').slice(0, 80), at: Date.now() }); if (task.bg.length > 10) task.bg.shift(); }
  }
}

// 一個步驟用幾個字說：做了什麼、對象是誰。
export function stepLabel(name, input = {}) {
  const n = String(name || '').replace(/^mcp__[^_]+__/, '');
  const base = (p) => String(p || '').split(/[\\/]/).pop();
  const short = (s) => String(s || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  if (n === 'Bash' || n === 'PowerShell') return '執行：' + short(input?.description || input?.command);
  if (n === 'Read') return '讀 ' + base(input?.file_path);
  if (n === 'Edit' || n === 'Write' || n === 'NotebookEdit') return '改 ' + base(input?.file_path || input?.notebook_path);
  if (n === 'Grep' || n === 'Glob') return '搜尋 ' + short(input?.pattern);
  if (n === 'WebSearch') return '上網查 ' + short(input?.query);
  if (n === 'WebFetch') return '讀網頁 ' + short(input?.url);
  if (n === 'Agent' || n === 'Task') return '派小幫手：' + short(input?.description);
  return n;
}

// 給手機看的步驟：一律簡短繁體中文。工具的英文 description、指令、檔名、搜尋字串都不直接丟出去；
// 只有說明本身是中文（例如「執行：跑測試」）才保留說明。
const CJK = /[㐀-鿿]/;
const LATIN_RUN = /[A-Za-z]{3,}/g;
const chineseEnough = (s) => { s = String(s || ''); const cjk = (s.match(/[㐀-鿿]/g) || []).length; const latin = (s.match(LATIN_RUN) || []).join('').length; return cjk >= 2 && cjk >= latin; };
const shortZh = (s, n = 24) => { s = String(s || '').replace(/\s+/g, ' ').trim(); return s.length > n ? s.slice(0, n) + '…' : s; };
const TOOL_ZH = {
  Bash: '執行指令', PowerShell: '執行指令', Read: '讀檔案', Edit: '改檔案', Write: '寫檔案', NotebookEdit: '改筆記本',
  Grep: '搜尋', Glob: '找檔案', WebSearch: '上網查資料', WebFetch: '讀網頁', Agent: '派小幫手', Task: '派小幫手',
  TodoWrite: '整理步驟', ToolSearch: '找工具', Skill: '套用做法', Monitor: '等待進度', AskUserQuestion: '問問題',
  look_at_screen: '看螢幕', mouse_click: '點滑鼠', mouse_drag: '拖曳滑鼠', mouse_scroll: '捲動畫面', press_keys: '按鍵盤',
  type_text: '打字', open_item: '打開檔案或網址', read_clipboard: '讀剪貼簿', write_clipboard: '放進剪貼簿', show_notification: '跳通知',
  recall: '查記憶', remember: '記下來',
  request_credential: '請你填帳密', type_credential: '代填帳密', list_credentials: '查帳密清單', delete_credential: '請你確認刪除帳密',
};
export function phoneStepLabel(name, input = {}) {
  const n = String(name || '').replace(/^mcp__.+__/, '');
  const zh = TOOL_ZH[n];
  if ((n === 'Bash' || n === 'PowerShell' || n === 'Agent' || n === 'Task') && chineseEnough(input?.description)) return `${zh}：${shortZh(input.description)}`;
  if (n === 'WebSearch' && chineseEnough(input?.query)) return `上網查：${shortZh(input.query)}`;
  return zh || (/^(start|send|peer)_/i.test(n) ? '交辦工作' : /browser|chrome|navigate|click/i.test(n) ? '操作瀏覽器' : '使用工具');
}
// 舊的步驟（只有 label，沒有 phone）：照 label 開頭換成中文；本來就是中文的照用。
export function phoneStep(s) {
  if (s?.phone) return s.phone;
  const l = String(s?.label || '');
  if (!l) return '';
  let m;
  if ((m = /^(執行|派小幫手)：(.*)$/.exec(l))) return chineseEnough(m[2]) ? `${m[1] === '執行' ? '執行指令' : '派小幫手'}：${shortZh(m[2])}` : (m[1] === '執行' ? '執行指令' : '派小幫手');
  if (/^讀 /.test(l)) return '讀檔案';
  if (/^改 /.test(l)) return '改檔案';
  if (/^搜尋 /.test(l)) return '搜尋';
  if ((m = /^上網查 (.*)$/.exec(l))) return chineseEnough(m[1]) ? `上網查：${shortZh(m[1])}` : '上網查資料';
  if (/^讀網頁 /.test(l)) return '讀網頁';
  if (CJK.test(l) && chineseEnough(l)) return shortZh(l, 40);
  if ((m = /^([㐀-鿿]{2,12})：/.exec(l))) return m[1];   // 「收到新的指示：<英文>」→ 只留中文的開頭
  const zh = TOOL_ZH[l.replace(/^mcp__.+__/, '')];
  return zh || '使用工具';
}

export function describeTask(t, now = Date.now()) {
  const time = t.status === 'running' ? '已經做了 ' + ago(now - t.started) : '花了 ' + ago(t.ended - t.started);
  let more = '';
  if (t.status === 'running') {
    const steps = (t.steps || []).slice(-5);
    if (steps.length) more += `\n  最近的步驟（由舊到新，最後一步在 ${ago(now - steps[steps.length - 1].at)}前）：${steps.map((s) => s.label).join(' → ')}`;
    else more += '\n  還沒有開始動手（剛啟動，或還在想）';
    const said = String(t.latest || '').replace(/\s+/g, ' ').trim();
    if (said) more += `\n  它最近寫的說明：…${said.slice(-160)}`;
    if (t.changes) more += `\n  中途改過 ${t.changes} 次指示`;
    if (t.waiting) more += `\n  現在在等交辦的外部 agent 回覆（已經等了 ${ago(now - t.waiting.since)}，這段時間沒有在跑模型；${REPLY_WAIT_MINUTES} 分鐘沒回就用它最後寫的內容自動結束）`;
    if (t.pause) more += `\n  現在${PAUSED_TEXT}：小桌要重開換新版程式，這件工作先停在兩個步驟之間，重開後會用同一個工作階段接著做（不是失敗）`;
    else if (t.held) more += '\n  小桌準備重開，這件工作重開後才開始';
    else if (t.resumed) more += `\n  ${RESUMED_TEXT}：小桌重開過${t.resumed.count > 1 ? ' ' + t.resumed.count + ' 次' : ''}，這件工作從暫停的地方接著做`;
    if (t.net) more += `\n  現在${WAITING_TEXT}：網路斷線或伺服器暫時出錯，已經等了 ${ago(now - t.net.since)}，恢復後會從原本的進度接著做（不是失敗）`;
  }
  return `#${t.id}「${t.title}」${STATUS[t.status]}，${time}${more}`;
}

export function taskTools({ tool, z, tasks }) {
  const text = (s) => ({ content: [{ type: 'text', text: s }] });
  const fail = (s) => ({ content: [{ type: 'text', text: s }], isError: true });
  const opts = { alwaysLoad: true };
  return [
    tool('start_background_task',
      '把一件比較花時間的工作交給背景去做，你可以馬上回到對話。instructions 要寫完整，背景那邊看不到你們的對話：使用者要什麼、相關的偏好和記憶、要產出什麼、放在哪裡。instructions 直接寫要它做什麼，口氣像使用者本人下指示，不要寫「使用者說…」「使用者授權你…」這類轉述。',
      {
        title: z.string().describe('幾個字的短名稱，回報時會唸出來，例如「整理會議記錄」'),
        instructions: z.string().describe('完整的工作說明'),
        topic: z.string().optional().describe('這件工作屬於哪個專案或哪一件事（例如「進貨單整理」「官網更新」），做完有成果時放進手機待驗收的同一個資料夾；不確定就不要填'),
        todo_id: z.number().int().optional().describe('這件工作是在處理哪一項待辦（list_todos 的 # 編號）；做完系統會自動把那項標完成。不是待辦就不要填'),
      },
      async (a) => {
        try {
          const t = tasks.start(a.title, a.instructions, { topic: a.topic });
          if (a.todo_id) { t.todo = a.todo_id; try { tasks.onTodo?.(a.todo_id, t); } catch {} }
          return text(`已在背景開始 #${t.id}「${t.title}」。現在用一句話告訴使用者你在背後處理、好了會主動跟他說，然後就結束這一輪，不要等它。`);
        } catch (e) { return fail(e.message); }
      }, opts),
    tool('tell_background_task',
      '使用者要補充或更改一件正在進行的背景工作時使用（改需求、糾正方向、加條件）：背景那邊會先停下手邊的步驟，照新的指示接著做，前面做好的不會丟。只是問進度不要用這個；整件不要了才用 cancel_background_task。',
      { id: z.number().int(), message: z.string().describe('新的指示，寫完整：要改成什麼、為什麼、哪些照舊。直接寫要它做什麼，不要寫「使用者說…」這類轉述') },
      async (a) => ((await tasks.tell(a.id, a.message)) ? text(`已經把新的指示交給 #${a.id}，它會照新的做。用一句話跟使用者說已經轉達了。`) : fail(`#${a.id} 不在進行中，沒辦法轉達。`)), opts),
    tool('list_background_tasks', '列出背景工作、狀態，以及進行中的工作最近在做哪幾步。使用者問「做好了沒」「進度」「現在在做什麼」時使用。', {},
      async () => text(tasks.list.length ? tasks.list.map((t) => describeTask(t)).join('\n') : '目前沒有背景工作。'), opts),
    tool('get_background_result', '讀某一件背景工作的完整結果。', { id: z.number().int() },
      async (a) => {
        const t = tasks.get(a.id);
        if (!t) return fail(`找不到背景工作 #${a.id}。`);
        return text(`${describeTask(t)}\n${t.error ? '原因：' + t.error + '\n' : ''}${t.result || '（還沒有結果）'}`);
      }, opts),
    tool('cancel_background_task', '取消一件還在進行的背景工作。', { id: z.number().int() },
      async (a) => text((await tasks.cancel(a.id)) ? `已取消 #${a.id}。` : `#${a.id} 不在進行中。`), opts),
  ];
}

// 外部 agent 交辦的工作要問對方時，最後回覆的第一行寫這個記號，後面接問題
export const ASK_MARK = '〔需要回覆〕';
export const REPLY_WAIT_MINUTES = 15;
export const REPLY_TIMEOUT_NOTE = '（等回覆逾時自動結束）';
// 記號後面要是一個「真的問題」才算等回覆；下面這些都當成結果報告（算做完）：
// 1. 開頭就說不用回（「不需要——以下是結果報告」「No reply needed」）
// 2. 整段沒有問號（工作者把結果寫完了，只是開頭多了記號）
// 3. 太長（問題不會寫成一整份報告；報告結尾順口問「要不要再交辦…？」也不算）
const ASK_MAX = 1200;
const NOT_ASKING = /^[\s\-—–:：,，.。]*(?:不需要|不用|無需|免|沒有(?:要|需要)?(?:問|回覆)|不必|no (?:reply|answer|question)s? (?:is )?(?:needed|required)|no need|not needed|nothing to ask|none\b|n\/a\b)/i;
export function askOf(text) {
  const m = /^\s*〔需要回覆〕[ \t:：]*([\s\S]*\S)\s*$/.exec(String(text || ''));
  if (!m) return '';
  const body = m[1].trim();
  if (NOT_ASKING.test(body) || !/[?？]/.test(body) || body.length > ASK_MAX) return '';
  return body.slice(0, 4000);
}
// 結果開頭的記號拿掉（不算發問的時候）
export const stripAskMark = (text) => String(text || '').replace(/^\s*〔需要回覆〕[ \t:：]*/, '').trim();
