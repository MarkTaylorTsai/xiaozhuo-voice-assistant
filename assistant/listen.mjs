// 聆聽的規則：誰可以打開、最多聽多久、什麼時候算卡住，以及進出聆聽的紀錄。
// 這個檔不引用 Electron，單元測試（test/listentest.mjs）可以直接跑；main.mjs 照這裡的結果做事。

// 進入聆聽的來源。不在這張表上的一律不准開（主動開口、提醒、背景結果播報、手機／LINE 回覆都不在表上）。
export const SOURCES = {
  wake: '喊 Hey Jarvis',
  hotkey: '按快捷鍵',
  followup: '語音對話後的接話時段',
  confirm: '等你回答可不可以',
  enroll: '登記聲紋',
  barge: '語音對話中你插話',
};

// 一輪對話結束、話也唸完了：要不要開幾秒讓你接話。
// voice = 這一輪是使用者用語音開頭的；inCall = 別的程式正在用麥克風（通話、開會）。
export function mayFollowUp({ voice, inCall = false, seconds = 0, standby = false }) {
  return !!voice && !inCall && !standby && Number(seconds) > 0;
}

// 你開口之後最多錄幾秒，到了就先送去辨識。按快捷鍵照設定檔（要講長的用這個）；
// 其他情況比較短：背景一直有人在講話、有音樂的時候，安靜永遠等不到，要靠這個上限收尾。
export const CAPS = { wake: 90, followup: 45, confirm: 30, enroll: 40, barge: 90 };
export const CALL_CAP = 45;
export function speechCap(source, maxSeconds = 180, inCall = false) {
  const max = Math.min(300, Math.max(10, Number(maxSeconds) || 180));
  const cap = Math.min(max, CAPS[source] ?? max);
  return inCall ? Math.min(cap, CALL_CAP) : cap;
}

// 喚醒門檻：通話、開會時用比較高的那個（不會比平常低）。
export function wakeLevel(cfg = {}, inCall = false) {
  const n = (v, d) => (Number(v) > 0 && Number(v) <= 1 ? Number(v) : d);
  const base = n(cfg.wakeThreshold, 0.5);
  return inCall ? Math.max(base, n(cfg.wakeThresholdInCall, base)) : base;
}

// 沒有進入「聆聽」、但麥克風收到的話會拿去辨識成文字的兩種情況。這也是在聽，一樣要守規則。
// 插話：只有你用語音開頭的那一輪（他在處理、在回答時）。主動開口、提醒、播報、手機訊息的那一輪都不收。
export const mayBarge = ({ state, voice, confirm, lineTurn, enrolling, inCall }) =>
  (state === 'thinking' || state === 'speaking') && !!voice && !confirm && !lineTurn && !enrolling && !inCall;
// 背景有工作在跑、他自己沒事：預設不收，要叫他就喊 Hey Jarvis（待命時本來就聽得到）。設定檔 sideListen: true 才會收。
export const maySide = ({ enabled, state, running, voiceOn, confirm, lineTurn, enrolling, inCall }) =>
  enabled === true && state === 'idle' && running > 0 && !!voiceOn && !confirm && !lineTurn && !enrolling && !inCall;
// 他在唸主動開口、提醒、播報（不收插話）時，喊 Hey Jarvis 可以叫他停下來聽你說。
export const wakeWhileSpeaking = ({ state, voice, confirm, enrolling }) => state === 'speaking' && !voice && !confirm && !enrolling;
// 他自己剛唸到「小桌」，喇叭的聲音繞回麥克風：不算你喊他。last = 最近唸的那句 { text, end（唸完的時間，還在唸 = 0） }
export const ECHO_MS = 2500;
export const isOwnWake = (last, now = Date.now()) => !!last && /jarvis|賈維斯/i.test(last.text || '') && (!last.end || now - last.end < ECHO_MS);

// 待命時喚醒詞的統計：只記聽了多久、最高分、過門檻幾次，不留聲音也不留文字。聽滿 everyMs 交一次紀錄。
export class WakeStats {
  constructor({ everyMs = 20 * 60000, log = () => {} } = {}) { this.everyMs = everyMs; this.log = log; this.clear(); }
  clear() { this.ms = 0; this.max = 0; this.near = 0; this.hits = 0; }
  heard(ms) {
    this.ms += ms;
    if (this.ms < this.everyMs) return;
    this.log(`喚醒詞統計：真的麥克風待命聽了 ${Math.round(this.ms / 60000)} 分鐘，過門檻 ${this.hits} 次，0.35 以上 ${this.near} 次，最高 ${this.max.toFixed(2)}`);
    this.clear();
  }
  score(s, need) { if (s > this.max) this.max = s; if (s >= 0.35) this.near++; if (s >= need) this.hits++; }
}

export const TUNE = { graceMs: 8000 };  // 畫面端自己會在上限收尾；再晚這麼久還沒動靜，就是畫面端卡住了
export const HEAR_MS = 150000;        // 「辨識中」最多等這麼久
export const SPEAK_MS = 150000;       // 說話中這麼久都沒有唸完任何一句

// 記住這次聆聽是誰開的、什麼時候一定要結束。時間用時鐘算，不靠收到的聲音：麥克風拔掉、聲音停了也算得到。
export class ListenGuard {
  constructor({ now = Date.now, log = () => {} } = {}) { this.now = now; this.log = log; this.cur = null; this.count = 0; }
  enter(source, { waitMs = 0, capMs = 180000, note = '' } = {}) {
    if (this.cur) this.leave('接著重新聽');
    const at = this.now();
    this.cur = { source, at, deadline: at + waitMs + capMs + TUNE.graceMs };
    this.count++;
    this.log(`聆聽：開始（${SOURCES[source] || source}${note ? '，' + note : ''}；最多 ${Math.round((waitMs + capMs) / 1000)} 秒）`);
  }
  leave(why) {
    const c = this.cur;
    if (!c) return null;
    this.cur = null;
    this.log(`聆聽：結束（${why || '沒有說明'}；聽了 ${((this.now() - c.at) / 1000).toFixed(1)} 秒，原本是${SOURCES[c.source] || c.source}）`);
    return c;
  }
  overdue() { return !!this.cur && this.now() >= this.cur.deadline; }
}

// 看門狗：現在的狀態是不是卡住了。回傳 null 或 { what, why }。
//   s = { state, sinceMs（這個狀態多久沒有動靜）, listenOverdue, turnDone, brainBusy, lineTurn, waiting（在等你同意、在登記聲紋） }
export function stuck(s) {
  if (s.state === 'listening') return s.listenOverdue ? { what: 'listening', why: '聆聽超過時間上限還沒結束' } : null;
  if (!s.turnDone || s.brainBusy || s.lineTurn || s.waiting) return null;     // 真的在做事：不歸這裡管
  if (s.state === 'thinking' && s.sinceMs >= HEAR_MS) return { what: 'thinking', why: '停在處理中，但沒有事情在做' };
  if (s.state === 'speaking' && s.sinceMs >= SPEAK_MS) return { what: 'speaking', why: '停在說話中，但一直沒有唸完' };
  return null;
}

// 手機、LINE 的訊息現在能不能交給大腦：只看大腦有沒有空，跟聆聽、說話的狀態無關。
export const canTakeMessage = ({ turnDone, brainBusy, lineTurn, holding }) => !!turnDone && !brainBusy && !lineTurn && !holding;
