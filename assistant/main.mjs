// 小桌主程式：系統匣、快捷鍵、聽 → 辨識 → 大腦 → 語音回報 的流程控制。
import { app, BrowserWindow, Tray, Menu, Notification, clipboard, dialog, globalShortcut, ipcMain, nativeImage, powerMonitor, screen, session, shell } from 'electron';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { loadConfig, writeFirstConfig } from './config.mjs';
import { DATA_DIR, migrate, oldRunning } from './datadir.mjs';
import { Stt } from './stt.mjs';
import { Tts, SentenceSplitter, speakable } from './tts.mjs';
import { setCredentialService } from './brain.mjs';
import { startCredentials } from './cred-window.mjs';
import { createBrain, chainFor } from './brains.mjs';
import { PROVIDERS, keysTemplate, loadKeys, keyFor, targetLabel } from './providers.mjs';
import { Wake } from './wake.mjs';
import { ListenGuard, mayFollowUp, mayBarge, maySide, wakeWhileSpeaking, isOwnWake, WakeStats, speechCap, wakeLevel, stuck, canTakeMessage } from './listen.mjs';
import { MicWatch } from './mic-watch.mjs';
import { paragraphize } from './textfmt.mjs';
import { captureScreens } from './screen.mjs';
import { Control } from './control.mjs';
import { Pointer } from './pointer.mjs';
import { Memory } from './memory.mjs';
import { Journal } from './journal.mjs';
import { Planner } from './planner.mjs';
import { TodoFollowup, suggestPrompt, parseSuggestions } from './todo-followup.mjs';
import { readAnswer, isStandby, callsXiaoZhuo } from './answer.mjs';
import { looksUnfinished, endpointOptions } from './endpoint.mjs';
import { Tasks, describeTask, taskMaxOf } from './tasks.mjs';
import { RestartCoordinator, loadResume, markResumed } from './restart.mjs';
import { taskBoard, watchTasks } from './phone-tasks.mjs';
import { FrontTracker } from './front.mjs';
import { startExtras } from './phone-extras.mjs';
import { Reviews, watchReviews, summaryPrompt, parseSummary } from './phone-review.mjs';
import { alertAll } from './phone-push.mjs';
import { Judge, isEcho, overheardPrompt, verdictText } from './judge.mjs';
import { Observer } from './observer.mjs';
import { WAITING_TEXT } from './reconnect.mjs';
import { Presence } from './presence.mjs';
import { openSetup, useOsEncryption, LOGIN_SAY, LOGIN_WHY } from './setup.mjs';
import { fetchModels, haveModels, WAKE_FILES, VOICE_FILES } from './downloads.mjs';
import { askOnce } from './ask.mjs';
import { Line, consentOf, takeTurn, waitingForSet } from './line.mjs';
import { Phone } from './phone.mjs';
import { Apns, resolveApnsConfig } from './apns.mjs';
import { hearVoice, prepareImage } from './media.mjs';
import { Voiceprint, MODEL_FILE as VOICE_MODEL } from './voice.mjs';
import fs from 'node:fs';
import os from 'node:os';
import { EventEmitter } from 'node:events';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SHOT = process.argv.includes('--shot');   // 只截幾張畫面就結束（檢查介面用）
const LISTEN_TEST = process.argv.includes('--listen-test');   // 聆聽和手機訊息的流程測試：真的畫面端、假的麥克風和大腦，不連網、不用用量（npm run listentest）
if (LISTEN_TEST) {
  for (const [k, v] of [['use-fake-device-for-media-stream'], ['use-fake-ui-for-media-stream'], ['use-file-for-fake-audio-capture', process.env.LISTEN_WAV || '']]) app.commandLine.appendSwitch(k, ...(v ? [v] : []));
}
const TESTING = SHOT || LISTEN_TEST;

// 設定和資料固定放在家目錄的 .xiaozhuo（原因見 datadir.mjs），不跟著 package.json 的名字變。
// 測試模式的瀏覽器暫存放到別處，正在跑的小桌不用關也能測。
app.setPath('userData', TESTING ? path.join(os.tmpdir(), 'xiaozhuo-test-profile') : DATA_DIR);
const GOT_LOCK = TESTING || (!oldRunning() && app.requestSingleInstanceLock());
if (!GOT_LOCK) app.quit();
const QUIT_FILE = path.join(DATA_DIR, 'quit-by-user');   // 你自己按「結束小桌」留下的記號；下次開起來就清掉
if (GOT_LOCK && !TESTING) fs.rmSync(QUIT_FILE, { force: true });

let cfg, win, tray, stt, tts, brain, wake, control, assist, tasks, observer, presence;
const peer = null;   // 這個版本沒有這些功能
let holding = null;            // 主動開口的這一輪：大腦的話先收著，確定你在電腦前才唸
let pendingSurprise = null;    // 準備好、但你不在電腦前而還沒說的話：{ lines, at }
let line = null;               // LINE 官方帳號（line.mjs），沒設定就是 null
let phone = null;              // iPhone 的小桌 App（phone.mjs），沒設定就是 null。訊息流程跟 LINE 共用（lineTurn、lineQueue…）
let followup = null;           // 每日待辦追蹤（todo-followup.mjs）：每天固定時間把沒完成的待辦傳到手機和 LINE
let creds = null;              // 代填帳密（cred-window.mjs + vault.mjs）：表單視窗、手機 API、系統匣選單
let reviews = null;            // 手機 App 的待驗收（phone-review.mjs）：做完、有成果要你看的工作
let extras = null;             // 手機 App 的加值功能（phone-extras.mjs）：待你決定、晨間簡報、主機狀態、遠端看螢幕、小工具、問小桌
let pairWin = null;            // 配對 iPhone 的視窗
let lineTurn = null;           // 正在處理的 LINE 訊息：{ userId, text, voice, images, heard, replyToken, at, blocks, cur, typing }
let lineAsk = null;            // 正在 LINE 上等你回答「可以嗎」：{ resolve, timer, msg, at }
const lineQueue = [];          // 小桌忙的時候傳來的 LINE 訊息，等他有空再處理
// 前台這一輪在做什麼（front.mjs）：手機、桌面版狀態列、「收到」那句自動回覆、一輪太久時把排隊訊息插給大腦看
let front = null;
const getFront = () => (front ||= new FrontTracker({ queue: () => lineQueue, busy: () => !turnDone || !!brain?.busy, cfg: cfg?.frontInterject }));
let login = null;              // API 金鑰的狀態（startLogin）
let brainTimer = null;
let unanswered = '';           // 登入失效時沒回答到的那句話
let voiceprint = null;         // 聲紋（voice.mjs）：分辨說話的是不是使用者本人
const voiceChecks = new Map(); // 插話那段聲音的聲紋比對結果：id → Promise<{ score, who }>
let tookOver = -1;             // 聲紋認出是你、已經改成聽你說的那段插話 id
let yielding = null;           // 停下手上的事、等大腦真的停好（Promise）
let interrupted = null;        // 被你打斷時他在做什麼：{ doing, saying }
let fromKey = false;           // 這次聆聽是按快捷鍵開始的（一定是你，不比對聲紋）
let enrolling = null;          // 正在登記聲紋：{ take }
let restarter = null;           // 換新版程式時的重開（restart.mjs）：只等前台，背景工作暫停、重開後接著做
let restarting = false;         // 正在為了重開而結束程式：不要把背景工作當成取消
let resumeFile = null;          // 這次啟動要接續的背景工作（上一次重開前存的 resume-tasks.json）
let resumeIds = new Set();      // 要接續的背景工作編號
let resumeLine = null;          // 正在接續的背景工作原本是從 LINE／手機交代的：結果照樣傳回去
const dueQueue = [];           // 還沒唸的提醒和背景工作結果（小桌正在忙時先排著）：{ kind, item }
let state = 'idle';            // idle | listening | thinking | speaking
let stateNote = '';            // 狀態後面的那句說明
let turnVoice = false;         // 這一輪是你用語音開頭的（喊他、按快捷鍵、接話）。只有這種講完才開接話時段；主動開口、提醒、播報、手機訊息都不是
let hearing = 0;               // 正在辨識電腦前說的話（這時手機訊息照樣處理，不去動畫面上的狀態）
let voiceLater = [];           // 手機訊息處理到一半時，你在電腦前說的話：那則做完馬上處理
let micWatch = null;           // 別的程式是不是正在用麥克風（通話、開會）
let stateAt = Date.now();      // 這個狀態最近一次有動靜的時間（看門狗用）
let whyLeft = '';              // 這次為什麼離開聆聽（寫進日誌）
let lateBarge = -1;            // 改成聽你說時，那段插話其實已經講完了：畫面端接不起來的那段編號
let listenMode = 'direct';     // direct：你喊了他或按了快捷鍵；followup：他說完話後順便聽你接話；confirm：等你回答可以嗎
let skipped = false;           // 這一輪大腦判斷是旁人在說話，略過不回應
let confirm = null;            // 正在等使用者口頭回答「可以嗎？」：{ resolve, tries, timer }
let speakSeq = 0;              // 目前這一輪說話的編號；打斷時加一，舊的句子就不播了
let playChain = Promise.resolve();
let sentencesQueued = 0, sentencesPlayed = 0, turnDone = true;
let accepting = true;          // 被打斷之後設成 false：大腦殘留的文字不再唸，直到使用者說下一句
let noFollowUp = false;        // 唸提醒時不要接著開麥克風
let resetSpeech = () => {};    // 清掉還沒唸的半句話（startBrain 設定）
let brainFails = 0;            // 大腦連續啟動失敗的次數

const probe = new EventEmitter();   // 給測試看流程走到哪裡，平常沒有人聽
// 日誌除了印在主控台，也寫進資料夾的 xiaozhuo-run.log（自動開機、捷徑啟動時主控台沒有人接，出事後才查得到）。
// 超過 5 MB 就換到 xiaozhuo-run.old.log。
const RUN_LOG = TESTING ? null : path.join(DATA_DIR, 'xiaozhuo-run.log');
function writeRunLog(line) {
  if (!RUN_LOG) return;
  try {
    if (fs.existsSync(RUN_LOG) && fs.statSync(RUN_LOG).size > 5 * 1024 * 1024) fs.renameSync(RUN_LOG, RUN_LOG.replace(/\.log$/, '.old.log'));
    fs.appendFileSync(RUN_LOG, line + '\n', 'utf8');
  } catch {}
}
const log = (...a) => {
  const now = new Date();
  console.log(now.toLocaleTimeString('zh-TW', { hour12: false }), ...a);
  writeRunLog(now.toLocaleString('sv-SE') + ' ' + a.map((x) => (typeof x === 'string' ? x : x instanceof Error ? x.message : JSON.stringify(x))).join(' '));
};
const send = (channel, ...args) => { if (win && !win.isDestroyed()) win.webContents.send(channel, ...args); };

function trayTip() {
  const n = tasks?.running().length || 0;
  if (tray) tray.setToolTip('小桌：' + { idle: '待命', listening: '聆聽中', thinking: '處理中', speaking: '說話中' }[state] + (login?.lost ? '・API 金鑰要設定' : '') + (n ? `・背景 ${n} 件工作` : ''));
}

// 進出聆聽都寫日誌：誰開的、聽了多久、怎麼結束的。
const guard = new ListenGuard({ log: (s) => { log(s); probe.emit('listen-log', s); } });
const inCall = () => !!micWatch?.inCall;
const LEFT = { thinking: '聽完，送去辨識', idle: '回待命', speaking: '改成說話' };

function setState(next, note) {
  // 手機、LINE 那則還在處理：電腦前這邊結束了也不是真的待命，畫面顯示處理中，做完才回待命。
  if (next === 'idle' && lineTurn && !turnDone) { next = 'thinking'; note = '回' + chanName(lineTurn) + '的訊息'; }
  if (next !== 'listening' && guard.cur) guard.leave(whyLeft || LEFT[next]);
  whyLeft = '';
  stateAt = Date.now();
  if (next === 'idle') turnVoice = false;
  if (next === 'idle' && login?.lost) note = '請先設定 API 金鑰（右鍵系統匣圖示）';
  if (next === 'idle' && stt?.note && !stt.remoteReady) note = stt.note;
  state = next;
  stateNote = note || '';
  probe.emit('state', next);
  send('state', next, note || '');
  trayTip();
  if (next === 'idle' && dueQueue.length) setImmediate(deliverDue);
  if (next === 'idle' && lineQueue.length) setImmediate(pumpLine);
  updateBarge();
}

// ── 插話：他在處理或說話時麥克風照樣開著，聽到的話交給小模型判斷要怎麼辦 ──────────
let judge = null;
let bargeOn = false;
let doing = '';                // 他現在在做什麼（顯示在畫面上的那個標籤）
let lastUser = '';             // 你上一句交代他的話
let spoken = [];               // 最近唸出去的句子：{ at, text }，用來認出喇叭的回音
let standbyWanted = false;     // 這一輪你叫他待機了
let lastOverheardTurn = false; // 上一輪是在處理「忙的時候聽到的話」
let softHold = null;           // 你開口了、他先閉嘴聽你說，但手上的事沒停：這段時間他要唸的話先收在這裡
let lastPlay = null;           // 最近唸的那句：{ text, end }，喇叭繞回來的「小桌」不算你喊他
let sayQueue = [];             // 排著還沒唸完的句子：{ seq, text }
let fgSteps = [];              // 這一輪他自己做過的幾步（回答進度用）
let turnAt = 0;                // 這一輪從什麼時候開始
let overheard = [];            // 他忙的時候聽到、還沒交給大腦的每一句話：{ text, verdict }（判斷員說不理的也留著）

// 處理 LINE 訊息時不聽插話：你可能不在電腦前，電視或旁人的聲音不該打斷手機交代的事（要打斷用快捷鍵）。
// 你在通話、開會時也不聽：你是在跟別人講話。喊 Hey Jarvis（待命時）和快捷鍵不受影響。
// 只有你用語音開頭的那一輪才收（listen.mjs 的 mayBarge）：主動開口、提醒、播報時要叫他停，喊 Hey Jarvis 或按快捷鍵。
const bargeWanted = () => !!judge && mayBarge({ state, voice: turnVoice, confirm, lineTurn, enrolling, inCall: inCall() });
// 背景有工作在跑、他自己有空（畫面顯示 WORKING）：預設不收音，喊 Hey Jarvis 就好。
// 以前這時會一直把旁邊的說話聲錄下來辨識（看句子裡有沒有叫小桌），背景工作跑多久就聽多久；要恢復得自己設 sideListen: true。
const sideWanted = () => !!judge && !login?.lost && maySide({ enabled: cfg.sideListen, state, running: tasks?.running().length || 0, voiceOn: voiceOn(), confirm, lineTurn, enrolling, inCall: inCall() });
const SIDE_NOTE = '背景工作還在跑，使用者沒喊你就開口了。問進度就查 list_background_tasks 簡短回答；要改背景工作的內容用 tell_background_task 轉達；背景工作不用停。不是對你說的就略過';
function updateBarge() {
  // Windows 內建語音不經過畫面的消回音，喇叭的聲音會被麥克風收回來：他在唸的時候不收插話，要他停就按快捷鍵。
  const want = (bargeWanted() && (cfg.onlineVoice !== false || state !== 'speaking')) || sideWanted();
  if (want !== bargeOn) { bargeOn = want; log('插話收音：' + (want ? `開（${sideWanted() ? '背景工作中，sideListen' : '語音對話中'}）` : '關')); send('barge', want); }
}
function recentSpoken() {
  const cut = Date.now() - 30000;
  spoken = spoken.filter((s) => s.at > cut);
  return spoken.map((s) => s.text).join('');
}

// ── 說話 ──────────────────────────────────────────────────────────────
function say(text) {
  const seq = speakSeq;
  sentencesQueued++;
  const item = { seq, text };
  sayQueue.push(item);
  const audio = tts.synth(text);            // 先開始合成，播放照順序排隊
  playChain = playChain.then(async () => {
    if (seq !== speakSeq) return;
    const buf = await audio;
    if (seq !== speakSeq) return;
    stateAt = Date.now();
    if (state !== 'listening') setState('speaking');
    send('caption', 'xiaozhuo', text);
    spoken.push({ at: Date.now() + 15000, text });
    const mine = lastPlay = { text, end: 0 };
    probe.emit('said', text);   // 唸完之後的回音也要認得，所以多算一點時間
    await new Promise((resolve) => {
      const id = `${seq}-${sentencesQueued}-${Math.random()}`;
      const done = (_e, got) => { if (got === id) { ipcMain.off('played', done); clearTimeout(timer); resolve(); } };
      const timer = setTimeout(() => { ipcMain.off('played', done); resolve(); }, 60000);
      ipcMain.on('played', done);
      send('play', id, buf ? buf.toString('base64') : null, speakable(text), seq);
    });
    mine.end = Date.now();
    if (seq !== speakSeq) return;           // 播到一半被打斷：這句不算數
    sayQueue = sayQueue.filter((q) => q !== item);
    sentencesPlayed++;
    afterSpeech();
    probe.emit('played', { allPlayed: sentencesPlayed >= sentencesQueued, turnDone, state });
  }).catch((e) => log('播放失敗', e.message));
}

