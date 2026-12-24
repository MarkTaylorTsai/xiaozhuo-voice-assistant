// 代填帳密（node test/credtest.mjs）：明文不能出現在工具回傳、log、存檔、手機訊息裡；手機送來的值要是加密的；
// 外部 agent 交辦的工作沒有這些工具；刪除要在手機上確認。Windows 上會用真的 DPAPI，其他系統用假的加密。
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { Vault, CredRequests, credentialTools, credRoutes, sealBox, parseFocus, normName, normFields, windowsCipher, describeResult, phoneReadiness, REQUEST_TTL } from '../vault.mjs';
import { toolList, setCredentialService, vaultDeny, persona, workerPersona, gateTool } from '../brain.mjs';
import { ApiBrain } from '../api-brain.mjs';
import { Phone, authHeader } from '../phone.mjs';
import { Journal } from '../journal.mjs';

const mk = (cfg, assist, o) => new ApiBrain(cfg, assist, { target: { provider: 'test', model: 'm', name: 'Test' }, ...o });

let passed = 0;
const only = process.argv[2] || '';
const t = async (name, fn) => { if (only && !name.includes(only)) return; await fn(); passed++; console.log('通過  ' + name); };
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xiaozhuo-cred-'));

// 每次跑都用新的假值，最後掃過所有輸出和檔案，確定都找不到。
const SECRET_USER = 'fake-user-' + crypto.randomBytes(4).toString('hex');
const SECRET_PASS = 'Fk!pw-' + crypto.randomBytes(6).toString('base64url');
const SECRETS = [SECRET_USER, SECRET_PASS];
const logs = [];
const log = (...a) => logs.push(a.join(' '));
const outputs = [];          // 所有工具回傳的文字
const typed = [];            // typeSecret 收到的（應該要是明文：這是要打進輸入框的）

// 假的加密（非 Windows）：可逆，但結果裡不含明文。
const fakeCipher = {
  async protect(vals) { return vals.map((v) => 'FAKE:' + Buffer.from(v).toString('base64').split('').reverse().join('')); },
  async unprotect(bs) { return bs.map((b) => Buffer.from(b.slice(5).split('').reverse().join(''), 'base64').toString('utf8')); },
};
const cipher = process.platform === 'win32' ? windowsCipher : fakeCipher;
const vault = new Vault({ dir: root, cipher, log });
const requests = new CredRequests({ vault, log });
let phoneNow = 'ok';         // 手機 App 的狀態：ok / outdated / none
const settled = [];          // 表單處理完的事件（主程式靠這個叫小桌接著做）
requests.on('settled', (e) => settled.push(e));
const lastSettled = (name) => [...settled].reverse().find((e) => e.request.name === name);
let focusNow = { known: true, password: true, edit: true, type: 'Edit' };
const deletes = [];
const svc = {
  vault, requests, requirePasswordField: true,
  typeSecret: async (v) => { typed.push(v); },
  focus: async () => focusNow,
  askDelete: async (name) => { deletes.push(name); return { sent: true }; },
  phoneStatus: () => phoneNow,
};
const make = (name, desc, schema, handler) => ({ name, desc, schema, handler });
const brainStub = { role: 'worker' };
const tools = Object.fromEntries(credentialTools({ tool: make, z, svc, brain: brainStub }).map((x) => [x.name, x]));
const run = async (name, args) => {
  const r = await tools[name].handler(args);
  const text = r.content.map((c) => c.text).join('\n');
  outputs.push(text);
  return { text, error: !!r.isError };
};

await t('名稱和欄位正規化', async () => {
  assert.equal(normName('synology nas-home'), 'SYNOLOGY_NAS_HOME');
  assert.throws(() => normName('密碼'));
  assert.deepEqual(normFields().map((f) => [f.key, f.secret]), [['username', false], ['password', true]]);
  assert.equal(normFields(['Domain', 'password'])[0].key, 'domain');
});

await t('手機 App 還沒更新：不送表單、不跳電腦視窗，回「請先更新 App」', async () => {
  phoneNow = 'outdated';
  const r = await run('request_credential', { name: 'TEST_SITE_HOME', service: '測試網站' });
  assert.match(r.text, /手機 App 還沒更新/);
  assert.match(r.text, /更新/);
  assert.equal(r.error, false);
  assert.equal(requests.list().length, 0);
  phoneNow = 'none';
  const n = await run('request_credential', { name: 'TEST_SITE_HOME', service: '測試網站' });
  assert.match(n.text, /沒有配對/);
  assert.equal(requests.list().length, 0);
  phoneNow = 'ok';
});

