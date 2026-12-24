// 小桌桌面版：Windows、Mac 都能裝，功能對齊 iPhone 的小桌 App。
// 用跟手機一樣的 /phone/... API 連到每台電腦上的小桌（配對、簽章都一樣），所以伺服器不用改。
// 主程式負責：配對過的電腦清單、私鑰（作業系統加密）、即時連線、同步、傳送、下載、通知；畫面在 renderer/。
'use strict';
const { app, BrowserWindow, ipcMain, dialog, shell, Notification, Tray, Menu, nativeImage, safeStorage, protocol, net, desktopCapturer, screen, clipboard } = require('electron');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const { pathToFileURL } = require('node:url');
const { Api, ApiError, newKey, pair, parsePairLink, checkBase } = require('./api');

const APP_NAME = '小桌桌面版';
app.setName(APP_NAME);
if (process.platform === 'win32') app.setAppUserModelId('io.github.xiaozhuo.desktop');

// 測試時可以指定資料夾（--profile=…），不碰正式的配對資料。
// 資料夾跟伺服器端的小桌分開（Windows 的資料夾名稱不分大小寫，不能跟它的 xiaozhuo 撞名）
const profileArg = process.argv.find((a) => a.startsWith('--profile='));
app.setPath('userData', profileArg ? path.resolve(profileArg.slice(10)) : path.join(app.getPath('appData'), 'XiaoZhuo Desktop'));
const HIDDEN = process.argv.includes('--hidden');            // 開機自動啟動時先縮在系統匣

if (!app.requestSingleInstanceLock()) { app.quit(); process.exit(0); }

protocol.registerSchemesAsPrivileged([{ scheme: 'jfile', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } }]);

let win = null, tray = null, quitting = false;
const dataDir = () => app.getPath('userData');
const filesDir = () => path.join(dataDir(), 'files');
const log = (...a) => { try { fs.appendFileSync(path.join(dataDir(), 'xiaozhuo-desktop.log'), new Date().toISOString() + ' ' + a.join(' ') + '\n'); } catch {} };

// ── 設定 ───────────────────────────────────────────────────
const settingsFile = () => path.join(dataDir(), 'settings.json');
let settings = { deviceName: '', notify: true, selected: null };
function loadSettings() { try { settings = { ...settings, ...JSON.parse(fs.readFileSync(settingsFile(), 'utf8')) }; } catch {} }
function saveSettings() { writeJson(settingsFile(), settings); }
function writeJson(file, obj) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(obj));
  fs.renameSync(tmp, file);
}
function defaultDeviceName() {
  const host = os.hostname().replace(/\.local$/, '');
  return (process.platform === 'darwin' ? 'Mac 桌面版' : 'Windows 桌面版') + `（${host}）`.slice(0, 20);
}

// ── 私鑰：用作業系統的加密存（Windows DPAPI、Mac 鑰匙圈），不存明文 ─────
function sealKey(pem) {
  if (!safeStorage.isEncryptionAvailable()) throw new Error('這台電腦不能加密保存金鑰，沒辦法配對');
  return safeStorage.encryptString(pem).toString('base64');
}
function openKey(blob) { return safeStorage.decryptString(Buffer.from(blob, 'base64')); }

// ── 一台電腦 ─────────────────────────────────────────────────
class Computer {
  constructor(info) {
    this.info = info;                 // { id, computerId, name, baseURL, deviceId, lastSeq, lastRead, key }
    this.api = new Api(info.baseURL, info.deviceId, openKey(info.key));
    this.messages = [];
    this.pending = [];                // { id(cid), text, files:[{path,name,kind}], state, error, progress, at, tries, replyTo }
    this.conn = 'offline';
    this.typingUntil = 0;
    this.lastError = null;
    this.netWaiting = false;
    this.board = null; this.tasksSupported = true; this.tasksError = null;
    this.reviews = null; this.inbox = null; this.todos = null; this.creds = null; this.hosts = null;
    this.errors = {}; this.missing = new Set(); this.asked = {}; this.answered = {};
    this.ws = null; this.retry = 0; this.awake = false; this.syncing = false;
    this.loading = new Set();
    this.loadCache();
  }
  get id() { return this.info.id; }
  get cacheFile() { return path.join(dataDir(), `messages-${this.id}.json`); }
  loadCache() { try { this.messages = JSON.parse(fs.readFileSync(this.cacheFile, 'utf8')); } catch { this.messages = []; } }
  saveCache() { try { writeJson(this.cacheFile, this.messages.slice(-800)); } catch {} }

