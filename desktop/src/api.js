// 跟一台電腦上的小桌講話：和 iPhone App 用同一套 /phone/... API。
// 每個請求都用這台桌機自己的 P-256 私鑰簽章（方法、路徑含查詢字串、時間、一次性編號、內容的 SHA-256），
// 電腦用配對時拿到的公鑰驗。私鑰只存在這台桌機（由 main.js 用作業系統的加密存起來），電腦那邊沒有能冒充的密鑰。
// 這個檔不引用 Electron，test/ 裡的測試可以直接用 Node 跑。
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const WebSocket = require('ws');

const CHUNK = 8_000_000;            // 上傳一次送多少（跟手機一樣）
const MAX_FILE = 200_000_000;       // 單一檔案最大

const b64u = (b) => Buffer.from(b).toString('base64url');
const sha256hex = (b) => crypto.createHash('sha256').update(b || Buffer.alloc(0)).digest('hex');
const enc = (s) => encodeURIComponent(String(s)).replace(/[!'()*]/g, (c) => '%' + c.charCodeAt(0).toString(16).toUpperCase());

class ApiError extends Error {
  // status：HTTP 狀態；0 = 連不上（會自動重送）；-1 = 這台自己的問題，例如檔案是空的（重送也沒用）
  constructor(message, status = -1) { super(message); this.status = status; }
}

// ── 金鑰 ───────────────────────────────────────────────────
// 產生一把新的 P-256 金鑰：回傳私鑰（PKCS8 PEM）和公鑰（X9.63 未壓縮 65 bytes 的 base64url，跟手機一樣的格式）。
function newKey() {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' });
  const raw = Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]);
  return { pem: privateKey.export({ format: 'pem', type: 'pkcs8' }), pub: b64u(raw) };
}

// ── 配對連結：xiaozhuoapp://pair?u=https://…&c=配對碼&n=電腦名稱 ──────────
// 只接受 https（本機測試可以用 http://127.0.0.1 / localhost）。配對碼至少 6 碼英數。
function parsePairLink(text) {
  let u;
  try { u = new URL(String(text || '').trim()); } catch { return null; }
  if (u.protocol !== 'xiaozhuoapp:') return null;
  const host = u.hostname || u.pathname.replace(/^\/+/, '').split('/')[0];
  if (host !== 'pair') return null;
  const base = (u.searchParams.get('u') || '').trim().replace(/\/+$/, '');
  const code = (u.searchParams.get('c') || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  const ok = checkBase(base);
  if (!ok || code.length < 6) return null;
  return { url: base, code, name: u.searchParams.get('n') || new URL(base).hostname };
}
function checkBase(base) {
  let p;
  try { p = new URL(base); } catch { return false; }
  if (!p.hostname) return false;
  if (p.protocol === 'https:') return true;
  return p.protocol === 'http:' && (p.hostname === '127.0.0.1' || p.hostname === 'localhost');
}

// 配對（還沒有簽章）。回傳 { deviceId, computerId, computer, last }。
async function pair(base, code, name, pub) {
  const r = await fetchWithTimeout(base + '/phone/pair', {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ code, name, key: pub }),
  }, 30000);
  const d = Buffer.from(await r.arrayBuffer());
  check(d, r.status);
  return JSON.parse(d.toString('utf8'));
}

async function fetchWithTimeout(url, opts, ms) {
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), ms);
  try { return await fetch(url, { ...opts, signal: ac.signal, cache: 'no-store' }); }
  catch (e) { throw new ApiError(e.name === 'AbortError' ? '等太久沒有回應' : '連不上（' + (e.cause?.code || e.message) + '）', 0); }
  finally { clearTimeout(t); }
}
function check(data, status) {
  if (status === 200) return;
  let msg = '';
  try { msg = JSON.parse(data.toString('utf8')).error || ''; } catch {}
  throw new ApiError(msg || (status === 0 ? '連不上' : `電腦回了 HTTP ${status}`), status);
}

// ── 一台電腦 ─────────────────────────────────────────────────
class Api {
  // info: { baseURL, deviceId }；pem: 私鑰
  constructor(base, deviceId, pem) {
    this.base = base.replace(/\/+$/, '');
    this.deviceId = deviceId;
    this.key = crypto.createPrivateKey(pem);
  }

  auth(method, pathq, body) {
    const ts = String(Date.now());
    const nonce = crypto.randomUUID();
    const text = [method, pathq, ts, nonce, sha256hex(body)].join('\n');
    const sig = crypto.sign('sha256', Buffer.from(text), { key: this.key, dsaEncoding: 'der' });
    return `${this.deviceId}.${ts}.${nonce}.${b64u(sig)}`;
  }