await t('request_credential：不等使用者，馬上回「已經傳到手機」，表單留著', async () => {
  const t0 = Date.now();
  const r = await run('request_credential', { name: 'TEST_SITE_HOME', service: '測試網站', third_party: ['google'] });
  assert.ok(Date.now() - t0 < 1000, '工具不應該卡著等');
  assert.match(r.text, /已經傳到使用者手機/);
  assert.match(r.text, /不會跳視窗/);
  assert.equal(requests.list().length, 1);
  assert.equal(requests.list()[0].thirdParty[0].key, 'google');
});

await t('同一個名稱再問一次不會開第二張；填好後發出 settled 事件（主程式靠它叫小桌接著做）', async () => {
  const again = await run('request_credential', { name: 'test_site_home', service: '測試網站' });
  assert.match(again.text, /已經在使用者手機上等他填/);
  assert.equal(requests.list().length, 1);
  const id = requests.list()[0].id;
  const a = await requests.answer(id, { action: 'save', values: { username: SECRET_USER, password: SECRET_PASS }, via: 'phone' });
  assert.equal(a.ok, true);
  const e = lastSettled('TEST_SITE_HOME');
  assert.equal(e.result.action, 'saved');
  assert.equal(e.source, '背景工作');
  assert.match(describeResult('TEST_SITE_HOME', e.result), /type_credential/);
  assert.equal(requests.list().length, 0);
});

await t('存檔裡沒有明文（Windows 上是真的 DPAPI）', async () => {
  const raw = fs.readFileSync(vault.file, 'utf8');
  for (const s of SECRETS) assert.ok(!raw.includes(s), '存檔裡出現明文');
  const j = JSON.parse(raw).items.TEST_SITE_HOME;
  assert.deepEqual(j.fields.map((f) => f.key), ['username', 'password']);
  if (process.platform === 'win32') assert.ok(Buffer.from(j.values.password, 'base64').length > 100, '應該是 DPAPI 的加密資料');
  assert.equal(await vault.reveal('TEST_SITE_HOME', 'password'), SECRET_PASS);
});

await t('type_credential：真的打出值，但回傳只說「已輸入」', async () => {
  focusNow = { known: true, password: false, edit: true, type: 'Edit' };
  const u = await run('type_credential', { name: 'TEST_SITE_HOME', field: 'username' });
  assert.equal(u.error, false);
  assert.equal(u.text, '已輸入 TEST_SITE_HOME 的帳號。');
  focusNow = { known: true, password: true, edit: true, type: 'Edit' };
  const p = await run('type_credential', { name: 'TEST_SITE_HOME', field: 'password' });
  assert.equal(p.text, '已輸入 TEST_SITE_HOME 的密碼。');
  assert.deepEqual(typed.slice(-2), [SECRET_USER, SECRET_PASS]);
});

await t('密碼不會打進不是密碼框的地方', async () => {
  const n = typed.length;
  focusNow = { known: true, password: false, edit: true, type: 'Edit' };
  const a = await run('type_credential', { name: 'TEST_SITE_HOME', field: 'password' });
  assert.equal(a.error, true);
  assert.match(a.text, /不是密碼框/);
  focusNow = { known: false, password: false, edit: false, type: '' };
  const b = await run('type_credential', { name: 'TEST_SITE_HOME', field: 'password' });
  assert.equal(b.error, true);
  assert.equal(typed.length, n);
  focusNow = { known: true, password: true, edit: true, type: 'Edit' };
});

await t('帳號也不會打到不是輸入框的地方（例如按鈕）', async () => {
  const n = typed.length;
  focusNow = { known: true, password: false, edit: false, type: 'Button' };
  const a = await run('type_credential', { name: 'TEST_SITE_HOME', field: 'username' });
  assert.equal(a.error, true);
  assert.match(a.text, /不在可以打字的輸入框/);
  assert.equal(typed.length, n);
  focusNow = { known: true, password: true, edit: true, type: 'Edit' };
});