  view() {
    return {
      id: this.id, computerId: this.info.computerId, name: this.info.name, baseURL: this.info.baseURL,
      conn: this.conn, netWaiting: this.netWaiting, typing: this.typingUntil > Date.now(), lastError: this.lastError,
      unread: this.messages.filter((m) => m.from !== 'me' && m.seq > (this.info.lastRead || 0)).length,
      lastRead: this.info.lastRead || 0,
      board: this.board, tasksSupported: this.tasksSupported, tasksError: this.tasksError,
      reviews: this.reviews, inbox: this.inbox, todos: this.todos, creds: this.creds, hosts: this.hosts,
      errors: this.errors, missing: [...this.missing],
      pending: this.pending.map((p) => ({ id: p.id, text: p.text, files: p.files.map((f) => ({ name: f.name, kind: f.kind })), state: p.state, error: p.error, progress: p.progress, replyTo: p.replyTo })),
      loading: [...this.loading],
    };
  }

  // ── 連線 ─────────────────────────────────────────────────
  wake() {
    this.awake = true;
    this.connect();
    this.sync();
    this.refreshTasks();
    this.refreshExtras();
  }
  sleep() {
    this.awake = false;
    try { this.ws?.terminate(); } catch {}
    this.ws = null;
    this.conn = 'offline';
    this.saveCache();
  }
  connect() {
    if (!this.awake || this.ws) return;
    this.conn = 'connecting'; changed();
    let ws;
    try { ws = this.api.socket('/phone/live'); } catch (e) { this.conn = 'offline'; this.lastError = e.message; return; }
    this.ws = ws;
    // 電腦每 25 秒 ping 一次；70 秒都沒有動靜（通道悄悄斷了）就重連
    let seen = Date.now();
    const alive = () => { seen = Date.now(); };
    const watch = setInterval(() => { if (Date.now() - seen > 70000) { try { ws.terminate(); } catch {} } }, 10000);
    ws.on('ping', alive);
    ws.on('message', (d) => { alive(); try { this.event(JSON.parse(d.toString('utf8'))); } catch {} });
    // 連線被拒：Cloudflare 有時會把同一個連線請求重送一次，電腦會當成重送擋掉（401），
    // 所以先用一般請求確認是不是真的被取消配對，不是的話照常重連。
    ws.on('unexpected-response', (req, res) => {
      const code = res.statusCode;
      try { req.destroy(); } catch {}
      try { ws.terminate(); } catch {}
      if (code === 401) {
        this.api.me().then(() => {}, (e) => { if (e.status === 401) { this.lastError = '電腦不認得這台桌機了（可能已經取消配對），請重新配對。'; changed(); } });
      }
    });
    ws.on('error', () => {});
    ws.on('close', () => { clearInterval(watch); this.dropped(ws); });
  }
  dropped(ws) {
    if (this.ws !== ws) return;            // 已經換了新的連線（例如按了重新連線）
    this.ws = null;
    this.conn = 'offline'; changed();
    if (!this.awake) return;
    this.retry++;
    const wait = Math.min(30, 2 ** Math.min(this.retry, 5)) * 1000;
    setTimeout(() => this.connect(), wait);
  }
  reconnectNow() { this.retry = 0; try { this.ws?.terminate(); } catch {} this.ws = null; this.connect(); this.sync(); }

  event(e) {
    switch (e.type) {
      case 'hello':
        this.conn = 'online'; this.retry = 0; this.lastError = null; this.netWaiting = false;
        if (Number(e.last) > (this.info.lastSeq || 0)) this.sync();
        this.refreshTasks();
        this.refreshOne('creds');           // 斷線期間表單可能多了、在別處填好了，或電腦重開換了金鑰
        for (const p of this.pending) if (p.state === 'waiting') this.retrySend(p.id);
        break;
      case 'message': if (e.message) this.merge([e.message]); break;
      case 'tasks': { const { type, ...b } = e; this.board = b; this.tasksSupported = true; this.tasksError = null; break; }
      case 'typing': this.typingUntil = Date.now() + Math.min(60, Number(e.seconds) || 60) * 1000; setTimeout(changed, Math.min(60, Number(e.seconds) || 60) * 1000 + 50); break;
      case 'status': this.netWaiting = e.state === 'reconnecting'; break;
      case 'reviews': this.refreshOne('reviews'); break;
      case 'creds': this.refreshOne('creds'); break;       // 帳密表單有變化（事件裡沒有內容，自己去拿）
      case 'summary': {
        const s = e.summary;
        if (s && this.inbox && this.inbox.open !== s.pending) this.refreshOne('inbox');
        break;
      }
      default: break;
    }
    changed();
  }

  async sync() {
    if (this.syncing) return;
    this.syncing = true;
    try {
      let more = true;
      while (more) {
        const r = await this.api.sync(this.info.lastSeq || 0);
        if (r.computer && r.computer !== this.info.name) { this.info.name = r.computer; saveComputers(); }
        this.merge(r.messages || [], true);
        if (r.last > (this.info.lastSeq || 0) && !(r.messages || []).length) this.info.lastSeq = r.last;
        more = !!r.more;
      }
      this.lastError = null;
    } catch (e) {
      this.lastError = e.status === 401 ? '電腦不認得這台桌機了（可能已經取消配對），請重新配對。' : e.message;
    } finally { this.syncing = false; changed(); }
  }