function afterSpeech() {
  stateAt = Date.now();
  if (sentencesPlayed < sentencesQueued || confirm || enrolling) return;
  // 講完一句（例如「我查一下」）但這一輪還在做事：畫面回到處理中，不要一直停在 SPEAKING。
  // 手機訊息跟電腦前的對話是分開的：手機那則還在處理，不影響這裡講完之後的接話。
  if (!turnDone && !lineTurn) { if (state === 'speaking') setState('thinking', doing.replace(/^正在/, '')); return; }
  if (state === 'listening' || hearing) return;
  if (nextVoice() || runLater()) return;
  if (noFollowUp) { noFollowUp = false; setState('idle'); return; }
  if (canFollowUp()) listen(cfg.followUpSeconds, false, 'followup');
  else setState('idle');
}
// 只有你用語音開頭的那一輪，講完才開幾秒讓你接話；通話、開會時不開。
const canFollowUp = () => mayFollowUp({ voice: turnVoice, inCall: inCall(), seconds: cfg.followUpSeconds, standby: standbyWanted });

function hush() {
  if (lastPlay && !lastPlay.end) lastPlay.end = Date.now();
  speakSeq++;
  tts.cancel();
  sentencesQueued = sentencesPlayed = 0;
  resetSpeech();
  send('hush', speakSeq);
}

// ── 聽 ────────────────────────────────────────────────────────────────
// 一次最多聽幾秒（10 到 300）。安靜滿 endSilenceSeconds（預設 2 秒）才算講完，像沒講完會再多等（endpoint.mjs、web/vad.js）。
const listenMax = () => Math.min(300, Math.max(10, Number(cfg?.listenMaxSeconds) || 180));
// skipStart：開頭先略過約四分之一秒（剛響過提示音、或小桌自己的話尾還在）。
// source：誰開的（listen.mjs 的 SOURCES），寫進日誌，也決定最多聽多久。
function listen(waitSeconds = 12, skipStart = false, mode = 'direct', source = mode) {
  listenMode = confirm ? 'confirm' : mode;
  if (confirm) source = 'confirm';
  fromKey = false;
  const cap = speechCap(source, listenMax(), inCall());
  guard.enter(source, { waitMs: waitSeconds * 1000, capMs: cap * 1000, note: inCall() ? '通話中' : '' });
  setState('listening');
  endCache = null;
  send('listen', waitSeconds, skipStart, cap, endpointOptions(cfg));
}
// 插話改成聽你說（同一段聲音接著聽）
function listenOn(id, v) {
  const cap = speechCap('barge', listenMax(), inCall());
  guard.enter('barge', { capMs: cap * 1000, note: v?.score >= 0 ? '聲紋 ' + v.score.toFixed(2) : '' });
  listenMode = 'direct';
  fromKey = false;
  if (id != null) { tookOver = id; lateBarge = -1; send('take-over', id, cap); }
  setState('listening', '在聽你說');
}

// 安靜 2 秒後畫面端先送來目前錄到的：辨識一次，聽起來沒講完（語助詞、「然後」「因為」結尾）就叫畫面端再等一下。
// 辨識好的文字留著，等一下整段送來時長度一樣就直接用，不用再辨識一次。
let endCache = null;           // { samples, heard, at }
ipcMain.on('end-check', async (_e, id, bytes) => {
  if (state !== 'listening') return;
  const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1);
  let heard;
  try { heard = await stt.transcribe(pcm); } catch (e) { log('辨識失敗（檢查講完沒）', e.message); send('end-verdict', id, false); return; }
  endCache = { samples: pcm.length, heard, at: Date.now() };
  const more = looksUnfinished(heard.text);
  if (more) log(`聽起來還沒講完（「${String(heard.text).slice(-12)}」）：再等一下`);
  probe.emit('end-check', { text: heard.text, more });
  send('end-verdict', id, more);
});
function transcribeHeard(pcm) {
  const c = endCache;
  endCache = null;
  if (c && c.samples === pcm.length && Date.now() - c.at < 60000) return Promise.resolve(c.heard);
  return stt.transcribe(pcm);
}

// 待命時畫面端會一直送聲音過來，在這裡判斷有沒有人喊「Hey Jarvis」。
ipcMain.on('audio', (_e, bytes) => {
  if (!wake || (state !== 'idle' && !wakeInSpeech())) return;
  wakeStats.heard(bytes.byteLength / 32);
  const job = wake.push(new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1));
  if (job) job.catch((e) => log('喚醒詞判斷失敗', e.message));
});

// 他忙的時候聽到的每一句話（回音除外）都記下來，連判斷員判斷成「不理」的也是，
// 這一輪做完時全部交給大腦，由大腦自己決定要不要處理。判斷員漏判了，大腦還有機會接住。
// 不開新的一輪，只讓大腦在下一則訊息開頭看到（待機、被打斷時用）。
function noteOverheard() {
  if (!overheard.length) return;
  brain?.note('你剛才忙的時候麥克風還聽到：' + overheard.splice(0).map((h) => `「${h.text}」（${verdictText(h.verdict)}）`).join(''));
}

// 這一輪做完了：把剛才忙的時候聽到的話交給大腦。全部都不是對他說的，他會回〔略過〕，不出聲。
function runLater() {
  if (!overheard.length || lineTurn) return false;         // 手機那則還在處理：做完再說（finishLine）
  if (standbyWanted) { noteOverheard(); return false; }   // 你叫他待機了：只讓他知道，不再開口
  // 很吵的環境：上一輪處理的就是聽到的話，這次又全是判斷員覺得不相干的，只讓他知道，不再多開一輪。
  if (lastOverheardTurn && overheard.every((h) => h.verdict === 'IGNORE')) { noteOverheard(); return false; }
  const items = overheard.splice(0);
  log('交給大腦：剛才忙的時候聽到 ' + items.length + ' 句');
  const asked = items.filter((h) => h.verdict === 'LATER');
  send('caption', 'user', asked.length ? asked.map((h) => h.text).join('；') : '〔剛才聽到的話〕');
  ask(overheardPrompt(items), { overheard: true, directed: asked.length > 0 });
  return true;
}
// 手機那則處理的時候，你在電腦前說的話：現在輪到它了。
function nextVoice() {
  if (!voiceLater.length || lineTurn || !turnDone) return false;
  const items = voiceLater.splice(0);
  ask(items.map((x) => x.text).join('；'), items[items.length - 1].opts);
  return true;
}

// 停下正在說的話和正在做的事。等大腦真的停好（收到這一輪的結束），下一輪才不會跟殘留的結果混在一起。
let cutting = 0;               // 正在停下大腦：停好之前不開新的一輪
async function cutOff(byLine = false) {
  cutting++;
  try { await cutOffNow(byLine); } finally { cutting--; }
}
async function cutOffNow(byLine) {
  softHold = null;
  accepting = false;
  holding = null;
  if (lineTurn) { const t = lineTurn; lineTurn = null; clearInterval(t.typing); if (t.call) phone?.callHush(t.userId); if (!byLine) lineSend(t, '電腦前有人把我打斷了，剛才那件事沒有做完。'); }
  // 手機叫他停手上的事：不去動電腦前正在進行的聆聽
  if (!byLine || state !== 'listening') { send('stop-listening'); hush(); settleConfirm(false); }
  noFollowUp = false;
  await brain.interrupt();
  const until = Date.now() + 4000;
  while (brain.busy && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
  turnDone = true;
  front?.end();
}

// 插話的那段聲音講了大約 1 秒：比對聲紋。是你 → 馬上停下來聽你說；不是你 → 整段不理。
ipcMain.on('barge-voice', async (_e, id, bytes) => {
  if (!bargeOn || !voiceOn()) return;
  const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1);
  const job = voiceprint.check(pcm).catch((e) => { log('聲紋比對失敗', e.message); return null; });
  voiceChecks.set(id, job);
  for (const k of voiceChecks.keys()) if (voiceChecks.size > 6) voiceChecks.delete(k);
  const v = await job;
  if (!v) return;
  log(`插話聲紋 ${v.score.toFixed(2)}（${v.ms}ms）→ ${{ me: '是你', other: '不是你', unsure: '不確定' }[v.who]}`);
  probe.emit('voice', { id, ...v });
  if (id === tookOver && softHold && v.who === 'me') { softMine = true; return; }   // 已經先閉嘴在聽了：聲紋確認是你
  // 不是語音對話（主動開口、播報結果）時不打開聆聽：整句講完後由判斷員看是不是叫他停、或有事交代。
  if (v.who === 'me' && turnVoice && bargeWanted()) (canSoft() ? softYield : yieldToUser)(id, v);
});

// 他正在說話（播放中）時有人連續講了約 0.4 秒、而且比他自己漏回麥克風的聲音大：不等聲紋，先閉嘴聽。
// 手上的事不停；聽完由判斷員決定（回音 → 接著講；要改做法 → CUT_IN 真的停下來；不相干 → 接著講）。
ipcMain.on('barge-start', (_e, id) => {
  if (cfg.bargeOnSpeech === false || !bargeOn || state !== 'speaking' || id === tookOver) return;
  if (!turnVoice || !bargeWanted() || !canSoft()) return;
  probe.emit('barge-start', id);
  softYield(id, { who: 'speech', score: NaN });
});

// 你開口了：不管他在說話還是在做事，先全部停下來聽你說，聽完再決定（被打斷的事大腦會接著做）。
function yieldToUser(id, v) {
  log(`聽到你的聲音（聲紋 ${v.score.toFixed(2)}）：停下來聽你說`);
  interrupted = { doing: turnDone ? '' : (doing || '處理事情'), saying: state === 'speaking' ? recentSpoken().slice(-120) : '' };
  if (!interrupted.doing && !interrupted.saying) interrupted = null;
  accepting = false;
  holding = null;
  hush();
  noFollowUp = false;
  if (id != null) listenOn(id, v);        // 同一段聲音直接接成一般聆聽，開頭不會丟；沒有編號 = 這段話已經講完，直接辨識
  probe.emit('yield', v);
  yielding = (async () => {
    await brain.interrupt();
    const until = Date.now() + 4000;
    while (brain.busy && Date.now() < until) await new Promise((r) => setTimeout(r, 50));
    turnDone = true;
  })().finally(() => { yielding = null; });
  return yielding;
}

// 你開口了，但先不停下他手上的事：只先閉嘴聽你說，還沒唸的話收著。聽完由判斷員決定：
// 問進度這類 → 旁邊直接回答，事情照做；另一件事 → 記下來等一下做；要改他正在做的事 → 這時才真的打斷，交給大腦。
const canSoft = () => cfg.sideChat !== false && !holding && !softHold;
let softMine = false;          // 這次先閉嘴聽，是聲紋認出是你（true），還是只聽到有人開口（false，交給判斷員看是不是你）
function softYield(id, v) {
  softMine = v.who === 'me';
  log(softMine ? `聽到你的聲音（聲紋 ${v.score.toFixed(2)}）：先聽你說，手上的事不停` : '說話中聽到有人開口：先閉嘴聽，手上的事不停');
  softHold = sayQueue.filter((q) => q.seq === speakSeq).map((q) => q.text);
  sayQueue = [];
  if (lastPlay && !lastPlay.end) lastPlay.end = Date.now();
  speakSeq++;
  tts.cancel();
  sentencesQueued = sentencesPlayed = 0;
  send('hush', speakSeq);
  noFollowUp = false;
  if (id != null) listenOn(id, v);
  probe.emit('yield', v);
}
// 聽完了：把收著的話唸出來，回到原本的狀態。
function resumeSoft() {
  const lines = softHold || [];
  softHold = null;
  for (const l of lines) say(l);
  if (sentencesQueued > 0) return;
  if (!turnDone) setState('thinking', doing.replace(/^正在/, ''));
  else if (!runLater()) setState('idle');
}
function statusText() {
  const lines = [];
  if (!turnDone) lines.push(`小桌自己手上這件事（使用者交代的是「${String(lastUser).slice(0, 80)}」）已經做了 ${Math.round((Date.now() - turnAt) / 1000)} 秒${fgSteps.length ? '，最近的步驟：' + fgSteps.join(' → ') : '，還沒用到工具'}`);
  const list = tasks?.list.filter((t) => t.status === 'running' || Date.now() - t.ended < 10 * 60000) || [];
  lines.push(list.length ? '背景工作：\n' + list.map((t) => describeTask(t)).join('\n') : '背景沒有工作在跑');
  return lines.join('\n');
}
async function softUtterance(pcm) {
  const hold = softHold;
  const mine = () => !!hold && softHold === hold;     // 中途被快捷鍵之類的打斷了就不再處理
  setState('thinking', '辨識中');
  let heard;
  hearing++;
  try { heard = await transcribeHeard(pcm); } catch (e) { log('辨識失敗', e.message); if (mine()) resumeSoft(); return; } finally { hearing--; }
  log(`聽到（${heard.engine} ${heard.ms}ms）：${heard.text}`);
  if (!mine()) return;
  const text = (heard.text || '').trim();
  if (!text) { resumeSoft(); return; }
  if (!softMine && isEcho(text, recentSpoken())) {     // 其實是他自己從喇叭漏回來的聲音：接著講
    log('插話：是自己的回音，接著講「' + text + '」');
    probe.emit('echo', text);
    resumeSoft();
    return;
  }
  send('caption', 'user', text);
  const saying = recentSpoken().slice(-160);
  const r = isStandby(text) ? { action: 'STOP' } : await judge.decideFull({ doing, saying, lastUser, heard: text, status: statusText(), mine: softMine });
  log(`你說「${text}」→ ${r.action}${r.say ? '：' + r.say : ''}`);
  probe.emit('decision', { text, action: r.action, say: r.say || '' });
  if (!mine()) return;
  if (lineTurn && r.action !== 'SAY') {   // 這段時間手機來的訊息已經在處理了：不打斷它，這句等它做完（叫他停就只停說話）
    softHold = null;
    if (r.action === 'STOP') { standby(); return; }
    if (r.action === 'IGNORE') { for (const l of hold) say(l); if (!hold.length) setState('idle'); return; }
    ask(text);
    return;
  }
  if (r.action === 'SAY') { say(r.say); resumeSoft(); return; }
  if (r.action === 'STOP') { await cutOff(); standby(); return; }
  if (r.action === 'CUT_IN') {
    await cutOff();
    noteOverheard();
    brain.note('使用者剛才打斷了你，你原本在做的事已經停下來了，接著他說了下面這句');
    ask(text);
    return;
  }
  if (r.action === 'LATER') {
    overheard.push({ text, verdict: 'LATER', saying: '', doing: doing || '處理中' });
    if (!turnDone) say('好，這件等我手上的做完就處理。');
  }
  resumeSoft();
}

// 忙的時候聽到有人說話，判斷是對他說的：先馬上回一句短的，讓你知道他有聽到（同一輪只回一次，不會一直插嘴）。
let ackedAt = 0;
function ackHeard(line = '好，我聽到了，手上這件做完就處理。') {
  if (Date.now() - ackedAt < 20000) return false;
  ackedAt = Date.now();
  log('先回一句：' + line);
  say(line);
  return true;
}

// 聲紋說不是你、或拿不準的那段話：不再整段丟掉，先辨識出文字。
// 有叫小桌的名字，或判斷員覺得是對他說的，就回應；旁人聊天、電視才不理（文字照樣寫進日誌，事後查得到）。
async function unsureUtterance(pcm, v) {
  const side = sideWanted();
  if (!side && !bargeWanted()) return;
  let heard;
  try { heard = await stt.transcribe(pcm); } catch (e) { log('插話辨識失敗', e.message); return; }
  const text = (heard.text || '').trim();
  const who = v ? `聲紋 ${v.score.toFixed(2)} ${{ me: '是你', other: '不是你', unsure: '不確定' }[v.who]}` : '沒有聲紋';
  if (!text) return;
  if (isEcho(text, recentSpoken())) { log('插話：是自己的回音，略過「' + text + '」'); probe.emit('echo', text); return; }
  const named = callsXiaoZhuo(text);
  if (v?.who === 'other' && !named) { log(`插話（${who}）「${text}」→ 不是你的聲音、也沒叫我，不理`); probe.emit('not-me', text); return; }
  if (side && sideWanted()) {
    // 背景工作中（WORKING）、他自己有空：有叫小桌才回應，沒叫就不理（你可能在跟別人講話）。
    const r = isStandby(text) && named ? { action: 'STOP', say: '' } : { action: named ? 'LATER' : 'IGNORE', say: '' };
    log(`背景工作中聽到（${who}）「${text}」→ ${r.action}${named ? '（有叫我）' : ''}`);
    probe.emit('decision', { text, action: r.action, say: r.say || '' });
    if (r.action === 'IGNORE' || !sideWanted()) return;
    send('caption', 'user', text);
    if (r.action === 'STOP') { standby(); return; }
    brain.note(SIDE_NOTE);
    ask(text, { followUp: true });
    return;
  }
  return text;   // 他自己在忙：交給下面原本的插話流程（判斷員 → 停下／插進來／等一下／不理）
}