await t('打字出錯時錯誤訊息不帶值', async () => {
  const old = svc.typeSecret;
  svc.typeSecret = async (v) => { throw new Error('boom ' + v); };
  const r = await run('type_credential', { name: 'TEST_SITE_HOME', field: 'password' });
  svc.typeSecret = old;
  assert.equal(r.error, true);
  assert.ok(!r.text.includes(SECRET_PASS));
});

await t('沒存過、欄位不存在都會說清楚', async () => {
  assert.match((await run('type_credential', { name: 'NOPE_SITE', field: 'password' })).text, /request_credential/);
  assert.match((await run('type_credential', { name: 'TEST_SITE_HOME', field: 'domain' })).text, /沒有存/);
});

await t('已存過就不再開表單，list 只列名稱', async () => {
  const r = await run('request_credential', { name: 'TEST_SITE_HOME', service: '測試網站' });
  assert.match(r.text, /已經存過/);
  assert.equal(requests.list().length, 0);
  const l = await run('list_credentials', {});
  assert.match(l.text, /TEST_SITE_HOME/);
});

await t('第三方登入：記下來，之後直接回「用 Google 登入」', async () => {
  assert.match((await run('request_credential', { name: 'SOME_APP', service: 'Some App', third_party: ['google', 'apple'] })).text, /已經傳到/);
  const id = requests.byName('SOME_APP').id;
  await requests.answer(id, { action: 'thirdparty', provider: 'google' });
  assert.match(describeResult('SOME_APP', lastSettled('SOME_APP').result), /使用者選擇用 Google 登入/);
  assert.match((await run('type_credential', { name: 'SOME_APP', field: 'password' })).text, /Google/);
  assert.match((await run('request_credential', { name: 'SOME_APP', service: 'x' })).text, /Google/);
});

await t('這次不要：回「不要再問」，不存東西', async () => {
  await run('request_credential', { name: 'SKIP_ME', service: 'Skip' });
  await requests.answer(requests.byName('SKIP_ME').id, { action: 'decline' });
  assert.match(describeResult('SKIP_ME', lastSettled('SKIP_ME').result), /這次不要/);
  assert.equal(vault.has('SKIP_ME'), false);
});

await t('刪除只送到手機確認，不會直接刪', async () => {
  const r = await run('delete_credential', { name: 'SOME_APP' });
  assert.match(r.text, /按同意才會刪/);
  assert.deepEqual(deletes, ['SOME_APP']);
  assert.equal(vault.has('SOME_APP'), true);
});

// ── 手機：用跟正式一樣的 Phone 開在隨機埠，模擬配對過的手機 ──
const seen = [];
const routes = credRoutes({ vault, requests, onSeen: (d) => seen.push(d) });
const phone = new Phone({ dir: root, name: 'Windows', port: 0, publicUrl: 'https://example.test', log, routes: (...a) => routes(...a) });
await phone.start();
const dev = (() => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' });
  const jwk = publicKey.export({ format: 'jwk' });
  return { privateKey, raw: Buffer.concat([Buffer.from([4]), Buffer.from(jwk.x, 'base64url'), Buffer.from(jwk.y, 'base64url')]).toString('base64url'), id: '' };
})();
{
  const { code } = phone.newPairing();
  const r = await fetch(`http://127.0.0.1:${phone.port}/phone/pair`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ code, name: '測試手機', key: dev.raw }) });
  dev.id = (await r.json()).deviceId;
}
const wire = [];   // 經過網路的內容（模擬 Cloudflare 看得到的）
async function call(method, url, body, signed = true) {
  const b = body === undefined ? '' : JSON.stringify(body);
  wire.push(b);
  const h = { 'content-type': 'application/json' };
  if (signed) h['xiaozhuo-auth'] = authHeader(dev.id, dev.privateKey, method, url, b);
  const r = await fetch(`http://127.0.0.1:${phone.port}${url}`, { method, headers: h, body: method === 'GET' ? undefined : b });
  const text = await r.text();
  wire.push(text);
  return { status: r.status, body: JSON.parse(text) };
}
const PHONE_PASS = 'Ph0ne-' + crypto.randomBytes(6).toString('base64url');
SECRETS.push(PHONE_PASS);

await t('手機：沒有簽章拿不到清單', async () => {
  assert.equal((await call('GET', '/phone/creds', undefined, false)).status, 401);
});