  merge(ms, fromSync = false) {
    if (!ms.length) return;
    const have = new Set(this.messages.map((m) => m.seq));
    const fresh = [];
    for (const m of ms) if (!have.has(m.seq)) { this.messages.push(m); have.add(m.seq); fresh.push(m); }
    this.messages.sort((a, b) => a.seq - b.seq);
    const cids = new Set(ms.map((m) => m.cid).filter(Boolean));
    this.pending = this.pending.filter((p) => !cids.has(p.id));
    if (ms.some((m) => m.from !== 'me')) this.typingUntil = 0;
    const top = Math.max(...ms.map((m) => m.seq));
    const before = this.info.lastSeq || 0;
    if (top > before) this.info.lastSeq = top;
    if (viewing(this.id)) this.info.lastRead = this.info.lastSeq;
    saveComputers();
    this.saveCache();
    for (const m of fresh) {
      if (m.from === 'me') continue;
      for (const f of m.files || []) if (isImage(f) && f.size < 15e6) this.fetch(f).catch(() => {});
      if (m.seq > before && !(fromSync && before === 0)) notifyMessage(this, m);
    }
    sendMessages(this);
  }

  // ── 傳送：網路斷了的先等，網路回來自動重送（電腦用 cid 擋重複）──────
  send(text, files, replyTo) {
    const t = String(text || '').trim();
    if (!t && !files.length) return;
    const p = { id: 'c' + crypto.randomUUID(), text: t, files, state: 'sending', error: null, progress: 0, at: Date.now(), tries: 0, replyTo: replyTo || null };
    this.pending.push(p);
    changed();
    this.deliver(p.id);
  }
  retrySend(id) {
    const p = this.pending.find((x) => x.id === id);
    if (!p) return;
    p.state = 'sending'; p.error = null; changed();
    this.deliver(id);
  }
  discard(id) { this.pending = this.pending.filter((p) => p.id !== id); changed(); }
  async deliver(id) {
    const p = this.pending.find((x) => x.id === id);
    if (!p) return;
    try {
      const refs = [];
      const total = Math.max(1, p.files.length);
      for (let i = 0; i < p.files.length; i++) {
        const f = p.files[i];
        const fid = await this.api.upload(f.path, f.name, (frac) => { p.progress = (i + frac) / total; changed(); });
        refs.push({ id: fid, kind: f.kind });
      }
      await this.api.send(p.id, p.text, refs, p.replyTo);
      for (const f of p.files) if (f.temp) fs.rm(f.path, { force: true }, () => {});
      if (this.conn !== 'online') await this.sync();
    } catch (e) {
      const q = this.pending.find((x) => x.id === id);
      if (!q) return;
      const network = e instanceof ApiError && (e.status === 0 || e.status === 408 || e.status === 429 || e.status >= 500);
      if (network && Date.now() - q.at < 35 * 60000) {
        q.tries++; q.state = 'waiting'; q.error = e.message;
        const wait = Math.min(300, 5 * 2 ** Math.min(q.tries - 1, 6)) * 1000;
        setTimeout(() => { const r = this.pending.find((x) => x.id === id); if (r && r.state === 'waiting') this.retrySend(id); }, wait);
      } else { q.state = 'failed'; q.error = e.message; }
      changed();
    }
  }

  // ── 檔案 ─────────────────────────────────────────────────
  cachedPath(f) {
    const safe = String(f.name || 'file').replace(/[\\/:*?"<>|]/g, '_') || 'file';
    return path.join(filesDir(), this.id, String(f.id).replace(/[^\w.-]/g, '_'), safe);
  }
  async fetch(f) {
    const dest = this.cachedPath(f);
    if (fs.existsSync(dest)) return dest;
    this.loading.add(f.id); changed();
    try { return await this.api.download('/phone/file/' + encodeURIComponent(f.id), dest); }
    finally { this.loading.delete(f.id); changed(); sendMessages(this); }
  }

  // ── 背景工作、待驗收、待辦… ─────────────────────────────
  async refreshTasks() {
    try { this.board = await this.api.tasks(); this.tasksSupported = true; this.tasksError = null; }
    catch (e) {
      if (e.status === 404) { this.tasksSupported = false; this.board = null; }
      else this.tasksError = e.status === 401 ? '電腦不認得這台桌機了，請重新配對。' : '讀不到工作清單：' + e.message;
    }
    changed();
  }
  async refreshOne(kind) {
    const call = { reviews: () => this.api.reviews(), inbox: () => this.api.inbox(), todos: () => this.api.todos(), creds: () => this.api.creds(), hosts: () => this.api.hosts() }[kind];
    if (!call) return;
    const n = (this.asked[kind] = (this.asked[kind] || 0) + 1);
    let got = null, err = null;
    try { got = await call(); } catch (e) { err = e; }
    if (n < (this.answered[kind] || 0)) return;      // 比較晚問的已經先回來了：舊的這份不要蓋上去
    this.answered[kind] = n;
    const before = this[kind];
    if (!err) { this[kind] = got; delete this.errors[kind]; this.missing.delete(kind); }
    else {
      const e = err;
      if (e.status === 404) { this.missing.add(kind); delete this.errors[kind]; }
      else this.errors[kind] = e.status === 401 ? '電腦不認得這台桌機了，請重新配對' : e.message;
    }
    notifyExtras(this, kind, before, this[kind]);
    changed();
  }
  async refreshExtras() { await Promise.all(['reviews', 'inbox', 'todos', 'creds', 'hosts'].map((k) => this.refreshOne(k))); }
}

function isImage(f) { return f.kind === 'image' || String(f.mime || '').startsWith('image/'); }

// ── 全部電腦 ─────────────────────────────────────────────────
const computers = new Map();
const computersFile = () => path.join(dataDir(), 'computers.json');
function loadComputers() {
  let list = [];
  try { list = JSON.parse(fs.readFileSync(computersFile(), 'utf8')); } catch {}
  for (const info of list) {
    try { computers.set(info.id, new Computer(info)); } catch (e) { log('讀不到金鑰：', info.name, e.message); }
  }
}
let saveTimer = null;
function saveComputers() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => writeJson(computersFile(), [...computers.values()].map((c) => c.info)), 300);
}
function saveComputersNow() { clearTimeout(saveTimer); writeJson(computersFile(), [...computers.values()].map((c) => c.info)); }