ipcMain.on('barge-utterance', async (_e, bytes, id) => {
  const pcm = new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1);
  const v = voiceChecks.has(id) ? await voiceChecks.get(id) : null;
  if (id === tookOver) {                  // 已經改成一般聆聽了，會從 utterance 那邊進來
    // 例外：比對聲紋的時候你就講完了，畫面端接不起來（take-over-miss），這就是你說的那整段話，直接拿來用
    if (id != null && state === 'listening' && guard.cur?.source === 'barge') { lateBarge = id; handleUtterance(pcm); }
    return;
  }
  let pre = null;                         // 已經辨識好的文字（聲紋不是你或拿不準時，先辨識過了）
  if (v?.who !== 'me' || sideWanted()) {
    pre = await unsureUtterance(pcm, v);
    if (!pre) return;
  }
  if (v?.who === 'me' && turnVoice) {                  // 聲紋比完之前你就講完了：一樣停下來，這段話直接當成你說的
    if (!bargeWanted()) return;
    if (canSoft()) { softYield(null, v); softUtterance(pcm); return; }
    yieldToUser(null, v);
    setState('thinking', '辨識中');
    let heard;
    try { heard = await stt.transcribe(pcm); } catch (e) { log('辨識失敗', e.message); await yielding; resumeAfterYield(); return; }
    log(`聽到（${heard.engine} ${heard.ms}ms）：${heard.text}`);
    if (yielding) await yielding;
    if (!heard.text) { resumeAfterYield(); return; }
    send('caption', 'user', heard.text);
    if (isStandby(heard.text)) { interrupted = null; standby(); return; }
    const w = interrupted;
    interrupted = null;
    if (w) brain.note(`使用者剛才開口打斷了你：你原本${w.doing ? '正在' + w.doing.replace(/^正在/, '') : ''}${w.saying ? '（正在說「' + w.saying.slice(-80) + '」）' : ''}，系統已經讓你停下來聽他說。先回應他下面這句話；他沒有要你停掉或改變原本的事的話，回應完就接著把原本的事做完`);
    ask(heard.text);
    return;
  }
  if (!bargeOn && !pre) return;
  let heard = pre ? { text: pre, ms: 0 } : null;
  if (!heard) try { heard = await stt.transcribe(pcm); } catch (e) { log('插話辨識失敗', e.message); return; }
  const text = (heard.text || '').trim();
  if (!text) return;
  if (!pre && isEcho(text, recentSpoken())) { log('插話：是自己的回音，略過「' + text + '」'); probe.emit('echo', text); return; }
  // 已經回待命了：沒叫他的名字就不接（待命時只有 Hey Jarvis 和快捷鍵叫得動他）
  if (state === 'idle' && !callsXiaoZhuo(text)) { log('插話：辨識好的時候已經回待命、句子裡也沒叫我，不理「' + text + '」'); probe.emit('not-me', text); return; }
  if (state === 'idle' || (state === 'listening' && !confirm)) {   // 辨識的這段時間他剛好忙完了：當成一般的話
    send('stop-listening');
    send('caption', 'user', text);
    if (isStandby(text)) standby(); else ask(text, { followUp: true });
    return;
  }
  // 聽到這句的時候他在幹嘛：在說話就記下正在說的那句，大腦才看得出你是不是在回應他
  const item = { text, verdict: '', saying: state === 'speaking' ? (spoken[spoken.length - 1]?.text || '') : '', doing: state === 'speaking' ? '' : (doing || '處理中') };
  overheard.push(item);                                              // 先記下來，不管後面判斷成什麼
  if (!bargeWanted()) return;
  const verdict = isStandby(text) ? { action: 'STOP' } : await judge.decideFull({ doing, saying: recentSpoken().slice(-160), lastUser, heard: text, earlier: overheard.slice(0, -1).slice(-3), status: cfg.sideChat !== false ? statusText() : '' });
  // 有叫小桌的名字就一定是對他說的：判斷員說不理也改成等一下處理。
  const action = verdict.action === 'IGNORE' && callsXiaoZhuo(text) ? 'LATER' : verdict.action;
  item.verdict = action;
  log(`插話（${heard.ms}ms 辨識）「${text}」→ ${action}`);
  probe.emit('decision', { text, action });
  if (!bargeWanted()) { if (state === 'idle') runLater(); return; }  // 判斷的這段時間他忙完了
  const i = overheard.indexOf(item);
  if (i < 0) return;                                                 // 這句已經交給大腦了
  if (action === 'STOP') {
    overheard.splice(i, 1);
    send('caption', 'user', text);
    await cutOff();
    standby();
  } else if (action === 'CUT_IN') {
    overheard.splice(i, 1);
    send('caption', 'user', text);
    await cutOff();
    noteOverheard();
    brain.note('使用者剛才打斷了你，你原本在做的事已經停下來了，接著他說了下面這句');
    ask(text);
  } else if (action === 'SAY') {           // 問進度：旁邊直接回答，手上的事不停
    overheard.splice(i, 1);
    send('caption', 'user', text);
    say(verdict.say);
  } else if (action === 'LATER') {
    send('caption', 'detail', '等一下處理：' + text);
    ackHeard();                            // 以前這裡不出聲，要等這一輪做完才回，看起來像沒聽到
  }
});

const wakeInSpeech = () => wakeWhileSpeaking({ state, voice: turnVoice, confirm, enrolling }) && !cutting;
const wakeStats = new WakeStats({ log: (s) => log(s) });
async function onWake(score) {
  if (state !== 'idle' && !wakeInSpeech()) return;
  if (isOwnWake(lastPlay)) { log(`喚醒詞：${score.toFixed(2)}，是我自己剛唸到 Hey Jarvis，不算`); probe.emit('own-wake', score); return; }
  log(`聽到 Hey Jarvis（${score.toFixed(2)}，門檻 ${wakeLevel(cfg, inCall())}${inCall() ? '，通話中' : ''}）`);
  if (state === 'speaking') {              // 他在唸提醒、播報：先停下來聽你說。手機那則還在處理的話照做，只停掉唸的
    if (lineTurn) hush(); else { await cutOff(); noteOverheard(); }
    if (state === 'listening' || enrolling || confirm) return;     // 停的這段時間已經換成別的了（例如你按了快捷鍵）
  }
  send('chime');
  listen(8, true, 'direct', 'wake');
}
// 分數接近門檻但沒叫醒：記下來（最多半分鐘一筆），之後調門檻才有資料可以看。
let nearAt = 0;
function onWakeScore(s) {
  const need = wakeLevel(cfg, inCall());
  wakeStats.score(s, need);
  if (s < 0.35 || s >= need || Date.now() - nearAt < 30000) return;
  nearAt = Date.now();
  log(`喚醒詞：有點像但沒過（${s.toFixed(2)}，門檻 ${need}${inCall() ? '，通話中' : ''}）`);
}

// ── 口頭確認 ──────────────────────────────────────────────────────────
function settleConfirm(value) {
  if (!confirm) return;
  const c = confirm;
  confirm = null;
  clearTimeout(c.timer);
  c.resolve(value);
}

// 答得不清楚：再問一次；第二次還是不清楚就當作不同意。
function unclearAnswer() {
  if (!confirm) return;
  if (confirm.tries >= 1) { settleConfirm(false); setState('thinking'); return; }
  confirm.tries++;
  const mine = confirm, seq = speakSeq;
  say('我沒聽清楚。要執行請說「可以」，不要請說「不要」。');
  playChain = playChain.then(() => { if (seq === speakSeq && confirm === mine) listen(15, true); });
}

ipcMain.on('silence', (_e, why) => endListening(typeof why === 'string' && why ? why : '沒聽到你說話'));

// 這次聆聽沒有聽到話就結束（沒人開口、麥克風斷了、超過上限）：不同的聆聽各自收尾，不會停在聆聽。
function endListening(why) {
  if (state !== 'listening') return;
  whyLeft = why;
  endCache = null;
  if (softHold) { setState('thinking'); resumeSoft(); return; }   // 先離開聆聽再接著唸：停在聆聽的話，唸完也不會回來
  if (enrolling?.take) { const t = enrolling.take; enrolling.take = null; setState('thinking'); t(null); return; }
  if (confirm) { setState('thinking'); unclearAnswer(); return; }   // 問了沒人回：再問一次，還是沒有就不做
  if (interrupted) {                      // 停下手上的事聽你說，卻沒聽到：等大腦真的停好，接著做原本的事
    setState('thinking');
    Promise.resolve(yielding).then(() => { if (state === 'thinking' && interrupted) resumeAfterYield(); });
    return;
  }
  setState('idle');
}

// 改成聽你說的那段插話，畫面端已經講完、接不起來：整段話通常已經送到（handleUtterance）；沒有的話馬上結束，不要空等。
ipcMain.on('take-over-miss', (_e, id) => {
  if (id !== tookOver || lateBarge === id) return;
  setTimeout(() => { if (state === 'listening' && tookOver === id && lateBarge !== id && guard.cur?.source === 'barge') endListening('那段話已經講完，沒有接上'); }, 1500);
});
ipcMain.on('mic-state', (_e, text) => log('麥克風：' + String(text).slice(0, 200)));

// 看門狗：聆聽超過絕對上限、或停在辨識中／說話中卻沒有事情在做，就自己復原並寫進日誌。用時鐘算，麥克風沒聲音也有效。
function watchdog() {
  const s = stuck({ state, sinceMs: Date.now() - stateAt, listenOverdue: guard.overdue() || (!guard.cur && Date.now() - stateAt > 60000), turnDone, brainBusy: !!brain?.busy, lineTurn: !!lineTurn, waiting: !!confirm || !!enrolling || !!yielding });
  if (lineQueue.length) pumpLine();
  if (!s) return;
  log(`看門狗：${s.why}，自動復原`);
  probe.emit('watchdog', s);
  if (s.what === 'listening') { send('stop-listening', true); endListening('看門狗：' + s.why); return; }
  if (s.what === 'speaking') hush();
  softHold = null;
  setState('idle');
}

ipcMain.on('utterance', (_e, bytes, why) => {
  if (why && state === 'listening') whyLeft = String(why);
  return handleUtterance(new Int16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength >> 1));
});
async function handleUtterance(pcm) {
  if (state !== 'listening') return;
  if (softHold) { softUtterance(pcm); return; }
  if (enrolling?.take) { const t = enrolling.take; enrolling.take = null; setState('thinking', '記下你的聲音'); t(pcm); return; }
  const tookOverTurn = !!yielding;
  const voiceJob = voiceOn() && !fromKey && !tookOverTurn ? voiceprint.check(pcm.length > 30 * 16000 ? pcm.subarray(0, 30 * 16000) : pcm).catch((e) => { log('聲紋比對失敗', e.message); return null; }) : null;
  setState('thinking', '辨識中');
  let heard;
  hearing++;
  try {
    heard = await transcribeHeard(pcm);
  } catch (e) {
    log('辨識失敗', e.message);
    if (confirm) { settleConfirm(false); setState('thinking'); } else setState('idle', '語音辨識失敗');
    return;
  } finally { hearing--; }
  log(`聽到（${heard.engine} ${heard.ms}ms）：${heard.text}`);
  if (state !== 'thinking') return;       // 辨識期間被快捷鍵打斷了
  const v = await voiceJob;
  if (v) log(`聲紋 ${v.score.toFixed(2)} → ${{ me: '是你', other: '不是你', unsure: '不確定' }[v.who]}`);
  // 剛喊過 Hey Jarvis（direct）或句子裡有叫他：就算聲紋不像也照樣回應，交給大腦判斷（不是對他說的他會回〔略過〕）。
  // 以前這裡整段不理、直接回待命，喊了他、講完卻一點反應都沒有。
  const keepAnyway = v?.who === 'other' && heard.text && !confirm && (listenMode === 'direct' || callsXiaoZhuo(heard.text));
  if (keepAnyway) {
    log(`聲紋不像你（${v.score.toFixed(2)}），但${listenMode === 'direct' ? '剛喊過我' : '有叫我'}：照樣回應「${heard.text}」`);
    brain.note('這句話的聲紋不太像使用者本人（可能是聲紋不準，也可能是旁人或電視）。如果明顯不是對你說的，只回〔略過〕；不然就照常回應');
  }
  if (v?.who === 'other' && heard.text && !keepAnyway) {   // 旁人或電視說的：不理
    log('不是你的聲音，不理：「' + heard.text + '」');
    probe.emit('not-me', heard.text);
    if (confirm) { listen(15, false); return; }
    setState('idle');
    return;
  }
  if (confirm) {
    const answer = heard.text ? readAnswer(heard.text) : 'unclear';
    if (heard.text) send('caption', 'user', heard.text);
    if (answer === 'unclear') { unclearAnswer(); return; }
    settleConfirm(answer === 'yes');
    setState('thinking');
    return;
  }
  if (yielding) await yielding;            // 剛打斷他：等大腦真的停好，這一輪才不會跟被打斷的那一輪混在一起
  if (!heard.text) { if (interrupted) resumeAfterYield(); else setState('idle'); return; }
  send('caption', 'user', heard.text);
  if (isStandby(heard.text)) { interrupted = null; standby(); return; }
  if (WANT_ENROLL.test(heard.text)) { interrupted = null; setState('idle'); enrollVoice(); return; }
  if (interrupted) {
    const w = interrupted;
    interrupted = null;
    brain.note(`使用者剛才開口打斷了你：你原本${w.doing ? '正在' + w.doing.replace(/^正在/, '') : ''}${w.doing && w.saying ? '，而且' : ''}${w.saying ? '正在說「' + w.saying.slice(-80) + '」' : ''}，系統已經讓你停下來聽他說。先回應他下面這句話；他沒有要你停掉或改變原本的事的話，回應完就接著把原本的事做完`);
  }
  ask(heard.text, { followUp: listenMode === 'followup' && !tookOverTurn });
}

// 聽完你說的話卻是空的（沒聽清楚）：讓大腦接著做原本的事。
function resumeAfterYield() {
  const w = interrupted;
  interrupted = null;
  if (!w.doing) { setState('idle'); return; }
  brain.note('剛才好像有人開口，系統讓你停了一下，但沒聽到內容');
  ask('（剛才沒聽清楚使用者說什麼）請接著把剛才被打斷的事做完。', { overheard: true });
}

function ask(text, opts = {}) {
  // 手機、LINE 的訊息正在處理，這時你在電腦前說了話：先應一聲，那則做完馬上輪到你。
  if (!opts.line && lineTurn && !turnDone) {
    voiceLater.push({ text, opts });
    log('手機的訊息還在處理，電腦前這句先排著：' + String(text).slice(0, 60));
    noFollowUp = true;
    if (opts.overheard) setState('idle'); else say('好，我聽到了，手機那則回完就處理。');
    return;
  }
  // 電腦前正在聽、在說話時來了手機訊息：大腦有空就馬上處理，聆聽和正在唸的話照常，兩邊互不影響。
  if (opts.line && state !== 'idle') { askAside(text, opts); return; }
  probe.emit('ask', { text, opts });
  turnVoice = opts.line || opts.proactive || opts.system ? false : opts.overheard ? turnVoice || !!opts.directed : true;
  lastUser = opts.overheard || opts.proactive ? lastUser : text;
  holding = opts.proactive || opts.line ? [] : null;   // LINE 的這一輪也不唸，回覆另外收集起來傳回 LINE
  lineTurn = opts.line || null;
  if (pendingSurprise && !opts.proactive && !opts.overheard && !opts.line) dropSurprise('使用者回來後先跟你說了別的事');
  // 最近看過一眼螢幕的話，讓大腦知道你剛才在做什麼（每次觀察只講一次）。
  const o = observer?.last;
  if (o && !o.noted && Date.now() - o.at < 40 * 60000) { o.noted = true; brain.note(`你 ${Math.round((Date.now() - o.at) / 60000)} 分鐘前看了一眼螢幕：使用者在${o.activity}`); }
  lastOverheardTurn = !!opts.overheard;
  standbyWanted = false;
  doing = '';
  softHold = null;
  fgSteps = [];
  turnAt = Date.now();
  accepting = true;
  resetSpeech();
  turnDone = false;
  noFollowUp = false;
  skipped = false;
  sentencesQueued = sentencesPlayed = 0;
  setState('thinking');
  const src = opts.line ? lineSource(opts.line) : opts.proactive ? 'proactive' : opts.overheard ? 'overheard' : 'voice';
  getFront().begin({ text: String(text).replace(/^(〔[^〕]*〕\s*)+/, '').split('\n')[0], source: src });
  brain.send(text, opts);
}
const lineSource = (m) => (m.call ? 'call' : String(m.userId || '').startsWith('phone:') ? 'phone' : 'line');

// 聆聽中、說話中處理手機或 LINE 的訊息：只開大腦那一輪，不碰畫面狀態、麥克風和正在唸的句子。
function askAside(text, opts) {
  probe.emit('ask', { text, opts });
  log(`${chanName(opts.line)}：電腦前正在${{ listening: '聆聽', speaking: '說話', thinking: '辨識' }[state]}，訊息同時處理，不用等`);
  lineTurn = opts.line;
  lastOverheardTurn = false;
  doing = '';
  fgSteps = [];
  turnAt = Date.now();
  accepting = true;
  resetSpeech();
  turnDone = false;
  skipped = false;
  updateBarge();
  getFront().begin({ text: String(text).replace(/^(〔[^〕]*〕\s*)+/, '').split('\n')[0], source: lineSource(opts.line) });
  brain.send(text, opts);
}