await t('手機：清單只有名稱、服務、欄位名稱，沒有值', async () => {
  const r = await call('GET', '/phone/creds');
  assert.equal(r.status, 200);
  assert.deepEqual(seen, [dev.id], '來拿過清單的手機要記成看得到表單');
  assert.ok(r.body.saved.some((x) => x.name === 'TEST_SITE_HOME'));
  const s = JSON.stringify(r.body);
  for (const x of SECRETS) assert.ok(!s.includes(x));
  assert.ok(!/"values"/.test(s));
});

await t('手機：值用表單的一次性公鑰加密後送回來，存得進去', async () => {
  await run('request_credential', { name: 'NAS_TEST', service: 'NAS', fields: ['username', 'password'] });
  const list = (await call('GET', '/phone/creds')).body.requests;
  const req = list.find((x) => x.name === 'NAS_TEST');
  assert.ok(req.pub && Buffer.from(req.pub, 'base64').length === 65);
  const sealed = sealBox(req.pub, req.id, { values: { username: 'nas-admin', password: PHONE_PASS } });
  const r = await call('POST', `/phone/creds/${req.id}/answer`, { action: 'save', ...sealed });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(lastSettled('NAS_TEST').result.action, 'saved');
  assert.equal(lastSettled('NAS_TEST').via, 'phone');
  assert.equal(await vault.reveal('NAS_TEST', 'password'), PHONE_PASS);
});

await t('手機：用錯的公鑰加密（或被竄改）會被拒絕', async () => {
  await run('request_credential', { name: 'NAS_TEST2', service: 'NAS2' });
  const req = (await call('GET', '/phone/creds')).body.requests.find((x) => x.name === 'NAS_TEST2');
  const other = crypto.createECDH('prime256v1'); other.generateKeys();
  const bad = sealBox(other.getPublicKey().toString('base64'), req.id, { values: { password: 'x' } });
  assert.equal((await call('POST', `/phone/creds/${req.id}/answer`, { action: 'save', ...bad })).status, 400);
  const good = sealBox(req.pub, req.id, { values: { password: 'y' } });
  const tampered = Buffer.from(good.box, 'base64'); tampered[20] ^= 1;
  assert.equal((await call('POST', `/phone/creds/${req.id}/answer`, { action: 'save', epk: good.epk, box: tampered.toString('base64') })).status, 400);
  assert.equal((await call('POST', `/phone/creds/${req.id}/answer`, { action: 'decline' })).status, 200);
});

await t('手機：更新開一張新表單，刪除（手機上已確認）直接刪', async () => {
  const u = await call('POST', '/phone/creds/update', { name: 'NAS_TEST' });
  assert.equal(u.status, 200);
  assert.equal(u.body.request.update, true);
  await call('POST', `/phone/creds/${u.body.request.id}/answer`, { action: 'decline' });
  assert.equal(vault.has('NAS_TEST'), true);
  const d = await call('POST', '/phone/creds/delete', { name: 'NAS_TEST' });
  assert.equal(d.status, 200);
  assert.equal(vault.has('NAS_TEST'), false);
});

// ── 對話裡的表單卡片：重開接得回去、狀態同步、逾時、兩台同時送 ──
const cardFile = path.join(root, 'vault', 'requests.json');
await t('卡片：重開小桌後未填的還在、編號一樣、換新的一次性金鑰，不會重複', async () => {
  const a = new CredRequests({ vault, log, file: cardFile });
  const r = a.create({ name: 'CARD_A', service: '卡片測試', fields: ['username', 'password'], thirdParty: ['google'], reason: '看備份', source: '背景工作' });
  const b = new CredRequests({ vault, log, file: cardFile });
  assert.equal(b.list().length, 1);
  const x = b.list()[0];
  assert.equal(x.id, r.id); assert.equal(x.at, r.at); assert.equal(x.reason, '看備份'); assert.equal(b.get(r.id).source, '背景工作');
  assert.deepEqual(x.fields, r.fields); assert.deepEqual(x.thirdParty, [{ key: 'google', label: 'Google' }]);
  assert.notEqual(x.pub, r.pub);
  assert.equal(b.create({ name: 'CARD_A', service: '卡片測試' }).id, r.id, '同名的沿用同一張');
  const old = sealBox(r.pub, r.id, { values: { password: PHONE_PASS } });      // 用重開前的金鑰加密：解不開，表單還留著可以再送
  assert.equal((await b.answerSealed(r.id, { action: 'save', ...old })).code, 400);
  assert.equal(b.list().length, 1);
  const ok = sealBox(x.pub, x.id, { values: { username: SECRET_USER, password: PHONE_PASS } });
  assert.equal((await b.answerSealed(x.id, { action: 'save', ...ok }, '我的 iPhone')).ok, true);
  const c = new CredRequests({ vault, log, file: cardFile });
  assert.equal(c.list().length, 0);
  assert.deepEqual([c.recent[0].id, c.recent[0].result, c.recent[0].device, c.recent[0].created], [r.id, 'saved', '我的 iPhone', r.at]);
  const raw = fs.readFileSync(cardFile, 'utf8');
  assert.ok(!/"values"|"pub"|"ecdh"/.test(raw));
  for (const s of SECRETS) assert.ok(!raw.includes(s));
});

