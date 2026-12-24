// 聆聽和手機訊息的流程測試（npm run listentest，test/listentest.mjs 會開 Electron 來跑這個檔）。
// main.mjs 的流程、畫面端（web/app.js）、麥克風管線、喚醒詞模型都是真的；大腦、語音合成、語音辨識、手機連線是假的，不連網、不用用量。
// 麥克風：Chromium 的假裝置一直播一段沒有停頓的說話聲（模擬背景一直有人在講話），把音軌關成靜音就是安靜。
import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import { CAPS, TUNE } from '../listen.mjs';

export async function listenTest(T) {
  const { cfg, log, probe, page, emit, state } = T;
  const results = [];
  const only = process.env.LISTEN_ONLY ? new RegExp(process.env.LISTEN_ONLY) : null;
  const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
  const until = async (fn, ms) => { const end = Date.now() + ms; for (;;) { const v = fn(); if (v) return v; if (Date.now() > end) return null; await sleep(40); } };
  const check = (name, ok, more = '') => { results.push(!!ok); log(`${ok ? '通過' : '失敗'}  ${name}${more ? '  ' + more : ''}`); };

  // ── 假的零件 ──
  Object.assign(cfg, { followUpSeconds: 3, listenMaxSeconds: 10, endSilenceSeconds: 1, wakeThreshold: 0.5, wakeThresholdInCall: cfg.wakeThresholdInCall, bargeOnSpeech: false, onlineVoice: true, sideChat: true, voiceLock: true, confirm: 'ask', line: { remindWhenAway: true }, hotkey: '' });
  Object.assign(CAPS, { wake: 5, followup: 5, confirm: 4, enroll: 4, barge: 4 });
  TUNE.graceMs = 1500;
  const listens = [], states = [], sent = [], said = [], dogs = [];
  probe.on('listen-log', (s) => listens.push(s));
  probe.on('state', (s) => states.push(s));
  probe.on('said', (s) => said.push(s));
  probe.on('watchdog', (s) => dogs.push(s));
  let words = '幫我看一下今天的行程。';                  // 辨識會得到的文字
  let hearMs = 100, reply = () => '好的，今天下午三點有一個會議。', thinkMs = 200;
  const got = [];                                        // 大腦收到的每一則：{ text, opts, at }
  class FakeBrain extends EventEmitter {
    constructor() { super(); this.busy = false; this.notes = []; }
    start() {} stop() { clearTimeout(this.t); }
    note(t) { this.notes.push(t); }
    send(text, opts = {}) {
      this.busy = true;
      got.push({ text, opts, at: Date.now() });
      const out = reply(text, opts);
      this.t = setTimeout(() => { this.emit('text', out); this.busy = false; this.emit('done', { ok: true }); }, typeof thinkMs === 'function' ? thinkMs(text) : thinkMs);
    }
    async interrupt() { if (!this.busy) return; clearTimeout(this.t); await sleep(50); this.busy = false; this.emit('done', { ok: true }); }
  }
  const wav = toneWav(0.7);
  const phone = Object.assign(new EventEmitter(), { devices: new Map([['t', {}]]), owners: ['phone:t'], loading() {}, setNetStatus() {}, callHush() {}, answer: async (to, text) => { sent.push({ to: to.userId, text, at: Date.now() }); } });
  const mic = Object.assign(new EventEmitter(), { inCall: false });
  const setCall = (v) => { mic.inCall = v; mic.emit('change', v); };
  let who = 'me';
  await T.start({
    stt: { transcribe: async () => { await sleep(hearMs); return { text: words, engine: '測試', ms: hearMs }; }, engine: () => 'local', stop() {} },
    tts: { synth: async () => wav, cancel() {} },
    judge: { start() {}, stop() {}, decideFull: async () => ({ action: 'LATER', say: '' }) },
    phone, micWatch: mic, presence: { canSpeak: () => true, canLook: () => true },
    voiceprint: { enrolled: true, available: true, check: async () => ({ score: who === 'me' ? 0.8 : 0.1, ms: 1, who }) },
    brain: () => new FakeBrain(),
  });
  const quiet = (on) => page(`(async () => { await micReady(); stream.getAudioTracks().forEach((t) => { t.enabled = ${!on}; }); return ctx.state; })()`);
  const level = () => page('micLevel');
  const idle = (ms = 20000) => until(() => state() === 'idle', ms);
  const msg = (text) => T.onChatMessage({ userId: 'phone:t', via: 'phone', text, at: Date.now(), readyAt: 0, replied: false });
  const heardSince = (n) => listens.slice(n).join('／');
  const heyJarvis = async () => {
    const b = fs.readFileSync(new URL('./hey-jarvis.pcm', import.meta.url));
    const say = new Int16Array(b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength));
    const pcm = new Int16Array(40000 + say.length + 12000); pcm.set(say, 40000);
    await page('wakeOn = false; 1');                     // 真的麥克風先別送，免得跟這段混在一起
    await sleep(50);
    for (let i = 0; i + 512 <= pcm.length && state() !== 'listening'; i += 512) { const c = pcm.slice(i, i + 512); emit('audio', new Uint8Array(c.buffer)); await sleep(i % 2560 ? 0 : 30); }
    const ok = await until(() => state() === 'listening', 1500);
    await page('wakeOn = true; 1');
    return ok;
  };
  const speakThenStop = async (ms = 1300) => { await quiet(false); await sleep(ms); await quiet(true); };
  const block = async (name, fn) => { if (only && !only.test(name)) return; log('── ' + name); await quiet(true); await idle(); await sleep(150); await fn(); setCall(false); words = '幫我看一下今天的行程。'; thinkMs = 200; hearMs = 100; who = 'me'; reply = () => '好的，今天下午三點有一個會議。'; await quiet(true); if (!(await idle(25000))) { check(name + '：最後回到待命', false, state()); } };

  await quiet(false);
  await sleep(1500);
  const loud = await level();
  check('測試用的背景說話聲真的有進麥克風', loud > 0.03, loud.toFixed(3));

  await block('1 不是語音開頭的，講完都不聆聽（背景一直有人在講話）', async () => {
    await quiet(false);
    const n = listens.length;
    const run = async (name, fn) => { const s = said.length; fn(); const spoke = await until(() => said.length > s, 8000); await idle(8000); await sleep(1200); check(name + '：唸出來了，之後沒有打開聆聽', spoke && listens.length === n && state() === 'idle', heardSince(n)); };
    await run('主動開口', () => T.surprise({ activity: '寫報告', surprise: '想三個標題' }));
    await run('提醒', () => T.onDue({ id: 1, text: '下午開會' }));
    await run('背景工作結果', () => T.onTaskFinished({ id: 3, title: '查資料', status: 'done', result: '查好了，一切正常。' }));
    await run('另一台傳話', () => T.peerSay('Mac 那台說做完了。'));
    await run('重新登入後', () => T.comeBack());
    const s = sent.length;
    msg('在嗎');
    await until(() => sent.length > s, 5000); await idle(); await sleep(1200);
    check('手機訊息的回覆：有回、沒有打開聆聽', sent.length > s && listens.length === n, heardSince(n));
    who = 'me';
    emit('barge-utterance', new Uint8Array(32000), 77);
    await sleep(800);
    check('待命時聽到你的聲音（沒喊他）：不會打開聆聽', listens.length === n && state() === 'idle');
  });

  await block('2 正常喚醒、快捷鍵、接話', async () => {
    let n = listens.length;
    check('喊 Hey Jarvis（真的模型）→ 進入聆聽', await heyJarvis(), heardSince(n));
    const a = got.length;
    await speakThenStop();
    check('說完 → 交給大腦', await until(() => got.length > a, 8000), got.at(-1)?.text);
    n = listens.length;
    check('回答完 → 開接話時段', await until(() => listens.slice(n).some((s) => /開始（語音對話後的接話時段/.test(s)), 8000), heardSince(n));
    const b = got.length;
    await speakThenStop();
    check('接話 → 不用再喊就有回應', await until(() => got.length > b, 8000) && got.at(-1).opts.followUp === true);
    await until(() => state() === 'listening', 8000);
    const t = Date.now();
    await idle(8000);
    check('沒人接話 → 幾秒後自己回待命', state() === 'idle' && Date.now() - t < 5500, listens.at(-1));
    n = listens.length;
    await T.onHotkey();
    check('快捷鍵 → 進入聆聽', state() === 'listening' && /按快捷鍵/.test(heardSince(n)));
    await T.onHotkey();
    check('再按一次 → 停止，日誌寫得出原因', state() === 'idle' && /結束（你按了快捷鍵/.test(listens.at(-1)), listens.at(-1));
  });

  await block('3 背景一直有聲音，時間到一樣會結束', async () => {
    reply = () => '〔略過〕';
    await quiet(false);
    const n = listens.length, a = got.length;
    await heyJarvis();
    const t = Date.now();
    const out = await until(() => state() !== 'listening', 12000);
    const sec = (Date.now() - t) / 1000;
    check('喊他之後背景一直有人講話 → 到上限就停', out && sec > 3 && sec < 8 && /到了時間上限/.test(heardSince(n)), `${sec.toFixed(1)} 秒；${heardSince(n)}`);
    await idle(8000); await sleep(1000);
    check('之後回待命，沒有一直重開', state() === 'idle' && listens.length === n + 2 && got.length === a + 1, heardSince(n));
    check('錄音狀態清掉了', await page('!listening && chunks.length === 0'));
  });

  await block('4 聆聽中收到手機訊息', async () => {
    let s = sent.length, a = got.length;
    await T.onHotkey();
    await sleep(300);
    let t = Date.now();
    msg('幫我看一下網站');
    await until(() => got.length > a, 5000);
    check('還沒開口：訊息馬上交給大腦', got.length > a && got.at(-1).at - t < 500 && !!got.at(-1).opts.line, `${got.at(-1).at - t} 毫秒`);
    check('聆聽沒有被打斷', state() === 'listening');
    await until(() => sent.length > s, 5000);
    check('手機收到回覆', sent.length > s && state() === 'listening', sent.at(-1)?.text);
    s = sent.length; a = got.length;
    thinkMs = (x) => (/慢慢/.test(x) ? 4000 : 200);
    await quiet(false); await sleep(500);
    t = Date.now();
    msg('慢慢查這個');
    await until(() => got.length > a, 5000);
    check('你正在講話：訊息也馬上處理，不切斷你', got.at(-1).at - t < 500 && state() === 'listening', `${got.at(-1).at - t} 毫秒`);
    await sleep(500);
    words = '電腦前說的這句';
    await quiet(true);
    check('你講完時手機那則還在做 → 先應一聲', await until(() => said.some((x) => /手機那則/.test(x)), 5000));
    await until(() => got.length > a + 1, 10000);
    check('手機那則回完 → 馬上處理你說的，兩邊都有回', sent.length > s && got.at(-1).text === '電腦前說的這句' && !got.at(-1).opts.line, got.slice(a).map((g) => g.text).join('／'));
    await until(() => state() === 'listening', 8000);
    check('語音那句回完照樣可以接話', state() === 'listening', listens.at(-1));
  });

  await block('5 辨識中、說話中收到手機訊息', async () => {
    hearMs = 3000;
    await quiet(false);                                  // 一直講到上限：整段沒有先辨識過，要現在才辨識
    await heyJarvis();
    await until(() => state() === 'thinking', 9000);
    await quiet(true);
    const a = got.length;
    let t = Date.now();
    msg('辨識中來的');
    await until(() => got.length > a, 6000);
    check('正在辨識 → 手機訊息不用等', got[a]?.text === '辨識中來的' && got[a].at - t < 500);
    await until(() => got.length > a + 1, 12000);
    check('辨識完的那句也沒有掉', got[a + 1]?.text === '幫我看一下今天的行程。');
    hearMs = 100;
    await idle(15000);
    T.peerSay('第一句。第二句。第三句。第四句。');
    await until(() => state() === 'speaking', 5000);
    t = Date.now();
    const b = got.length, n = said.length;
    msg('說話中來的');
    await until(() => got.length > b, 6000);
    check('正在唸播報 → 手機訊息不用等，播報照唸完', got[b]?.at - t < 500 && await until(() => said.some((x) => /第四句/.test(x)), 8000), said.slice(n).join(''));
  });

  await block('6 麥克風斷掉、卡住', async () => {
    let n = listens.length;
    await T.onHotkey();
    await quiet(false); await sleep(700);
    await page('stream.getTracks().forEach((t) => t.stop()); 1');
    let t = Date.now();
    await until(() => state() !== 'listening', 9000);
    check('聆聽中麥克風被拔掉 → 幾秒內結束', state() !== 'listening' && Date.now() - t < 6000, `${((Date.now() - t) / 1000).toFixed(1)} 秒；${heardSince(n)}`);
    await idle(20000);
    await quiet(true);
    check('之後麥克風自己恢復', await page('micLive()'));
    n = listens.length;
    await T.onHotkey(); await sleep(300);
    await page('ctx.suspend().then(() => 1)');
    await until(() => state() !== 'listening', 9000);
    check('收音被系統暫停 → 會結束', await idle(4000), heardSince(n));
    n = listens.length;
    await page('var realReady = micReady; micDrop(); micCheck = false; micReady = () => new Promise(() => {}); 1');
    await T.onHotkey();
    t = Date.now();
    check('麥克風一直打不開 → 計時照樣有效', await until(() => state() === 'idle', 12500), `${((Date.now() - t) / 1000).toFixed(1)} 秒；${heardSince(n)}`);
    await page('micReady = realReady; micCheck = true; 1');
    await quiet(true);
  });

  // 畫面端完全沒反應：計時器、麥克風都停掉，只剩主程式的看門狗
  const freeze = () => page('clearTimeout(waitTimer); clearTimeout(capTimer); listenTurn += 1000; micCheck = false; listening = false; 1');
  // 恢復：麥克風可能剛被重開，等到真的有聲音進來才繼續（機器忙的時候重開要一兩秒）
  const thaw = async () => { await page('micCheck = true; 1'); await sleep(700); await quiet(true); const t = Date.now(); while (Date.now() - t < 8000 && !(await page('micLive() && Date.now() - lastAudio < 200'))) await sleep(100); await sleep(500); };
  await block('7 看門狗', async () => {
    let n = dogs.length;
    cfg.listenMaxSeconds = 10;
    await heyJarvis(); await sleep(200); await freeze();
    msg('卡住的時候傳的');
    const a = got.length;
    check('畫面端卡死時手機訊息照樣處理', got.at(-1)?.text === '卡住的時候傳的' || await until(() => got.length > a, 1000));
    check('一般聆聽卡死 → 看門狗拉回待命', await until(() => state() === 'idle', 20000) && dogs.length > n, listens.at(-1));
    await thaw();

    n = dogs.length;
    const p = T.enroll();
    await until(() => state() === 'listening', 6000); await sleep(100); await freeze();
    check('登記聲紋時卡死 → 這一步當作沒聽到，不會停住', await Promise.race([p.then((v) => v === null), sleep(22000).then(() => false)]) && dogs.length > n);
    await thaw(); await idle();

    n = dogs.length;
    reply = () => '第一句話。第二句話。第三句話。第四句話。';
    await T.onHotkey(); await speakThenStop();
    await until(() => state() === 'speaking', 9000);
    const s0 = said.length;
    emit('barge-voice', 5000, new Uint8Array(32000));          // 聲紋是你 → 先閉嘴聽；畫面端沒有這段（編號對不上）
    const y = await until(() => state() === 'listening', 3000);
    check('插話接不起來（編號對不上）→ 不會停在聆聽，沒唸完的接著唸', y && await until(() => state() !== 'listening', 4000) && await until(() => said.length > s0, 6000), listens.at(-1));
    await until(() => state() === 'listening' && /接話/.test(listens.at(-1)), 12000);
    await idle(15000);
  });

  await block('8 口頭同意', async () => {
    let n = listens.length;
    const task = { id: 9, title: '整理檔案', status: 'running' };
    const p = T.backgroundConsent(task, '要刪掉暫存檔，可以嗎？', 'rm tmp');
    await until(() => said.some((x) => /可以嗎/.test(x)), 5000);
    await idle(8000); await sleep(500);
    check('背景工作要問你 → 唸出來，但不自己打開聆聽', state() === 'idle' && listens.length === n);
    const a = got.length;
    msg('等同意的時候傳的');
    check('等你同意時手機訊息照樣處理', await until(() => got.length > a, 1500));
    await until(() => state() === 'idle', 4000);
    words = '可以';
    await sleep(2600);                 // 他自己剛唸到「Hey Jarvis」後的 2.5 秒內不算（避免聽到自己）
    await heyJarvis();
    check('喊他之後可以回答', state() === 'listening' && /等你回答/.test(listens.at(-1)), listens.at(-1));
    await speakThenStop(900);
    check('說可以 → 有同意', await Promise.race([p, sleep(9000).then(() => '沒等到')]) === true);
  });

  await block('10 背景工作在跑時（畫面 WORKING）', async () => {
    let heard = 0;
    const count = (t) => { if (t) heard++; };
    T.setTasks([{ id: 5, title: '長工作', status: 'running' }]);
    probe.on('not-me', count); probe.on('decision', count);
    await quiet(false);
    let n = listens.length;
    const a = got.length;
    await sleep(3000);
    check('旁邊一直有人講話 → 不收音、不辨識、不聆聽', !T.bargeOn() && !(await page('barge')) && heard === 0 && got.length === a && listens.length === n && state() === 'idle');
    check('待命畫面不跟著聲音動', (await page('micLevel')) > 0.03 && (await page('outLevel')) < 0.35);
    await quiet(true);
    check('喊 Hey Jarvis 照樣叫得動', await heyJarvis(), listens.at(-1));
    await speakThenStop();
    check('講完有回應，背景工作不受影響', await until(() => got.length > a, 8000));
    await idle(15000);
    await T.onHotkey();
    check('快捷鍵照樣能用', state() === 'listening');
    await T.onHotkey();
    n = listens.length;
    words = '我們中午吃什麼'; who = 'unsure';
    const b = got.length;
    cfg.sideListen = true;
    emit('barge-utterance', new Uint8Array(32000), 78);
    await sleep(600);
    check('自己打開 sideListen 也一樣：沒叫名字不理', got.length === b && listens.length === n);
    cfg.sideListen = false;
    T.setTasks([]);
    probe.off('not-me', count); probe.off('decision', count);
  });

  await block('11 他在唸提醒、播報的時候', async () => {
    const speakLong = async (text) => { T.peerSay(text); await until(() => state() === 'speaking' && said.length, 5000); };
    let n = listens.length, a = got.length;
    await quiet(false);
    await speakLong('第一段。第二段。第三段。第四段。第五段。第六段。');
    await sleep(1200);
    check('播報時旁邊有人講話 → 不收音、不聆聽', !T.bargeOn() && state() === 'speaking' && listens.length === n && got.length === a);
    await quiet(true);
    emit('barge-voice', 900, new Uint8Array(32000));
    emit('barge-utterance', new Uint8Array(32000), 900);
    await sleep(400);
    check('晚到的插話也不會打開聆聽', state() === 'speaking' && listens.length === n && got.length === a);
    check('喊 Hey Jarvis → 停下來聽你說', await heyJarvis() && /喊 Hey Jarvis/.test(listens.at(-1)), listens.at(-1));
    const s = said.length;
    await idle(12000);
    check('沒唸完的不再唸，沒開口就回待命', said.length === s && state() === 'idle');
    n = listens.length;
    let own = 0; const c = () => { own++; }; probe.on('own-wake', c);
    await speakLong('要叫我就喊 Hey Jarvis。喊 Hey Jarvis 就可以。喊 Hey Jarvis 就好。記得喊 Hey Jarvis。小桌隨時都在。');
    const woke = await heyJarvis();
    check('他自己唸到 Hey Jarvis → 不會把自己叫醒', !woke && own > 0 && listens.length === n, heardSince(n));
    probe.off('own-wake', c);
    await idle(15000);
    await sleep(2600);
  });

  await block('9 通話、開會時', async () => {
    setCall(true);
    const n = listens.length, s = said.length;
    T.surprise({ activity: '開會', surprise: '講個笑話' });
    T.onTaskFinished({ id: 4, title: '查資料', status: 'done', result: '通話中做完的。' });
    await sleep(1500);
    check('不主動開口、結果先留著', said.length === s && listens.length === n);
    const k = sent.length;
    msg('通話中傳的');
    check('手機訊息照樣處理', await until(() => sent.length > k, 4000));
    await idle();
    check('喊 Hey Jarvis 還是叫得動', await heyJarvis(), listens.at(-1));
    const a = got.length;
    await speakThenStop();
    await until(() => got.length > a, 8000);
    await until(() => state() === 'speaking', 5000); const m = listens.length;
    await idle(10000); await sleep(500);
    check('回答完不開接話時段', listens.length === m);
    await T.onHotkey();
    check('快捷鍵照樣能用', state() === 'listening');
    await T.onHotkey();
    const s2 = said.length;
    setCall(false);
    check('通話結束 → 留著的結果才唸出來', await until(() => said.slice(s2).some((x) => /通話中做完的/.test(x)), 6000));
  });

  const pass = results.filter(Boolean).length;
  log(`聆聽流程：${pass}/${results.length} 通過`);
  return pass === results.length;
}

// 一小段提示音（當成語音合成的結果，長度固定）
function toneWav(sec, rate = 16000) {
  const n = Math.round(sec * rate), b = Buffer.alloc(44 + n * 2);
  b.write('RIFF', 0); b.writeUInt32LE(36 + n * 2, 4); b.write('WAVEfmt ', 8); b.writeUInt32LE(16, 16); b.writeUInt16LE(1, 20); b.writeUInt16LE(1, 22);
  b.writeUInt32LE(rate, 24); b.writeUInt32LE(rate * 2, 28); b.writeUInt16LE(2, 32); b.writeUInt16LE(16, 34); b.write('data', 36); b.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) b.writeInt16LE(Math.round(3000 * Math.sin(i / 6)), 44 + i * 2);
  return b;
}
