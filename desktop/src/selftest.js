// 畫面自我測試（npm run selftest -- --profile=<暫存資料夾> --xiaozhuo=<小桌原始碼>）：
// 開一個本機的假小桌（用真正的 phone.mjs，背景工作、待驗收、待辦、需要你決定、帳密表單是假資料），
// 配對、收發訊息，逐頁檢查畫面上該有的字，每頁截一張圖到 <profile>/shots。不碰正式的小桌。
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run({ app, win, computers, handlers, log }) {
  const arg = (k, d) => (process.argv.find((a) => a.startsWith(`--${k}=`)) || '').slice(k.length + 3) || d;
  const xiaozhuoDir = arg('xiaozhuo', path.join(__dirname, '..', '..', 'assistant'));
  const shots = path.join(app.getPath('userData'), 'shots');
  fs.mkdirSync(shots, { recursive: true });
  const { Phone } = await import(pathToFileURL(path.join(xiaozhuoDir, 'phone.mjs')).href);
  // 帳密表單：用真的保管庫程式（vault.mjs、cred-window.mjs），資料在這次測試的暫存資料夾，跟正式的保管庫無關
  const { startCredentials } = await import(pathToFileURL(path.join(xiaozhuoDir, 'cred-window.mjs')).href);
  const { credentialTools } = await import(pathToFileURL(path.join(xiaozhuoDir, 'vault.mjs')).href);
  const { z } = await import(pathToFileURL(path.join(xiaozhuoDir, 'node_modules', 'zod', 'index.js')).href);
  const fakeDir = path.join(app.getPath('userData'), 'fake-xiaozhuo');
  const srvLog = [], told = [], notes = [];        // 伺服器紀錄、交給大腦的話、工具回傳
  let creds = null;
  const now = Date.now();
  const reviews = {
    now, pending: 2, changes: 1, items: [
      { id: 'r1', kind: 'review', group: '範例專案', title: '商品頁改版', source: '背景工作', status: 'pending', statusText: '待驗收', fixing: false, created: now - 9e6, updated: now - 3e6, finished: now - 3e6, version: 2, summary: '把商品頁改成兩欄，價格放大。', files: 1, links: 1, commits: 1, comments: 1 },
      { id: 'r2', kind: 'review', group: '範例專案', title: '結帳流程測試報告', source: '背景工作', status: 'pending', statusText: '待驗收', fixing: false, created: now - 8e6, updated: now - 2e6, finished: now - 2e6, version: 1, summary: '十個情境都通過。', files: 0, links: 0, commits: 0, comments: 0 },
      { id: 'r3', kind: 'decision', group: '範例專案', title: '要不要開放貨到付款', source: '小桌', status: 'pending', statusText: '要你決定', fixing: false, created: now - 7e6, updated: now - 1e6, finished: now - 1e6, version: 1, summary: '需要你決定。', files: 0, links: 0, commits: 0, comments: 0 },
      { id: 'r4', kind: 'review', group: '社群', title: '貼文草稿', source: '背景工作', status: 'changes', statusText: '修改中', fixing: true, created: now - 6e6, updated: now - 5e5, finished: now - 6e6, version: 1, summary: '第一版草稿。', files: 0, links: 0, commits: 0, comments: 1 },
    ],
  };
  const detail = { id: 'r1', kind: 'review', title: '商品頁改版', source: '背景工作', status: 'pending', statusText: '待驗收', fixing: false, fixingTask: 0, created: now - 9e6, updated: now - 3e6, version: 2, summary: '把商品頁改成兩欄，價格放大。',
    versions: [{ n: 1, taskId: 3, at: now - 9e6, seconds: 300, summary: '第一版', result: '做好了', files: [], links: [], commits: [], branches: [] },
      { n: 2, taskId: 5, at: now - 3e6, seconds: 200, summary: '把商品頁改成兩欄，價格放大。', result: '全部改好了，詳見 https://example.com/shop', files: [{ fid: 'f1', name: 'shop.png', size: 120000, mime: 'image/png', ok: true }], links: [{ url: 'https://example.com/shop', label: '商品頁' }], commits: ['abc1234'], branches: ['feature/shop'] }],
    comments: [{ at: now - 4e6, by: 'me', kind: 'change', version: 1, text: '價格字再大一點', taskId: 5 }] };
  const routes = async (method, p, query, dev, body) => {
    if (method === 'GET' && p === '/phone/tasks') return { code: 200, body: { computer: '測試機', now: Date.now(), running: 1, peer: { name: 'Mac', online: true },
      front: { busy: true, trigger: '幫我在 NAS 裝 Synology Drive', source: 'phone', sourceText: '手機 App', steps: 23, label: '操作畫面：點開套件中心', latest: '點開套件中心', startedAt: Date.now() - 12 * 60000, seconds: 720, minutes: 12, queued: 1,
        queue: [{ from: '手機 App', preview: '今天下午幾點開會？', at: Date.now() - 120000 }], recent: [{ at: Date.now() - 90000, label: '操作畫面' }, { at: Date.now() - 30000, label: '操作畫面：點開套件中心' }], statusText: '' },
      tasks: [
      { key: 't7', id: 7, where: 'here', title: '整理本週報表', status: 'running', started: Date.now() - 95000, ended: 0, seconds: 0, steps: [{ at: Date.now() - 60000, label: '讀取試算表' }, { at: Date.now() - 20000, label: '產生圖表並寫入摘要，這一步會比較久一點點' }], latest: '快好了' },
      { key: 't6', id: 6, where: 'here', title: '備份 NAS', status: 'done', started: Date.now() - 9e6, ended: Date.now() - 8e6, seconds: 1000, steps: [{ at: Date.now() - 9e6, label: '開始' }], result: '備份完成' },
      { key: 'p2', id: 2, where: 'peer', peer: 'Mac', title: '網站安全檢查', status: 'failed', started: Date.now() - 7e6, ended: Date.now() - 6e6, seconds: 600, steps: [], error: '掃描器沒開' }] } };
    if (method === 'GET' && p.startsWith('/phone/tasks/')) return { code: 200, body: { task: { key: 't7', id: 7, where: 'here', title: '整理本週報表', status: 'running', started: Date.now() - 95000, ended: 0, seconds: 0, instructions: '把本週的報表整理好', steps: [{ at: Date.now() - 60000, label: '讀取試算表' }, { at: Date.now() - 20000, label: '產生圖表並寫入摘要，這一步會比較久一點點' }], latest: '快好了' } } };
    if (method === 'GET' && p === '/phone/reviews') return { code: 200, body: reviews };
    if (method === 'GET' && p === '/phone/reviews/r1') return { code: 200, body: { item: detail } };
    if (method === 'GET' && p === '/phone/todos') return { code: 200, body: { now, settings: { at: '08:30', enabled: true }, open: [{ id: 1, text: '申請網域名稱', added: now - 3 * 864e5, age: '3 天', source: 'voice', progress: '查好申請網址了', suggestion: '我先幫你填好表單草稿', task: { id: 4, title: '查網域價格', status: 'done' } }], done: [{ id: 2, text: '換 NAS 硬碟', added: now - 9 * 864e5, age: '9 天', done: now - 864e5 }] } };
    if (method === 'GET' && p === '/phone/inbox') return { code: 200, body: { now, open: 1, items: [{ id: 'i1', kind: 'consent', title: '推送 xiaozhuo-desktop 到 GitHub', background: '背景工作要推送新的 repo', at: now - 60000, status: 'open', source: '背景工作' }] } };
    if (p.startsWith('/phone/creds')) return creds.routes(method, p, query, dev, body);
    if (method === 'GET' && p === '/phone/hosts') return { code: 200, body: { at: now, minutes: 5, owner: { lent: false, who: '備份', until: 0, text: '主機現在給備份用', schedule: '09:00–18:00' }, summary: { total: 2, ok: 1, bad: 1, text: '1 台異常' }, checks: [{ id: 'a', name: '檔案主機', group: '主機', text: '回應正常', details: [{ label: 'GPU', value: '40%' }], state: 'ok' }, { id: 'b', name: '範例網站', group: '網站', text: '連不上', details: [], state: 'bad', statusText: '異常' }] } };
    return null;
  };
  let phone = null, tools = null;
  const boot = async (port) => {
    phone = new Phone({ dir: fakeDir, name: '測試機', port, publicUrl: 'http://127.0.0.1', log: (s) => srvLog.push(s), routes });
    phone.on('message', (m) => { if (/你好/.test(m.text || '')) setTimeout(() => phone.answer(m, '你好，我是測試機的小桌。\n第二行有網址 https://example.com', ['謝謝', '再說一次']), 300); });
    await phone.start();
    for (const ch of ['cred:get', 'cred:answer']) require('electron').ipcMain.removeHandler(ch);      // 模擬電腦重開：同一個程式裡第二次啟動
    creds = startCredentials({ dataDir: fakeDir, here: xiaozhuoDir, control: null, phone, log: (s) => srvLog.push(s), notify: (...a) => notes.push(a.join(' ')), onAnswered: (x) => told.push(x) });
    tools = Object.fromEntries(credentialTools({ tool: (name, d, s, fn) => ({ name, fn }), z, svc: creds.svc, brain: { role: 'main' } }).map((x) => [x.name, x.fn]));
  };
  const ask = async (a) => { const t = (await tools.request_credential(a)).content[0].text; notes.push(t); return creds.requests.byName(a.name)?.id; };
  await boot(0);
  const base = `http://127.0.0.1:${phone.port}`;
  const results = [];
  const check = (name, ok) => { results.push([name, !!ok]); console.log((ok ? '通過  ' : '失敗  ') + name); };
  const js = (code) => win.webContents.executeJavaScript(code);
  const text = () => js('document.body.innerText');
  const shot = async (name) => fs.writeFileSync(path.join(shots, name + '.png'), (await win.webContents.capturePage()).toPNG());
  const click = (sel) => js(`(() => { const el = document.querySelector(${JSON.stringify(sel)}); if (!el) return false; el.click(); return true; })()`);
  const waitFor = async (fn, ms = 8000) => { const end = Date.now() + ms; while (Date.now() < end) { if (await fn()) return true; await sleep(200); } return false; };

  win.showInactive();
  win.setSize(1200, 820);
  await sleep(800);
  const { code } = phone.newPairing(base);
  const pr = await handlers['pair:do']({ url: base, code });
  check('配對到假小桌', pr.id);
  await sleep(1500);
  await js(`window.xiaozhuo.call('view:set', ${JSON.stringify(pr.id)})`);
  await click('[data-tab="chat"]');
  await sleep(500);
  await js(`(() => { const i = document.querySelector('#input'); i.value = '你好，這是桌面版測試'; i.dispatchEvent(new Event('input')); document.querySelector('#sendBtn').click(); })()`);
  check('小桌回話顯示在對話裡', await waitFor(async () => (await text()).includes('你好，我是測試機的小桌')));
  check('快速回覆按鈕出現', await js(`!!document.querySelector('[data-quick]')`));
  check('上方狀態列：前台在忙時也講背景 1 個進行中', (await text()).includes('背景 1 個進行中'));
  check('狀態列是實心背景', await js(`(() => { const b = getComputedStyle(document.querySelector('.taskbar')).backgroundColor; return b !== 'transparent' && !/rgba\\(.*, 0\\)/.test(b); })()`));
  // 右鍵設成回覆
  await js(`(() => { const m = [...document.querySelectorAll('.msg.theirs')].pop(); m.dispatchEvent(new MouseEvent('contextmenu', { bubbles: true })); })()`);
  check('回覆小桌的引用出現在輸入框上方', (await text()).includes('回覆 小桌：'));
  await js(`(() => { const i = document.querySelector('#input'); i.value = '收到'; document.querySelector('#sendBtn').click(); })()`);
  check('引用回覆送出後在對話裡顯示引用框', await waitFor(() => js(`!!document.querySelector('.msg.mine .quote')`)));
  // 收檔案（圖片、一般檔案）
  const img = path.join(app.getPath('userData'), 'test.png');
  fs.writeFileSync(img, (await win.webContents.capturePage({ x: 0, y: 0, width: 200, height: 120 })).toPNG());
  phone.sendFile(img, '這是截圖');
  const doc = path.join(app.getPath('userData'), '報告.txt');
  fs.writeFileSync(doc, '測試檔案');
  phone.sendFile(doc, '這是報告');
  check('收到的圖片自動下載並顯示', await waitFor(() => js(`!!document.querySelector('.files img')`)));
  check('收到的檔案顯示檔名和開啟按鈕', await waitFor(async () => (await text()).includes('報告.txt')));
  // 傳檔案
  await js(`window.xiaozhuo.call('chat:send', ${JSON.stringify(pr.id)}, { text: '附件測試', files: [{ path: ${JSON.stringify(doc)}, name: '報告.txt', kind: 'file' }] })`);
  check('傳檔案給小桌（電腦收到附件）', await waitFor(async () => phone.messages.some((m) => m.from === 'me' && m.files?.[0]?.name === '報告.txt')));
  // 空檔：貼上就擋、送出也擋；真的漏進去要顯示「沒送出」，不能說成在等網路
  const empty = path.join(app.getPath('userData'), 'empty.png');
  fs.writeFileSync(empty, '');
  const call = (ch, ...a) => js(`window.xiaozhuo.call(${[ch, ...a].map((x) => JSON.stringify(x)).join(', ')})`);
  const st = await js(`window.xiaozhuo.call('chat:stash', { name: 'image.png', data: new Uint8Array(0), kind: 'image' })`);
  check('貼上空的圖片會被擋下並說明', !st.ok && st.error.includes('是空的'));
  const se = await call('chat:send', pr.id, { text: '空檔測試', files: [{ path: empty, name: 'empty.png', kind: 'image' }] });
  check('送出空檔會被擋下並說明', !se.ok && se.error.includes('是空的'));
  computers.get(pr.id).send('漏進來的空檔', [{ path: empty, name: 'empty.png', kind: 'image' }]);
  check('空檔顯示沒送出，不會說在等網路', await waitFor(async () => { const x = await text(); return x.includes('沒送出：「empty.png」是空的') && !x.includes('會自動重送'); }));
  await click('[data-pend="discard"]');
  // 真的連不上：說原因、會自動重送，也能按不送了
  const c0 = computers.get(pr.id), good = c0.api.base;
  c0.api.base = 'http://127.0.0.1:9';
  c0.send('斷線測試', []);
  check('連不上時說明原因並等著重送', await waitFor(async () => /還沒送到小桌（.+），會自動重送/.test(await text())));
  c0.api.base = good;
  check('連線恢復後自動重送成功', await waitFor(() => phone.messages.some((m) => m.text === '斷線測試'), 12000));
  await sleep(500);
  check('狀態列：前台在忙時講正在處理什麼、第幾步、幾分鐘、排隊幾則', await waitFor(async () => /小桌正在處理：幫我在 NAS 裝 Synology Drive（第 23 步，已 12 分鐘），另有 1 則訊息排隊中/.test(await text())));
  await shot('1-對話');

  // ── 對話裡的帳密表單卡片 ──
  const U = 'fake-user-' + Math.random().toString(36).slice(2, 10), P = 'Fk!pw-' + Math.random().toString(36).slice(2, 12), HALF = 'half-' + Math.random().toString(36).slice(2, 10);
  const card = (id) => `#credCards [data-cred-id="${id}"]`;
  const done = (id) => `#msgList [data-cred-done="${id}"]`;
  const has = (sel) => js(`document.querySelectorAll(${JSON.stringify(sel)}).length`);
  const typeIn = async (sel, v) => { win.webContents.focus(); await js(`document.querySelector(${JSON.stringify(sel)}).focus()`); await win.webContents.insertText(v); };
  await js(`document.querySelector('#msgs').scrollTop = 1e9`); await sleep(200);
  const id1 = await ask({ name: 'SYNOLOGY_NAS', service: 'Synology NAS', reason: '要登入 NAS 看備份', third_party: ['google'] });
  check('小桌要帳密：對話最下面馬上出現一張卡片', await waitFor(async () => (await has(card(id1))) === 1, 3000));
  const ct = await js(`document.querySelector(${JSON.stringify(card(id1))}).innerText`);
  check('卡片有服務、原因、狀態文字、欄位、第三方登入、送出、這次不要', ['Synology NAS', '要登入 NAS 看備份', '等你填帳密', '帳號', '密碼', '用 Google 登入', '送出', '這次不要'].every((x) => ct.includes(x)));
  check('卡片在所有訊息下面，而且看得到', await js(`(() => { const c = document.querySelector(${JSON.stringify(card(id1))}).getBoundingClientRect(), m = [...document.querySelectorAll('#msgList .msg')].pop().getBoundingClientRect(), b = document.querySelector('#msgs').getBoundingClientRect(); return c.top >= m.bottom - 1 && c.bottom <= b.bottom + 1; })()`));
  await typeIn(card(id1) + ' [data-key="username"]', HALF);
  await typeIn(card(id1) + ' [data-key="password"]', P);
  await sleep(300);
  if (win.isContentProtected) check('卡片有內容時視窗不給截圖', win.isContentProtected());
  check('密碼遮住；按眼睛才看得到，再按遮回去', await js(`(() => { const f = document.querySelector(${JSON.stringify(card(id1))}), i = f.querySelector('[data-key=password]'), b = f.querySelector('[data-eye]'); const a = i.type; b.click(); const c = i.type, t = b.innerText; b.click(); return a === 'password' && c === 'text' && t.includes('隱藏') && i.type === 'password'; })()`));
  check('不能從卡片拷貝', await js(`(() => { const i = document.querySelector(${JSON.stringify(card(id1) + ' [data-key="username"]')}); const e = new ClipboardEvent('copy', { bubbles: true, cancelable: true }); i.dispatchEvent(e); return e.defaultPrevented; })()`));
  await shot('5-帳密卡片');
  await js(`document.querySelector(${JSON.stringify(card(id1) + ' [data-key="password"]')}).focus()`);
  phone.post({ from: 'xiaozhuo', text: '填表單時進來的新訊息' });
  check('新訊息進來：填到一半的字和游標都還在，卡片還在最下面', await waitFor(async () => (await text()).includes('填表單時進來的新訊息')) && await js(`document.activeElement?.dataset.key === 'password' && document.activeElement.value === ${JSON.stringify(P)}`));
  // 電腦重開（金鑰換新）、斷線重連
  const port = phone.port;
  creds.stop(); phone.stop();
  check('斷線時卡片還在', await waitFor(async () => (await text()).includes('離線')) && (await has(card(id1))) === 1);
  await click(card(id1) + ' [type=submit]');
  check('斷線時送出：說沒送出去，內容還在', await waitFor(async () => (await text()).includes('沒送出去')) && await js(`document.querySelector(${JSON.stringify(card(id1) + ' [data-key="password"]')}).value === ${JSON.stringify(P)}`));
  await boot(port);
  const v0 = computers.get(pr.id); v0.reconnectNow();
  check('重連後只有一張，不重複', await waitFor(async () => v0.conn === 'online') && (await sleep(800), (await has('#credCards .credcard')) === 1));
  await click('[data-tab="hosts"]'); await sleep(300); await click('[data-tab="chat"]'); await sleep(600);
  check('切換分頁回來卡片還在、只有一張，填到一半的已清掉', (await has(card(id1))) === 1 && await js(`[...document.querySelectorAll('#credCards input')].every((i) => i.value === '')`));
  await click('[data-tab="hosts"]'); await sleep(300);
  win.webContents.send('go', { tab: 'chat', computer: pr.id, cred: id1 });
  check('點通知：打開對話、捲到卡片、游標在第一個欄位', await waitFor(() => js(`document.activeElement?.dataset.key === 'username' && !!document.activeElement.closest(${JSON.stringify(card(id1))})`)));
  await typeIn(card(id1) + ' [data-key="username"]', U);
  await typeIn(card(id1) + ' [data-key="password"]', P);
  await click(card(id1) + ' [type=submit]');
  check('送出後變成「已加密存好」，沒有輸入框', await waitFor(async () => (await has(done(id1))) === 1 && (await has(card(id1))) === 0) && await js(`(() => { const e = document.querySelector(${JSON.stringify(done(id1))}); return e.innerText.includes('已加密存好') && !e.querySelector('input'); })()`));
  check('電腦真的存好了，值正確', (await creds.vault.reveal('SYNOLOGY_NAS', 'username')) === U && (await creds.vault.reveal('SYNOLOGY_NAS', 'password')) === P);
  check('通知小桌接著做，話裡沒有值', told.length === 1 && told[0].result.action === 'saved' && !JSON.stringify(told).includes(P) && !JSON.stringify(told).includes(U));
  await sleep(300);
  if (win.isContentProtected) check('送出後恢復可以截圖', !win.isContentProtected());
  // 這次不要、第三方、在別處填、逾時
  const id2 = await ask({ name: 'NO_THANKS', service: '不要的網站' });
  await waitFor(async () => (await has(card(id2))) === 1);
  await click(card(id2) + ' [data-no]');
  check('這次不要：卡片顯示狀態', await waitFor(() => js(`!!document.querySelector(${JSON.stringify(done(id2))})?.innerText.includes('這次不要')`)));
  const id3 = await ask({ name: 'WITH_GOOGLE', service: 'Google 網站', third_party: ['google'] });
  await waitFor(async () => (await has(card(id3))) === 1);
  await click(card(id3) + ' [data-tp]');
  check('第三方登入：卡片顯示改用 Google 登入', await waitFor(() => js(`!!document.querySelector(${JSON.stringify(done(id3))})?.innerText.includes('改用 Google 登入')`)));
  const id4 = await ask({ name: 'ELSEWHERE', service: '別處填的' });
  await waitFor(async () => (await has(card(id4))) === 1);
  await typeIn(card(id4) + ' [data-key="username"]', HALF);
  await creds.requests.answer(id4, { action: 'save', values: { password: P }, via: 'phone', device: '測試 iPhone' });
  check('在別處填好：卡片同步變成已存好，寫在哪一台', await waitFor(() => js(`(() => { const t = document.querySelector(${JSON.stringify(done(id4))})?.innerText || ''; return t.includes('已加密存好') && t.includes('測試 iPhone'); })()`)));
  const id5 = await ask({ name: 'TOO_LATE', service: '逾時的' });
  await waitFor(async () => (await has(card(id5))) === 1);
  creds.requests.get(id5).at -= 25 * 3600e3; creds.requests.list();
  check('逾時：卡片顯示逾時', await waitFor(() => js(`!!document.querySelector(${JSON.stringify(done(id5))})?.innerText.includes('逾時，沒有填')`)));
  await js(`document.querySelector('#msgs').scrollTop = 1e9`);
  await sleep(300);
  await shot('5-帳密卡片狀態');
  const id6 = await ask({ name: 'STILL_OPEN', service: '還沒填的網站' });
  check('新的一張只有一張', await waitFor(async () => (await has(card(id6))) === 1 && (await has('#credCards .credcard')) === 1));

  await click('[data-tab="tasks"]');
  await sleep(600);
  const tt = await text();
  check('背景工作清單：進行中、完成、沒有完成都有文字', tt.includes('整理本週報表') && tt.includes('進行中') && tt.includes('完成') && tt.includes('沒有完成'));
  check('另一台主機的狀態', tt.includes('另一台（Mac）在線上'));
  check('前台最近幾步和排隊訊息', tt.includes('最近幾步') && tt.includes('點開套件中心') && tt.includes('今天下午幾點開會'));
  await click('[data-task="t7"]');
  check('點進去看到交代的內容和步驟', await waitFor(async () => (await text()).includes('把本週的報表整理好')));
  await shot('2-背景工作');

  await click('[data-tab="reviews"]');
  await sleep(600);
  const rt = await text();
  check('待驗收：主題資料夾和狀態文字', rt.includes('範例專案') && rt.includes('待驗收') && rt.includes('要你決定') && rt.includes('修改中'));
  check('整個資料夾通過的按鈕', rt.includes('整個資料夾通過（2 件）'));
  await click('[data-review="r1"]');
  check('點進去看到摘要、檔案、網址、commit、留言', await waitFor(async () => { const x = await text(); return x.includes('shop.png') && x.includes('abc1234') && x.includes('價格字再大一點') && x.includes('通過'); }));
  await shot('3-待驗收');
  // 長按多選（不按通過）
  await js(`(() => { const el = document.querySelector('[data-review="r2"]'); el.dispatchEvent(new PointerEvent('pointerdown', { bubbles: true, button: 0 })); })()`);
  await sleep(800);
  await js(`(() => { const el = document.querySelector('[data-review="r2"]'); el.dispatchEvent(new PointerEvent('pointerup', { bubbles: true })); })()`);
  check('長按進入多選，已選 1 件', await waitFor(async () => (await text()).includes('已選 1 件')));
  await click('[data-review="r1"]');
  await sleep(300);
  check('再點一件變成已選 2 件', (await text()).includes('通過這 2 件'));
  await click('[data-review="r3"]');
  await sleep(300);
  check('要你決定的不能一次通過', (await text()).includes('已選 2 件'));
  await shot('4-待驗收多選');

  await click('[data-tab="todo"]');
  await sleep(600);
  const td = await text();
  check('待辦事項：帳密只剩一行提示（沒有表單），需要你決定、待辦都在', td.includes('要你填帳密・1 張，到對話裡填') && !td.includes('Synology NAS') && !(await js(`!!document.querySelector('#view form, #view input')`)) && td.includes('需要你決定') && td.includes('推送 xiaozhuo-desktop') && td.includes('申請網域名稱'));
  check('建議和進度', td.includes('建議：我先幫你填好表單草稿') && td.includes('進度：查好申請網址了'));
  await shot('6-待辦事項');

  await click('#credHint');
  check('點那行提示：跳到對話的卡片', await waitFor(() => js(`!!document.activeElement?.closest(${JSON.stringify(card(id6))})`)));
  await click('[data-tab="hosts"]');
  await sleep(600);
  const ht = await text();
  check('主機狀態：異常和正常都有文字', ht.includes('異常') && ht.includes('正常') && ht.includes('主機現在給備份用'));
  await shot('7-主機狀態');
  await click('[data-tab="settings"]');
  await sleep(600);
  check('設定頁：配對過的電腦和三種配對方式', (await text()).includes('掃描螢幕上的 QR code'));
  await shot('8-設定');

  // 外洩檢查：桌面版資料夾（含 localStorage、快取、訊息）、假小桌的資料夾、紀錄、訊息、交給大腦的話、剪貼簿
  await win.webContents.session.flushStorageData(); await sleep(1500);
  const hits = [];
  let control = 0;                 // 對照組：一般訊息應該找得到，證明真的有掃到內容
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const f = path.join(d, e.name); if (e.isDirectory()) { walk(f); continue; } let b; try { b = fs.readFileSync(f); } catch { continue; } if (b.includes(Buffer.from('填表單時進來的新訊息'))) control++; for (const v of [U, P, HALF]) if (b.includes(Buffer.from(v)) || b.includes(Buffer.from(v, 'utf16le')) || b.includes(Buffer.from(Buffer.from(v).toString('base64').slice(0, -4)))) hits.push(f); } };
  walk(app.getPath('userData'));
  check('外洩檢查的對照組：一般訊息在兩邊的檔案都找得到', control >= 2);
  const mem = JSON.stringify([srvLog, told, notes, phone.messages, computers.get(pr.id).view(), computers.get(pr.id).messages, require('electron').clipboard.readText()]);
  for (const v of [U, P, HALF]) if (mem.includes(v)) hits.push('記憶體裡的紀錄或訊息');
  check('外洩檢查：所有檔案、紀錄、訊息、剪貼簿都找不到測試值' + (hits.length ? '：' + hits.join('、') : ''), !hits.length);
  check('表單沒有變成聊天訊息', !phone.messages.some((m) => /SYNOLOGY_NAS|STILL_OPEN/.test(JSON.stringify(m))));

  const bad = results.filter((r) => !r[1]);
  console.log(`\n${results.length - bad.length}/${results.length} 通過；截圖在 ${shots}`);
  fs.writeFileSync(path.join(shots, 'result.txt'), results.map(([n, ok]) => (ok ? '通過 ' : '失敗 ') + n).join('\n'));
  log('自我測試', `${results.length - bad.length}/${results.length}`);
  creds.stop(); phone.stop?.();
  app.exit(bad.length ? 1 : 0);
}

module.exports = { run };