  // 回傳 Buffer；不是 200 就丟 ApiError（status 帶著 HTTP 狀態）。
  async raw(method, pathq, { body, json = true, timeout = 60000 } = {}) {
    const b = method === 'GET' ? Buffer.alloc(0) : (Buffer.isBuffer(body) ? body : Buffer.from(body == null ? '' : typeof body === 'string' ? body : JSON.stringify(body)));
    const headers = { 'XiaoZhuo-Auth': this.auth(method, pathq, b) };
    if (method !== 'GET' && json) headers['Content-Type'] = 'application/json';
    const r = await fetchWithTimeout(this.base + pathq, { method, headers, body: method === 'GET' ? undefined : b }, timeout);
    return { status: r.status, data: Buffer.from(await r.arrayBuffer()) };
  }
  async request(method, pathq, opts = {}) {
    let { status, data } = await this.raw(method, pathq, opts);
    // Cloudflare 偶爾把同一個請求重送一次，電腦會當成重送擋掉（401「重複的請求」）。讀取的請求換一個簽章再試一次。
    if (status === 401 && method === 'GET' && /重複的請求/.test(data.toString('utf8'))) ({ status, data } = await this.raw(method, pathq, opts));
    check(data, status);
    return data;
  }
  async get(pathq, timeout = 20000) { return JSON.parse((await this.request('GET', pathq, { timeout })).toString('utf8')); }
  async post(pathq, obj = {}, timeout = 30000) { return JSON.parse((await this.request('POST', pathq, { body: obj, timeout })).toString('utf8')); }

  // ── 聊天 ─────────────────────────────────────────────────
  sync(after) { return this.get(`/phone/sync?after=${after}&limit=300`); }
  me() { return this.get('/phone/me'); }
  async send(cid, text, files, replyTo) {
    const body = { cid, text, files: files.map((f) => ({ id: f.id, kind: f.kind })) };
    if (replyTo) body.replyTo = { seq: replyTo.seq || 0, from: replyTo.from, text: replyTo.text };   // 舊版電腦會忽略這個欄位
    return (await this.post('/phone/send', body)).seq;
  }
  // 分段上傳（每段 8 MB），回傳電腦那邊的檔案編號。
  async upload(file, name, progress = () => {}) {
    const size = fs.statSync(file).size;
    if (!size) throw new ApiError(`「${name}」是空的`);
    if (size > MAX_FILE) throw new ApiError(`「${name}」太大了，最多 200 MB`);
    const uid = 'u' + crypto.randomBytes(12).toString('hex');
    const fd = fs.openSync(file, 'r');
    let off = 0, fid = null;
    try {
      while (off < size) {
        const part = Buffer.alloc(Math.min(CHUNK, size - off));
        const n = fs.readSync(fd, part, 0, part.length, off);
        if (!n) break;
        const p = `/phone/upload?id=${uid}&offset=${off}&total=${size}&name=${enc(name)}`;
        const r = JSON.parse((await this.request('POST', p, { body: part.subarray(0, n), json: false, timeout: 180000 })).toString('utf8'));
        off += n;
        fid = r.fileId || null;
        progress(off / size);
      }
    } finally { fs.closeSync(fd); }
    if (!fid) throw new ApiError(`「${name}」沒有傳完`, 0);
    return fid;
  }
  // 下載到 dest（先寫暫存檔，完成才改名）。
  async download(pathq, dest, timeout = 300000) {
    const { status, data } = await this.raw('GET', pathq, { timeout });
    if (status !== 200) { try { check(data, status); } catch (e) { throw new ApiError('下載失敗：' + e.message, status); } }
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const tmp = dest + '.part';
    fs.writeFileSync(tmp, data);
    fs.renameSync(tmp, dest);
    return dest;
  }
  unpair() { return this.post('/phone/unpair', {}); }

  // ── 背景工作 ─────────────────────────────────────────────
  tasks() { return this.get('/phone/tasks'); }
  async task(key) { return (await this.get('/phone/tasks/' + enc(key))).task; }

