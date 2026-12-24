// 讓小桌動手：看螢幕、點滑鼠、拖曳、捲動、打字、按快捷鍵。
// 平常走背景做法（bg-input.cs）：不移動使用者的滑鼠游標、不搶鍵盤焦點，使用者可以同時用電腦。
// 背景做不到才借用實體滑鼠鍵盤：先等使用者停下來，做完把游標放回原位，並在回傳裡寫明。
// 座標一律用「最近一次截圖」上的像素，這裡換算成螢幕上的實際位置。
import { spawn } from 'node:child_process';
import path from 'node:path';
import { screen } from 'electron';
import { captureScreens } from './screen.mjs';
import { parseFocus } from './vault.mjs';
import { VK, globalKeys, parseWins, windowChanged } from './window-check.mjs';

const START_TIMEOUT = 30000;   // 第一次要編譯一小段程式，冷機或有防毒時會比較慢
const CMD_TIMEOUT = 15000;

export class UserMoved extends Error {}
export class UserBusy extends UserMoved {}

export class Control {
  constructor(dir) {
    this.dir = dir;
    this.proc = null;
    this.ready = null;
    this.queue = Promise.resolve();
    this.waiting = null;   // 正在等小幫手回一行的那個請求
    this.buf = '';
    this.last = null;      // 最近一次截圖：是哪個螢幕、圖多大
    this.placed = null;    // 借用實體滑鼠後游標停在哪、什麼時候（背景操作不會設）
    this.target = null;    // 打字要打到哪：{ root, pid, dip, known }；null = 沒點過；'lost' = 點失敗或視窗不見了
    this.lastClick = null;
    this.pointer = null;   // 外面提供：{ show(dip, 文字), hide() }，畫面上小桌自己的游標（pointer.mjs）
    this.idleNeed = 2000;  // 借用實體滑鼠鍵盤前，使用者要停多久（毫秒）
    this.idleWait = 20000; // 最多等多久
    this.shield = null;    // 外面提供：(on) => 讓小桌自己的視窗暫時可以被點穿
    this.ownAt = 0;        // 我們自己最後一次送出「實體」滑鼠鍵盤動作的時間（用來分辨是不是使用者在動）
    this.inflight = 0;     // 正在送的實體動作數（背景操作不會讓系統的閒置時間歸零，不用算）
    this.hold = '';        // 不是空字串 = 先別動手（例如使用者正在用電腦），原因寫在這裡
  }