await t('卡片：存檔壞掉或被亂改也開得起來', async () => {
  const f = path.join(root, 'vault', 'broken.json');
  fs.writeFileSync(f, '{壞掉');
  assert.equal(new CredRequests({ vault, log, file: f }).list().length, 0);
  fs.writeFileSync(f, JSON.stringify({ open: [{ id: '../x', name: 'A_B', at: Date.now() }, { id: 'a'.repeat(16), name: '', at: Date.now() }, null] }));
  assert.equal(new CredRequests({ vault, log, file: f }).list().length, 0);
});

await t('卡片：兩台裝置同時送出，只收第一份', async () => {
  const q = new CredRequests({ vault, log });
  const r = q.create({ name: 'CARD_B', service: 'B' });
  const box = (pw) => ({ action: 'save', ...sealBox(r.pub, r.id, { values: { password: pw } }) });
  const [one, two] = await Promise.all([q.answerSealed(r.id, box(PHONE_PASS), 'iPhone'), q.answerSealed(r.id, box('late-value'), '桌面版')]);
  assert.equal(one.ok, true); assert.equal(two.code, 409);
  assert.equal(await vault.reveal('CARD_B', 'password'), PHONE_PASS);
  assert.equal((await q.answerSealed(r.id, box('late-value'))).code, 404);
  assert.equal(q.recent.length, 1);
});

await t('卡片：逾時會變成過期狀態，過期後送出不收', async () => {
  let clock = Date.now();
  const q = new CredRequests({ vault, log, now: () => clock });
  const r = q.create({ name: 'CARD_C', service: 'C' });
  clock += REQUEST_TTL + 1;
  assert.equal((await q.answerSealed(r.id, { action: 'save', ...sealBox(r.pub, r.id, { values: { password: 'z' } }) })).code, 404);
  assert.equal(q.recent[0].result, 'expired');
  assert.equal(vault.has('CARD_C'), false);
});

await t('卡片：App 拿到的狀態有「在哪一台填的」；舊版 App 要的欄位都還在', async () => {
  const named = credRoutes({ vault, requests, deviceName: (id) => (id === 'd1' ? '測試手機' : '') });
  await run('request_credential', { name: 'CARD_D', service: 'D' });
  const id = requests.byName('CARD_D').id;
  assert.equal((await named('POST', `/phone/creds/${id}/answer`, null, 'd1', Buffer.from('{"action":"decline"}'))).code, 200);
  const l = (await named('GET', '/phone/creds', null, 'd1')).body;
  assert.deepEqual([l.recent[0].id, l.recent[0].result, l.recent[0].device], [id, 'declined', '測試手機']);
  for (const k of ['now', 'requests', 'saved', 'recent']) assert.ok(k in l);
  assert.ok(!phone.messages.some((m) => /CARD_|NAS_TEST/.test(JSON.stringify(m))), '表單不能變成聊天訊息');
});