let viewingId = null;          // 畫面上正在看哪一台的對話（而且視窗在前面）
function viewing(id) { return viewingId === id && win && win.isVisible() && win.isFocused(); }

// 狀態有變就推給畫面（最多 0.15 秒一次）。
let changeTimer = null;
function changed() {
  if (changeTimer) return;
  changeTimer = setTimeout(() => {
    changeTimer = null;
    if (win && !win.isDestroyed()) win.webContents.send('state', state());
    updateTray();
  }, 150);
}
function state() {
  return { computers: [...computers.values()].map((c) => c.view()), settings, platform: process.platform, version: app.getVersion(), filesDir: filesDir() };
}
function sendMessages(c) {
  if (win && !win.isDestroyed()) win.webContents.send('messages', { id: c.id, messages: c.messages.slice(-800), cached: cachedSet(c) });
}
function cachedSet(c) {
  const out = [];
  for (const m of c.messages.slice(-800)) for (const f of m.files || []) if (fs.existsSync(c.cachedPath(f))) out.push(f.id);
  return out;
}

// ── 通知 ───────────────────────────────────────────────────
function notify(title, body, go) {
  if (!settings.notify || !Notification.isSupported()) return;
  const n = new Notification({ title, body: String(body || '').slice(0, 240), silent: false });
  n.on('click', () => { showWindow(); if (go) win?.webContents.send('go', go); });
  n.show();
}
function preview(m) {
  if (m.text) return m.text;
  const f = (m.files || [])[0];
  if (!f) return '';
  return f.kind === 'voice' ? '〔語音〕' : isImage(f) ? '〔圖片〕' : '〔檔案〕' + f.name;
}
function notifyMessage(c, m) {
  if (viewing(c.id)) return;
  notify(computers.size > 1 ? `小桌（${c.info.name}）` : '小桌', preview(m), { tab: 'chat', computer: c.id, seq: m.seq });
}
function notifyExtras(c, kind, before, after) {
  if (!before || !after) return;             // 第一次讀到不通知
  const who = computers.size > 1 ? `（${c.info.name}）` : '';
  if (kind === 'creds') {
    const old = new Set((before.requests || []).map((r) => r.id));
    for (const r of after.requests || []) if (!old.has(r.id) && !viewing(c.id)) notify('要你填帳密' + who, `${r.service}：${r.reason || '要登入'}`, { tab: 'chat', computer: c.id, cred: r.id });
  }
  if (kind === 'inbox') {
    const old = new Set((before.items || []).filter((i) => i.status === 'open').map((i) => i.id));
    for (const i of after.items || []) if (i.status === 'open' && !old.has(i.id)) notify('需要你決定' + who, i.title, { tab: 'todo', computer: c.id });
  }
  if (kind === 'reviews') {
    const old = new Map((before.items || []).map((i) => [i.id, i]));
    for (const i of after.items || []) {
      const o = old.get(i.id);
      if (i.status === 'pending' && !i.fixing && (!o || o.version !== i.version || o.fixing)) notify('待驗收' + who, i.title, { tab: 'reviews', computer: c.id, review: i.id });
    }
  }
}

