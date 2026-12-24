// 聆聽規則的測試（npm run listentest）：先跑不用 Electron 的規則，再開 Electron 跑整條流程（test/listenflow.mjs）。
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import vm from 'node:vm';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { WakeStats, isOwnWake, mayBarge, maySide, wakeWhileSpeaking, ListenGuard, SOURCES, TUNE, canTakeMessage, mayFollowUp, speechCap, stuck, wakeLevel, HEAR_MS, SPEAK_MS } from '../listen.mjs';
import { MicWatch } from '../mic-watch.mjs';

const HERE = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
let passed = 0;
const t = async (name, fn) => { await fn(); passed++; console.log('通過  ' + name); };

await t('接話時段：只有語音對話之後才開；通話中、叫他待機、設成 0 都不開', () => {
  assert.equal(mayFollowUp({ voice: true, seconds: 8 }), true);
  for (const o of [{ voice: false, seconds: 8 }, { voice: true, seconds: 8, inCall: true }, { voice: true, seconds: 8, standby: true }, { voice: true, seconds: 0 }, {}]) assert.equal(mayFollowUp(o), false);
});
await t('最多聽多久：快捷鍵照設定，其他比較短，通話中更短', () => {
  assert.equal(speechCap('hotkey', 180), 180);
  assert.equal(speechCap('wake', 180), 90);
  assert.equal(speechCap('followup', 180), 45);
  assert.equal(speechCap('followup', 20), 20);
  assert.equal(speechCap('hotkey', 9999), 300);
  assert.equal(speechCap('hotkey', 180, true), 45);
});
await t('喚醒門檻：通話中不會比平常低', () => {
  assert.equal(wakeLevel({ wakeThreshold: 0.5, wakeThresholdInCall: 0.7 }, false), 0.5);
  assert.equal(wakeLevel({ wakeThreshold: 0.5, wakeThresholdInCall: 0.7 }, true), 0.7);
  assert.equal(wakeLevel({ wakeThreshold: 0.8, wakeThresholdInCall: 0.7 }, true), 0.8);
});
await t('插話、背景工作中的收音：只有語音對話那一輪；其他都不收', () => {
  const voice = { state: 'speaking', voice: true };
  assert.equal(mayBarge(voice), true);
  assert.equal(mayBarge({ ...voice, state: 'thinking' }), true);
  for (const o of [{ voice: false }, { state: 'idle' }, { state: 'listening' }, { confirm: {} }, { lineTurn: {} }, { enrolling: {} }, { inCall: true }]) assert.equal(mayBarge({ ...voice, ...o }), false);
  const side = { enabled: true, state: 'idle', running: 1, voiceOn: true };
  assert.equal(maySide(side), true);
  for (const o of [{ enabled: undefined }, { enabled: false }, { running: 0 }, { state: 'thinking' }, { inCall: true }]) assert.equal(maySide({ ...side, ...o }), false);
  assert.equal(wakeWhileSpeaking({ state: 'speaking', voice: false }), true);
  for (const o of [{ voice: true }, { state: 'thinking' }, { confirm: {} }, { enrolling: {} }]) assert.equal(wakeWhileSpeaking({ state: 'speaking', voice: false, ...o }), false);
});
await t('喇叭繞回來的小桌不算喊他；過一下就恢復', () => {
  assert.equal(isOwnWake({ text: '喊 Hey Jarvis 就好', end: 0 }, 9e9), true);
  assert.equal(isOwnWake({ text: '喊 Hey Jarvis 就好', end: 1000 }, 3000), true);
  assert.equal(isOwnWake({ text: '喊 Hey Jarvis 就好', end: 1000 }, 3600), false);
  assert.equal(isOwnWake({ text: '下午開會', end: 0 }), false);
  assert.equal(isOwnWake(null), false);
});
await t('喚醒詞統計：只有時間、次數、分數', () => {
  const out = []; const w = new WakeStats({ everyMs: 1000, log: (s) => out.push(s) });
  w.score(0.4, 0.5); w.score(0.6, 0.5); w.heard(600); assert.equal(out.length, 0); w.heard(600);
  assert.match(out[0], /過門檻 1 次，0\.35 以上 2 次，最高 0\.60/); assert.equal(w.ms, 0);
});
await t('進出聆聽的紀錄：來源、秒數、原因；時限用時鐘算', () => {
  let now = 0; const out = [];
  const g = new ListenGuard({ now: () => now, log: (s) => out.push(s) });
  g.enter('followup', { waitMs: 8000, capMs: 45000 });
  now = 8000 + 45000 + TUNE.graceMs - 1; assert.equal(g.overdue(), false);
  now += 1; assert.equal(g.overdue(), true);
  g.leave('測試');
  assert.match(out[0], /開始（語音對話後的接話時段.*53 秒/);
  assert.match(out[1], /結束（測試；聽了 61\.0 秒/);
  assert.equal(g.leave('再一次'), null);
  assert.deepEqual(Object.keys(SOURCES), ['wake', 'hotkey', 'followup', 'confirm', 'enroll', 'barge']);
});
await t('看門狗：真的在做事就不管，沒事卻停住才復原', () => {
  const base = { state: 'thinking', sinceMs: HEAR_MS, turnDone: true };
  assert.equal(stuck(base).what, 'thinking');
  assert.equal(stuck({ ...base, sinceMs: 1000 }), null);
  for (const k of ['brainBusy', 'lineTurn', 'waiting']) assert.equal(stuck({ ...base, [k]: true }), null);
  assert.equal(stuck({ ...base, turnDone: false }), null);
  assert.equal(stuck({ state: 'speaking', sinceMs: SPEAK_MS, turnDone: true }).what, 'speaking');
  assert.equal(stuck({ state: 'listening', listenOverdue: true, turnDone: false, brainBusy: true }).what, 'listening');
  assert.equal(stuck({ state: 'listening', sinceMs: 1e9 }), null);
  assert.equal(stuck({ state: 'idle', sinceMs: 1e9, turnDone: true }), null);
});
await t('手機訊息能不能處理：只看大腦有沒有空', () => {
  assert.equal(canTakeMessage({ turnDone: true, brainBusy: false }), true);
  for (const k of ['brainBusy', 'lineTurn', 'holding']) assert.equal(canTakeMessage({ turnDone: true, [k]: true }), false);
  assert.equal(canTakeMessage({ turnDone: false }), false);
});
await t('通話偵測：別的程式用麥克風才算，自己和不算的程式除外，放開一陣子才算結束', async () => {
  const seen = [];
  const m = new MicWatch({ here: HERE, ownPids: () => [10], ignore: ['obs64.exe'], holdMs: 40 });
  m.on('change', (v) => seen.push(v));
  m.feed('[{"pid":10,"name":"chrome"},{"pid":11,"name":"electron"},{"pid":12,"name":"obs64"}]');
  assert.equal(m.inCall, false);
  m.feed('[{"pid":10,"name":"x"},{"pid":20,"name":"chrome"}]'); assert.equal(m.inCall, true);
  m.feed('[]'); m.feed('[{"pid":20,"name":"chrome"}]');
  await new Promise((r) => setTimeout(r, 80)); assert.equal(m.inCall, true);
  m.feed('[]'); await new Promise((r) => setTimeout(r, 80)); assert.equal(m.inCall, false);
  m.feed('壞掉的一行'); assert.deepEqual(seen, [true, false]);
  assert.equal(new MicWatch({ here: HERE, platform: 'darwin', start: () => assert.fail('Mac 不該開') }).start().inCall, false);
  let n = 0;
  const w = new MicWatch({ here: HERE, platform: 'win32', start: () => { n++; const p = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), kill() {} }); setImmediate(() => { p.stdout.emit('data', '[{"pid":20,"name":"chr'); p.stdout.emit('data', 'ome"}]\r\n'); p.emit('exit', 1); }); return p; } });
  w.start(); await new Promise((r) => setTimeout(r, 30));
  assert.equal(n, 1); assert.ok(w.timer, '會再試'); w.stop();
});
await t('環境底噪：一直有的聲音算底噪，講話不算', () => {
  const box = {}; vm.createContext(box); vm.runInContext(fs.readFileSync(path.join(HERE, 'web', 'vad.js'), 'utf8'), box);
  const F = box.XiaoZhuoVad.NoiseFloor;
  const fan = new F(); for (let i = 0; i < 200; i++) fan.feed(32, 0.012 + (i % 3) * 0.0005);
  assert.ok(fan.value() * 3.5 > 0.03, '冷氣聲不會一直被當成有人說話');
  const talk = new F(); for (let i = 0; i < 200; i++) talk.feed(32, i % 40 < 32 ? 0.1 : 0.001);
  assert.ok(talk.value() <= 0.001);
  const loud = new F(); for (let i = 0; i < 200; i++) loud.feed(32, 0.3);
  assert.ok(loud.value() * 3.5 < 0.06, '再吵也有上限');
});
await t('畫面端和主程式的頻道都有放行（少一個，那個功能就默默失效）', () => {
  const pre = fs.readFileSync(path.join(HERE, 'preload.cjs'), 'utf8'), web = fs.readFileSync(path.join(HERE, 'web', 'app.js'), 'utf8');
  const list = (n) => pre.match(new RegExp(`const ${n} = \\[([^\\]]*)\\]`))[1];
  for (const [, ch] of web.matchAll(/window\.xiaozhuo\.on\('([\w-]+)'/g)) assert.ok(list('IN').includes(`'${ch}'`), 'IN 少了 ' + ch);
  // barge-start 刻意不放行：從來沒有生效過，打開會改變插話的行為
  for (const [, ch] of web.matchAll(/window\.xiaozhuo\.send\('([\w-]+)'/g)) if (ch !== 'barge-start') assert.ok(list('OUT').includes(`'${ch}'`), 'OUT 少了 ' + ch);
});
console.log(`聆聽規則：${passed} 項通過`);

// 沒有停頓的說話聲：音高、音量一直變的母音（真的說話聲才不會被瀏覽器的降噪濾掉）
const rate = 48000, n = rate * 12, wav = Buffer.alloc(44 + n * 2);
wav.write('RIFF', 0); wav.writeUInt32LE(36 + n * 2, 4); wav.write('WAVEfmt ', 8); wav.writeUInt32LE(16, 16); wav.writeUInt16LE(1, 20); wav.writeUInt16LE(1, 22);
wav.writeUInt32LE(rate, 24); wav.writeUInt32LE(rate * 2, 28); wav.writeUInt16LE(2, 32); wav.writeUInt16LE(16, 34); wav.write('data', 36); wav.writeUInt32LE(n * 2, 40);
let ph = 0;
for (let i = 0; i < n; i++) {
  const s = i / rate, f0 = 150 + 45 * Math.sin(s * 5.1) + 25 * Math.sin(s * 13.7), f1 = 500 + 280 * Math.sin(s * 9.3), f2 = 1500 + 600 * Math.sin(s * 7.1);
  ph += (2 * Math.PI * f0) / rate;
  let v = 0; for (let h = 1; h < 22; h++) { const f = h * f0; v += (Math.exp(-(((f - f1) / 160) ** 2)) + 0.6 * Math.exp(-(((f - f2) / 220) ** 2)) + 0.03) * Math.sin(h * ph); }
  wav.writeInt16LE(Math.max(-32000, Math.min(32000, v * 6500 * (0.75 + 0.25 * Math.sin(s * 21)))), 44 + i * 2);
}
const file = path.join(os.tmpdir(), `xiaozhuo-listen-${process.pid}.wav`);
fs.writeFileSync(file, wav);
const env = { ...process.env, LISTEN_WAV: file };
delete env.ELECTRON_RUN_AS_NODE;
// 完整流程要用到喚醒詞模型和一段喊「Hey Jarvis」的錄音（16 kHz、單聲道、16 位元 PCM）。兩個都不附在 repo 裡，沒有就只跑上面的規則。
if (!process.env.LISTEN_MODELS || !fs.existsSync(path.join(HERE, 'test', 'hey-jarvis.pcm'))) {
  fs.rmSync(file, { force: true });
  console.log(`聆聽規則 ${passed} 項全部通過（沒有喚醒詞模型和錄音，略過完整流程）`);
  process.exit(0);
}
const p = spawn(createRequire(import.meta.url)('electron'), [HERE, '--listen-test'], { env, stdio: 'inherit', windowsHide: true });
p.on('exit', (code) => { fs.rmSync(file, { force: true }); process.exit(code ?? 1); });
