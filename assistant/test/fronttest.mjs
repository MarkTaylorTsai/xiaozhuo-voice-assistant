// 前台狀態（node test/fronttest.mjs）：手機狀態列的前台資訊、「收到」自動回覆、一輪太久時把排隊訊息插給大腦、先回覆排隊訊息。
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { FrontTracker, frontStepLabel } from '../front.mjs';
import { taskBoard, watchTasks } from '../phone-tasks.mjs';
import { Tasks } from '../tasks.mjs';
import { toolList } from '../brain.mjs';
import { ApiBrain } from '../api-brain.mjs';

const mk = (cfg, assist, o) => new ApiBrain(cfg, assist, { target: { provider: 'test', model: 'm', name: 'Test' }, ...o });

let passed = 0;
const t = async (name, fn) => { await fn(); passed++; console.log('通過  ' + name); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let clock = 1_000_000_000;
const now = () => clock;
const MIN = 60000;

function setup(opts = {}) {
  const queue = [];
  let busy = true;
  const f = new FrontTracker({ queue: () => queue, busy: () => busy, now, cfg: opts.cfg });
  return { f, queue, setBusy: (v) => { busy = v; } };
}
const msg = (text, ago = 0, user = 'phone:abc') => ({ userId: user, text, at: clock - ago });

await t('步驟的中文說明：滑鼠鍵盤、看螢幕都算操作畫面', async () => {
  assert.equal(frontStepLabel('mcp__xiaozhuo__mouse_click', { x: 1, y: 2 }), '操作畫面');
  assert.equal(frontStepLabel('mcp__xiaozhuo__look_at_screen'), '操作畫面');
  assert.equal(frontStepLabel('Bash', { description: '在 NAS 上安裝雲端同步套件' }), '執行指令：在 NAS 上安裝雲端同步套件');
  assert.equal(frontStepLabel('mcp__xiaozhuo__start_background_task', { title: '整理會議記錄' }), '交給背景：整理會議記錄');
});

await t('閒著：busy false，沒有排隊就沒有狀態文字', async () => {
  const { f } = setup();
  const s = f.snapshot();
  assert.equal(s.busy, false);
  assert.equal(s.queued, 0);
  assert.equal(s.statusText, '');
});

await t('忙著：觸發的訊息、第幾步、幾分鐘、最近幾步、排隊幾則', async () => {
  const { f, queue } = setup();
  f.begin({ text: '幫我在 NAS 裝 Synology Drive', source: 'phone' });
  clock += 12 * MIN;
  for (let i = 0; i < 23; i++) f.step('mcp__xiaozhuo__mouse_click', {});
  f.say('好，我先點開套件中心。接著找 Synology Drive');
  queue.push(msg('今天的會議幾點？', 2 * MIN));
  const s = f.snapshot();
  assert.equal(s.busy, true);
  assert.equal(s.steps, 23);
  assert.equal(s.minutes, 12);
  assert.equal(s.source, 'phone');
  assert.equal(s.sourceText, '手機 App');
  assert.equal(s.queued, 1);
  assert.equal(s.queue[0].from, '手機 App');
  assert.equal(s.recent.length, 10);
  assert.equal(s.label, '操作畫面：接著找 Synology Drive');
  assert.equal(s.statusText, '小桌正在處理：幫我在 NAS 裝 Synology Drive（第 23 步，已 12 分鐘），另有 1 則訊息排隊中');
});

await t('大腦其實已經停了（busy() 是 false）就不算忙', async () => {
  const { f, setBusy } = setup();
  f.begin({ text: '查天氣' });
  setBusy(false);
  assert.equal(f.snapshot().busy, false);
});

await t('「收到」自動回覆帶上手上在做什麼、做多久', async () => {
  const { f } = setup();
  f.begin({ text: '安裝 NAS 套件', source: 'voice' });
  clock += 12 * MIN;
  f.step('mcp__xiaozhuo__press_keys', { keys: 'enter' });
  const r = f.autoReply(2);
  assert.match(r, /^收到，我正在處理「安裝 NAS 套件」（目前在操作畫面，第 1 步，已 12 分鐘），做完馬上處理這則。/);
  assert.match(r, /背景還有 2 件工作在跑/);
  f.end();
  assert.equal(f.autoReply(0), '收到，我馬上處理這則。');
});

await t('還沒做太久不插話；10 分鐘或 25 步之後，有排隊訊息才插', async () => {
  const { f, queue } = setup();
  f.begin({ text: '安裝 NAS 套件' });
  queue.push(msg('今天幾點開會？', 0));
  for (let i = 0; i < 10; i++) f.step('mcp__xiaozhuo__mouse_click', {});
  clock += 5 * MIN;
  assert.equal(f.interjection(), '', '5 分鐘 10 步：還不插');
  clock += 5 * MIN;
  const text = f.interjection();
  assert.match(text, /系統插話/);
  assert.match(text, /今天幾點開會/);
  assert.match(text, /reply_queued_messages/);
  assert.equal(f.interjection(), '', '同一批訊息插過就不再插');
  // 新訊息來了，但離上一次不到 5 分鐘、也不到 15 步：先不插
  queue.push(msg('順便查一下天氣', 0));
  clock += 1 * MIN;
  assert.equal(f.interjection(), '');
  clock += 4 * MIN;
  const again = f.interjection();
  assert.match(again, /順便查一下天氣/);
  assert.match(again, /之前提過/);
});

await t('25 步就算做很久（時間還沒到 10 分鐘）', async () => {
  const { f, queue } = setup();
  f.begin({ text: '整理檔案' });
  queue.push(msg('在嗎', 0));
  for (let i = 0; i < 25; i++) f.step('Read', {});
  assert.match(f.interjection(), /在嗎/);
});

await t('沒有排隊訊息、或設定關掉：不插話', async () => {
  const a = setup();
  a.f.begin({ text: 'x' });
  clock += 30 * MIN;
  assert.equal(a.f.interjection(), '');
  const b = setup({ cfg: { enabled: false } });
  b.f.begin({ text: 'x' });
  b.queue.push(msg('hi'));
  clock += 30 * MIN;
  assert.equal(b.f.interjection(), '');
});

await t('先回覆排隊訊息：只傳給看過的那幾則的人；handled 才拿掉', async () => {
  const { f, queue } = setup();
  f.begin({ text: '安裝 NAS 套件' });
  const a = msg('今天幾點開會？', 0, 'phone:me');
  queue.push(a);
  clock += 11 * MIN;
  assert.ok(f.interjection());
  const b = msg('新的一則', 0, 'Uline');
  queue.push(b);
  const sent = [];
  let r = await f.replyQueued('十點開會。', false, (m, text) => sent.push([m.userId, text]));
  assert.deepEqual(sent, [['phone:me', '十點開會。']]);
  assert.equal(queue.length, 2, '沒設 handled：還在排隊');
  assert.equal(a.replied, true);
  r = await f.replyQueued('十點開會。', true, (m, text) => sent.push([m.userId, text]));
  assert.equal(r.count, 1);
  assert.deepEqual(queue, [b], '看過的那則拿掉，新的一則留著');
  queue.length = 0;
  r = await f.replyQueued('x', true, () => assert.fail('不該傳'));
  assert.equal(r.count, 0);
});

await t('大腦重開前暫停時不插話；背景工作者沒有這個功能', async () => {
  const front = { interjection: () => '插話內容', reply: async () => '' };
  const b = mk({ cwd: process.cwd() }, null, { role: 'main', front });
  assert.equal(b.interjection(), '插話內容');
  b.pause();
  assert.equal(b.interjection(), '');
  const w = mk({ cwd: process.cwd() }, null, { role: 'worker', front });
  assert.equal(w.front, null);
  assert.equal(w.interjection(), '');
  assert.ok(toolList(mk({ cwd: process.cwd() }, null, { role: 'main', front }), (name) => ({ name })).some((x) => x.name === 'reply_queued_messages'));
  assert.ok(!toolList(w, (name) => ({ name })).some((x) => x.name === 'reply_queued_messages'));
});

await t('插話附在工具結果後面，工具照常執行', async () => {
  let n = 0;
  const front = { interjection: () => (++n === 1 ? '〔系統插話〕有 1 則訊息排隊' : ''), reply: async () => '' };
  const b = new ApiBrain({ cwd: process.cwd(), confirm: 'bypass' }, null, { role: 'main', front, target: { provider: 'test', model: 'm', name: 'Test', vision: false } });
  b.start();
  const out = await b.runTool({ id: 'c1', function: { name: 'press_keys', arguments: '{"keys":"enter"}' } });
  assert.match(out.text, /不能操作滑鼠鍵盤/);
  assert.match(out.text, /有 1 則訊息排隊/);
  const out2 = await b.runTool({ id: 'c2', function: { name: 'press_keys', arguments: '{"keys":"enter"}' } });
  assert.doesNotMatch(out2.text, /排隊/);
});

await t('手機清單：前台資訊和狀態列那句話', async () => {
  class FakeWorker extends EventEmitter { start() {} send() {} stop() {} async interrupt() {} }
  const tasks = new Tasks({ makeWorker: () => new FakeWorker() });
  const { f, queue, setBusy } = setup();
  const board = taskBoard({ tasks, name: 'Windows', front: () => f.snapshot() });
  setBusy(false);
  let l = board.list();
  assert.equal(l.front.busy, false);
  assert.equal(l.summary, '沒有進行中的工作');
  setBusy(true);
  f.begin({ text: '安裝 NAS 套件' });
  queue.push(msg('在嗎'));
  l = board.list();
  assert.equal(l.front.busy, true);
  assert.match(l.summary, /^小桌正在處理：安裝 NAS 套件/);
  assert.match(l.summary, /另有 1 則訊息排隊中/);
  const r = board.routes('GET', '/phone/front');
  assert.equal(r.code, 200);
  assert.equal(r.body.front.busy, true);
  f.end();
  l = board.list();
  assert.equal(l.summary, '1 則訊息準備處理');
  // 沒有給 front（舊的呼叫方式）：照舊，不多 front 欄位
  const old = taskBoard({ tasks, name: 'Windows' }).list();
  assert.equal(old.front, undefined);
  assert.equal(old.summary, '沒有進行中的工作');
});

await t('前台狀態變了會推給手機', async () => {
  class FakeWorker extends EventEmitter { start() {} send() {} stop() {} async interrupt() {} }
  const tasks = new Tasks({ makeWorker: () => new FakeWorker() });
  const { f } = setup();
  const board = taskBoard({ tasks, name: 'Windows', front: () => f.snapshot() });
  const got = [];
  const phone = { live: { size: 1 }, broadcast: (x) => got.push(x) };
  const w = watchTasks({ board, phone, tasks, front: f, wait: 20 });
  f.begin({ text: '安裝 NAS 套件' });
  await sleep(60);
  assert.equal(got.length, 1);
  assert.equal(got[0].type, 'tasks');
  assert.equal(got[0].front.busy, true);
  f.step('mcp__xiaozhuo__mouse_click', {});
  await sleep(60);
  assert.equal(got.length, 2);
  assert.equal(got[1].front.steps, 1);
  f.end();
  await sleep(60);
  assert.equal(got[2].front.busy, false);
  w.stop();
});

console.log(`\n前台狀態：${passed} 項全部通過`);