// 你說「待機」：不等大腦，馬上回一聲就停止聆聽，直到你再喊 Hey Jarvis 或按快捷鍵。
function standby() {
  log('待機');
  standbyWanted = true;
  noteOverheard();
  brain?.note('使用者剛才叫你待機，系統已經讓你待機了');
  if (!lineTurn) turnDone = true;          // 手機那則還在處理的話照做
  noFollowUp = true;
  sentencesQueued = sentencesPlayed = 0;
  say('好。');
}

// ── 快捷鍵：待命時開始聽；其他時候打斷 ────────────────────────────────
async function onHotkey() {
  if (enrolling) return;                   // 登記聲紋中：一句一句照著唸就好
  if (state === 'listening') whyLeft = '你按了快捷鍵';
  if (softHold) { softHold = null; send('stop-listening'); setState('thinking'); }
  if (state === 'idle' && stt?.note && !stt.remoteReady) { notify('小桌', stt.note + '。好了就能說話。'); return; }
  if (state === 'idle') { listen(12, false, 'direct', 'hotkey'); fromKey = true; return; }
  if (state === 'listening' && !confirm) { send('stop-listening'); setState('idle'); return; }
  // 正在說話、做事、或在等你回答「可以嗎」：全部停下來，沒同意的動作一律不做。
  await cutOff();
  noteOverheard();
  listen(12, false, 'direct', 'hotkey');
  fromKey = true;
}

// ── 個人助理：記憶、對話紀錄、提醒待辦，以及剪貼簿／通知／開啟 ──────────
function notify(title, body) {
  if (LISTEN_TEST) return;                 // 測試不要跳通知給你
  try {
    if (!Notification.isSupported()) return;
    new Notification({ title, body: paragraphize(body).slice(0, 300), icon: path.join(HERE, 'web', 'icon.png') }).show();
  } catch (e) { log('通知失敗', e.message); }
}

// 直接打開不會執行程式的檔案類型；其他副檔名（程式、腳本、捷徑、不認得的）都先口頭問過。
const SAFE_OPEN = /\.(txt|md|log|csv|tsv|json|xml|ya?ml|pdf|docx?|xlsx?|pptx?|odt|ods|odp|rtf|png|jpe?g|gif|webp|bmp|svg|ico|mp3|wav|m4a|flac|ogg|mp4|mkv|mov|webm|avi|zip|7z|html?)$/i;

function makeAssist(dir, onDue) {
  const host = {
    readClipboard: async () => clipboard.readText(),
    writeClipboard: async (t) => clipboard.writeText(t),
    notify: async (title, body) => notify(title, body),
    open: async (target) => {
      if (/^https?:\/\//i.test(target)) { await shell.openExternal(target); return '已用瀏覽器打開。'; }
      if (/^[a-z][a-z0-9+.-]{1,}:/i.test(target) && !/^[a-z]:[\\/]/i.test(target)) throw new Error('只能打開 http 或 https 的網址。');
      if (!fs.existsSync(target)) throw new Error('找不到這個路徑：' + target);
      if (cfg.confirm !== 'bypass' && !fs.statSync(target).isDirectory() && !SAFE_OPEN.test(target)) {
        const ok = brain?.confirm ? await brain.confirm('我要打開 ' + path.basename(target) + '，這可能會執行程式。可以嗎？', target) : false;
        if (!ok) throw new Error('使用者沒有同意打開這個檔案，所以沒有打開。');
      }
      const err = await shell.openPath(target);
      if (err) throw new Error('打不開：' + err);
      return '已打開。';
    },
  };
  return {
    memory: new Memory(path.join(dir, 'memory')),
    journal: new Journal(path.join(dir, 'journal')),
    planner: new Planner(dir, onDue),
    host,
  };
}

// 提醒到了：先跳通知（就算小桌正在忙也看得到），等他待命時再開口。唸完才從清單上劃掉。
function onDue(r) {
  notify('小桌提醒', r.text);
  // 你不在電腦前：提醒也用 LINE 傳一份（line.remindWhenAway 設成 false 就不傳）。
  // 通話、開會時不會唸出來，也一樣傳。
  if (cfg.line.remindWhenAway !== false && ((presence && !presence.canSpeak()) || inCall())) for (const id of awayTargets()) lineSend({ userId: id }, '提醒你：' + r.text);
  dueQueue.push({ kind: 'reminder', item: r });
  if (state === 'idle') deliverDue();
}

// 背景工作做完：一樣先跳通知，等小桌有空再唸結果。
// 派去處理某項待辦的背景工作結束了：做完就把待辦標完成，沒做完就記一句。
function onTodoTaskFinished(t) {
  const p = assist?.planner;
  if (!p) return;
  const todo = p.todos().find((x) => (t.todo && x.id === t.todo) || (x.task && x.task.id === t.id && (!x.task.started || x.task.started === t.started)));
  if (!todo || (todo.task && todo.task.started && todo.task.started !== t.started)) return;
  try {
    if (t.status === 'done') {
      p.completeTodo(todo.id, `背景工作 #${t.id}「${t.title}」做完了`);
      brain?.note(`待辦 #${todo.id}「${todo.text.slice(0, 40)}」的背景工作做完了，系統已經把這項標成完成；結果其實沒做到的話用 update_todo reopen 改回來`);
    } else p.updateTodo(todo.id, { note: `背景工作 #${t.id}${t.status === 'cancelled' ? '被取消了' : '沒做完：' + (t.error || '原因不明').slice(0, 80)}` });
  } catch (e) { log('待辦更新失敗：' + e.message); }
}

// 每日待辦追蹤：設定在 config.json 的 todoFollowup（{ at: '08:30', enabled: true, line: true }，都可以不寫）。
// App 或大腦改過的時間存在資料夾的 todo-followup.json，以那個為準。
function startFollowup() {
  if (!assist?.planner) return;
  const c = cfg.todoFollowup || {};
  const dataDir = process.env.XIAOZHUO_DATA_DIR || DATA_DIR;
  try {
    followup = new TodoFollowup({ dir: dataDir, planner: () => assist?.planner, tasks, log, defaults: { at: c.at || '08:30', enabled: c.enabled !== false },
      suggest: (items) => todoSuggest(items),
      send: async (text) => {
        const to = [];
        if (phone?.devices.size) { await phone.answer({ userId: 'phone:*' }, text); to.push('手機 App'); }
        if (line && c.line !== false) for (const id of line.owners) {
          try { await line.push(id, text); if (!to.includes('LINE')) to.push('LINE'); } catch (e) { log('每日待辦追蹤：LINE 送不出去：' + e.message); }
        }
        if (!to.length) notify('小桌待辦追蹤', text.slice(0, 200));
        return to;
      },
      onSent: (f) => brain?.note(`系統剛把每日待辦追蹤傳到手機和 LINE，編號對照：${f.items.map((x) => `第${x.n}項=#${x.id}`).join('、')}；他回「第幾項…」時照這個對照處理（細節 list_todos）`),
    });
    assist.followup = () => followup;
    extras?.addRoutes(followup.routes({
      // 待辦留言：當成手機傳來的一則訊息交給大腦去辦
      forward: (dev, text) => { if (!phone) return 0; const msg = phone.post({ from: 'me', device: dev, text, via: 'todo' }); phone.enqueue(() => phone.prepare(dev, text, [], msg)); return msg.seq; },
    }));
    if (!TESTING) followup.start();
    const s = followup.settings();
    log('每日待辦追蹤：' + (s.enabled ? '每天 ' + s.at : '關閉') + (followup.state.lastDay ? '，上次 ' + followup.state.lastDay : ''));
  } catch (e) { followup = null; log('每日待辦追蹤開不起來：' + e.message); }
}

// 每一項待辦的建議下一步：用 Haiku 跑一次（沒有工具）。做不出來回 null，由 todo-followup.mjs 用預設的建議。
async function todoSuggest(items) {
  const recent = tasks.list.slice(-15).map((t) => `#${t.id}「${t.title}」${t.status}${t.error ? '：' + t.error.slice(0, 60) : ''}`);
  const text = await askOnce({ cfg, model: cfg.reviewModel || 'claude-haiku-5-5', system: '你幫使用者的助理想每一項待辦的下一步建議，只回 JSON。', content: suggestPrompt(items, recent) });
  return parseSuggestions(text);
}

function onTaskFinished(t) {
  log(`背景工作 #${t.id}「${t.title}」${t.status}${t.error ? '：' + t.error : ''}`);
  if (t.status === 'cancelled') return;
  if (t.lineTo && chanOf({ userId: t.lineTo })) {
    const ok = t.status === 'done';
    const body = (t.result || '').trim() || (ok ? '做好了。' : '');
    lineSend({ userId: t.lineTo }, ok ? `背景的「${t.title}」做好了。\n\n${body}` : `背景的「${t.title}」沒有做完，原因是${(t.error || '不明').slice(0, 120)}。\n\n${body}`);
    brain?.note(`背景工作 #${t.id}「${t.title}」${ok ? '完成' : '沒有完成'}，系統已經把結果用 LINE 傳給使用者了：${body.slice(0, 120)}`);
    return;
  }
  notify('小桌背景工作' + (t.status === 'done' ? '完成' : '沒有完成') + '：' + t.title, t.result || t.error);
  dueQueue.push({ kind: 'task', item: t });
  if (state === 'idle') deliverDue();
}

function sayAll(text) {
  const parts = [];
  const sp = new SentenceSplitter((s) => parts.push(s));
  sp.push(text);
  sp.flush();
  for (const s of parts) say(s);
}

let dueHeld = false;
function deliverDue() {
  if (state !== 'idle' || !dueQueue.length || enrolling || confirm || lineTurn) return;
  // 你在通話、開會：不出聲（通知已經跳過了），等通話結束再唸。
  if (inCall()) {
    const i = dueQueue.findIndex((x) => x.kind === 'creds'), to = awayTargets()[0];
    if (i >= 0 && to) { const { item } = dueQueue.splice(i, 1)[0]; log('帳密表單回來了（通話中，改在手機上回覆）：' + item.name); lineQueue.push({ userId: to, text: item.prompt, at: Date.now() }); pumpLine(); }
    if (!dueHeld && dueQueue.length) { dueHeld = true; log(`通話中：${dueQueue.length} 件要唸的先留著，通話結束再說`); }
    return;
  }
  dueHeld = false;
  const { kind, item } = dueQueue.shift();
  if (kind === 'creds') {                  // 使用者在手機填好帳密表單：叫大腦接著把要登入的事做完
    log('帳密表單回來了：' + item.name + ' → ' + item.result.action);
    ask(item.prompt, { overheard: true, system: true });
    return;
  }
  setState('speaking');                    // 馬上佔住狀態，同時到期的下一則才不會插進來
  send('chime');
  turnDone = true;
  sentencesQueued = sentencesPlayed = 0;
  if (kind === 'reminder') {
    const r = item;
    const line = (r.late ? '剛才有一個提醒過了時間：' : '提醒你，') + r.text;
    log('提醒 #' + r.id + '：' + r.text);
    try { assist.journal.add({ note: '提醒', user: '', reply: line }); } catch {}
    brain?.note('系統剛才已經把一則提醒唸給使用者聽了，內容是：' + r.text);
    send('caption', 'user', '〔提醒〕');
    noFollowUp = true;
    say(line);
    playChain = playChain.then(() => { try { assist.planner.ack(r.id); } catch {} });
    return;
  }
  if (kind === 'speak') {                  // 另一台傳來的話、另一台做完的結果
    try { assist.journal.add({ note: item.caption, user: '', reply: item.line }); } catch {}
    brain?.note(item.note);
    send('caption', 'user', '〔' + item.caption + '〕');
    noFollowUp = true;                     // 播報完不開麥克風
    sayAll(item.line);
    return;
  }
  const t = item;
  const ok = t.status === 'done';
  const body = (t.result || '').trim() || (ok ? '做好了。' : '');
  const line = ok ? `背景的「${t.title}」做好了。${body}` : `背景的「${t.title}」沒有做完，原因是${(t.error || '不明').slice(0, 80)}。${body}`;
  try { assist.journal.add({ note: '背景工作', user: '', reply: line }); } catch {}
  brain?.note(`背景工作 #${t.id}「${t.title}」${ok ? '完成' : '沒有完成'}，系統已經把結果唸給使用者聽了：${body.slice(0, 120)}`);
  send('caption', 'user', '〔背景工作〕' + t.title);
  noFollowUp = true;                       // 唸完不開麥克風：要接話喊 Hey Jarvis
  sayAll(line);
}

// ── 口頭確認 ──────────────────────────────────────────────────────────
// question：唸出來的問題；detail：實際要執行的內容，顯示在畫面和通知上，讓你看得到真正要做什麼。
function askConsent(question, detail, inbox = true) {
  return new Promise((resolve) => {
    settleConfirm(false);
    hush();
    let fromPhone = null;
    const mine = { resolve: (v) => { fromPhone?.('你在電腦前回答了，或等太久當作不要'); resolve(v); }, tries: 0, timer: null };
    mine.timer = setTimeout(() => { if (confirm === mine) { settleConfirm(false); if (state === 'listening') { send('stop-listening'); setState('thinking'); } } }, 90000);
    confirm = mine;
    // 同一件也放進手機 App 的「待你決定」：從手機回覆跟口頭回答一樣算數。
    if (inbox) fromPhone = extras?.consent({ question, detail, source: 'voice' }, ({ yes, text }) => {
      if (confirm !== mine) return;
      if (text) brain?.note(`使用者從手機回覆「${String(question).slice(0, 60)}」：${text}`);
      settleConfirm(yes);
      if (state === 'listening') { send('stop-listening'); setState('thinking'); }
    }) || null;
    if (detail) { send('caption', 'detail', '需要你同意：' + detail); notify('小桌需要你同意', detail); }
    const seq = speakSeq;
    // 你正在用語音跟他對話：問完直接聽你回答。其他時候（背景工作要問的、主動開口）不自己打開聆聽，喊他或按快捷鍵再回答。
    const auto = turnVoice && !inCall();
    say(auto ? question : question + '要回答的話，' + (wake ? '喊 Hey Jarvis' : '按快捷鍵') + '再說可以或不要。');
    playChain = playChain.then(() => { if (seq !== speakSeq || confirm !== mine) return; if (auto) listen(20, true); else if (state === 'speaking') setState('idle'); });
  });
}

// 背景工作要你同意：不打斷正在進行的對話，等小桌有空（待命）時才開口問；一次問一件。
let consentChain = Promise.resolve();
function backgroundConsent(task, question, detail) {
  notify('小桌背景工作「' + task.title + '」等你同意', detail || question);
  // 手機 App 的「待你決定」也放一件：在手機回覆就不用等小桌有空開口問。
  let phoneAnswer, asking = null;
  const done = extras?.consent({ question, detail, source: 'task', what: `背景工作「${task.title}」要做的` }, ({ yes, text }) => {
    phoneAnswer = yes;
    if (asking && confirm === asking) { settleConfirm(yes); if (state === 'listening') { send('stop-listening'); setState('thinking'); } }
    if (text && !yes) setTimeout(() => tasks.tell(task.id, `使用者對「${String(question).slice(0, 80)}」的回覆（那一步先不做）：${text}`).catch?.(() => {}), 500);
  });
  const job = consentChain.then(async () => {
    const until = Date.now() + 10 * 60000;
    while (!(state === 'idle' && !confirm && turnDone && !inCall())) {   // 通話中不出聲問：等通話結束，或你在手機回覆
      if (phoneAnswer !== undefined) return phoneAnswer;
      if (Date.now() > until || task.status !== 'running') return false;
      await new Promise((r) => setTimeout(r, 400));
    }
    if (phoneAnswer !== undefined) return phoneAnswer;
    if (task.status !== 'running') return false;
    setState('speaking');
    turnDone = true;
    sentencesQueued = sentencesPlayed = 0;
    send('chime');
    send('caption', 'user', '〔背景工作〕' + task.title);
    const p = askConsent('背景的「' + task.title + '」要先問你：' + question, detail, false);
    asking = confirm;
    const ok = await p;
    if (state === 'thinking') setState('idle');
    return ok;
  });
  consentChain = job.catch(() => {});
  job.finally(() => done?.('已經回答了，或等太久當作不要')).catch(() => {});
  return job;
}

// ── 大腦 ──────────────────────────────────────────────────────────────
// 代填帳密：保管庫（DPAPI 加密）、手機的 /phone/creds（表單只送手機）、刪除前到手機確認、系統匣選單。設定在 config.json 的 credentials（都可以不寫）。
function startCreds() {
  try {
    creds = startCredentials({ dataDir: process.env.XIAOZHUO_DATA_DIR || DATA_DIR, here: HERE, control, cfg: cfg.credentials, phone, apns: phone?.o.apns || null, extras, log, notify, brain: () => brain,
      onChange: () => { if (tray) tray.setContextMenu(trayMenu()); },
      // request_credential 不等表單：使用者在手機填好（或選第三方登入）後，排進待辦，閒下來時叫小桌接著做；選「這次不要」只記一筆。
      onAnswered: ({ name, service, result, source, text }) => {
        if (result.action !== 'saved' && result.action !== 'thirdparty') { brain?.note(text); return; }
        const prompt = `〔系統通知〕${text}
請接著把剛才要登入「${service}」的事做完${source === '背景工作' ? '（當初是背景工作要登入的：那個背景工作多半已經結束，用 start_background_task 重新交代，說明帳密已經存在 ' + name + '）' : ''}；做完用一兩句告訴使用者結果。`;
        dueQueue.push({ kind: 'creds', item: { name, result, prompt } });
        if (state === 'idle') deliverDue();
      } });
    setCredentialService(creds.svc);
    extras?.addRoutes(creds.routes);
    log(`帳密保管庫：已存 ${creds.vault.list().length} 筆`);
    if (tray) tray.setContextMenu(trayMenu());
  } catch (e) { creds = null; log('帳密保管庫開不起來：' + e.message); }
}

let testBrain = null;          // 測試時換成假的大腦（test/listenflow.mjs）
function startBrain() {
  // 大腦用哪一家模型看設定（provider、providerModel、fallbacks）；預設 Claude。
  brain = testBrain ? testBrain() : createBrain(cfg, assist, { tasks, peer, log, phone, showPairing,
    front: { interjection: () => { const t = getFront().interjection(); if (t) log('前台做很久，把排隊的訊息插給大腦看'); return t; }, reply: replyQueued } });
  brain.on('notice', (s) => log('大腦：' + s));
  brain.on('degraded', (d) => { if (d.login) login?.fail('大腦'); });   // 主要的金鑰不能用，這一句由備援模型回答了
  brain.control = control;
  brain.peerMeta = () => (lineTurn ? { lineTo: lineTurn.userId } : {});   // 從 LINE 交代派給另一台的工作：結果也用 LINE 回
  // 大腦有時會在兩次工具呼叫之間冒出英文旁白（「Now I'll…」）。整句沒有中文的先扣著：
  // 後面接著用工具就丟掉，後面是正常回覆或這一輪結束才唸出來。
  let held = [];
  const speak = (s) => (lineTurn?.call && phone ? (lineTurn.spoken = true, phone.callSay(lineTurn.userId, s)) : lineTurn ? 0 : holding ? holding.push(s) : softHold ? softHold.push(s) : say(s));
  const release = () => { for (const s of held) speak(s); held = []; };
  const splitter = new SentenceSplitter((s) => {
    if (!accepting || skipped) return;
    // 大腦判斷剛才聽到的是旁人在說話：什麼都不唸，這一輪結束就回到待命。
    if (s.replace(/[\s〔〕\[\]【】「」。.]/g, '') === '略過') { skipped = true; if (!lineTurn) noFollowUp = true; log('略過：不是對小桌說的'); return; }
    if (!/[㐀-鿿]/.test(s) && s.length > 12) { held.push(s); return; }
    release();
    speak(s);
  });
  resetSpeech = () => { splitter.reset(); held = []; };
  brain.on('text', (d) => { front?.say(d); if (lineTurn) lineTurn.cur += d; if (accepting) splitter.push(d); });
  brain.on('break', () => { if (lineTurn) lineBlock(lineTurn); if (accepting) splitter.flush(); });
  const TOOL_LABEL = { Agent: '派小幫手', Task: '派小幫手', start_background_task: '交給背景', list_background_tasks: '查背景工作', get_background_result: '讀背景結果', cancel_background_task: '取消背景工作', go_standby: '待機', patrol_control: '巡檢設定', remember: '寫入記憶', recall: '讀取記憶', forget: '刪除記憶', search_history: '查對話紀錄', set_reminder: '設定提醒', list_reminders: '查提醒', cancel_reminder: '取消提醒', add_todo: '加待辦', list_todos: '查待辦', complete_todo: '完成待辦', update_todo: '改待辦', todo_followup_settings: '待辦追蹤設定', read_clipboard: '讀剪貼簿', write_clipboard: '寫剪貼簿', show_notification: '發通知', open_item: '開啟', look_at_screen: '看螢幕', mouse_click: '操作滑鼠', mouse_drag: '操作滑鼠', mouse_scroll: '操作滑鼠', type_text: '輸入文字', press_keys: '按鍵', request_credential: '問帳密', type_credential: '代填帳密', list_credentials: '查帳密清單', delete_credential: '刪除帳密' };
  brain.on('tool', (name, input) => {
    probe.emit('tool', name);
    front?.step(name, input);
    if (lineTurn) lineTurn.cur = '';     // 用工具之前的過場話不傳
    if (!accepting) return;
    held = [];
    const label = TOOL_LABEL[name.replace('mcp__xiaozhuo__', '')] || name;
    if (state !== 'listening') send('activity', label);
    doing = '正在' + label;
    fgSteps.push(label);
    if (fgSteps.length > 6) fgSteps.shift();
    if (lineTurn && (state !== 'thinking' || hearing)) return;   // 手機那則在旁邊處理：電腦前的聆聽、說話不動
    if (state !== 'speaking' && !softHold) setState('thinking', label);
  });
  brain.on('done', (r) => {
    brainFails = 0;
    turnDone = true;
    front?.end();
    if (r.login) { if (!lastOverheardTurn && !holding) unanswered = lastUser; login?.fail('大腦'); }
    else if (r.ok) login?.ok();
    if (!accepting) return;                // 這一輪是被打斷的：殘留的話不唸，狀態交給快捷鍵那邊
    splitter.flush();
    release();
    if (lineTurn) { finishLine(r); return; }
    if (softHold) { if (!r.ok && !r.login) softHold.push('這次沒有做完，原因是：' + String(r.error).slice(0, 80)); return; }   // 你正在說話：等聽完再唸
    if (holding) { const lines = holding; holding = null; holdSurprise(r.ok && !skipped ? lines : []); return; }
    if (r.login) { noFollowUp = true; say(LOGIN_SAY); }
    else if (!r.ok) say('這次沒有做完，原因是：' + String(r.error).slice(0, 80));
    if (sentencesQueued === 0) {
      if (runLater()) return;
      // 忙的時候聽到的話，大腦覺得不是對他說的：別馬上待機，再聽幾秒。
      // 剛才要是你在跟他說話、只是沒聽清楚，直接再說一次就好，不用再喊 Hey Jarvis。
      if (skipped && lastOverheardTurn && canFollowUp()) { log('略過之後再聽幾秒'); listen(cfg.followUpSeconds, false, 'followup'); }
      else setState('idle');
    }
    else afterSpeech();
  });
  brain.on('error', (e) => {
    log('大腦錯誤', e.message);
    front?.end();
    settleConfirm(false);
    const midTurn = !turnDone;
    turnDone = true;
    if (e.login) {
      login?.fail('大腦');
      if (lineTurn) { failLine(LOGIN_WHY); return; }
      if (holding) { holding = null; if (state === 'thinking') setState('idle'); return; }
      if (midTurn && accepting) { unanswered = lastUser; noFollowUp = true; say(LOGIN_SAY); }
      else if (state === 'thinking') setState('idle');
      return;
    }
    if (lineTurn) { failLine('我這邊出了點問題：' + e.message); return; }
    if (holding) { holding = null; if (state === 'thinking') setState('idle'); return; }   // 主動開口失敗：不出聲
    if (brainFails === 0 && accepting) say('我這邊出了點問題，請再說一次。');
    else if (state === 'thinking') setState('idle', '大腦沒有回應');
  });
  brain.on('closed', () => {
    settleConfirm(false);
    front?.end();
    if (lineTurn) failLine('我的大腦剛才重新啟動了，那件事沒有做完，請再傳一次。');
    brainFails++;
    const wait = Math.min(60000, 1000 * 2 ** Math.min(brainFails, 6));   // 2 秒、4 秒…最多一分鐘
    log(`大腦工作階段結束，${Math.round(wait / 1000)} 秒後重新啟動（連續第 ${brainFails} 次）`);
    if (brainFails === 4) notify('小桌的大腦一直啟動失敗', '請右鍵系統匣圖示 → 設定 API 金鑰，確認金鑰和網路都正常。');
    if (state === 'thinking') setState('idle', '大腦重新啟動中');
    brainTimer = setTimeout(startBrain, wait);
  });
  brain.confirm = (q, d) => (lineTurn ? lineConsent(lineTurn, q, d) : askConsent(q, d));
  brain.on('standby', () => { noFollowUp = true; standbyWanted = true; log('大腦判斷要待機'); });
  // 斷線自動重連（reconnect.mjs）：大腦自己會等網路回來再接著做。這裡只負責讓人知道在等：
  // 等超過幾秒（不是一下下的小斷線）才講一次、手機 App 上顯示「等網路重連中」，網路回來就收掉。
  let netTimer = null, netTold = false;
  const netStatus = (on, since) => { try { phone?.setNetStatus(on, on ? WAITING_TEXT : '', since || 0); } catch {} };
  brain.on('reconnecting', (w) => {
    if (w.first) log(`大腦：連不上伺服器（${String(w.why || '').slice(0, 80)}），${WAITING_TEXT}`);
    else log(`大腦：${WAITING_TEXT}，第 ${w.attempt} 次，${Math.round((w.delay || 0) / 1000)} 秒後再試`);
    if (netTimer || netTold) return;
    netTimer = setTimeout(() => {
      netTimer = null;
      if (!brain?.netWait || turnDone) return;
      netTold = true;
      netStatus(true, brain.netWait.since);
      if (lineTurn || holding || !accepting) return;
      setState('thinking', WAITING_TEXT);
      say('網路好像斷了，我等它恢復，再從剛才的進度接著做。');
    }, 12000);
  });
  brain.on('reconnected', (w) => {
    clearTimeout(netTimer);
    netTimer = null;
    log(`大腦：網路恢復（等了 ${Math.round((w.ms || 0) / 1000)} 秒），接著做`);
    if (netTold) { netTold = false; netStatus(false); if (state === 'thinking') setState('thinking', '接著做'); }
  });
  brain.on('done', () => { clearTimeout(netTimer); netTimer = null; if (netTold) { netTold = false; netStatus(false); } });
  brain.start();
}

// 聆聽和手機訊息的流程測試（npm run listentest）：用這個檔真的流程和真的畫面端，只把大腦、語音、辨識、手機換成假的。
async function listenTestRun() {
  const { listenTest } = await import('./test/listenflow.mjs');
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'xiaozhuo-listen-'));
  let ok = false;
  setTimeout(() => { log('測試逾時，最後狀態 ' + state); app.exit(2); }, 10 * 60000);
  try {
    ok = await listenTest({ cfg, log, probe, root, emit: (ch, ...a) => ipcMain.emit(ch, {}, ...a), page: (js) => win.webContents.executeJavaScript(js),
      start: async (f) => {
        ({ stt, tts, judge, phone, presence, micWatch } = f);
        testBrain = f.brain;
        voiceprint = f.voiceprint;
        assist = makeAssist(path.join(root, 'data'), onDue);
        tasks = Object.assign(new EventEmitter(), { list: [], running() { return this.list.filter((t) => t.status === 'running'); } });
        createWindow();
        win.webContents.setAudioMuted(true);
        await new Promise((r) => win.webContents.once('did-finish-load', r));
        startBrain();
        wake = new Wake(process.env.LISTEN_MODELS || MODELS(), { threshold: () => wakeLevel(cfg, inCall()), onWake, onScore: onWakeScore });
        await wake.load();
        micWatch.on('change', () => { updateBarge(); if (state === 'idle') { deliverDue(); checkSurprise(); } });
        setInterval(watchdog, 500);
        send('info', { model: '', hotkey: '', wake: true, robot: false, endpoint: endpointOptions(cfg) });
        setState('idle');
      },
      state: () => state, onHotkey, ask, surprise, onDue, onTaskFinished, comeBack, onChatMessage, deliverDue, backgroundConsent, brain: () => brain,
      setTasks: (list) => { tasks.list = list; send('tasks', list.map((t) => t.title)); updateBarge(); }, bargeOn: () => bargeOn,
      peerSay: (text) => { dueQueue.push({ kind: 'speak', item: { caption: '測試', line: text, note: '' } }); deliverDue(); },
      enroll: () => { enrolling = { take: null }; return enrollStep('請唸這句').finally(() => { enrolling = null; setState('idle'); }); } });
  } catch (e) { log('測試出錯：' + e.stack); }
  try { fs.rmSync(root, { recursive: true, force: true }); } catch {}
  app.exit(ok ? 0 : 1);
}

