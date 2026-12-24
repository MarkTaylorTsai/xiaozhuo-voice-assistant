// 代填帳號密碼（帳密保管庫）。
//
// 流程：
//   1. 小桌遇到要登入、但沒存過帳密的網站或服務 → request_credential（名稱、哪個服務、要填哪些欄位、可不可以用第三方登入）。
//   2. 送到配對過的小桌 App（iPhone、桌面版）：對話最下面出現一張表單卡片，也推播（舊版 App 在待辦事項分頁）。
//      可以填帳密、選第三方登入、或「這次不要」。這台電腦不會自動跳視窗。
//      卡片不是聊天訊息：不進 messages.jsonl，App 只從 /phone/creds 拿表單的名稱和欄位，狀態有變時收到一則沒有內容的 { type: 'creds' } 事件再來拿。
//      工具不等使用者：馬上回「已經傳到手機等填寫」，小桌先做別的；使用者填好後主程式再叫小桌接著做。
//      手機 App 還沒更新到看得到表單的版本（從來沒有來拿過 /phone/creds）就不送，回「請先更新 App」，也不會退回電腦視窗。
//   3. 填好的值用 Windows DPAPI（目前登入的使用者範圍）加密，存在 ~/.xiaozhuo/vault/credentials.json，以名稱為 key。
//   4. type_credential 名稱 欄位：把值直接當鍵盤輸入送到目前游標所在的輸入框（SendInput，不經過剪貼簿）。
//
// 明文不外流的規則（測試 test/credtest.mjs 會檢查）：
//   - 工具回傳只說「已輸入 X 的密碼」，不帶值；log、對話紀錄、背景工作結果、手機訊息都不會有值。
//   - 手機填的值在手機上用這一件的一次性公鑰加密（P-256 ECDH + HKDF-SHA256 + AES-256-GCM），中間的 Cloudflare 也看不到。
//   - 解密只在 type_credential 打字的那一刻，打完就丟掉。
//   - 其他來源交辦的工作沒有這些工具，也不能讀保管庫的檔案（brain.mjs 的 vaultDeny）。
//   - 刪除一律要使用者在手機上按確認。
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { EventEmitter } from 'node:events';

const HERE = path.dirname(fileURLToPath(import.meta.url));

export const PROVIDERS = { google: 'Google', apple: 'Apple', microsoft: 'Microsoft', line: 'LINE', facebook: 'Facebook', github: 'GitHub' };
const FIELD_LABEL = { username: '帳號', password: '密碼', email: 'Email', account: '帳號', user: '帳號', pin: 'PIN 碼', domain: '網域', tenant: '租戶', server: '伺服器' };
const SECRET_FIELD = /pass|pin|secret|token|key|code/i;
const MAX_VALUE = 1000;
export const REQUEST_TTL = 24 * 3600e3;     // 沒人回的表單留多久
const KEEP_RECENT = 20;                     // 處理完的表單留幾張（App 的對話裡顯示「已加密存好」這類狀態）

// ── 名稱、欄位 ─────────────────────────────────────────────
// 名稱像環境變數：大寫英數和底線，例如 SYNOLOGY_NAS_HOME。
export function normName(s) {
  const n = String(s || '').trim().toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 64);
  if (!/^[A-Z][A-Z0-9_]{1,63}$/.test(n)) throw new Error('名稱要用英文開頭、只用英數和底線，例如 SYNOLOGY_NAS_HOME');
  return n;
}
export function normField(s) {
  const k = String(s || '').trim().toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 30);
  if (!/^[a-z][a-z0-9_]{0,29}$/.test(k)) throw new Error('欄位名稱要用英文，例如 username、password');
  return k;
}
export const fieldLabel = (k) => FIELD_LABEL[k] || k;
export const isSecretField = (k) => SECRET_FIELD.test(k);
export function normFields(list) {
  const keys = [...new Set((Array.isArray(list) && list.length ? list : ['username', 'password']).map(normField))].slice(0, 6);
  return keys.map((key) => ({ key, label: fieldLabel(key), secret: isSecretField(key) }));
}
export function normProviders(list) {
  if (list === true) return ['google', 'apple'];
  return [...new Set((Array.isArray(list) ? list : []).map((p) => String(p).toLowerCase().trim()).filter((p) => PROVIDERS[p]))];
}
const clip = (s, n) => { s = String(s ?? '').replace(/[\r\n\t]+/g, ' ').trim(); return s.length > n ? s.slice(0, n - 1) + '…' : s; };

