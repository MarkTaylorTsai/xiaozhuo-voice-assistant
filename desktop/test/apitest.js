// 桌面版的 API 層測試：直接開一個真正的小桌手機伺服器（../assistant/phone.mjs，不需要 Electron），
// 用桌面版的程式碼配對、簽章、收發訊息、上傳下載、即時連線，並確認帳密加密跟電腦 vault.mjs 解得開。
// 不碰正式的小桌：伺服器開在本機隨機的埠，資料放在暫存資料夾。
// 用法：node test/apitest.js   （小桌原始碼不在 ../assistant 時設 XIAOZHUO_DIR）
'use strict';
const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { pathToFileURL } = require('node:url');
const { Api, newKey, pair, parsePairLink, sealBox } = require('../src/api');

const XIAOZHUO = process.env.XIAOZHUO_DIR || path.join(__dirname, '..', '..', 'assistant');
let passed = 0;
const t = async (name, fn) => { await fn(); passed++; console.log('通過  ' + name); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  if (!fs.existsSync(path.join(XIAOZHUO, 'phone.mjs'))) { console.log('找不到小桌原始碼（' + XIAOZHUO + '），略過'); return; }
  const { Phone } = await import(pathToFileURL(path.join(XIAOZHUO, 'phone.mjs')).href);
  // 帳密保管庫（vault.mjs）不是每台電腦的小桌都有；沒有就只略過帳密解密那一項
  const vaultFile = path.join(XIAOZHUO, 'vault.mjs');
  const vault = fs.existsSync(vaultFile) ? await import(pathToFileURL(vaultFile).href) : null;
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xiaozhuo-desktop-test-'));
  const routesSeen = [];
  const phone = new Phone({
    dir: root, name: 'Windows', port: 0, publicUrl: 'https://example.test', log: () => {},
    routes: async (method, p, query, dev, body) => {
      routesSeen.push(method + ' ' + p);
      if (method === 'GET' && p === '/phone/tasks') return { code: 200, body: { computer: 'Windows', now: Date.now(), running: 1, tasks: [{ key: 't1', id: 1, where: 'here', title: '整理報表', status: 'running', started: Date.now() - 5000, ended: 0, seconds: 0, steps: [{ at: Date.now(), label: '讀檔案' }] }] } };
      if (method === 'POST' && p === '/phone/reviews/approve') return { code: 502, body: { error: 'bad gateway' } };
      return null;
    },
  });
  phone.on('message', (m) => { if (String(m.text).endsWith('你好')) phone.answer(m, '你好，我在。', ['謝謝']); });
  phone.start();
  await sleep(200);
  const base = `http://127.0.0.1:${phone.port}`;
  let api, dev;

  await t('配對連結：只收 https（本機可 http），配對碼至少 6 碼', async () => {
    const p = parsePairLink('xiaozhuoapp://pair?u=https%3A%2F%2Fxiaozhuo.example.com%2F&c=ab12-cd34ef&n=Windows');
    assert.deepEqual(p, { url: 'https://xiaozhuo.example.com', code: 'AB12CD34EF', name: 'Windows' });
    assert.equal(parsePairLink('xiaozhuoapp://pair?u=http%3A%2F%2Fevil.example.com&c=AB12CD34EF'), null);
    assert.equal(parsePairLink('xiaozhuoapp://pair?u=https%3A%2F%2Fx.example.com&c=AB1'), null);
    assert.equal(parsePairLink('https://x.example.com'), null);
    assert.ok(parsePairLink(phone.newPairing(base).link));
  });

  await t('配對：用桌機自己產生的金鑰，拿到裝置編號', async () => {
    const link = parsePairLink(phone.newPairing(base).link);
    const k = newKey();
    const r = await pair(link.url, link.code, 'Windows 桌面版（測試）', k.pub);
    assert.ok(r.deviceId && r.computerId);
    assert.equal(r.computer, 'Windows');
    api = new Api(base, r.deviceId, k.pem);
    dev = r.deviceId;
    assert.equal(phone.list()[0].name, 'Windows 桌面版（測試）');
  });

  await t('配對碼錯了會被擋', async () => {
    phone.newPairing(base);
    await assert.rejects(pair(base, 'WRONGCODE1', 'x', newKey().pub), /配對碼不對/);
  });

  await t('簽章：每個請求都過，重送同一個簽章會被擋', async () => {
    const me = await api.me();
    assert.equal(me.device.id, dev);
    const h = api.auth('GET', '/phone/me', Buffer.alloc(0));
    const a = await fetch(base + '/phone/me', { headers: { 'XiaoZhuo-Auth': h } });
    assert.equal(a.status, 200);
    const b = await fetch(base + '/phone/me', { headers: { 'XiaoZhuo-Auth': h } });
    assert.equal(b.status, 401);
  });

  let ws, events = [];
  await t('即時連線：連上收到 hello', async () => {
    ws = api.socket('/phone/live');
    ws.on('message', (d) => events.push(JSON.parse(String(d))));
    await new Promise((res, rej) => { ws.on('open', res); ws.on('error', rej); });
    await sleep(100);
    assert.equal(events[0].type, 'hello');
  });

  await t('傳文字（含引用回覆）：電腦收到，回話用即時連線推過來', async () => {
    const seq = await api.send('c-test-1', '你好', [], { seq: 0, from: 'xiaozhuo', text: '早安' });
    assert.ok(seq > 0);
    await sleep(200);
    const mine = phone.messages.find((m) => m.cid === 'c-test-1');
    assert.equal(mine.replyTo.text, '早安');
    const pushed = events.filter((e) => e.type === 'message').map((e) => e.message);
    assert.ok(pushed.some((m) => m.from === 'xiaozhuo' && m.text === '你好，我在。' && m.quick[0] === '謝謝'));
  });

  await t('同一個 cid 重送不會收到兩次', async () => {
    const n = phone.messages.length;
    await api.send('c-test-1', '你好', [], null);
    assert.equal(phone.messages.length, n);
  });

  await t('同步：從頭拿到全部訊息', async () => {
    const r = await api.sync(0);
    assert.ok(r.messages.length >= 2);
    assert.equal(r.computer, 'Windows');
  });

  await t('上傳檔案（超過一段 8 MB 會分段）再當附件傳', async () => {
    const f = path.join(root, '大檔案.bin');
    fs.writeFileSync(f, crypto.randomBytes(9_000_000));
    let last = 0;
    const fid = await api.upload(f, '大檔案.bin', (x) => { last = x; });
    assert.equal(last, 1);
    const seq = await api.send('c-test-2', '附件', [{ id: fid, kind: 'file' }]);
    const m = phone.messages.find((x) => x.seq === seq);
    assert.equal(m.files[0].name, '大檔案.bin');
    assert.equal(m.files[0].size, 9_000_000);
  });

  await t('空檔、太大是檔案的問題，不算斷線；真的連不上才是 0', async () => {
    const f = path.join(root, '空的.png');
    fs.writeFileSync(f, '');
    await assert.rejects(api.upload(f, '空的.png'), (e) => e.status === -1 && /是空的/.test(e.message));
    const off = new Api('http://127.0.0.1:9', dev, newKey().pem);
    await assert.rejects(off.me(), (e) => e.status === 0);
  });

  await t('收檔案：小桌傳來的檔案下載下來內容一樣', async () => {
    const src = path.join(root, '報告.txt');
    fs.writeFileSync(src, '測試內容 123');
    const m = phone.sendFile(src, '這是報告');
    const f = m.files[0];
    const dest = path.join(root, 'dl', f.name);
    await api.download('/phone/file/' + encodeURIComponent(f.id), dest);
    assert.equal(fs.readFileSync(dest, 'utf8'), '測試內容 123');
  });

  await t('主程式加掛的路徑（背景工作清單）一樣要簽章', async () => {
    const b = await api.tasks();
    assert.equal(b.running, 1);
    assert.equal(b.tasks[0].title, '整理報表');
    assert.ok(routesSeen.includes('GET /phone/tasks'));
  });

  await t('沒有的功能回 404（舊版電腦）', async () => {
    await assert.rejects(api.todos(), (e) => e.status === 404);
  });

  await t('一次通過遇到 502 會等一下再送一次', async () => {
    const before = routesSeen.filter((x) => x === 'POST /phone/reviews/approve').length;
    await assert.rejects(api.approveReviews(['a', 'b']), (e) => e.status === 502);
    assert.equal(routesSeen.filter((x) => x === 'POST /phone/reviews/approve').length - before, 2);
  });

  if (!vault) console.log('略過  帳密加密：' + XIAOZHUO + ' 沒有 vault.mjs');
  else await t('帳密加密：桌面版封的，電腦 vault.mjs 解得開', async () => {
    const ecdh = crypto.createECDH('prime256v1');
    ecdh.generateKeys();
    const pub = ecdh.getPublicKey().toString('base64');
    const box = sealBox(pub, 'req-123', { username: 'mark', password: 'p@ss 中文' });
    const out = vault.openBox(ecdh, 'req-123', box);
    assert.deepEqual(out.values, { username: 'mark', password: 'p@ss 中文' });
    assert.throws(() => vault.openBox(ecdh, 'other-id', box));
  });

  await t('取消配對之後簽章一律不收', async () => {
    await api.unpair();
    await assert.rejects(api.me(), (e) => e.status === 401);
  });

  ws?.terminate();
  phone.stop?.();
  console.log(`\n全部通過（${passed} 項）`);
  process.exit(0);
})().catch((e) => { console.error('失敗：', e); process.exit(1); });