// ── 視窗與系統匣 ──────────────────────────────────────────────────────
// 外觀：hudMode 'full' 是完整面板（狀態、你說的話、他的回覆），'orb' 只留圓圈；hudScale 整個視窗連內容一起縮放。
const hudScale = () => Math.min(2, Math.max(0.25, Number(cfg?.hudScale) || 1));
const isOrb = () => cfg?.hudMode === 'orb';
function hudBounds() {
  const area = screen.getPrimaryDisplay().workArea;
  const scale = hudScale();
  const w = Math.round((isOrb() ? 250 : 470) * scale), h = Math.round((isOrb() ? 250 : 244) * scale);
  return { width: w, height: h, x: area.x + area.width - w - 16, y: area.y + area.height - h - 16 };
}

function createWindow() {
  const scale = hudScale();
  win = new BrowserWindow({
    ...hudBounds(),
    frame: false, transparent: true, resizable: false, alwaysOnTop: true, skipTaskbar: true, show: !TESTING,
    webPreferences: { preload: path.join(HERE, 'preload.cjs'), backgroundThrottling: false, zoomFactor: scale },
  });
  win.setAlwaysOnTop(true, 'screen-saver');
  // 不讓自己的視窗出現在截圖裡，小桌看螢幕時才看得到被它蓋住的東西。
  if (!SHOT) win.setContentProtection(true);
  win.loadFile(path.join(HERE, 'web', 'index.html'), isOrb() ? { query: { mode: 'orb' } } : {});
  // 視窗可以用滑鼠拖：拖到大半跑出螢幕外（或拔掉螢幕、改解析度）就看不到了，自動移回右下角。
  win.on('moved', keepOnScreen);
  for (const ev of ['display-removed', 'display-metrics-changed']) screen.on(ev, () => setTimeout(keepOnScreen, 500));
}

// 視窗露在任何一個螢幕裡的面積不到一半，就移回主螢幕右下角。
function keepOnScreen() {
  if (!win || win.isDestroyed()) return;
  const b = win.getBounds();
  const seen = Math.max(0, ...screen.getAllDisplays().map(({ workArea: a }) =>
    Math.max(0, Math.min(b.x + b.width, a.x + a.width) - Math.max(b.x, a.x)) * Math.max(0, Math.min(b.y + b.height, a.y + a.height) - Math.max(b.y, a.y))));
  if (seen >= b.width * b.height / 2) return;
  win.setBounds(hudBounds());
  log('視窗跑到螢幕外了，移回右下角');
}

// 從系統匣切換外觀：馬上換（不用重開），並記進設定檔，下次啟動照樣用這個。
function setLook(mode) {
  cfg.hudMode = mode;
  win.setBounds(hudBounds());
  send('look', mode);
  saveSetting('hudMode', mode);
  log('外觀：' + (mode === 'orb' ? '只有核心' : '完整面板'));
}

// 只改設定檔裡的一項，其他照原樣保留。
function saveSetting(key, value) {
  try {
    let user = {};
    try { user = JSON.parse(fs.readFileSync(cfg.file, 'utf8')); } catch (e) { if (e.code !== 'ENOENT') throw e; }
    user[key] = value;
    fs.mkdirSync(path.dirname(cfg.file), { recursive: true });
    fs.writeFileSync(cfg.file, JSON.stringify(user, null, 2));
  } catch (e) { log('設定檔寫不進去：' + e.message); }
}

// ── 大腦用哪一家模型 ──────────────────────────────────────────────────
let sendInfo = () => {};
function brainLabel() {
  const t = chainFor(cfg).chain[0];
  return (t.api === 'anthropic' ? '' : t.provider.toUpperCase() + ' ') + targetLabel(t);
}

// 系統匣的「大腦模型」選單：Claude 一定列出；其他家有金鑰（或是本機伺服器）才列出來，每家底下列常用模型。
function modelMenu() {
  const dir = path.dirname(cfg.file);
  const keys = loadKeys(dir);
  const cur = chainFor(cfg).chain[0];
  const items = [];
  for (const [id, p] of Object.entries(PROVIDERS)) {
    const usable = id === 'anthropic' || p.keyless || keyFor(id, { cfg, keys });
    if (!usable) continue;
    const models = (cfg.providers?.[id]?.models?.length ? cfg.providers[id].models : p.models);
    const list = models.length ? models : [cfg.providers?.[id]?.model || ''].filter(Boolean);
    if (!list.length) continue;
    items.push({ label: p.name, submenu: list.map((m) => ({ label: m, type: 'radio', checked: cur.provider === id && cur.model === m, click: () => setBrainModel(id, m) })) });
  }
  items.push({ type: 'separator' });
  items.push({ label: '設定 API 金鑰…', click: showSetup });
  items.push({ label: '進階：直接編輯 keys.json', click: () => shell.openPath(keysTemplate(dir)) });
  return items;
}

function setBrainModel(provider, model) {
  if (provider === 'anthropic') { cfg.provider = 'anthropic'; cfg.model = model; cfg.providerModel = ''; saveSetting('provider', 'anthropic'); saveSetting('model', model); saveSetting('providerModel', ''); }
  else { cfg.provider = provider; cfg.providerModel = model; saveSetting('provider', provider); saveSetting('providerModel', model); }
  log(`大腦改用 ${provider}/${model}`);
  switchBrain();
}