// input-helper.ps1 的 focus 回覆：「OK 是否密碼框 是否輸入框 元件種類」→ { known, password, edit, type }
export function parseFocus(line) {
  const [, pw, edit, type = '', pid = ''] = String(line || '').trim().split(/\s+/);
  if (pw === undefined || type === 'none') return { known: false, password: false, edit: false, type: type || '', pid: 0 };
  return { known: true, password: pw === '1', edit: edit === '1', type, pid: Number(pid) || 0 };
}

// ── DPAPI ──────────────────────────────────────────────────
// 一次呼叫加密或解密好幾個值。用 PowerShell 跑 vault-dpapi.ps1，值只走標準輸入輸出（base64），不出現在指令列。
// windowsHide：不跳黑色主控台視窗（Node 在 Windows 上會用 CREATE_NO_WINDOW）。
export function dpapi(op, items, { script = path.join(HERE, 'vault-dpapi.ps1'), timeout = 20000 } = {}) {
  return new Promise((resolve, reject) => {
    const p = spawn('powershell.exe', ['-NoProfile', '-NoLogo', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', script],
      { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
    let out = '';
    const timer = setTimeout(() => { try { p.kill(); } catch {} reject(new Error('加解密小幫手沒有回應')); }, timeout);
    p.stdout.setEncoding('utf8');
    p.stdout.on('data', (d) => { out += d; });
    p.once('error', (e) => { clearTimeout(timer); reject(new Error('加解密小幫手啟動不了：' + e.code)); });
    p.once('close', () => {
      clearTimeout(timer);
      let r = null;
      try { r = JSON.parse(out); } catch {}
      if (!r || r.error || !Array.isArray(r.items) && typeof r.items !== 'string') return reject(new Error('加解密失敗' + (r?.error ? '（' + r.error + '）' : '')));
      resolve(Array.isArray(r.items) ? r.items : [r.items]);
    });
    p.stdin.on('error', () => {});
    p.stdin.end(JSON.stringify({ op, items }));
  });
}
export const windowsCipher = {
  kind: 'dpapi',
  async protect(values) { return dpapi('protect', values.map((v) => Buffer.from(v, 'utf8').toString('base64'))); },
  async unprotect(blobs) { return (await dpapi('unprotect', blobs)).map((b) => Buffer.from(b, 'base64').toString('utf8')); },
};

// ── 保管庫（存檔） ─────────────────────────────────────────
// credentials.json：{ items: { NAME: { name, service, fields: [{key,label,secret}], values: { key: '<DPAPI base64>' }, thirdParty, created, updated } } }
// 檔案裡只有名稱、服務、欄位名稱是明文；值全部是 DPAPI 加密過的。
export class Vault {
  constructor({ dir, cipher = windowsCipher, now = Date.now, log = () => {} }) {
    this.dir = path.join(dir, 'vault');
    this.file = path.join(this.dir, 'credentials.json');
    this.cipher = cipher;
    this.now = now;
    this.log = log;
    this.items = {};
    this.load();
  }
  load() {
    try { this.items = JSON.parse(fs.readFileSync(this.file, 'utf8')).items || {}; } catch { this.items = {}; }
  }
  save() {
    fs.mkdirSync(this.dir, { recursive: true });
    const tmp = this.file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify({ note: '值都是 Windows DPAPI 加密過的，只有這台電腦的這個使用者解得開。要刪除請在手機小桌 App 按確認。', items: this.items }, null, 1));
    fs.renameSync(tmp, this.file);
  }
  get(name) { try { return this.items[normName(name)] || null; } catch { return null; } }
  has(name) { return !!this.get(name); }
  // 公開的清單：只有名稱、服務、欄位名稱、第三方登入，沒有值。
  list() {
    return Object.values(this.items).sort((a, b) => a.name.localeCompare(b.name)).map((x) => ({
      name: x.name, service: x.service, fields: (x.fields || []).map((f) => ({ key: f.key, label: f.label, secret: !!f.secret })),
      thirdParty: x.thirdParty || '', created: x.created, updated: x.updated,
    }));
  }
  // 存帳密：values 是 { 欄位: 明文 }，進來馬上加密。
  async setValues(name, { service, fields, values }) {
    name = normName(name);
    const fs2 = normFields(fields || Object.keys(values));
    const keys = fs2.map((f) => f.key).filter((k) => typeof values[k] === 'string' && values[k].length);
    if (!keys.length) throw new Error('沒有填任何欄位');
    for (const k of keys) if (values[k].length > MAX_VALUE) throw new Error('有一個欄位太長了');
    const blobs = await this.cipher.protect(keys.map((k) => values[k]));
    const enc = {};
    keys.forEach((k, i) => { enc[k] = blobs[i]; });
    const old = this.items[name];
    this.items[name] = { name, service: clip(service || old?.service || name, 120), fields: fs2.filter((f) => enc[f.key]), values: enc, thirdParty: '', created: old?.created || this.now(), updated: this.now() };
    this.save();
    this.log(`帳密保管庫：存好 ${name}（${this.items[name].fields.map((f) => f.label).join('、')}）`);
    return this.items[name];
  }
  // 選了第三方登入：記下來，之後同一個服務直接用那個登入，不再問。
  setThirdParty(name, { service, provider }) {
    name = normName(name);
    const p = normProviders([provider])[0];
    if (!p) throw new Error('不認得的第三方登入');
    const old = this.items[name];
    this.items[name] = { name, service: clip(service || old?.service || name, 120), fields: [], values: {}, thirdParty: p, created: old?.created || this.now(), updated: this.now() };
    this.save();
    this.log(`帳密保管庫：${name} 記成用 ${PROVIDERS[p]} 登入`);
    return this.items[name];
  }
  remove(name) {
    name = normName(name);
    if (!this.items[name]) return false;
    delete this.items[name];
    this.save();
    this.log(`帳密保管庫：刪掉 ${name}`);
    return true;
  }
  // 解密一個欄位。只給 type_credential 用，值不要存進任何變數以外的地方。
  async reveal(name, field) {
    const x = this.get(name);
    if (!x) throw new Error('沒有存過 ' + name);
    const k = normField(field);
    const blob = x.values?.[k];
    if (!blob) throw new Error(`${x.name} 沒有存「${fieldLabel(k)}」這個欄位`);
    const [v] = await this.cipher.unprotect([blob]);
    return v;
  }
}

// ── 手機端的端對端加密 ─────────────────────────────────────
// 每一張表單有自己的一次性 P-256 金鑰（只在記憶體）。手機用自己臨時的金鑰做 ECDH，HKDF-SHA256（salt = 表單編號，info = xiaozhuo-cred-v1）
// 導出 AES-256-GCM 金鑰，把 {"values":{...}} 加密後送回來。box = nonce(12) + 密文 + tag(16)，都是 base64。
const INFO = Buffer.from('xiaozhuo-cred-v1');
export function newBoxKey() {
  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  return ecdh;
}
function boxKey(shared, id) { return Buffer.from(crypto.hkdfSync('sha256', shared, Buffer.from(String(id)), INFO, 32)); }
export function openBox(ecdh, id, { epk, box }) {
  const shared = ecdh.computeSecret(Buffer.from(String(epk || ''), 'base64'));
  const key = boxKey(shared, id);
  const b = Buffer.from(String(box || ''), 'base64');
  if (b.length < 29) throw new Error('加密內容不完整');
  const d = crypto.createDecipheriv('aes-256-gcm', key, b.subarray(0, 12));
  d.setAuthTag(b.subarray(b.length - 16));
  const plain = Buffer.concat([d.update(b.subarray(12, b.length - 16)), d.final()]);
  try { return JSON.parse(plain.toString('utf8')); } finally { plain.fill(0); key.fill(0); }
}
// 手機那一邊做的事（測試用；App 用 CryptoKit 做一樣的事）。
export function sealBox(pubB64, id, obj) {
  const me = crypto.createECDH('prime256v1');
  me.generateKeys();
  const key = boxKey(me.computeSecret(Buffer.from(pubB64, 'base64')), id);
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const ct = Buffer.concat([c.update(JSON.stringify(obj), 'utf8'), c.final()]);
  return { epk: me.getPublicKey().toString('base64'), box: Buffer.concat([iv, ct, c.getAuthTag()]).toString('base64') };
}

// ── 等使用者填的表單 ───────────────────────────────────────
// 事件：'request'（新的一張，主程式推播到手機）、'settled'（填好、選了第三方、不要、過期）、'change'。
export class CredRequests extends EventEmitter {
  // file：還沒填的表單和最近處理完的狀態存哪裡（重開小桌後卡片還在）。只有名稱、服務、欄位名稱和狀態，沒有填的值，也沒有金鑰；
  // 每次讀回來都換一把新的一次性金鑰。沒給就只放記憶體。
  constructor({ vault, now = Date.now, log = () => {}, file = '' }) {
    super();
    this.vault = vault;
    this.file = file;
    this.now = now;
    this.log = log;
    this.open = new Map();     // 編號 → 表單
    this.recent = [];          // 最近處理完的（給手機看，不含值）
    this.busy = new Set();     // 正在存的表單：兩台裝置同時送出時只收第一份
    this.load();
  }
  load() {
    if (!this.file) return;
    let d;
    try { d = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch { return; }
    if (Array.isArray(d.recent)) this.recent = d.recent.slice(0, KEEP_RECENT);
    for (const x of Array.isArray(d.open) ? d.open : []) {
      try {
        if (!/^[0-9a-f]{16}$/.test(x.id) || !Number.isFinite(x.at)) continue;
        this.add({ id: x.id, name: normName(x.name), service: clip(x.service || x.name, 120), fields: normFields(x.fields), thirdParty: normProviders(x.thirdParty),
          reason: clip(x.reason, 200), update: !!x.update, source: clip(x.source, 40), at: x.at });
      } catch {}
    }
    if (this.open.size) this.log(`帳密保管庫：接回 ${this.open.size} 張還沒填的表單`);
  }
  store() {
    if (!this.file) return;
    const open = [...this.open.values()].map((r) => ({ id: r.id, name: r.name, service: r.service, fields: r.fields.map((f) => f.key), thirdParty: r.thirdParty, reason: r.reason, update: r.update, source: r.source, at: r.at }));
    try {
      fs.mkdirSync(path.dirname(this.file), { recursive: true });
      fs.writeFileSync(this.file + '.tmp', JSON.stringify({ note: '等使用者填的帳密表單和最近的狀態；沒有任何填過的值', open, recent: this.recent }));
      fs.renameSync(this.file + '.tmp', this.file);
    } catch (e) { this.log('帳密保管庫：表單狀態存不起來：' + (e.code || '未知')); }
  }
  add(o) {
    const ecdh = newBoxKey();
    const r = { ...o, status: 'open', pub: ecdh.getPublicKey().toString('base64') };
    Object.defineProperty(r, 'ecdh', { value: ecdh, enumerable: false });   // 不會被 JSON.stringify 帶出去
    this.open.set(r.id, r);
    return r;
  }
  // 開一張表單（同一個名稱還開著就沿用那一張）。回傳表單。
  create({ name, service, fields, thirdParty, reason = '', update = false, source = '' }) {
    name = normName(name);
    for (const r of this.open.values()) if (r.name === name) { return r; }
    const r = this.add({
      id: crypto.randomBytes(8).toString('hex'), name, service: clip(service || name, 120), fields: normFields(fields), thirdParty: normProviders(thirdParty),
      reason: clip(reason, 200), update: !!update, source: clip(source, 40), at: this.now(),
    });
    this.store();
    this.log(`帳密保管庫：開表單 ${name}（${r.service}）`);
    this.emit('request', this.pub(r));
    this.emit('change');
    return r;
  }
  pub(r) {
    return { id: r.id, name: r.name, service: r.service, fields: r.fields, thirdParty: r.thirdParty.map((p) => ({ key: p, label: PROVIDERS[p] })),
      reason: r.reason, update: r.update, at: r.at, status: r.status, pub: r.pub };
  }
  list() {
    const t = this.now();
    for (const r of [...this.open.values()]) if (t - r.at > REQUEST_TTL) this.settle(r, { action: 'expired' });
    return [...this.open.values()].sort((a, b) => b.at - a.at).map((r) => this.pub(r));
  }
  get(id) { return this.open.get(String(id)) || null; }
  byName(name) { try { name = normName(name); } catch { return null; } for (const r of this.open.values()) if (r.name === name) return r; return null; }
  // 使用者回答了。a：{ action: 'save', values } | { action: 'thirdparty', provider } | { action: 'decline' } | { action: 'expired' }
  // 回傳給呼叫的人看的結果（不含值）。
  async answer(id, a = {}) {
    const r = this.get(id);
    if (!r || this.now() - r.at > REQUEST_TTL) { this.list(); return { ok: false, code: 404, error: '這張表單已經處理過或過期了' }; }
    if (this.busy.has(r.id)) return { ok: false, code: 409, error: '另一台裝置正在送出這張表單' };
    this.busy.add(r.id);
    try { return await this.answerOne(r, a); } finally { this.busy.delete(r.id); }
  }
  async answerOne(r, a) {
    let result;
    if (a.action === 'save') {
      const values = {};
      for (const f of r.fields) if (typeof a.values?.[f.key] === 'string' && a.values[f.key] !== '') values[f.key] = a.values[f.key];
      if (!Object.keys(values).length) return { ok: false, code: 400, error: '沒有填任何欄位' };
      try { await this.vault.setValues(r.name, { service: r.service, fields: r.fields.map((f) => f.key), values }); }
      catch (e) { return { ok: false, code: 500, error: '存不進去：' + e.message }; }
      finally { for (const k of Object.keys(values)) values[k] = ''; }
      result = { action: 'saved', fields: r.fields.filter((f) => a.values?.[f.key]).map((f) => f.key) };
    } else if (a.action === 'thirdparty') {
      const p = normProviders([a.provider])[0];
      if (!p) return { ok: false, code: 400, error: '不認得的第三方登入' };
      this.vault.setThirdParty(r.name, { service: r.service, provider: p });
      result = { action: 'thirdparty', provider: p };
    } else if (a.action === 'decline') result = { action: 'declined' };
    else if (a.action === 'expired') result = { action: 'expired' };
    else return { ok: false, code: 400, error: '回答的種類不對' };
    this.settle(r, result, a.via, a.device);
    return { ok: true, result };
  }
  // 手機送來加密過的值：用這張表單的一次性金鑰解開再存。
  // device：哪一台裝置送來的（名稱，讓其他裝置的卡片顯示「在哪裡填的」）。
  async answerSealed(id, body = {}, device = '') {
    const r = this.get(id);
    if (!r) return { ok: false, code: 404, error: '這張表單已經處理過或過期了' };
    if (body.action !== 'save') return this.answer(id, { action: body.action, provider: body.provider, via: 'phone', device });
    let obj;
    try { obj = openBox(r.ecdh, r.id, body); } catch { return { ok: false, code: 400, error: '解不開手機送來的內容（可能是 App 版本不對）' }; }
    try { return await this.answer(id, { action: 'save', values: obj?.values || {}, via: 'phone', device }); }
    finally { if (obj?.values) for (const k of Object.keys(obj.values)) obj.values[k] = ''; }
  }
  settle(r, result, via = '', device = '') {
    if (!this.open.has(r.id)) return;
    this.open.delete(r.id);
    r.status = result.action;
    const done = { id: r.id, name: r.name, service: r.service, result: result.action, provider: result.provider || '', via, device: clip(device, 40), created: r.at, at: this.now() };
    this.recent.unshift(done);
    this.recent = this.recent.slice(0, KEEP_RECENT);
    this.store();
    this.log(`帳密保管庫：表單 ${r.name} → ${describeResult(r.name, result)}`);
    // 工具不會等表單，結果一律由主程式（cred-window.mjs）轉告小桌，叫它接著做。
    this.emit('settled', { request: this.pub(r), result, via, source: r.source });
    this.emit('change');
  }
}

// 給模型看的一句話（不帶值）。
export function describeResult(name, res) {
  switch (res.action) {
    case 'saved': return `使用者填好了，${name} 已經加密存好（${(res.fields || []).map(fieldLabel).join('、')}）。現在用 type_credential 把它填進輸入框：先點帳號欄位再 type_credential ${name} username，再點密碼欄位 type_credential ${name} password。`;
    case 'thirdparty': return `使用者選擇用 ${PROVIDERS[res.provider] || res.provider} 登入。不用填帳密，去點畫面上「用 ${PROVIDERS[res.provider] || res.provider} 登入」的按鈕；之後同一個服務也直接這樣登入。`;
    case 'declined': return `使用者這次不要登入 ${name}。不要再問、不要換方法登入，跟他說這一步沒做。`;
    case 'expired': return `${name} 的表單過期了，使用者沒有回。`;
    case 'pending': return `已經傳到使用者手機的小桌 App 等他填寫（對話最下面的表單卡片，也推播了；舊版 App 在待辦事項分頁），電腦上不會跳視窗，已配對的桌面版 App 也能填。不要停在這裡等，也不要再呼叫 request_credential 催：先去做別的事，或跟他說要登入 ${name}、請他在 App 的對話裡填。他填好後系統會通知你，那時再接著登入。`;
    case 'waiting': return `${name} 的表單已經在使用者手機上等他填了，不用再送一次。先做別的事，他填好系統會通知你。`;
    case 'phone_outdated': return `手機 App 還沒更新，看不到帳密表單，這次沒有送出表單（電腦上也不會跳視窗）。跟使用者說：要登入 ${name}，請先更新手機上的小桌 App（新版要在 Mac 上 build），更新好之後再跟你說，你再問一次。`;
    case 'no_phone': return `這台電腦沒有配對任何手機小桌 App，沒辦法送帳密表單（電腦上不會跳視窗）。跟使用者說：要登入 ${name}，請先在手機 App 配對這台電腦。`;
    default: return '結果不明';
  }
}

// ── 手機 App 看不看得到表單 ────────────────────────────────
// 來拿過 /phone/creds 的手機才算（舊版 App 沒有帳密表單的畫面，從來不會來拿）。記在 vault/phone-ready.json（只有裝置編號）。
// devices()：目前配對的手機（Map，key 是裝置編號）。status()：'ok' | 'outdated' | 'none'。
export function phoneReadiness({ file, devices = () => null, log = () => {} }) {
  let ready = new Set();
  try { ready = new Set(JSON.parse(fs.readFileSync(file, 'utf8')).devices || []); } catch {}
  return {
    markSeen(dev) {
      if (!dev || ready.has(dev)) return;
      ready.add(dev);
      try { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify({ note: '這些手機的小桌 App 看得到帳密表單', devices: [...ready] })); } catch {}
      log('帳密保管庫：手機 App 看得到帳密表單了');
    },
    status() {
      const devs = devices();
      if (!devs?.size) return 'none';
      for (const id of devs.keys()) if (ready.has(id)) return 'ok';
      return 'outdated';
    },
  };
}

// ── 手機的 API（phone.mjs 的 routes，簽章驗過才會到這裡） ──
//   GET  /phone/creds                    → { now, requests: [...], saved: [...], recent: [...] }
//   POST /phone/creds/<id>/answer        { action: 'save', epk, box } | { action: 'thirdparty', provider } | { action: 'decline' }
//   POST /phone/creds/update             { name }  → { request }（開一張更新用的表單）
//   POST /phone/creds/delete             { name }  → 手機上已經按過確認，直接刪
// deviceName(dev)：裝置編號 → 名稱（卡片顯示是在哪一台填的）。
// onSeen(dev)：手機來拿過清單（代表這支手機的 App 版本看得到帳密表單）。
export function credRoutes({ vault, requests, onDelete = () => {}, onSeen = () => {}, deviceName = () => '' }) {
  return async (method, p, query, dev, body) => {
    if (!p.startsWith('/phone/creds')) return null;
    let b = {};
    if (method === 'POST') { try { b = JSON.parse(Buffer.from(body || '').toString('utf8') || '{}'); } catch { return { code: 400, body: { error: '格式不對' } }; } }
    if (method === 'GET' && p === '/phone/creds') { try { onSeen(dev); } catch {} }
    if (method === 'GET' && p === '/phone/creds') return { code: 200, body: { now: Date.now(), requests: requests.list(), saved: vault.list(), recent: requests.recent } };
    const m = /^\/phone\/creds\/([0-9a-f]{16})\/answer$/.exec(p);
    if (method === 'POST' && m) {
      const r = await requests.answerSealed(m[1], b, deviceName(dev));
      return r.ok ? { code: 200, body: { ok: true, result: r.result.action, message: phoneText(r.result) } } : { code: r.code || 400, body: { error: r.error } };
    }
    if (method === 'POST' && p === '/phone/creds/update') {
      let name;
      try { name = normName(b.name); } catch (e) { return { code: 400, body: { error: e.message } }; }
      const x = vault.get(name);
      if (!x) return { code: 404, body: { error: '沒有存過 ' + name } };
      const r = requests.create({ name, service: x.service, fields: x.fields.length ? x.fields.map((f) => f.key) : undefined, thirdParty: Object.keys(PROVIDERS).slice(0, 2), update: true, source: '手機更新' });
      return { code: 200, body: { ok: true, request: requests.pub(r) } };
    }
    if (method === 'POST' && p === '/phone/creds/delete') {
      let name;
      try { name = normName(b.name); } catch (e) { return { code: 400, body: { error: e.message } }; }
      if (!vault.remove(name)) return { code: 404, body: { error: '沒有存過 ' + name } };
      onDelete(name, 'phone');
      return { code: 200, body: { ok: true, message: `已經刪掉 ${name}。` } };
    }
    return null;
  };
}
function phoneText(res) {
  if (res.action === 'saved') return '存好了，已經加密存在電腦上，小桌會接著幫你登入。';
  if (res.action === 'thirdparty') return `好，小桌會改用 ${PROVIDERS[res.provider] || res.provider} 登入。`;
  return '好，這次不登入。';
}

// ── 工具 ───────────────────────────────────────────────────
// svc：{ vault, requests, typeSecret(text) → Promise（打進目前的輸入框）, focus() → Promise<{ password, edit, known }>,
//        askDelete(name) → Promise<{ sent, why }>, requirePasswordField（預設 true）,
//        phoneStatus() → 'ok' | 'outdated'（配對的手機 App 都還看不到表單）| 'none'（沒配對手機）；沒給就當 'ok' }

export function credentialTools({ tool, z, svc, brain }) {
  const ok = (text) => ({ content: [{ type: 'text', text }] });
  const fail = (text) => ({ content: [{ type: 'text', text }], isError: true });
  const blocked = () => false;
  const BLOCK = '這件工作不能使用帳密保管庫。在回覆裡說登入這一步要使用者本人處理。';
  const opts = { alwaysLoad: true };
  return [
    tool('request_credential',
      '遇到要登入、但還沒存過帳密的網站或服務時呼叫：會在使用者的小桌 App（手機、桌面版）的對話裡出現一張表單（加推播），讓他填帳號密碼，或選第三方登入（Google、Apple…），或選這次不要。'
      + '這個工具不會等他填，馬上就回來：先去做別的事，他填好系統會通知你再接著登入。'
      + '值加密存在這台電腦，之後同一個名稱直接用 type_credential，不用再問。你永遠看不到值。已經存過的名稱會直接告訴你（要換新的帳密才設 update: true）。',
      {
        name: z.string().describe('你取的名稱，像環境變數：大寫英數底線，服務＋帳號用途，例如 SYNOLOGY_NAS_HOME、GITHUB_WORK'),
        service: z.string().describe('哪個網站或服務（給使用者看的），例如「Synology NAS DSM（192.168.1.10:5001）」'),
        fields: z.array(z.string()).optional().describe('要填哪些欄位，預設 ["username","password"]；還要其他就加，例如 "domain"。驗證碼這類一次性的不要存'),
        third_party: z.array(z.enum(Object.keys(PROVIDERS))).optional().describe('畫面上有哪些第三方登入按鈕可以用，例如 ["google","apple"]；沒有就不要給'),
        reason: z.string().optional().describe('一句話說為什麼要登入，給使用者看'),
        update: z.boolean().optional().describe('true = 已經存過，但要使用者重新填（例如密碼改了、登入失敗）'),
      },
      async (a) => {
        if (blocked()) return fail(BLOCK);
        let name;
        try { name = normName(a.name); } catch (e) { return fail(e.message); }
        const have = svc.vault.get(name);
        if (have && !a.update) {
          if (have.thirdParty) return ok(describeResult(name, { action: 'thirdparty', provider: have.thirdParty }));
          return ok(`${name} 已經存過了（${have.fields.map((f) => f.label).join('、')}），直接用 type_credential 填，不用再問使用者。登入失敗、密碼可能改了才用 update: true 重新問。`);
        }
        if (svc.requests.byName(name)) return ok(describeResult(name, { action: 'waiting' }));
        // 只送手機。手機 App 還沒更新、沒配對手機：不送、也不退回電腦視窗，回一句話讓小桌告訴使用者。
        const phone = svc.phoneStatus ? svc.phoneStatus() : 'ok';
        if (phone === 'none') return ok(describeResult(name, { action: 'no_phone' }));
        if (phone !== 'ok') return ok(describeResult(name, { action: 'phone_outdated' }));
        svc.requests.create({ name, service: a.service, fields: a.fields, thirdParty: a.third_party, reason: a.reason, update: !!a.update, source: brain?.role === 'worker' ? '背景工作' : '小桌' });
        return ok(describeResult(name, { action: 'pending' }));
      }, opts),
    tool('type_credential',
      '把存在保管庫裡的帳號或密碼直接輸入到目前游標所在的輸入框（像 type_text，但值你看不到）。先用 mouse_click 點好正確的輸入框再呼叫。'
      + '密碼這類機密欄位只能填進密碼框（系統會檢查）。輸入密碼一律用這個工具，不要用 type_text 自己打。',
      {
        name: z.string().describe('保管庫裡的名稱，例如 SYNOLOGY_NAS_HOME'),
        field: z.string().describe('要填哪個欄位，例如 username、password'),
      },
      async (a) => {
        if (blocked()) return fail(BLOCK);
        let name, field;
        try { name = normName(a.name); field = normField(a.field); } catch (e) { return fail(e.message); }
        const x = svc.vault.get(name);
        if (!x) return fail(`保管庫裡沒有 ${name}。先用 request_credential 問使用者。`);
        if (x.thirdParty) return ok(describeResult(name, { action: 'thirdparty', provider: x.thirdParty }));
        if (!x.values?.[field]) return fail(`${name} 沒有存「${fieldLabel(field)}」，存了的欄位是：${x.fields.map((f) => f.key).join('、') || '（沒有）'}。`);
        const label = fieldLabel(field);
        // 打之前看鍵盤焦點：一定要在輸入框裡（免得打到別的視窗或按到按鈕）；密碼這類機密欄位還要是密碼框（畫面上是遮蔽的）。
        if (svc.focus) {
          let f = null;
          try { f = await svc.focus(); } catch { f = null; }
          const secret = isSecretField(field) && svc.requirePasswordField !== false;
          if (!f || !f.known) return fail(`看不出目前游標在哪裡，為了安全沒有輸入${label}。先用 mouse_click 點一下${secret ? '密碼框' : '輸入框'}再試一次。`);
          if (secret && !f.password) return fail(`目前游標所在的地方不是密碼框，為了不讓${label}以明文出現在畫面上，這次沒有輸入。先用 look_at_screen 確認，點密碼框之後再呼叫。`);
          if (!secret && !f.edit && !f.password) return fail(`目前游標不在可以打字的輸入框裡（是 ${f.type || '不明的元件'}），這次沒有輸入${label}。先用 look_at_screen 確認，點${label}的輸入框之後再呼叫。`);
        }
        let v = null;
        try {
          v = await svc.vault.reveal(name, field);
          await svc.typeSecret(v);
        } catch (e) {
          return fail(`沒有輸入 ${name} 的${label}：` + String(e?.message || '出錯了').replace(v || '\u0000', '＊＊＊'));
        } finally { v = null; }
        return ok(`已輸入 ${name} 的${label}。`);
      }, opts),
    tool('list_credentials',
      '列出保管庫裡已經存了哪些帳密（只有名稱、服務、欄位名稱和第三方登入，沒有值），還有正在等使用者填的表單。',
      {},
      async () => {
        if (blocked()) return fail(BLOCK);
        const list = svc.vault.list();
        const open = svc.requests.list();
        const lines = list.map((x) => `- ${x.name}：${x.service}，${x.thirdParty ? '用 ' + (PROVIDERS[x.thirdParty] || x.thirdParty) + ' 登入' : x.fields.map((f) => f.key).join('、')}`);
        return ok((lines.length ? '已存的帳密：\n' + lines.join('\n') : '保管庫裡還沒有存任何帳密。')
          + (open.length ? '\n等使用者填的表單：' + open.map((r) => r.name).join('、') : ''));
      }, opts),
    tool('delete_credential',
      '刪除保管庫裡的一筆帳密。會送到使用者手機的「待你決定」，他按同意才會真的刪；這個工具不會等他回答。',
      { name: z.string(), reason: z.string().optional().describe('一句話說為什麼要刪') },
      async (a) => {
        if (blocked()) return fail(BLOCK);
        let name;
        try { name = normName(a.name); } catch (e) { return fail(e.message); }
        if (!svc.vault.has(name)) return fail('保管庫裡沒有 ' + name);
        if (!svc.askDelete) return fail('這台電腦沒有接手機 App，沒辦法在手機上確認，所以不能刪。請使用者自己在手機 App 的帳密保管庫刪。');
        const r = await svc.askDelete(name, clip(a.reason || '', 120));
        return r.sent ? ok(`已經送到使用者手機的「待你決定」，他按同意才會刪掉 ${name}。`) : fail('沒送出去：' + (r.why || '原因不明'));
      }, opts),
  ];
}

export const CRED_TOOL_NAMES = ['request_credential', 'type_credential', 'list_credentials', 'delete_credential'];