  // 等小幫手回一行；逾時就把它關掉，下次會重新啟動一個，不會永遠卡住。
  expect(ms, what) {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        if (this.waiting === slot) this.waiting = null;
        this.kill();
        reject(new Error(what + '沒有回應，已經重新啟動滑鼠鍵盤小幫手，請再試一次。'));
      }, ms);
      const slot = {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      };
      this.waiting = slot;
    });
  }

  kill() {
    const p = this.proc;
    this.proc = null;
    this.ready = null;
    if (p) { try { p.kill(); } catch {} }
  }

  helper() {
    if (this.proc && this.ready) return this.ready;
    const p = spawn('powershell', ['-NoProfile', '-NoLogo', '-ExecutionPolicy', 'Bypass', '-File', path.join(this.dir, 'input-helper.ps1')],
      { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    this.proc = p;
    this.buf = '';
    const fail = (why) => {
      if (this.proc === p) { this.proc = null; this.ready = null; }
      if (this.waiting) { const w = this.waiting; this.waiting = null; w.reject(new Error(why)); }
    };
    p.once('error', (e) => fail('滑鼠鍵盤小幫手啟動不了：' + e.message));
    p.once('exit', () => fail('滑鼠鍵盤小幫手結束了'));
    p.stdin.on('error', () => {});          // 小幫手已經關掉時寫入會出錯，交給上面的 exit 處理
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d) => {
      this.buf += d;
      let i;
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i).trim();
        this.buf = this.buf.slice(i + 1);
        const w = this.waiting;
        if (!w || !line) continue;
        this.waiting = null;
        line.startsWith('ERR') ? w.reject(new Error(line.slice(4))) : w.resolve(line);
      }
    });
    this.ready = this.expect(START_TIMEOUT, '啟動時');
    this.ready.catch(() => {});
    return this.ready;
  }

  cmd(line, { real = false, ms = CMD_TIMEOUT } = {}) {
    const run = async () => {
      await this.helper();
      const reply = this.expect(ms, '這個動作');
      if (real) { this.inflight++; this.ownAt = Date.now(); }
      this.proc.stdin.write(line + '\n');
      try { return await reply; } finally { if (real) { this.inflight--; this.ownAt = Date.now(); } }
    };
    const job = this.queue.then(run, run);
    this.queue = job.catch(() => {});
    return job;
  }

  // 關掉前先把「你在前景」收回來（見 bg-input.cs）；小幫手讀到輸入結束會自己離開。
  stop() {
    clearTimeout(this.relTimer);
    this.pointer?.hide?.();
    const p = this.proc;
    if (!p) return;
    try { p.stdin.write('brelease\n'); p.stdin.end(); } catch {}
    this.proc = null;
    this.ready = null;
    setTimeout(() => { try { p.kill(); } catch {} }, 1500).unref?.();
  }

  async look(which = 'cursor') {
    const wins = () => this.cmd('wins').then(parseWins, () => null);
    const before = await wins();
    const r = await captureScreens(which);
    const after = await wins();
    this.last = r.shots.length === 1 ? r.shots[0] : null;   // 一次看多個螢幕時，座標不知道是指哪一個
    if (this.last) this.last.wins = before && after ? [before, after] : null;   // 截圖當下的視窗，動手前用來確認沒換掉
    return r;
  }

  // 截圖上的 (x, y) → 螢幕實體像素
  toScreen(x, y) {
    const s = this.last;
    if (!s) throw new Error('還沒看過螢幕（或上次一次看了多個螢幕）。先用 look_at_screen 看單一個螢幕，再用那張圖上的座標。');
    if (!Number.isFinite(x) || !Number.isFinite(y) || x < 0 || y < 0 || x > s.width || y > s.height) throw new Error(`座標 (${x}, ${y}) 超出截圖範圍 ${s.width}×${s.height}。`);
    const d = screen.getAllDisplays().find((v) => v.id === s.displayId);
    if (!d) throw new Error('截圖的那個螢幕已經不在了（可能拔掉了），請重新看一次螢幕。');
    const dip = { x: d.bounds.x + (x / s.width) * d.bounds.width, y: d.bounds.y + (y / s.height) * d.bounds.height };
    const px = screen.dipToScreenPoint(dip);
    return { x: Math.round(px.x), y: Math.round(px.y), dip };
  }

  // 動手前確認那個位置的視窗跟截圖時一樣，回傳視窗代號。
  async sameWindow(p) {
    const shot = this.last?.wins;
    if (!shot) throw new Error('截圖時沒有記到視窗位置，請重新看一次螢幕再操作。');
    const root = Number((await this.cmd(`hit ${p.x} ${p.y}`)).split(' ')[1]);
    const now = parseWins(await this.cmd('wins'));
    const why = windowChanged(p, root, shot[0], now) || windowChanged(p, root, shot[1], now);
    if (why) throw new Error(why + '，這一步沒有做。請重新看螢幕再決定。');
    return { root, win: now.list.find((w) => w.hwnd === root), now };
  }

  checkHold() { if (this.hold) throw new UserMoved(this.hold); }

  // 借用實體滑鼠時的保護：使用者自己動了滑鼠，就停手。（背景操作不看這個，使用者照常用他的滑鼠。）
  async guard() {
    this.checkHold();
    if (!this.placed || Date.now() - this.placed.at > 30000) return;
    const [, x, y] = (await this.cmd('pos')).split(' ').map(Number);
    // 門檻 40 像素：碰到桌子或滑鼠輕微飄移（十幾像素）不算，使用者真的伸手去動才算。
    if (process.env.XIAOZHUO_DEBUG) console.log('guard: 滑鼠在', x, y, '原本放在', this.placed.x, this.placed.y);
    if (Math.hypot(x - this.placed.x, y - this.placed.y) > 40) {
      this.placed = null;
      throw new UserMoved('使用者自己動了滑鼠，所以這一步沒有執行。先停手，口頭問使用者要不要繼續。');
    }
  }

  // 動滑鼠的期間讓小桌自己的視窗可以被點穿，才不會點到自己。
  async through(fn) {
    try { this.shield?.(true); } catch {}
    try { return await fn(); } finally { try { this.shield?.(false); } catch {} }
  }

  // 退路：真的動滑鼠鍵盤。先等使用者停下來一小段時間；一直沒停就不做。
  // root：滑鼠要點的視窗；被前面的系統管理員視窗擋住時，先把它叫到前景再試一次。
  async physical(line, { ms, mouse = true, root = 0 } = {}) {
    await this.guard();
    const until = Date.now() + this.idleWait;
    while (Number((await this.cmd('idle')).split(' ')[1]) < this.idleNeed) {
      if (Date.now() > until) throw new UserBusy(`這一步要借用實體${mouse ? '滑鼠' : '鍵盤'}，但使用者一直在用電腦，等了 ${Math.round(this.idleWait / 1000)} 秒沒有空檔，所以沒有做。晚一點再試，或改用指令之類不用動畫面的做法。`);
      await sleep(250);
      this.checkHold();
    }
    try {
      const go = () => (mouse ? this.through(() => this.cmd(line, { real: true, ms })) : this.cmd(line, { real: true, ms }));
      try { return await go(); } catch (e) {
        if (!root || !/INPUT_BLOCKED/.test(e.message) || (await this.cmd('activate ' + root)) !== 'OK 1') throw e;
        return await go();
      }
    } catch (e) {
      if (/USER_MOVED/.test(e.message)) { this.placed = null; throw new UserMoved('拖曳到一半使用者自己動了滑鼠，已經放開並停手。先口頭問使用者要不要繼續。'); }
      if (/WINDOW_CHANGED/.test(e.message)) throw new Error('目標視窗在動手前（或途中）換掉了，已經停手。請重新看螢幕。');
      if (/INPUT_BLOCKED/.test(e.message)) throw new Error('Windows 擋下了實體滑鼠鍵盤，這一步沒有做。通常是最前面有系統管理員權限的視窗（例如工作管理員），請使用者關掉或縮小它再試。');
      if (/NOT_PASSWORD/.test(e.message)) throw new Error('目前游標不在密碼框，沒有輸入。');
      if (/INPUT_FAILED/.test(e.message)) throw new Error('輸入失敗。');
      throw e;
    } finally {
      if (mouse) { try { const [, x, y] = (await this.cmd('pos')).split(' ').map(Number); this.placed = { x, y, at: Date.now() }; } catch {} }
    }
  }

  // 背景做法的回覆 → { need } 或 { note }
  bg(reply) {
    clearTimeout(this.relTimer);
    this.relTimer = setTimeout(() => { if (this.proc) this.cmd('brelease').catch(() => {}); }, 60000);
    this.relTimer.unref?.();
    if (reply.startsWith('NEED')) return { need: reply.slice(5) };
    let how = reply.slice(3), more = '';
    if (how.includes('+還焦點')) more = '；這個程式自己跳到最前面，已經把焦點還給使用者';
    if (how.includes('+搶焦點')) more = '；注意：這個程式自己跳到最前面，搶走了使用者的鍵盤焦點';
    how = how.replace(/ \+(還|搶)焦點/, '');
    return { note: `沒有動到使用者的滑鼠（${how}）${more}` };
  }
  real(what, why) { return `這次用了實體${what}${why ? '，因為' + why : ''}${what === '滑鼠' ? '；做完已經把游標放回原位' : ''}`; }

  // 同一個位置剛點過，而且那個視窗的畫面沒有任何變化：上一種做法沒用，換下一種。
  clickLevel(p, root, win, button, count) {
    const l = this.lastClick;
    if (!l || Date.now() - l.at > 120000 || l.root !== root || l.button !== button || l.count !== count || Math.hypot(l.x - p.x, l.y - p.y) > 6) return 0;
    if (l.image === this.last.image || picChanged(l.image, this.last.image, this.shotRect(win))) return 0;
    return l.level + 1;
  }
  // 視窗在截圖上的範圍
  shotRect(w) {
    const s = this.last, d = screen.getAllDisplays().find((v) => v.id === s.displayId);
    const m = 12;   // 視窗外框有一圈透明的邊，看得到後面的東西，不算
    const a = screen.screenToDipPoint({ x: w.l + m, y: w.t + m }), b = screen.screenToDipPoint({ x: w.r - m, y: w.b - m });
    const fx = s.width / d.bounds.width, fy = s.height / d.bounds.height;
    const x = Math.max(0, Math.round((a.x - d.bounds.x) * fx)), y = Math.max(0, Math.round((a.y - d.bounds.y) * fy));
    return { x, y, width: Math.min(s.width, Math.round((b.x - d.bounds.x) * fx)) - x, height: Math.min(s.height, Math.round((b.y - d.bounds.y) * fy)) - y };
  }

  async click(x, y, button = 'left', count = 1) {
    this.checkHold();
    button = ['left', 'right', 'middle'].includes(button) ? button : 'left';
    count = count === 2 ? 2 : 1;
    const p = this.toScreen(x, y);
    this.target = 'lost';                       // 點成功才算有目標；失敗時後面的打字不能打到別的地方
    const { root, win, now } = await this.sameWindow(p);
    let level = this.clickLevel(p, root, win, button, count), need = level >= 2 ? '背景做法點了沒有反應' : '';
    this.pointer?.show?.(p.dip, need ? '借用滑鼠' : '點這裡');
    let note;
    if (!need) {
      const r = this.bg(await this.cmd(`bclick ${p.x} ${p.y} ${button} ${count} ${button === 'left' && count === 1 ? level : 0} ${root}`));   // 右鍵、連點只有一種背景做法，先重試一次
      need = r.need; note = r.note;
      if (need) level = 2;
    }
    if (need) {
      this.pointer?.show?.(p.dip, '借用滑鼠');
      await this.physical(`click ${p.x} ${p.y} ${button} ${count} ${root}`, { root });
      note = this.real('滑鼠', need);
    }
    this.lastClick = { x: p.x, y: p.y, root, button, count, level, at: Date.now(), image: this.last.image };
    this.target = { root, pid: win?.pid, dip: p.dip, known: new Set(now.list.map((w) => w.hwnd)) };
    return note;
  }

  // 拖曳沒有可靠的背景做法（網頁的拖放由系統接手，看的是真的游標），一律用實體滑鼠。
  async drag(x1, y1, x2, y2) {
    this.checkHold();
    const a = this.toScreen(x1, y1), b = this.toScreen(x2, y2);
    const { root } = await this.sameWindow(a);
    this.pointer?.show?.(a.dip, '借用滑鼠');
    const was = Number((await this.cmd('fg')).split(' ')[1]);
    await this.physical(`drag ${a.x} ${a.y} ${b.x} ${b.y} ${root}`, { root });
    if (was && was !== root) { try { if (Number((await this.cmd('fg')).split(' ')[1]) === root) await this.cmd('activate ' + was); } catch {} }   // 拖曳會把視窗帶到前景，還給使用者
    this.pointer?.show?.(b.dip, '借用滑鼠');
    return this.real('滑鼠', '拖曳一定要用真的游標');
  }

  async scroll(x, y, direction, amount = 3) {
    this.checkHold();
    const p = this.toScreen(x, y);
    const n = Math.max(1, Math.min(20, Math.round(amount) || 3)) * (direction === 'up' ? 1 : -1);
    const { root } = await this.sameWindow(p);
    this.pointer?.show?.(p.dip, '捲動');
    const r = this.bg(await this.cmd(`bscroll ${p.x} ${p.y} ${n} ${root}`));
    if (!r.need) return r.note;
    this.pointer?.show?.(p.dip, '借用滑鼠');
    await this.physical(`scroll ${p.x} ${p.y} ${n} ${root}`, { root });
    return this.real('滑鼠', r.need);
  }

  // 打字、按鍵要送到哪：剛才點過的地方；沒點過就是前景視窗（只能用真的鍵盤）。
  async aim() {
    this.checkHold();
    const t = this.target;
    if (t === 'lost') throw new Error('上一次點擊沒有成功，不知道要打在哪裡。先看螢幕、點一下要輸入的地方。');
    if (!t) return null;
    const now = parseWins(await this.cmd('wins'));
    if (!now.list.some((w) => w.hwnd === t.root)) { this.target = 'lost'; throw new Error('剛才操作的視窗已經關掉或縮小了。先看螢幕、點一下要操作的地方。'); }
    // 同一個程式跳出新的對話框（例如另存新檔）：輸入應該是要給它的，但要先點它才確定
    const f = now.list.find((w) => w.hwnd === now.fg);
    if (f && f.hwnd !== t.root && f.pid === t.pid && !t.known.has(f.hwnd)) throw new Error('這個程式跳出了新視窗。先看螢幕，點一下新視窗裡要操作的地方再繼續。');
    return t;
  }

  // 用真的鍵盤前：把目標視窗叫到前景（沒有目標就用前景視窗，而且要跟截圖時是同一個）。回傳前景視窗代號。
  async front(t) {
    if (!t) {
      const fg = Number((await this.cmd('fg')).split(' ')[1]);
      const seen = this.last?.wins?.[1]?.fg;
      if (seen && seen !== fg) throw new Error('最前面的視窗在截圖之後換掉了，沒有輸入。請重新看螢幕，點一下要輸入的地方。');
      return { fg };
    }
    const was = Number((await this.cmd('fg')).split(' ')[1]);
    return { fg: t.root, was: was === t.root ? 0 : was };
  }
  // 真的鍵盤輸入。做完如果是我們把目標叫到前面的，就換回原本的視窗。
  async realKeys(t, make, { ms, back = true } = {}) {
    const f = await this.front(t);
    // 叫到前景也是搶焦點，所以跟鍵盤一樣要先等使用者停下來
    if (f.was && (await this.physical(`activate ${f.fg}`, { mouse: false })) !== 'OK 1') throw new Error('沒辦法把目標視窗叫到最前面，沒有輸入。');
    try { await this.physical(make(f.fg), { mouse: false, ms }); }
    finally {
      if (f.was && back) { try { await sleep(150); if (Number((await this.cmd('fg')).split(' ')[1]) === f.fg) await this.cmd(`activate ${f.was}`); } catch {} }
    }
  }

  async keys(combo) {
    this.checkHold();
    const vks = String(combo).toLowerCase().split('+').map((k) => k.trim()).filter(Boolean).map((k) => {
      if (VK[k]) return VK[k];
      if (/^[a-z0-9]$/.test(k)) return k.toUpperCase().charCodeAt(0);
      throw new Error('不認得的按鍵：' + k);
    });
    if (!vks.length || vks.length > 5) throw new Error('按鍵組合不對：' + combo);
    if (globalKeys(vks)) {
      await this.physical('key ' + vks.join('+'), { mouse: false });
      this.clearTarget();                       // 之後最前面的視窗會換，先前點的地方不算數
      return this.real('鍵盤', '這是整個系統的快捷鍵');
    }
    const t = await this.aim();
    let need = '還沒有點過要操作的地方';
    if (t) {
      this.pointer?.show?.(t.dip, '按鍵');
      const r = this.bg(await this.cmd('bkey ' + vks.join('+')));
      if (!r.need) return r.note;
      need = r.need;
    }
    await this.realKeys(t, (fg) => `key ${vks.join('+')} ${fg}`, { back: !vks.includes(VK.alt) });
    return this.real('鍵盤', need);
  }

  clearTarget() { this.target = null; this.cmd('bclear').catch(() => {}); }

  // 接下來要輸入的地方是哪一種元件：{ known, password, edit, type }。代填密碼前確認是密碼框。
  // 點過就看那個目標（不是使用者自己的鍵盤焦點）。
  async focus() {
    this.seenPw = false;
    const t = await this.aim();
    const f = parseFocus(await this.cmd(t ? 'bfocus' : 'focus'));
    this.seenPw = f.password;
    return f;
  }

  // 代填帳密（vault.mjs 的 type_credential）：直接填進目標元件，不經過剪貼簿；
  // 剛才看到的是密碼框的話，送出的那一刻也必須還是密碼框。錯誤訊息裡不帶內容，這裡也不留任何紀錄。
  async typeSecret(text) {
    const s = String(text);
    if (!s || s.length > 1000) throw new Error('內容是空的或太長');
    const pw = this.seenPw ? 1 : 0;
    const t = await this.aim();
    await sleep(150);   // 剛點完輸入框，等焦點穩定
    let b64 = Buffer.from(s, 'utf16le').toString('base64');
    try {
      if (t) {
        this.pointer?.show?.(t.dip, '填帳密');
        const r = this.bg(await this.cmd(`bsecret ${b64} ${pw}`).catch((e) => { throw new Error(/INPUT_FAILED/.test(e.message) ? '輸入失敗。' : e.message); }));
        if (!r.need) return r.note;
      }
      await this.realKeys(t, (fg) => `text ${b64} ${fg} ${pw}`, { ms: textMs(s) });
      return this.real('鍵盤');
    } finally { b64 = null; }
  }

  // 打字：不經過剪貼簿，所以不會動到使用者複製的東西。
  async type(text) {
    this.checkHold();
    const s = String(text);
    if (!s) return '';
    if (s.length > 5000) throw new Error('一次最多打 5000 個字，長內容請寫進檔案。');
    const t = await this.aim();
    const b64 = Buffer.from(s, 'utf16le').toString('base64');
    let need = '還沒有點過要輸入的地方';
    if (t) {
      this.pointer?.show?.(t.dip, '打字');
      const r = this.bg(await this.cmd('btext ' + b64, { ms: textMs(s) }));
      if (!r.need) return r.note;
      need = r.need;
    }
    await this.realKeys(t, (fg) => `text ${b64} ${fg}`, { ms: textMs(s) });
    return this.real('鍵盤', need);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const textMs = (s) => CMD_TIMEOUT + s.length * 40;

// 兩張截圖在這個範圍內有沒有變（24 個像素以下的變化當成游標閃爍，不算）
function picChanged(a, b, rect) {
  try {
    if (!a || !b || rect.width < 1 || rect.height < 1) return true;
    const p = a.crop(rect).toBitmap(), q = b.crop(rect).toBitmap();
    if (p.length !== q.length) return true;
    let n = 0;
    for (let i = 0; i < p.length; i += 4) if (Math.abs(p[i] - q[i]) + Math.abs(p[i + 1] - q[i + 1]) + Math.abs(p[i + 2] - q[i + 2]) > 30 && ++n > 24) return true;
    return false;
  } catch { return true; }
}