// ── 視窗、系統匣 ─────────────────────────────────────────────
function iconPath(name) { return path.join(__dirname, '..', 'build', name); }
function createWindow() {
  win = new BrowserWindow({
    width: 1180, height: 820, minWidth: 820, minHeight: 560, show: false, title: APP_NAME,
    backgroundColor: '#f4f4f2', icon: iconPath('icon.png'), autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), contextIsolation: true, sandbox: true, nodeIntegration: false, spellcheck: false },
  });
  win.removeMenu();
  win.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  win.once('ready-to-show', () => { if (!HIDDEN) win.show(); });
  win.on('close', (e) => { if (!quitting) { e.preventDefault(); win.hide(); } });
  win.on('focus', () => { markRead(); changed(); });
  // 畫面裡的外部連結用預設瀏覽器開，不在 App 裡導航
  win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/i.test(url)) shell.openExternal(url); return { action: 'deny' }; });
  win.webContents.on('will-navigate', (e, url) => { if (!url.startsWith('file:')) { e.preventDefault(); if (/^https?:/i.test(url)) shell.openExternal(url); } });
}
// 帳密卡片裡有內容或正在打字時，這個視窗不讓人截圖、錄影、遠端看（小桌看螢幕也看不到）。清空或送出就恢復。
let shielded = false;
function shield(on) {
  if (shielded === !!on || !win || win.isDestroyed()) return;
  shielded = !!on;
  win.setContentProtection(shielded);
}
function showWindow() {
  if (!win) createWindow();
  if (win.isMinimized()) win.restore();
  win.show(); win.focus();
  if (process.platform === 'darwin') app.dock?.show();
}
function markRead() {
  const c = computers.get(viewingId);
  if (c && viewing(c.id) && c.info.lastRead !== c.info.lastSeq) { c.info.lastRead = c.info.lastSeq; saveComputers(); }
}
function trayImage() {
  const img = nativeImage.createFromPath(iconPath(process.platform === 'darwin' ? 'trayTemplate.png' : 'tray.png'));
  if (process.platform === 'darwin') img.setTemplateImage(true);
  return img;
}
function updateTray() {
  if (!tray) return;
  let unread = 0, running = 0, todo = 0, review = 0, front = 0, creds = 0;
  for (const c of computers.values()) {
    const v = c.view();
    unread += v.unread; running += v.board?.running || 0; if (v.board?.front?.busy) front++;
    todo += (v.inbox?.open || 0) + (v.todos?.open?.length || 0); creds += v.creds?.requests?.length || 0;
    review += v.reviews?.pending || 0;
  }
  tray.setToolTip(`小桌：${front ? '小桌正在處理・' : ''}未讀 ${unread}・背景工作進行中 ${running}・待驗收 ${review}・待辦 ${todo}${creds ? `・要填帳密 ${creds}` : ''}`);
  if (process.platform === 'darwin') app.setBadgeCount(unread);
}
function trayMenu() {
  const login = app.getLoginItemSettings({ args: ['--hidden'] }).openAtLogin;
  return Menu.buildFromTemplate([
    { label: '打開小桌', click: showWindow },
    { type: 'separator' },
    { label: '開機時自動啟動', type: 'checkbox', checked: login, click: (i) => setLogin(i.checked) },
    { label: '新訊息跳通知', type: 'checkbox', checked: settings.notify, click: (i) => { settings.notify = i.checked; saveSettings(); changed(); } },
    { type: 'separator' },
    { label: '結束小桌桌面版', click: () => { quitting = true; app.quit(); } },
  ]);
}
function setLogin(on) {
  app.setLoginItemSettings({ openAtLogin: !!on, name: 'XiaoZhuoDesktop', args: ['--hidden'] });
  tray?.setContextMenu(trayMenu());
  changed();
}
function createTray() {
  tray = new Tray(trayImage());
  tray.setContextMenu(trayMenu());
  tray.on('click', showWindow);
  updateTray();
}

