// 背景操作（不動使用者的滑鼠）的自動測試：不點任何東西。實際點擊、輸入的測試在 scripts/background-control-test.mjs。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { VK, globalKeys, parseWins, windowChanged } from '../window-check.mjs';
import { toolList } from '../brain.mjs';
import { ApiBrain } from '../api-brain.mjs';
import { DEFAULTS } from '../config.mjs';

const mk = (cfg, assist, o) => new ApiBrain(cfg, assist, { target: { provider: 'test', model: 'm', name: 'Test' }, ...o });

const HERE = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
let n = 0;
const t = async (name, fn) => { await fn(); n++; console.log('通過  ' + name); };
const w = (hwnd, l, tt, r, b, title = 'x', pid = 1) => ({ hwnd, pid, l, t: tt, r, b, title });
const p = { x: 50, y: 50 };
const A = w(1, 0, 0, 100, 100, '收件匣 (3)'), B = w(2, 0, 0, 100, 100, '別的'), far = w(3, 200, 200, 300, 300);
const s = (...list) => ({ fg: list[0]?.hwnd, list });

await t('視窗清單解析（標題可以有中文、逗號、分號）', () => {
  const r = parseWins(`OK 7;7,42,-5,0,100,200,${Buffer.from('甲,乙;丙').toString('base64')};8,43,0,0,1,1,`);
  assert.equal(r.fg, 7);
  assert.deepEqual(r.list[0], { hwnd: 7, pid: 42, l: -5, t: 0, r: 100, b: 200, title: '甲,乙;丙' });
  assert.equal(r.list.length, 2);
});
await t('視窗沒變可以動手；別處的視窗、未讀數、轉圈圈符號變了不算', () => {
  assert.equal(windowChanged(p, 1, s(A, B), s(A, B)), '');
  assert.equal(windowChanged(p, 1, s(A), s(far, A)), '');
  assert.equal(windowChanged(p, 1, s(A), s({ ...A, title: '⠋ 收件匣 (12)' })), '');
});
await t('換掉、蓋住、移動、換分頁、關掉都不動手', () => {
  assert.match(windowChanged(p, 2, s(A), s(B, A)), /另一個視窗/);
  assert.match(windowChanged(p, 2, s(A, B), s(B, A)), /換掉/);
  assert.match(windowChanged(p, 2, s(A, B), s(B)), /換掉/);
  assert.match(windowChanged(p, 1, s(A), s({ ...A, l: 10 })), /移動/);
  assert.match(windowChanged(p, 1, s(A), s({ ...A, title: '寄件備份' })), /標題/);
  assert.match(windowChanged(p, 1, s(A), s()), /沒有視窗/);
  assert.match(windowChanged(p, 0, s(A), s(A)), /沒有視窗/);
});
await t('系統快捷鍵認得出來', () => {
  assert.ok(globalKeys([VK.win])); assert.ok(globalKeys([VK.alt, VK.tab])); assert.ok(globalKeys([VK.ctrl, VK.esc])); assert.ok(globalKeys([VK.printscreen]));
  assert.ok(!globalKeys([VK.ctrl, 83])); assert.ok(!globalKeys([VK.enter])); assert.ok(!globalKeys([VK.tab])); assert.ok(!globalKeys([VK.esc]));
});
await t('工具名稱、參數不變；回傳寫明有沒有用實體滑鼠，還是附新截圖', async () => {
  const b = mk({ ...DEFAULTS });
  let cleared = 0;
  b.control = { last: { index: 1 }, look: async () => ({ total: 1, shots: [{ index: 1, width: 10, height: 10, jpeg: 'QUJD' }] }), click: async () => '這次用了實體滑鼠，因為測試', clearTarget: () => { cleared++; } };
  const list = toolList(b, (name, desc, schema, handler) => ({ name, schema, handler }));
  const get = (x) => list.find((v) => v.name === x);
  assert.deepEqual(['mouse_click', 'mouse_drag', 'mouse_scroll', 'type_text', 'press_keys'].map((x) => Object.keys(get(x).schema)),
    [['x', 'y', 'button', 'double'], ['x', 'y', 'to_x', 'to_y'], ['x', 'y', 'direction', 'amount'], ['text'], ['keys']]);
  const r = await get('mouse_click').handler({ x: 1, y: 1 });
  assert.match(r.content[0].text, /實體滑鼠/);
  assert.ok(r.content.some((c) => c.type === 'image'));
});
await t('小桌游標靠形狀和文字辨識，點得穿、不搶焦點、不進截圖', () => {
  const src = fs.readFileSync(path.join(HERE, 'pointer.mjs'), 'utf8');
  for (const k of ['focusable: false', 'setIgnoreMouseEvents(true)', 'setContentProtection(true)', 'showInactive()']) assert.ok(src.includes(k), k);
  assert.match(fs.readFileSync(path.join(HERE, 'web', 'pointer.html'), 'utf8'), /小桌<\/div>/);
});
if (process.platform === 'win32') await t('小幫手能啟動；沒有目標時不輸入，錯誤訊息不帶內容', async () => {
  const h = spawn('powershell', ['-NoProfile', '-NoLogo', '-ExecutionPolicy', 'Bypass', '-File', path.join(HERE, 'input-helper.ps1')], { stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true });
  let buf = ''; h.stdout.setEncoding('utf8'); h.stdout.on('data', (d) => { buf += d; });
  const secret = Buffer.from('Fake-Pw!7', 'utf16le').toString('base64');
  h.stdin.end(['pos', 'wins', 'idle', 'bfocus', `bsecret ${secret} 1`, `btext ${secret}`, 'bkey 13', 'pos', ''].join('\n'));
  await new Promise((r) => h.on('exit', r));
  const o = buf.split(/\r?\n/).filter(Boolean);
  assert.equal(o[0], 'READY');
  assert.match(o[1], /^OK -?\d+ -?\d+$/);
  assert.ok(parseWins(o[2]).list.length > 0);
  assert.match(o[3], /^OK \d+$/);
  assert.equal(o[4], 'OK 0 0 none');
  for (const i of [5, 6, 7]) assert.match(o[i], /^ERR /);
  assert.ok(!buf.includes('Fake-Pw') && !buf.includes(secret));
});
console.log(`\n${n} 項背景操作測試全部通過`);