// 換模型：等他有空（沒在說話、沒在做事），換一個新的大腦。背景工作下一件才會用新的模型。
function switchBrain() {
  if (!isFree()) { setTimeout(switchBrain, 2000); return; }
  clearTimeout(brainTimer);
  brain.stop();
  brain.removeAllListeners();
  brain.on('error', () => {});
  brainFails = 0;
  startBrain();
  sendInfo();
  if (tray) tray.setContextMenu(trayMenu());
  notify('小桌', '大腦換成 ' + brainLabel());
}

// 開機自動啟動：用自己的登記名稱，不碰別的程式的
function applyAutoStart() {
  if (!app.isPackaged || process.env.XIAOZHUO_TEST_RUN) return;   // 沒打包、或測試執行時不改這台電腦的開機設定
  app.setLoginItemSettings({ openAtLogin: !!cfg.autoStart, name: 'XiaoZhuoAssistant', path: process.execPath, args: [] });
}
// 設定 API 金鑰的視窗。存好之後換一個新的大腦。
function showSetup() {
  if (process.env.XIAOZHUO_TEST_RUN === 'quiet') { log('（測試）略過打開設定視窗'); return; }
  openSetup({ here: HERE, dataDir: path.dirname(cfg.file), cfg, saveSetting, log, onSaved: () => { if (login) login.lost = false; trayTip(); comeBack(); } });
}
// 「Hey Jarvis」喚醒詞：模型限非商業使用，所以不附在程式裡，使用者看過說明、同意了才下載。
const MODELS = () => path.join(path.dirname(cfg.file), 'models');
async function toggleWake(on) {
  try {
    if (on && !haveModels(MODELS(), WAKE_FILES)) {
      const { response } = await dialog.showMessageBox({ type: 'info', buttons: ['同意並下載', '不要'], defaultId: 1, cancelId: 1, title: 'Hey Jarvis 喚醒詞',
        message: '喚醒詞模型只能非商業使用', detail: '這是 openWakeWord 專案的模型，授權是 CC BY-NC-SA 4.0：可以個人使用，不能用在商業用途。約 4 MB，會從該專案的 GitHub 下載。\n\n打開之後，待命時麥克風會一直在這台電腦上聽「Hey Jarvis」，聲音不會送出去。' });
      if (response !== 0) return;
      await fetchModels(MODELS(), WAKE_FILES, log);
    }
    cfg.wakeWord = on;
    saveSetting('wakeWord', on);
    if (on) await loadWake(); else wake = null;
    sendInfo();
    if (state === 'idle') setState('idle', wake ? '說 Hey Jarvis' : '');
  } catch (e) { log('喚醒詞：' + e.message); notify('小桌', '喚醒詞沒有打開：' + e.message); }
  finally { tray?.setContextMenu(trayMenu()); }
}
async function toggleOnlineVoice(on) {
  if (on) {
    const { response } = await dialog.showMessageBox({ type: 'info', buttons: ['打開', '不要'], defaultId: 1, cancelId: 1, title: '線上語音',
      message: '要用 Edge 的線上語音嗎？', detail: '聲音比 Windows 內建的自然，但它是 Edge 瀏覽器「大聲朗讀」用的服務，不是微軟公開給程式用的介面：小桌要唸的文字會送到微軟，也可能隨時不能用。要不要用由你決定。' });
    if (response !== 0) on = false;
  }
  cfg.onlineVoice = on;
  saveSetting('onlineVoice', on);
  tray?.setContextMenu(trayMenu());
}
async function loadWake() {
  const w = new Wake(MODELS(), { threshold: () => wakeLevel(cfg, inCall()), onWake, onScore: onWakeScore });
  await w.load();
  wake = w;
}

function createTray() {
  const icon = nativeImage.createFromPath(path.join(HERE, 'web', 'icon.png'));
  tray = new Tray(icon.isEmpty() ? nativeImage.createEmpty() : icon.resize({ width: 16, height: 16 }));
  tray.setContextMenu(trayMenu());
  tray.on('click', onHotkey);
}

function trayMenu() {
  return Menu.buildFromTemplate([
    { label: `開始說話（${cfg.hotkey}）`, click: onHotkey },
    { label: '顯示／隱藏視窗', click: () => (win.isVisible() ? win.hide() : win.show()) },
    { label: '定時觀察螢幕', type: 'checkbox', checked: !!cfg.observe, click: (item) => {
      cfg.observe = item.checked;
      if (item.checked && !observer) startObserver(path.join(process.env.XIAOZHUO_DATA_DIR || DATA_DIR, 'observations'));
      else if (item.checked) observer.start();
      else observer?.stop();
      log('定時觀察：' + (item.checked ? '開' : '暫停'));
    } },
    { label: '外觀', submenu: [
      { label: '完整面板（顯示文字）', type: 'radio', checked: !isOrb(), click: () => setLook('full') },
      { label: '只有核心（圓圈）', type: 'radio', checked: isOrb(), click: () => setLook('orb') },
      { label: '移回右下角', click: () => { win.setBounds(hudBounds()); win.showInactive(); } },
    ] },
    { label: 'iPhone（小桌 App）', submenu: phoneMenu() },
    { label: '帳密保管庫', submenu: creds ? creds.menu() : [{ label: '（沒有啟動）', enabled: false }] },
    { label: '記住我的聲音（聲紋）', click: () => enrollVoice() },
    { label: '忘記我的聲音', click: () => { voiceprint?.clear(); log('聲紋：清掉了'); notify('小桌', '已經忘記你的聲音了，現在誰說話都會聽。'); } },
    { label: '登入後自動啟動', type: 'checkbox', checked: !!cfg.autoStart, click: (item) => { cfg.autoStart = item.checked; saveSetting('autoStart', item.checked); applyAutoStart(); notify('小桌', item.checked ? '之後登入 Windows 就會自動啟動。' : '不會再自動啟動了。'); } },
    { label: '設定 API 金鑰…', click: showSetup },
    { label: '喚醒詞「Hey Jarvis」（限非商業使用）', type: 'checkbox', checked: !!wake, click: (item) => { toggleWake(item.checked); } },
    { label: '用線上語音（較自然）', type: 'checkbox', checked: !!cfg.onlineVoice, click: (item) => { toggleOnlineVoice(item.checked); } },
    { label: '大腦模型', submenu: (() => { try { return modelMenu(); } catch (e) { log('模型選單出錯：' + e.message); return [{ label: '（讀不到模型設定）', enabled: false }]; } })() },
    { label: '開啟設定檔', click: () => shell.openPath(cfg.file) },
    { type: 'separator' },
    { label: '結束小桌', click: () => { try { fs.writeFileSync(QUIT_FILE, new Date().toISOString()); } catch {} app.quit(); } },
  ]);
}

app.whenReady().then(async () => {
  if (!GOT_LOCK) return;                   // 已經有一個小桌在跑了
  if (!TESTING) migrate(log);              // 以前放在別處的資料帶過來（每次啟動都看一下，沒變就不動）
  if (!TESTING) writeFirstConfig(DATA_DIR);
  useOsEncryption();
  cfg = loadConfig(DATA_DIR);
  session.defaultSession.setPermissionRequestHandler((_wc, permission, cb) => cb(permission === 'media'));
  session.defaultSession.setPermissionCheckHandler((_wc, permission) => permission === 'media');
  if (LISTEN_TEST) { await listenTestRun(); return; }
  stt = new Stt(cfg, log);
  tts = new Tts(cfg, log);
  control = new Control(HERE);
  control.pointer = new Pointer(HERE);
  // 小桌點滑鼠時讓自己的視窗可以被點穿，才不會點到自己。
  control.shield = (on) => { if (win && !win.isDestroyed()) win.setIgnoreMouseEvents(on); };
  if (cfg.onlineVoice) tts.pick().then((v) => log(v ? '語音：' + v : '語音：線上語音不能用，改用 Windows 內建語音'));
  else log('語音：Windows 內建語音');
  createWindow();
  if (SHOT) { await shots(); app.exit(0); return; }
  // 設定的快捷鍵被別的程式佔用時，依序試備用的，實際用到哪一個會顯示在視窗和系統匣。
  const wanted = cfg.hotkey;
  cfg.hotkey = [wanted, 'Control+Alt+J', 'Control+Shift+Space', 'Alt+F9'].find((k) => { try { return globalShortcut.register(k, onHotkey); } catch { return false; } }) || '';
  if (cfg.hotkey !== wanted) log(cfg.hotkey ? '快捷鍵 ' + wanted + ' 被佔用，改用 ' + cfg.hotkey : '沒有可用的快捷鍵，請點系統匣圖示開始說話');
  createTray();
  applyAutoStart();
  app.setAppUserModelId('io.github.xiaozhuo.assistant');
  assist = makeAssist(process.env.XIAOZHUO_DATA_DIR || DATA_DIR, onDue);
  tasks = new Tasks({
    max: taskMaxOf(cfg.taskMax),
    timeoutMinutes: Math.min(720, Math.max(5, Number(cfg.taskMinutes) || 120)),
    makeWorker: (task) => {
      // 背景工作者：自己一個獨立的對話；記憶只讀不寫，危險動作等小桌有空時再問你。
      const w = createBrain(cfg, { memory: assist.memory, host: assist.host, readOnly: true }, { role: 'worker' });
      w.control = control;
      w.on('done', (r) => { if (r.login) login?.fail('背景工作'); });
      w.on('error', (e) => { if (e.login) login?.fail('背景工作'); });
      // 從 LINE 交代的背景工作：要你同意的事在 LINE 上問，做完的結果也傳到 LINE。
      if (resumeLine || lineTurn) { task.lineTo = resumeLine || lineTurn.userId; w.fromLine = true; }
      w.confirm = (q, d) => (task.lineTo ? lineConsent({ userId: task.lineTo }, `背景的「${task.title}」要先問你：${q}`, d) : backgroundConsent(task, q, d));
      return w;
    },
  });
  // 上一次重開前暫停的背景工作：先讀進來，等各個通道都開好再接回去
  if (!TESTING) { resumeFile = loadResume(process.env.XIAOZHUO_DATA_DIR || DATA_DIR); resumeIds = new Set((resumeFile?.tasks || []).map((x) => x.id)); }
  tasks.on('finished', onTodoTaskFinished);   // 要在 onTaskFinished 之前：大腦收到結果時，待辦已經標好了
  tasks.on('finished', onTaskFinished);
  tasks.onTodo = (id, t) => { try { assist?.planner.updateTodo(id, { task: t, note: `派背景工作 #${t.id}「${t.title}」處理` }); } catch (e) { log('待辦連不上背景工作：' + e.message); } };
  if (!TESTING) startPhone();          // 要在大腦之前：大腦的工具清單裡有「傳檔案到手機」
  if (!TESTING) startCreds();          // 要在大腦之前：大腦的工具清單和系統提示裡有代填帳密
  extras?.ready();
  tasks.on('change', () => { send('tasks', tasks.running().map((t) => t.title)); trayTip(); updateBarge(); });
  if (resumeFile) restoreTasks(resumeFile);
  startBrain();
  if (resumeNoteText) { brain?.note(resumeNoteText); resumeNoteText = ''; }
  if (!TESTING) startRestart();
  if (cfg.bargeIn) {
    judge = new Judge(cfg, log);
    judge.onLogin = () => login?.fail('插話判斷員');
  }
  assist.planner.start();
  startFollowup();
  if (!TESTING) startLine();
  if (!TESTING) startLogin();
  if (!TESTING) startVoiceprint(process.env.XIAOZHUO_DATA_DIR || DATA_DIR);
  if (cfg.observe) startObserver(path.join(process.env.XIAOZHUO_DATA_DIR || DATA_DIR, 'observations'));
  if (!TESTING) micWatch = new MicWatch({ here: HERE, log, ignore: Array.isArray(cfg.callIgnore) ? cfg.callIgnore : [], ownPids: () => app.getAppMetrics().map((m) => m.pid) }).start();
  if (LISTEN_TEST) micWatch = { inCall: false };
  micWatch?.on?.('change', (on) => { updateBarge(); if (!on && state === 'idle') { deliverDue(); checkSurprise(); } });
  setInterval(watchdog, 2000);
  if (cfg.wakeWord) {
    try {
      await loadWake();
    } catch (e) { wake = null; log('喚醒詞模型載入失敗（從系統匣關掉再打開一次就會重新下載）：' + e.message); }
    tray?.setContextMenu(trayMenu());
  }
  const pretty = (k) => k.replace(/Control/, 'Ctrl').toUpperCase();
  const info = () => send('info', { model: brainLabel(), hotkey: cfg.hotkey ? pretty(cfg.hotkey) : '', wake: !!wake, robot: !!cfg.robotEffect, endpoint: endpointOptions(cfg) });
  sendInfo = info;
  win.webContents.isLoading() ? win.webContents.once('did-finish-load', info) : info();
  stt.onNote = () => { if (state === 'idle') setState('idle', wake ? '說 Hey Jarvis' : (cfg.hotkey ? '按 ' + pretty(cfg.hotkey) + ' 說話' : '')); };
  const engine = await stt.start();
  send('engine', engine);
  // 主程式可能比畫面還早準備好（快的電腦不到一秒），那時送的狀態畫面收不到，會一直停在「啟動中」：畫面載好再送一次。
  if (win.webContents.isLoading()) win.webContents.once('did-finish-load', () => { send('engine', stt.engine()); send('state', state, stateNote); });
  stt.onEngine = (e) => send('engine', e);
  setState('idle', wake ? '說 Hey Jarvis' : (cfg.hotkey ? '按 ' + pretty(cfg.hotkey) + ' 說話' : '點系統匣圖示說話'));
  log(`小桌就緒。按 ${cfg.hotkey} 開始說話。`);
});

// ── API 金鑰 ──────────────────────────────────────────────────────────────
// 沒有金鑰、或金鑰被拒絕：說一聲、打開設定視窗；存了新的就自己恢復。直接改 keys.json 也會發現。
function startLogin() {
  const now = () => { const t = chainFor(cfg).chain[0]; return { ok: t.ok, sig: t.provider + '|' + t.apiKey }; };
  let last = now();
  login = {
    lost: !last.ok,
    fail(where) {
      if (this.lost) return;
      this.lost = true;
      log('API 金鑰不能用（' + where + '）');
      notify('小桌：API 金鑰不能用', '金鑰不對、過期或沒有權限。請右鍵系統匣圖示 → 設定 API 金鑰。');
      if (state === 'idle') setState('idle');
      trayTip();
    },
    ok() { if (this.lost) { this.lost = false; trayTip(); } },
  };
  if (login.lost) { showSetup(); trayTip(); }
  fs.watchFile(path.join(path.dirname(cfg.file), 'keys.json'), { interval: 3000 }, () => {
    const n = now();
    if (n.sig === last.sig) return;
    last = n;
    if (n.ok && login.lost) { login.lost = false; trayTip(); comeBack(); }
  });
}

// 金鑰存好之後：等他有空，換一個新的大腦，你在電腦前就說一聲。
// 剛才沒回答到的話不會自己補做（可能已經過時了），請你再說一次。
function comeBack() {
  if (!isFree()) { setTimeout(comeBack, 2000); return; }
  clearTimeout(brainTimer);                // 正在等著重啟的話，別開出兩個
  brain.stop();
  brain.removeAllListeners();
  brain.on('error', () => {});             // 舊的大腦收尾時出錯不用管
  brainFails = 0;
  startBrain();
    setState('idle');
  const lostLine = unanswered;
  unanswered = '';
  if ((presence && !presence.canSpeak()) || inCall()) return;
  setState('speaking');
  turnDone = true;
  noFollowUp = true;
  sentencesQueued = sentencesPlayed = 0;
  say('金鑰設定好了，可以開始了。');
  if (lostLine) say('剛才那句我沒處理到，要的話再跟我說一次。');
}

// ── 聲紋 ────────────────────────────────────────────────────────────────
const voiceOn = () => !!voiceprint?.enrolled && cfg.voiceLock !== false;
const WANT_ENROLL = /(記住|記得|錄|學|認識|登記|重錄).{0,6}(我的)?(聲音|聲紋|聲線)/;
const ENROLL = [
  ['用平常的語氣唸', '小桌，幫我看一下今天的行程。'],
  ['小聲一點唸', '不對，我是說明天下午那個會議。'],
  ['大聲一點，像在叫遠處的人', '小桌，先停一下！'],
  ['快一點、隨便一點唸', '好啦好啦，就照你說的做。'],
  ['用問問題的語氣唸', '你剛剛說的那個檔案放在哪裡？'],
  ['最後隨便跟我聊幾句，大概十秒，講什麼都可以', ''],
];

// 一步：唸出要你說的話 → 聽你說 → 拿到錄音（沒聽到就是 null）
function enrollStep(line) {
  return new Promise((resolve) => {
    enrolling.take = resolve;
    const seq = speakSeq;
    setState('speaking');
    turnDone = true;
    sentencesQueued = sentencesPlayed = 0;
    say(line);
    playChain = playChain.then(() => { if (enrolling && seq === speakSeq) { send('chime'); listen(line.includes('聊幾句') ? 20 : 12, true, 'enroll'); } });
  });
}