await t('手機 App 版本判斷：配對的手機來拿過清單才算看得到表單，記在檔案裡重開也還在', async () => {
  const file = path.join(root, 'vault', 'phone-ready.json');
  const devs = new Map();
  const a = phoneReadiness({ file, devices: () => devs });
  assert.equal(a.status(), 'none');
  devs.set('old-phone', {});
  assert.equal(a.status(), 'outdated');
  a.markSeen('new-phone');
  assert.equal(a.status(), 'outdated');
  devs.set('new-phone', {});
  assert.equal(a.status(), 'ok');
  const b = phoneReadiness({ file, devices: () => devs });
  assert.equal(b.status(), 'ok');
  assert.equal(phoneReadiness({ file, devices: () => null }).status(), 'none');
});

await t('網路上傳的內容找不到明文（手機填的值是加密的）', async () => {
  const all = wire.join('\n');
  for (const s of SECRETS) assert.ok(!all.includes(s), '網路內容出現明文');
});

// ── 大腦：工具清單、系統提示、檔案保護 ──
setCredentialService(svc);
const cfg = { cwd: root, confirm: 'bypass', model: 'x' };
const names = (b) => toolList(b, make).map((x) => x.name);

await t('一般的大腦和背景工作者都有代填帳密的工具', async () => {
  const main = mk(cfg, null, { role: 'main' });
  const w = mk(cfg, null, { role: 'worker' });
  for (const n of ['request_credential', 'type_credential', 'list_credentials', 'delete_credential']) { assert.ok(names(main).includes(n)); assert.ok(names(w).includes(n)); }
});

await t('系統提示：密碼只能用 type_credential，沒存過先 request_credential', async () => {
  const p = persona(cfg, null, null, null, 'basic');
  assert.match(p, /不要自己打密碼明文/);
  assert.match(p, /request_credential/);
  assert.ok(!p.includes('不要輸入密碼、信用卡號'));
  const w = workerPersona(null);
  assert.match(w, /type_credential/);
  assert.ok(!w.includes('不要輸入密碼、卡號'));
});

await t('模型不能用檔案或指令工具碰保管庫（免確認模式也一樣）', async () => {
  const file = vault.file;
  assert.ok(vaultDeny('Read', { file_path: file }));
  assert.ok(vaultDeny('Bash', { command: 'cat ~/.xiaozhuo/vault/credentials.json' }));
  assert.ok(vaultDeny('PowerShell', { command: '[System.Security.Cryptography.ProtectedData]::Unprotect($b, $null, 0)' }));
  assert.ok(vaultDeny('Grep', { pattern: 'x', path: path.join(os.homedir(), '.xiaozhuo', 'vault') }));
  assert.equal(vaultDeny('Read', { file_path: 'C:/work/readme.md' }), null);
  const b = { role: 'worker', cfg, tasks: null };
  const g = await gateTool(b, 'Read', { file_path: file });
  assert.equal(g.decision, 'deny');
  assert.equal(await gateTool(b, 'Read', { file_path: 'C:/work/readme.md' }), null);
});

await t('對話紀錄：整輪寫進 journal 也沒有明文', async () => {
  const j = new Journal(path.join(root, 'journal'));
  j.add({ user: '幫我登入 NAS', reply: outputs.join('\n'), tools: ['request_credential', 'type_credential'] });
  const all = fs.readdirSync(path.join(root, 'journal')).map((f) => fs.readFileSync(path.join(root, 'journal', f), 'utf8')).join('\n');
  for (const s of SECRETS) assert.ok(!all.includes(s));
});

await t('focus 回覆的解析', async () => {
  assert.deepEqual(parseFocus('OK 1 1 Edit 4242'), { known: true, password: true, edit: true, type: 'Edit', pid: 4242 });
  assert.equal(parseFocus('OK 0 0 none').known, false);
});

await t('全部掃一遍：工具回傳、log、手機訊息、資料夾裡每個檔案都找不到明文', async () => {
  const hay = [outputs.join('\n'), logs.join('\n'), JSON.stringify(phone.messages), describeResult('X', { action: 'saved', fields: ['password'] })].join('\n');
  for (const s of SECRETS) assert.ok(!hay.includes(s), '輸出裡出現明文');
  const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
  for (const f of walk(root)) { const c = fs.readFileSync(f); for (const s of SECRETS) assert.ok(!c.includes(Buffer.from(s)) && !c.includes(Buffer.from(s, 'utf16le')), '檔案裡出現明文：' + f); }
});

phone.stop();
setCredentialService(null);
fs.rmSync(root, { recursive: true, force: true });
console.log(`\n帳密保管庫測試：${passed} 項通過`);