// ── 配對 ───────────────────────────────────────────────────
async function doPair(base, code, nameHint) {
  base = String(base || '').trim().replace(/\/+$/, '');
  if (!/^[a-z]+:\/\//i.test(base)) base = 'https://' + base;
  code = String(code || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (!checkBase(base)) throw new Error('電腦網址要是 https:// 開頭');
  if (code.length < 6) throw new Error('配對碼不對（至少 6 碼英文數字）');
  const k = newKey();
  const blob = sealKey(k.pem);
  const r = await pair(base, code, settings.deviceName || defaultDeviceName(), k.pub);
  for (const old of [...computers.values()]) if (old.info.computerId === r.computerId) { old.sleep(); dropComputer(old); }
  const id = crypto.randomUUID();
  const c = new Computer({ id, computerId: r.computerId, name: r.computer || nameHint || new URL(base).hostname, baseURL: base, deviceId: r.deviceId, lastSeq: 0, lastRead: r.last || 0, key: blob });
  computers.set(id, c);
  saveComputersNow();
  if (!settings.selected || !computers.has(settings.selected)) { settings.selected = id; saveSettings(); }
  c.wake();
  changed();
  return { id, name: c.info.name };
}
function dropComputer(c) {
  computers.delete(c.id);
  try { fs.rmSync(c.cacheFile, { force: true }); } catch {}
  try { fs.rmSync(path.join(filesDir(), c.id), { recursive: true, force: true }); } catch {}
  saveComputersNow();
}

// 從螢幕上找配對 QR code（電腦上小桌的「配對新的 iPhone」視窗）。
async function scanScreen() {
  const jsQR = require('jsqr');
  const found = new Set();
  const displays = screen.getAllDisplays();
  const max = displays.reduce((a, d) => ({ width: Math.max(a.width, Math.round(d.size.width * d.scaleFactor)), height: Math.max(a.height, Math.round(d.size.height * d.scaleFactor)) }), { width: 0, height: 0 });
  const sources = await desktopCapturer.getSources({ types: ['screen'], thumbnailSize: max });
  for (const s of sources) {
    const img = s.thumbnail;
    if (img.isEmpty()) continue;
    const { width, height } = img.getSize();
    const bgra = img.toBitmap();
    const rgba = new Uint8ClampedArray(bgra.length);
    for (let i = 0; i < bgra.length; i += 4) { rgba[i] = bgra[i + 2]; rgba[i + 1] = bgra[i + 1]; rgba[i + 2] = bgra[i]; rgba[i + 3] = 255; }
    // 一次只找得到一個 QR code：配對視窗底下還有一個「安裝 App」的 QR code，找到不是配對用的就塗白再找
    for (let k = 0; k < 4; k++) {
      const r = jsQR(rgba, width, height, { inversionAttempts: 'dontInvert' });
      if (!r?.data) break;
      found.add(r.data);
      const p = parsePairLink(r.data);
      if (p) return p;
      const xs = [r.location.topLeftCorner.x, r.location.topRightCorner.x, r.location.bottomLeftCorner.x, r.location.bottomRightCorner.x];
      const ys = [r.location.topLeftCorner.y, r.location.topRightCorner.y, r.location.bottomLeftCorner.y, r.location.bottomRightCorner.y];
      const pad = 12;
      const x0 = Math.max(0, Math.floor(Math.min(...xs)) - pad), x1 = Math.min(width, Math.ceil(Math.max(...xs)) + pad);
      const y0 = Math.max(0, Math.floor(Math.min(...ys)) - pad), y1 = Math.min(height, Math.ceil(Math.max(...ys)) + pad);
      for (let y = y0; y < y1; y++) rgba.fill(255, (y * width + x0) * 4, (y * width + x1) * 4);
    }
  }
  if (found.size) throw new Error('畫面上的 QR code 不是小桌的配對碼');
  throw new Error(process.platform === 'darwin'
    ? '畫面上找不到配對 QR code。先在小桌選單列選「配對新的 iPhone」，讓整個 QR code 露出來；Mac 第一次要在「系統設定 → 隱私權與安全性 → 螢幕與系統錄音」允許小桌。'
    : '畫面上找不到配對 QR code。先在小桌系統匣選「配對新的 iPhone」，讓整個 QR code 露出來（不要被別的視窗蓋住）再按一次。也可以改用手動輸入配對碼。');
}

// ── 畫面送來的動作 ───────────────────────────────────────────
function need(id) { const c = computers.get(id); if (!c) throw new Error('找不到這台電腦（可能已經取消配對）'); return c; }
const handlers = {
  'state:get': () => state(),
  'messages:get': (id) => { const c = need(id); return { id, messages: c.messages.slice(-800), cached: cachedSet(c) }; },
  'view:set': (id) => { viewingId = id || null; if (id && computers.has(id)) { settings.selected = id; saveSettings(); } markRead(); changed(); },
  'settings:set': (o) => {
    if (typeof o.deviceName === 'string') settings.deviceName = o.deviceName.slice(0, 40);
    if (typeof o.notify === 'boolean') settings.notify = o.notify;
    if (typeof o.login === 'boolean') setLogin(o.login);
    saveSettings(); tray?.setContextMenu(trayMenu()); changed();
    return { ...settings, login: app.getLoginItemSettings({ args: ['--hidden'] }).openAtLogin };
  },
  'settings:get': () => ({ ...settings, login: app.getLoginItemSettings({ args: ['--hidden'] }).openAtLogin, defaultName: defaultDeviceName() }),
  'pair:parse': (text) => parsePairLink(text),
  'pair:do': (o) => doPair(o.url, o.code, o.name),
  'pair:scan': () => scanScreen(),
  'computer:remove': async (id) => {
    const c = need(id);
    c.sleep();
    try { await c.api.unpair(); } catch {}
    dropComputer(c);
    if (settings.selected === id) { settings.selected = [...computers.keys()][0] || null; saveSettings(); }
    changed();
  },
  'computer:reconnect': (id) => { need(id).reconnectNow(); },
  'chat:send': (id, o) => {
    const files = (o.files || []).map((f) => {
      if (!f.path || !fs.existsSync(f.path)) throw new Error(`找不到檔案「${f.name || f.path}」`);
      if (!fs.statSync(f.path).size) throw new Error(`「${f.name || path.basename(f.path)}」是空的，請拿掉它再送，或重新貼一次`);
      return { path: f.path, name: f.name || path.basename(f.path), kind: f.kind || 'file', temp: !!f.temp };
    });
    need(id).send(o.text, files, o.replyTo);
  },
  'chat:retry': (id, cid) => need(id).retrySend(cid),
  'chat:discard': (id, cid) => need(id).discard(cid),
  'chat:pick': async () => {
    const r = await dialog.showOpenDialog(win, { properties: ['openFile', 'multiSelections'], title: '選要傳給小桌的檔案' });
    return r.canceled ? [] : r.filePaths.map((p) => ({ path: p, name: path.basename(p), size: fs.statSync(p).size, kind: /\.(png|jpe?g|gif|webp|heic|bmp)$/i.test(p) ? 'image' : 'file' }));
  },
  // 貼上的圖片：先存成暫存檔，送出後刪掉。
  'chat:stash': (o) => {
    if (!o.data?.length) throw new Error('貼上的圖片是空的，請重新複製再貼一次');
    const dir = path.join(dataDir(), 'outbox');
    fs.mkdirSync(dir, { recursive: true });
    const name = String(o.name || 'image.png').replace(/[\\/:*?"<>|]/g, '_');
    const p = path.join(dir, crypto.randomBytes(6).toString('hex') + '-' + name);
    fs.writeFileSync(p, Buffer.from(o.data));
    return { path: p, name, size: fs.statSync(p).size, kind: o.kind || 'image', temp: true };
  },
  'chat:sync': (id) => need(id).sync(),
  'file:fetch': async (id, f) => { const p = await need(id).fetch(f); sendMessages(need(id)); return p; },
  'file:open': async (id, f) => { const p = await need(id).fetch(f); const err = await shell.openPath(p); if (err) throw new Error(err); },
  'file:show': async (id, f) => { const p = await need(id).fetch(f); shell.showItemInFolder(p); },
  'file:save': async (id, f) => {
    const p = await need(id).fetch(f);
    const r = await dialog.showSaveDialog(win, { defaultPath: path.join(app.getPath('downloads'), path.basename(p)) });
    if (r.canceled || !r.filePath) return null;
    fs.copyFileSync(p, r.filePath);
    return r.filePath;
  },
  'file:copyImage': async (id, f) => { const p = await need(id).fetch(f); clipboard.writeImage(nativeImage.createFromPath(p)); },
  'clip:write': (t) => clipboard.writeText(String(t || '')),
  'open:url': (u) => { if (/^https?:\/\//i.test(u)) return shell.openExternal(u); },
  'tasks:refresh': (id) => need(id).refreshTasks(),
  'tasks:detail': (id, key) => need(id).api.task(key),
  'extras:refresh': async (id, kind) => { const c = need(id); if (kind) await c.refreshOne(kind); else await c.refreshExtras(); },
  'reviews:detail': (id, rid) => need(id).api.review(rid),
  'reviews:approve': async (id, rid) => { const c = need(id); const r = await c.api.approveReview(rid); c.refreshOne('reviews'); return r; },
  'reviews:approveMany': async (id, ids) => { const c = need(id); const r = await c.api.approveReviews(ids); c.refreshOne('reviews'); return r; },
  'reviews:comment': async (id, rid, text) => { const c = need(id); const r = await c.api.commentReview(rid, text); c.refreshOne('reviews'); return r; },
  'reviews:file': async (id, rid, f) => {
    const c = need(id);
    const safe = String(f.name || 'file').replace(/[\\/:*?"<>|]/g, '_');
    const dest = path.join(dataDir(), 'reviews', String(rid).replace(/[^\w.-]/g, '_'), String(f.fid).replace(/[^\w.-]/g, '_'), safe);
    await c.api.download(c.api.reviewFilePath(rid, f.fid), dest);
    const err = await shell.openPath(dest);
    if (err) throw new Error(err);
  },
  'inbox:reply': async (id, iid, action, text) => { const c = need(id); const r = await c.api.reply(iid, action, text || ''); await c.refreshOne('inbox'); return r; },
  'todos:add': async (id, text) => { const c = need(id); const r = await c.api.todoAdd(text); await c.refreshOne('todos'); return r; },
  'todos:done': async (id, tid) => { const c = need(id); const r = await c.api.todoDone(tid); await c.refreshOne('todos'); return r; },
  'todos:reopen': async (id, tid) => { const c = need(id); const r = await c.api.todoReopen(tid); await c.refreshOne('todos'); return r; },
  'todos:comment': async (id, tid, text) => { const c = need(id); const r = await c.api.todoComment(tid, text); await c.refreshOne('todos'); return r; },
  'todos:settings': async (id, o) => { const c = need(id); const r = await c.api.todoSettings(o); await c.refreshOne('todos'); return r; },
  'todos:followupNow': (id) => need(id).api.todoFollowupNow(),
  'creds:shield': (on) => shield(on),
  // 填好的值只在記憶體裡：先拿這張表單現在的公鑰（電腦重開會換），在這裡加密好才送出去，不寫檔、不進紀錄。
  'creds:save': async (id, rid, values) => {
    const c = need(id);
    try {
      await c.refreshOne('creds');
      if (c.errors.creds) throw new Error(c.errors.creds);
      const req = c.creds?.requests?.find((r) => r.id === rid);
      if (!req) throw new Error('這張表單已經處理過或過期了');
      return await c.api.credSave(req, values);
    } finally { for (const k of Object.keys(values)) values[k] = ''; await c.refreshOne('creds'); }
  },
  'creds:thirdparty': async (id, req, provider) => { const c = need(id); try { return await c.api.credThirdParty(req, provider); } finally { await c.refreshOne('creds'); } },
  'creds:decline': async (id, req) => { const c = need(id); try { return await c.api.credDecline(req); } finally { await c.refreshOne('creds'); } },
  'creds:update': async (id, name) => { const c = need(id); const r = await c.api.credUpdate(name); await c.refreshOne('creds'); return r; },
  'creds:delete': async (id, name) => { const c = need(id); const r = await c.api.credDelete(name); await c.refreshOne('creds'); return r; },
  'hosts:check': async (id) => { const c = need(id); c.hosts = await c.api.hostsCheck(); changed(); return c.hosts; },
  'briefing:get': (id, day) => need(id).api.briefing(day),
  'briefing:list': (id) => need(id).api.briefingList(),
  'confirm': async (o) => {
    const r = await dialog.showMessageBox(win, { type: 'question', buttons: [o.yes || '好', o.no || '先不要'], defaultId: 1, cancelId: 1, title: '小桌', message: o.message, detail: o.detail || '', noLink: true });
    return r.response === 0;
  },
};
for (const [ch, fn] of Object.entries(handlers)) {
  ipcMain.handle(ch, async (_e, ...args) => {
    try { return { ok: true, value: await fn(...args) }; }
    catch (e) { return { ok: false, error: e.status === 404 ? '這台電腦的小桌還沒更新，沒有這個功能' : e.status === 401 ? '電腦不認得這台桌機了，請重新配對' : (e.message || String(e)), status: e.status || 0 }; }
  });
}

// xiaozhuoapp://pair?... 連結（例如在瀏覽器點到的）：交給畫面，一定先問過才配對。
function handleLink(url) {
  const p = parsePairLink(url);
  if (!p) return;
  showWindow();
  const go = () => win.webContents.send('go', { tab: 'settings', pair: p });
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', go); else go();
}

app.on('second-instance', (_e, argv) => {
  const link = argv.find((a) => a.startsWith('xiaozhuoapp://'));
  if (link) handleLink(link); else showWindow();
});
app.on('open-url', (e, url) => { e.preventDefault(); if (app.isReady()) handleLink(url); else app.once('ready', () => setTimeout(() => handleLink(url), 500)); });
app.on('before-quit', () => { quitting = true; for (const c of computers.values()) c.sleep(); saveComputersNow(); });
app.on('activate', showWindow);
app.on('window-all-closed', () => {});

app.whenReady().then(() => {
  loadSettings();
  if (!settings.deviceName) { settings.deviceName = defaultDeviceName(); saveSettings(); }
  protocol.handle('jfile', (req) => {
    // jfile://f/<電腦>/<檔案編號>：只給已經下載到快取的聊天檔案（圖片預覽用）
    const u = new URL(req.url);
    const [cid, fid] = u.pathname.replace(/^\/+/, '').split('/').map(decodeURIComponent);
    const c = computers.get(cid);
    const m = c && c.messages.flatMap((x) => x.files || []).find((f) => f.id === fid);
    if (!m) return new Response('not found', { status: 404 });
    const p = c.cachedPath(m);
    if (!fs.existsSync(p)) return new Response('not cached', { status: 404 });
    return net.fetch(pathToFileURL(p).toString());
  });
  if (!process.argv.includes('--no-protocol')) {
    if (process.defaultApp) app.setAsDefaultProtocolClient('xiaozhuoapp', process.execPath, [path.resolve(process.argv[1] || '.')]);
    else app.setAsDefaultProtocolClient('xiaozhuoapp');
  }
  loadComputers();
  createWindow();
  createTray();
  for (const c of computers.values()) c.wake();
  // 一開始和每 30 秒更新一次待驗收、待辦、需要你決定、帳密表單、主機狀態（跟手機一樣）
  setInterval(() => { for (const c of computers.values()) { c.refreshExtras(); if (c.conn !== 'online') c.refreshTasks(); } }, 30000);
  // 睡眠醒來、網路回來：馬上重連
  require('electron').powerMonitor.on('resume', () => { for (const c of computers.values()) c.reconnectNow(); });
  const link = process.argv.find((a) => a.startsWith('xiaozhuoapp://'));
  if (link) setTimeout(() => handleLink(link), 800);
  if (process.argv.includes('--self-test')) require('./selftest').run({ app, win, computers, handlers, state, log }).catch((e) => { console.error(e); app.exit(1); });
});