async function enrollVoice() {
  if (enrolling) return;
  if (state !== 'idle' || !turnDone) { notify('小桌', '等他忙完再登記聲音'); return; }
  if (!voiceprint.available) {
    say('第一次登記要先下載聲紋模型，大概二十八 MB，好了我會跳通知。');
    fetchModels(MODELS(), VOICE_FILES, log).then(() => notify('小桌', '聲紋模型下載好了，再跟我說一次「記住我的聲音」。'), (e) => notify('小桌', '聲紋模型沒有下載成功：' + e.message));
    return;
  }
  enrolling = { take: null };
  updateBarge();
  log('聲紋：開始登記');
  const load = voiceprint.load().catch((e) => e);
  send('caption', 'user', '〔登記聲紋〕');
  const clips = [];
  try {
    await new Promise((r) => { say('好，我來記住你的聲音。我會請你唸幾句話，每句換一種語氣，聽到提示音再開始說。'); playChain = playChain.then(r); });
    for (const [how, text] of ENROLL) {
      let pcm = null;
      for (let tries = 0; tries < 2 && !pcm; tries++) {
        send('caption', 'detail', text ? `${how}：「${text}」` : how);
        pcm = await enrollStep(tries ? '我沒聽到，再一次。' + how + (text ? '：' + text : '') : how + (text ? '：' + text : ''));
        if (pcm && pcm.length < 16000 * 0.8) pcm = null;   // 太短的不算
      }
      if (!pcm) { say('一直沒聽到聲音，這次先不錄了，之後再跟我說「記住我的聲音」就好。'); log('聲紋：沒錄到，取消'); return; }
      clips.push(pcm);
    }
    const err = await load;
    if (err instanceof Error) throw err;
    setState('thinking', '記下你的聲音');
    const cal = await voiceprint.enroll(clips);
    log(`聲紋：登記好了，門檻 ${cal.high}／${cal.low}，各段自己比 ${cal.self.join(' ')}`);
    noFollowUp = true;
    say('好了，我記住你的聲音了。之後旁邊有別人在講話，或是電視的聲音，我就不會理；你一開口，我會先停下來聽你說。');
  } catch (e) {
    log('聲紋登記失敗：' + e.message);
    say('記聲音的時候出了問題：' + String(e.message).slice(0, 60));
  } finally {
    enrolling = null;
    noFollowUp = true;
    turnDone = true;
    updateBarge();
    if (state !== 'speaking') setState('idle');
  }
}

function startVoiceprint(dir) {
  voiceprint = new Voiceprint({ file: path.join(dir, 'voiceprint.json'), modelPath: path.join(MODELS(), VOICE_MODEL), log });
  if (voiceprint.enrolled) voiceprint.load().catch((e) => log('聲紋模型載入失敗：' + e.message));
  else if (cfg.voiceLock !== false && !TESTING && !fs.existsSync(path.join(dir, 'voiceprint-hint'))) {
    try { fs.writeFileSync(path.join(dir, 'voiceprint-hint'), new Date().toISOString()); } catch {}
    notify('小桌還不認得你的聲音', '說「記住我的聲音」，或右鍵系統匣圖示 → 記住我的聲音。登記之後旁人說話他就不會理，你一開口他會先停下來聽你。');
  }
}

// 請畫面端解開語音或圖片（見 web/app.js 的 media-job）。
let mediaId = 0;
const mediaJobs = new Map();
ipcMain.on('media-done', (_e, id, bytes, error) => mediaJobs.get(id)?.(bytes, error));
async function renderMedia(kind, buf, type) {
  if (!win || win.isDestroyed()) throw new Error('畫面還沒準備好');
  if (win.webContents.isLoading()) await new Promise((r) => { win.webContents.once('did-finish-load', r); setTimeout(r, 10000); });
  const id = ++mediaId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => { mediaJobs.delete(id); reject(new Error('畫面端沒有回應')); }, 30000);
    mediaJobs.set(id, (bytes, error) => { clearTimeout(timer); mediaJobs.delete(id); if (bytes) resolve(bytes); else reject(new Error(error || '解不開')); });
    send('media-job', id, kind, new Uint8Array(buf), type);
  });
}
const decodeVoice = async (buf) => new Int16Array(new Uint8Array(await renderMedia('voice', buf)).buffer);
const lineMedia = () => ({
  hear: (buf) => hearVoice(buf, { transcribe: (pcm) => stt.transcribe(pcm), decode: decodeVoice, log }),
  see: (buf) => prepareImage(buf, (b, type) => renderMedia('image', b, type)),
});

// ── LINE 官方帳號 ──────────────────────────────────────────────────────
// made：測試時傳進來一個不開伺服器、不連 LINE 的 Line。
function startLine(made) {
  const c = cfg.line;
  if (made) line = made;
  else {
    if (!c?.enabled) return;
    if (!c.channelSecret || !c.channelAccessToken) { log('LINE：設定檔裡還沒填 channelSecret 和 channelAccessToken，先不開'); return; }
    line = new Line({ ...c, dataFile: path.join(process.env.XIAOZHUO_DATA_DIR || DATA_DIR, 'line.json'), log, ...lineMedia() });
  }
  line.on('pair-code', (code) => {
    log('LINE：還沒配對。用手機 LINE 傳 ' + code + ' 給官方帳號就配對好了');
    notify('小桌 LINE 配對', '用手機 LINE 傳「' + code + '」給小桌的官方帳號，就完成配對。');
  });
  line.on('paired', () => notify('小桌 LINE', '配對好了，之後可以用 LINE 打字、傳語音或圖片給小桌。'));
  line.on('message', onChatMessage);
  if (!made) line.start();
}

// LINE 或手機 App 傳來一則訊息（兩邊的訊息長得一樣，回覆照 userId 送回原來的地方）。
function onChatMessage(m) {
    log(chanName(m) + ' 收到：' + (m.call ? '〔通話〕' : '') + (m.voice ? '〔語音〕' : '') + (m.images ? '〔圖片〕' : m.files ? '〔檔案〕' + m.files.map((x) => x.name).join('、') : m.text.slice(0, 60)));
    const answer = lineAsk && consentOf(lineAsk, m);
    if (answer) {                           // 正在等你回答「可以嗎」
      const a = lineAsk;
      lineAsk = null;
      clearTimeout(a.timer);
      if (m.images || m.files || m.shared) {   // 圖片、檔案、分享來的東西不算同意；內容等這一輪做完再看
        lineQueue.push(m);
        chanOf(m)?.loading(m.userId);
        a.resolve(false);
        return;
      }
      // 這則回答的回覆權杖還很新鮮，留給這一輪最後的回覆用，比較不會用到推播額度。
      if (lineTurn && a.msg === lineTurn) {
        Object.assign(lineTurn, { replyToken: m.replyToken, at: m.at, replied: false });
        if (m.voice) (lineTurn.heard ||= []).push(m.text);
      } else if (m.voice && !m.call) lineSend(m, '聽到：' + m.text);
      chanOf(m)?.loading(m.userId);
      a.resolve(answer === 'yes');
      return;
    }
    if (lineBusy() && judge && cfg.sideChat !== false && !m.images && !m.files && !m.shared && !login?.lost) { lineWhileBusy(m); return; }
    lineQueue.push(m);
    chanOf(m)?.loading(m.userId);
    pumpLine();
}

// ── iPhone 的小桌 App（取代 LINE：沒有則數上限、任何檔案都能互傳、可以直接通話） ──────────
// 訊息從哪裡來就回到哪裡：手機 App 的使用者編號開頭是 phone:，其他是 LINE。
const chanOf = (to) => (String(to?.userId || '').startsWith('phone:') ? phone : line);
const chanName = (to) => (String(to?.userId || '').startsWith('phone:') ? '手機 App' : 'LINE');
// 你不在電腦前時要通知誰：有配對 iPhone 就傳到 App（LINE 推播有每月額度），沒有才用 LINE。phone.alsoLine 設成 true 就兩邊都傳。
function awayTargets() {
  if (phone?.devices.size) return [...phone.owners, ...(cfg.phone?.alsoLine && line ? line.owners : [])];
  return line ? [...line.owners] : [];
}

// ── 換新版程式時的重開（restart.mjs）──────────
// 只等前台：正在聽、正在想、正在講、LINE／手機那一輪還沒回完、排著要唸的話、等你回答可以嗎。背景工作不等。
const frontBusy = () => state !== 'idle' || !!brain?.busy || !!lineTurn || lineQueue.length > 0 || !!lineAsk || !!confirm || !turnDone || !!enrolling || !!holding || (dueQueue.length > 0 && !inCall());
// 通話中還沒唸的就要重開了：改傳到手機，不會弄丟（沒配對手機的話，之前跳過的通知還在）。
function flushDue() {
  for (const { kind, item } of dueQueue.splice(0)) {
    const text = kind === 'speak' ? item.line : kind === 'task' ? `背景的「${item.title}」${item.status === 'done' ? '做好了。' : '沒有做完。'}${(item.result || item.error || '').trim()}` : '';
    if (text) for (const id of awayTargets()) lineSend({ userId: id }, text);
  }
}
let resumeNoteText = '';
function startRestart() {
  const dir = process.env.XIAOZHUO_DATA_DIR || DATA_DIR;
  const m = Number(cfg.restartPauseMinutes);
  restarter = new RestartCoordinator({ dir, frontBusy, tasks, log, pauseWaitMs: (m > 0 ? Math.min(60, m) : 10) * 60000,
    exit: async (snaps) => {
      restarting = true;
      try { flushDue(); } catch {}
      try { notify('小桌重開中', snaps.length ? `換上新版程式，${snaps.length} 件背景工作重開後會接著做` : '換上新版程式'); } catch {}
      for (const f of [() => globalShortcut.unregisterAll(), () => creds?.stop(), () => micWatch?.stop?.(), () => stt?.stop(), () => brain?.stop(), () => observer?.stop(), () => peer?.stop(), () => control?.stop(), () => assist?.planner.stop()]) { try { f(); } catch {} }
      setTimeout(() => app.exit(0), 1500);
    } }).start();
}
// 上一次重開前暫停的背景工作：用同一個工作階段接著做，來源（LINE、手機）照舊，做完結果照常回報
function restoreTasks(r) {
  const dir = process.env.XIAOZHUO_DATA_DIR || DATA_DIR;
  tasks.restoreHistory(r.history || []);
  if (r.nextId) tasks.nextId = Math.max(tasks.nextId, Number(r.nextId) || 1);
  const back = [], lost = [];
  for (const s of r.tasks || []) {
    try {
      const t = tasks.restore(s, () => {
        const o = s.owner || {};
        if (o.lineTo) resumeLine = o.lineTo === 'away' ? (awayTargets()[0] || null) : o.lineTo;
        return () => { resumeLine = null; };
      });
      if (t) back.push(`#${t.id}「${t.title}」`); else lost.push(`#${s.id}「${s.title}」`);
    } catch (e) { lost.push(`#${s.id}「${s.title}」`); log(`接續背景工作 #${s.id} 失敗：${e.message}`); }
  }
  markResumed(dir, r, { restored: back, failed: lost });
  log(`重開後接續背景工作：${back.join('、') || '沒有'}${lost.length ? '；接不回去：' + lost.join('、') : ''}`);
  if (back.length) resumeNoteText = `小桌剛重開換上新版程式，${back.join('、')} 這幾件背景工作是重開前暫停的，現在用同一個工作階段接著做（手機上顯示「重開後接續中」），做完結果照常回報`;
}

// 待驗收的白話摘要：用 Haiku 跑一次（沒有工具），順便判斷是不是純查詢。做不出來就回 null，由 phone-review.mjs 用結果的前幾句。
async function reviewSummary(t, a, groups = []) {
  const text = await askOnce({ cfg, model: cfg.reviewModel || 'claude-haiku-5-5', system: '你幫忙把工作成果寫成給使用者看的白話驗收摘要，只回 JSON。', content: summaryPrompt(t, a, groups) });
  return parseSummary(text);
}

function startPhone() {
  const c = cfg.phone;
  if (!c?.enabled) return;
  // 推播金鑰：設定檔 phone.apns 寫了 keyFile/keyId 就用；沒寫就到資料夾的 phone/ 找 AuthKey_XXXX.p8。
  // 要推播時才去找（最多一分鐘找一次），金鑰檔放進去不用重開小桌。
  const dataDir = process.env.XIAOZHUO_DATA_DIR || DATA_DIR;
  let apns = null, apnsAt = 0, apnsWhy = '';
  const getApns = () => {
    if (apns || Date.now() - apnsAt < 60000) return apns;
    apnsAt = Date.now();
    const r = resolveApnsConfig(c.apns || {}, [path.join(dataDir, 'phone'), dataDir]);
    if (r.missing) { if (apnsWhy !== r.missing) log('手機 App：推播還沒設定好，缺 ' + (apnsWhy = r.missing)); return null; }
    try { apns = new Apns({ ...r, log }); log(`手機 App：推播已啟用（金鑰 ${r.keyId}）`); } catch (e) { log('手機 App：推播金鑰讀不到，先不推播：' + e.message); }
    return apns;
  };
  const name = c.name || (process.platform === 'win32' ? 'Windows' : process.platform === 'darwin' ? 'Mac' : os.hostname());
  const board = taskBoard({ tasks, peer: () => peer, name, front: () => getFront().snapshot() });
  // 待驗收：做完、有成果的工作自動進來；留言要修改就開一件新的背景工作去改。只有配對過的手機看得到（走 phone.mjs 的簽章驗證）。
  try {
  reviews = new Reviews({ dir: dataDir, home: os.homedir(), log,
    protectDirs: [dataDir, app.getPath('userData')],
    summarize: reviewSummary,
    startFix: ({ title, instructions }) => tasks.start(title, instructions),
    tellFix: (id, text) => tasks.tell(id, text),
    push: (x, why) => alertAll({ phone, apns: getApns, log }, { title: (why === 'fixed' ? '改好了，待驗收：' : '待驗收：') + x.title.slice(0, 60), body: x.versions[x.versions.length - 1].summary, kind: 'review', id: x.id }).catch((e) => log('待驗收推播失敗：' + e.message)) });
    reviews.watchInbox();   // 本機新增：放進 phone/reviews-inbox/ 的請求，幾秒內生效，不用重開
  } catch (e) { reviews = null; log('待驗收開不起來：' + e.message); }
  tasks.on('finished', (t) => { reviews?.onFinished(t).catch((e) => log('待驗收：加不進去：' + e.message)); });
  const reviewRoutes = reviews ? reviews.routes() : async () => null;
  phone = new Phone({ dir: dataDir, name, port: c.port, publicUrl: c.publicUrl, pushPreview: c.pushPreview !== false, apns: getApns, log,
    ...lineMedia(), transcribe: (pcm) => stt.transcribe(pcm), speak: (text) => tts.synth(text),
    routes: async (...a) => board.routes(...a) || (await reviewRoutes(...a)) || (extras ? await extras.routes(...a) : null) });
  // 加值功能（phone-extras.mjs）：一樣只有配對過、簽章驗過的手機用得到。設定在 config.json 的 phone.briefing、phone.hosts（都可以不寫）。
  extras = startExtras({ phone, apns: getApns, dataDir, name, log, tasks, peer: () => peer, planner: () => assist?.planner,
    briefing: c.briefing, hostsCfg: () => cfg.phone?.hosts,
    screen: {
      look: (w) => control.look(w), click: (x, y, b, n) => control.click(x, y, b, n), type: (t) => control.type(t), keys: (k) => control.keys(k),
      idle: () => ({ seconds: powerMonitor.getSystemIdleTime(), locked: powerMonitor.getSystemIdleState(60) === 'locked', own: !!control && (control.inflight > 0 || Date.now() - control.ownAt < 3000) }),
      busy: () => (!control ? '這台電腦沒有滑鼠鍵盤控制' : control.hold ? '現在先別動手（' + control.hold + '）' : ''),
      notify: (t, b) => notify(t, b),
    } });
  watchTasks({ board, phone, tasks, peer: () => peer, front: getFront() });
  if (reviews) watchReviews({ reviews, phone });
  phone.on('message', onChatMessage);
  phone.on('paired', (d) => { notify('小桌手機 App', `「${d.name}」配對好了，之後可以用 App 跟我聊天、傳檔案、通話。`); pairWin?.close(); if (tray) tray.setContextMenu(trayMenu()); });
  phone.on('unpaired', () => { if (tray) tray.setContextMenu(trayMenu()); });
  phone.on('call', ({ on }) => send('caption', 'xiaozhuo', on ? '〔手機通話開始〕' : '〔手機通話結束〕'));
  phone.start();
  getApns();
}