  // ── 待驗收 ───────────────────────────────────────────────
  reviews() { return this.get('/phone/reviews'); }
  async review(id) { return (await this.get('/phone/reviews/' + enc(id))).item; }
  approveReview(id) { return this.post(`/phone/reviews/${enc(id)}/approve`, {}); }
  // 一次通過好幾件。中間的 Cloudflare 偶爾回 502/503/504：等一下再送一次（電腦只會通過還在待驗收的，重送安全）。
  async approveReviews(ids) {
    try {
      try { return await this.post('/phone/reviews/approve', { ids }); }
      catch (e) {
        if (![502, 503, 504].includes(e.status)) throw e;
        await new Promise((r) => setTimeout(r, 1500));
        const r = await this.post('/phone/reviews/approve', { ids });
        const again = (r.skipped || []).filter((s) => s.why === '之前就通過了');
        r.approved = [...(r.approved || []), ...again.map((s) => s.id)];
        r.skipped = (r.skipped || []).filter((s) => s.why !== '之前就通過了');
        return r;
      }
    } catch (e) {
      if (e.status === 404) throw new ApiError('這台電腦的小桌還沒更新，不能一次通過，請一件一件按', 404);
      throw e;
    }
  }
  commentReview(id, text) { return this.post(`/phone/reviews/${enc(id)}/comment`, { text }); }
  reviewFilePath(id, fid) { return `/phone/reviews/${enc(id)}/files/${enc(fid)}`; }

  // ── 需要你決定、待辦 ─────────────────────────────────────
  inbox() { return this.get('/phone/inbox'); }
  reply(id, action, text = '') { return this.post(`/phone/inbox/${enc(id)}/reply`, { action, text }); }
  todos() { return this.get('/phone/todos'); }
  todoAdd(text) { return this.post('/phone/todos', { text }); }
  todoDone(id) { return this.post(`/phone/todos/${Number(id)}/done`, {}); }
  todoReopen(id) { return this.post(`/phone/todos/${Number(id)}/reopen`, {}); }
  todoComment(id, text) { return this.post(`/phone/todos/${Number(id)}/comment`, { text }); }
  todoSettings(o) { return this.post('/phone/todos/settings', o); }
  todoFollowupNow() { return this.post('/phone/todos/followup/now', {}, 90000); }

  // ── 帳密表單 ─────────────────────────────────────────────
  creds() { return this.get('/phone/creds'); }
  credSave(r, values) { return this.post(`/phone/creds/${enc(r.id)}/answer`, { action: 'save', ...sealBox(r.pub, r.id, values) }); }
  credThirdParty(r, provider) { return this.post(`/phone/creds/${enc(r.id)}/answer`, { action: 'thirdparty', provider }); }
  credDecline(r) { return this.post(`/phone/creds/${enc(r.id)}/answer`, { action: 'decline' }); }
  credUpdate(name) { return this.post('/phone/creds/update', { name }); }
  credDelete(name) { return this.post('/phone/creds/delete', { name }); }

  // ── 主機狀態、晨間簡報、摘要 ─────────────────────────────
  hosts() { return this.get('/phone/hosts'); }
  hostsCheck() { return this.post('/phone/hosts/check', {}, 90000); }
  briefing(day) { return this.get(day ? '/phone/briefing/' + enc(day) : '/phone/briefing'); }
  briefingList() { return this.get('/phone/briefing/list'); }
  summary() { return this.get('/phone/summary', 15000); }

  // ── 即時連線（/phone/live）─────────────────────────────────
  socket(pathq = '/phone/live') {
    const ws = this.base.replace(/^http/, 'ws');
    return new WebSocket(ws + pathq, { headers: { 'XiaoZhuo-Auth': this.auth('GET', pathq, Buffer.alloc(0)) }, handshakeTimeout: 20000, maxPayload: 8_000_000 });
  }
}

// 帳密：用那張表單的一次性公鑰加密（P-256 ECDH + HKDF-SHA256 + AES-256-GCM），只有那台電腦解得開。
// 跟手機的 CryptoKit 版、電腦 vault.mjs 的 openBox 對應。
function sealBox(pubB64, id, values) {
  const me = crypto.createECDH('prime256v1');
  me.generateKeys();
  const shared = me.computeSecret(Buffer.from(String(pubB64), 'base64'));
  const key = Buffer.from(crypto.hkdfSync('sha256', shared, Buffer.from(String(id)), Buffer.from('xiaozhuo-cred-v1'), 32));
  const iv = crypto.randomBytes(12);
  const c = crypto.createCipheriv('aes-256-gcm', key, iv);
  const plain = Buffer.from(JSON.stringify({ values }));
  const out = Buffer.concat([iv, c.update(plain), c.final(), c.getAuthTag()]);
  plain.fill(0); key.fill(0); shared.fill(0);
  return { epk: me.getPublicKey().toString('base64'), box: out.toString('base64') };
}

module.exports = { Api, ApiError, newKey, pair, parsePairLink, checkBase, sealBox, enc, CHUNK, MAX_FILE };