// 配對視窗：QR code（用 App 掃，或用 iPhone 相機掃），10 分鐘內有效。底下附安裝頁的 QR code。
async function showPairing() {
  if (!phone) { notify('小桌手機 App', '手機 App 沒有開：設定檔的 phone.enabled 要設成 true、phone.publicUrl 填公開網址。'); return; }
  if (!cfg.phone.publicUrl) { notify('小桌手機 App', '設定檔的 phone.publicUrl 還沒填（手機從外面連進來的網址）。'); return; }
  const p = phone.newPairing();
  const QR = (await import('qrcode')).default;
  const qr = (text, w) => QR.toString(text, { type: 'svg', errorCorrectionLevel: 'M', margin: 2, width: w });
  const until = new Date(p.until).toLocaleTimeString('zh-TW', { hour12: false, hour: '2-digit', minute: '2-digit' });
  const esc = (t) => String(t).replace(/[<>&]/g, (ch) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[ch]);
  const html = `<!doctype html><html lang="zh-Hant"><head><meta charset="utf-8"><title>配對 iPhone</title>
<style>body{font:15px "Microsoft JhengHei UI",-apple-system,sans-serif;margin:0;padding:20px 24px;background:#fff;color:#111}h1{font-size:20px;margin:0 0 6px}
.qr svg{width:300px;height:300px;display:block;margin:8px auto}.small svg{width:120px;height:120px}.row{display:flex;gap:14px;align-items:center;border-top:1px solid #ccc;margin-top:14px;padding-top:12px}
code{font-size:22px;letter-spacing:3px;font-weight:700}p{margin:6px 0;line-height:1.5}</style></head><body>
<h1>配對 iPhone（${esc(phone.o.name)} 這台）</h1>
<p>① 打開 iPhone 上的小桌 App → 「＋ 配對電腦」 → 掃這個 QR code（也可以直接用相機掃）。</p>
<div class="qr">${await qr(p.link, 300)}</div>
<p>配對碼：<code>${p.code}</code>　${until} 前有效，只能用一次。</p>
<div class="row"><div class="small">${await qr(p.url + '/phone/app', 120)}</div><p>還沒裝 App？用 iPhone 相機掃左邊這個，或用 Safari 打開<br>${esc(p.url)}/phone/app</p></div>
</body></html>`;
  pairWin?.close();
  pairWin = new BrowserWindow({ width: 440, height: 640, title: '配對 iPhone', autoHideMenuBar: true, webPreferences: { sandbox: true, contextIsolation: true, javascript: false } });
  pairWin.on('closed', () => { pairWin = null; });
  pairWin.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
  setTimeout(() => { if (phone.pairing?.code === p.code) { phone.cancelPairing(); pairWin?.close(); } }, p.until - Date.now());
}

function phoneMenu() {
  if (!phone) return [{ label: '（設定檔的 phone.enabled 沒有開）', enabled: false }];
  const list = phone.list();
  return [
    { label: '配對新的 iPhone（顯示 QR code）', click: () => showPairing().catch((e) => log('配對視窗出錯：' + e.message)) },
    { type: 'separator' },
    ...(list.length ? list.map((d) => ({ label: `取消配對：${d.name}`, click: () => { phone.unpair(d.id, '（從系統匣取消的）'); notify('小桌手機 App', `已經取消「${d.name}」的配對。`); } }))
      : [{ label: '（還沒有配對的 iPhone）', enabled: false }]),
  ];
}

// 他正在忙（這一輪還沒結束）的時候 LINE 來了訊息：不用等他忙完，先讓判斷員看一眼。
// 問進度 → 直接回你，手上的事不停；另一件事 → 先回「收到」，排著等這一輪結束；要他停或改手上的事 → 才打斷他。
// 只看大腦有沒有空：電腦前正在聽、正在唸、正在辨識都不算忙，手機訊息照樣馬上處理。
const lineBusy = () => !turnDone;
async function lineWhileBusy(m) {
  chanOf(m)?.loading(m.userId);
  let r = { action: 'LATER', say: '' };
  try { r = await judge.decideFull({ doing, saying: '', lastUser, heard: m.text.slice(0, 600), status: statusText(), mine: true, viaLine: true }); } catch (e) { log('LINE 插話判斷失敗：' + e.message); }
  log(`LINE 忙碌中收到「${m.text.slice(0, 40)}」→ ${r.action}${r.say ? '：' + r.say : ''}`);
  probe.emit('line-busy', { text: m.text, action: r.action, say: r.say || '' });
  if (r.action === 'SAY') {                 // 代答：這則不用再給大腦處理，只讓他知道有這回事
    lineSend(m, r.say);
    brain?.note(`你忙的時候使用者在${chanName(m)}問「${m.text.slice(0, 60)}」，系統已經替你回答：${r.say.slice(0, 100)}`);
    return;
  }
  lineQueue.push(m);
  if ((r.action === 'STOP' || r.action === 'CUT_IN') && lineBusy()) {
    await cutOff(true);
    brain?.note('你手上的事被使用者這則' + chanName(m) + '訊息打斷了，已經停下來');
    if (state !== 'idle' && state !== 'listening') setState('idle'); else pumpLine();
    return;
  }
  if (lineBusy()) {                         // 還在忙：先回一聲，免得你以為沒收到。回覆權杖用掉了，之後的答案改用推播
    const n = tasks?.running().length || 0;
    await lineSend(m, getFront().autoReply(n));
    m.replied = true;
  }
  pumpLine();
}

// 前台做很久時，大腦先回覆排隊的訊息（reply_queued_messages）：傳給排隊訊息的每個傳送者；
// handled = 已經處理完，那幾則（大腦看過的）從排隊拿掉，這一輪結束後不再處理。沒看過的新訊息照樣留著。
async function replyQueued(text, handled) {
  const r = await getFront().replyQueued(text, handled, (m, t) => lineSend({ userId: m.userId }, t));
  if (!r.count) return r.text;
  log(`先回覆排隊的 ${r.count} 則訊息${handled ? '（已處理完，不再排隊）' : ''}：${String(text).slice(0, 60)}`);
  probe.emit('queued-reply', { text, handled, count: r.count });
  return `已經傳給使用者（${r.to.map((m) => chanName(m)).join('、')}）。${r.text}繼續手上的事。`;
}

// 小桌有空就處理排著的 LINE 訊息；排了好幾則就合成一輪，回覆用最新那則的回覆權杖。
function pumpLine() {
  if ((!line && !phone) || lineTurn || !lineQueue.length) return;
  // 大腦在忙（或正在停下來）：這一輪結束時會再來；看門狗每兩秒也會再看一次，不會漏掉。
  if (!canTakeMessage({ turnDone, brainBusy: brain?.busy || cutting > 0 || !!yielding, lineTurn, holding })) return;
  if (waitingForSet(lineQueue, Date.now())) { setTimeout(pumpLine, 1000); return; }
  const m = { ...takeTurn(lineQueue), blocks: [], cur: '' };
  m.typing = setInterval(() => chanOf(m)?.loading(m.userId), 55000);
  if (state !== 'listening' && !hearing) send('caption', 'user', `〔${m.call ? '手機通話' : chanName(m)}〕` + m.text);
  if (m.at) log(`${chanName(m)}：開始處理（收到後 ${Math.max(0, (Date.now() - m.at) / 1000).toFixed(1)} 秒）`);
  ask(m.text, { line: m });
}

function lineBlock(t) {
  const b = t.cur.trim();
  t.cur = '';
  if (b) t.blocks.push(b);
}

function finishLine(r) {
  const t = lineTurn;
  lineTurn = null;
  holding = null;
  clearInterval(t.typing);
  lineBlock(t);
  // 整段沒有中文的英文旁白（「Now I'll…」）不傳。
  let text = t.blocks.filter((b) => /[㐀-鿿]/.test(b) || b.length <= 12).join('\n\n').replace(/〔略過〕/g, '').trim();
  if (!r.ok) text += (text ? '\n\n' : '') + '這次沒有做完，原因是：' + String(r.error).slice(0, 200);
  lineSend(t, text || '好了。');
  if (state !== 'listening' && !hearing) send('caption', 'xiaozhuo', `〔已用${chanName(t)}回覆〕` + (text || '好了。').slice(0, 120));
  afterLine();
}
// 手機那則做完了：電腦前正在聽、在說話、在辨識就不要動它，那邊結束時自己會接著處理排著的話。
function afterLine() {
  updateBarge();
  if (state === 'listening' || state === 'speaking' || hearing || enrolling) { if (lineQueue.length) setImmediate(pumpLine); return; }
  if (confirm) { setState('idle'); return; }     // 背景工作在等你同意：回待命，喊他就可以回答
  if (!nextVoice() && !runLater()) setState('idle');
}

function failLine(why) {
  const t = lineTurn;
  lineTurn = null;
  holding = null;
  clearInterval(t.typing);
  lineSend(t, why);
  if (state === 'thinking') afterLine();
}

function lineSend(to, text, quick) {
  const ch = chanOf(to);
  if (!ch) return Promise.resolve();
  if (to.heard?.length && !to.call) {    // 語音訊息：第一次回他時，開頭附上聽到了什麼
    text = to.heard.map((h) => '聽到：' + h).join('\n') + '\n\n' + text;
    to.heard = [];
  }
  const sent = ch === phone ? phone.answer(to, text, quick) : line.answer(to.replyToken ? to : { userId: to.userId }, text, quick);
  return Promise.resolve(sent).catch((e) => {
    log(chanName(to) + ' 傳送失敗：' + e.message);
    notify('小桌傳' + chanName(to) + '失敗', e.message);
  });
}

// 從 LINE 交代的事要做危險動作：在 LINE 上問你，回「可以」才做；10 分鐘沒回就當作不要。一次問一件。
let lineAskChain = Promise.resolve();
function lineConsent(msg, question, detail) {
  const job = lineAskChain.then(() => new Promise((resolve) => {
    if (!chanOf(msg)) { resolve(false); return; }
    const a = { resolve: (v) => { a.done?.('已經在對話裡回答了，或等太久當作不要'); resolve(v); }, msg, timer: null, at: Date.now() };
    a.timer = setTimeout(() => { if (lineAsk === a) { lineAsk = null; a.resolve(false); lineSend({ userId: msg.userId }, '等不到你回答，那一步我就不做了。'); } }, 10 * 60000);
    lineAsk = a;
    const q = String(question).replace(/完整(指令|內容)在畫面上。?/g, '');
    // 手機 App 的「待你決定」也放一件，在那裡回覆跟在對話裡回「可以／不要」一樣。
    a.done = extras?.consent({ question: q, detail, source: 'chat' }, ({ yes, text }) => {
      if (lineAsk !== a) return;
      lineAsk = null;
      clearTimeout(a.timer);
      if (text) brain?.note(`使用者從手機的「需要你決定」回覆「${q.slice(0, 60)}」：${text}`);
      a.resolve(yes);
      lineSend({ userId: msg.userId }, yes ? '（你在手機的「需要你決定」按了同意，我照做。）' : '（你在手機的「需要你決定」回覆了，這一步先不做。）');
    }) || null;
    lineSend(msg, `要先問你：${q}${detail ? '\n實際要做的是：' + detail : ''}\n回「可以」我才做，其他回答都當作不要。`, ['可以', '不要']);
  }));
  lineAskChain = job.catch(() => {});
  return job;
}

// ── 定時觀察與驚喜 ──────────────────────────────────────────────────────
const isFree = () => state === 'idle' && !confirm && turnDone && !dueQueue.length && !enrolling;

// 主動開口的話準備好了：你在電腦前就馬上說；不在就先留著，等你回來動了滑鼠鍵盤一陣子再說（最多留一小時）。
function holdSurprise(lines) {
  if (!lines.length) { if (!runLater()) setState('idle'); return; }
  pendingSurprise = { lines, at: Date.now() };
  log('驚喜：準備好了「' + lines.join('').slice(0, 80) + '」');
  if (!runLater()) setState('idle');
  if (!presence?.canSpeak()) log('驚喜：你現在不在電腦前，先留著等你回來');
  checkSurprise();
}

function dropSurprise(why) {
  if (!pendingSurprise) return;
  pendingSurprise = null;
  log('驚喜：沒說出口（' + why + '）');
  brain?.note('你剛才準備要主動跟使用者說的話沒有說出口（' + why + '），使用者沒有聽到。');
}

function checkSurprise() {
  if (!pendingSurprise) return;
  if (Date.now() - pendingSurprise.at > 60 * 60000) { dropSurprise('使用者一直不在電腦前'); return; }
  if (!isFree() || !presence?.canSpeak() || inCall()) return;   // 通話、開會時不主動出聲，等結束
  const { lines, at } = pendingSurprise;
  pendingSurprise = null;
  const late = Math.round((Date.now() - at) / 60000);
  if (late >= 1) brain?.note(`你剛才準備好的那句話，等到使用者回到電腦前（${late} 分鐘後）才說出口。`);
  log('驚喜：開口' + (late >= 1 ? `（等了 ${late} 分鐘你才回來）` : ''));
  setState('speaking');
  turnDone = true;
  noFollowUp = true;                       // 主動開口：講完不開麥克風
  sentencesQueued = sentencesPlayed = 0;
  for (const s of lines) say(s);
}

// 觀察員想到一個驚喜：交給大腦準備要說的話（先不唸），準備好之後確定你在電腦前才說。
function surprise(obs) {
  if (state !== 'idle') return;
  if (inCall()) { log('驚喜：你在通話，這次不說'); return; }
  log('驚喜：' + obs.surprise);
  ask(`你剛才定時醒來看了一眼使用者的螢幕：他在${obs.activity}。你想到一個可以給他的小驚喜：${obs.surprise}
如果開口真的會讓他開心或對他有幫助，就用一兩句輕鬆、有創意的話說出來；需要的話可以先做一點準備（例如查資料、想好內容），但不要做有風險、花錢、對外發送或改動他檔案的事。系統會等確定他坐在電腦前才把你的話唸出來，可能晚幾分鐘，所以不要寫「剛剛」「現在」這類綁時間的字。不要提到你是看了螢幕才知道的，也不要說「驚喜」這兩個字，自然一點。覺得不適合打擾，整個回覆只寫「〔略過〕」。`, { proactive: true });
}

function startObserver(dir) {
  if (!presence) {
    presence = new Presence({ idleSeconds: () => powerMonitor.getSystemIdleTime(), locked: () => powerMonitor.getSystemIdleState(60) === 'locked' });
    presence.onSample = checkSurprise;
    presence.start();
  }
  observer = new Observer({
    cfg, dir, memory: assist.memory, log,
    host: {
      capture: async () => (await captureScreens('cursor')).shots[0]?.jpeg || null,
      isFree: () => isFree() && !login?.lost,   // 登入失效時不看螢幕
      onLogin: () => login?.fail('定時觀察'),
      // 你正在用電腦（一分鐘內動過滑鼠鍵盤、最近幾分鐘一直有在用）而且沒有鎖定，才看
      userActive: () => presence.canLook(),
      onSurprise: surprise,
      onLearned: (summary) => brain?.note('你剛根據螢幕觀察更新了使用者的工作習慣（記憶「工作習慣（觀察）」）：' + summary),
    },
  });
  observer.start();
  log(`定時觀察：每 ${cfg.observeMinutes} 分鐘看一眼螢幕`);
}

// 檢查介面用：四種狀態各截一張圖存到 shots/。
async function shots() {
  const dir = path.join(HERE, 'shots');
  fs.mkdirSync(dir, { recursive: true });
  win.showInactive();
  await new Promise((r) => setTimeout(r, 1500));
  send('info', { model: 'OPUS 5.6', hotkey: 'CTRL+ALT+J', wake: 'preview' });
  send('engine', 'remote');
  const steps = [['idle', '說 Hey Jarvis', '', ''], ['listening', '', '', ''], ['thinking', 'Bash', '幫我看一下公司網站現在正不正常', ''], ['speaking', '', '幫我看一下公司網站現在正不正常', '網站正常，登入頁回應兩百，三個模型也都在線上。今天到目前為止有四十二個人登入，尖峰在早上十點左右，平均回應時間零點八秒，比昨天快一點。錯誤紀錄裡有兩筆逾時，都是凌晨備份的時候發生的，看起來不影響使用者。需要我順便看一下今天的使用紀錄，或是把這些整理成一份報告放到桌面嗎？']];
  // 待命截一張；接著背景有兩件工作在跑：他有空時顯示 WORKING，其他狀態在右上角顯示
  steps.splice(1, 0, ['working', '說 Hey Jarvis', '', '']);
  for (const [st, note, user, reply] of steps) {
    if (st === 'working') send('tasks', ['整理這週的會議記錄', '比較三家機票價格']);
    if (user) send('caption', 'user', user);
    if (reply) send('caption', 'xiaozhuo', reply);
    send('state', st === 'working' ? 'idle' : st, note);
    await new Promise((r) => setTimeout(r, 900));
    fs.writeFileSync(path.join(dir, st + '.png'), (await win.webContents.capturePage()).toPNG());
  }
  // 只有核心的外觀：說話中、待命各一張
  cfg.hudMode = 'orb';
  win.setBounds(hudBounds());
  send('look', 'orb');
  for (const st of ['speaking', 'idle', 'listening']) {
    send('tasks', []);
    send('state', st, '');
    await new Promise((r) => setTimeout(r, 900));
    fs.writeFileSync(path.join(dir, 'orb-' + st + '.png'), (await win.webContents.capturePage()).toPNG());
  }
}

// 再開一次小桌：帶 --pair-phone 就跳出配對 iPhone 的 QR code（遠端也叫得出來），否則把視窗叫出來。
app.on('second-instance', (e, argv) => {
  if (argv.includes('--pair-phone')) showPairing().catch((err) => log('配對視窗出錯：' + err.message));
  else if (win) win.show();
});
app.on('window-all-closed', (e) => e.preventDefault());
app.on('will-quit', () => { globalShortcut.unregisterAll(); creds?.stop(); micWatch?.stop?.(); stt?.stop(); brain?.stop(); observer?.stop(); if (restarting) tasks?.halt(); else tasks?.stopAll(); peer?.stop(); control?.stop(); assist?.planner.stop(); });
