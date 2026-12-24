// 小桌桌面版的畫面。資料都在主程式（main.js），這裡只負責顯示和把動作送回去。
// 對齊 iPhone App：對話（文字、圖片、檔案、右滑回覆、帳密表單卡片）、上方背景工作狀態列、背景工作清單、待驗收、待辦事項
// （需要你決定、待辦）、主機狀態、晨間簡報、配對和兩台主機切換。
// 狀態一律「圖示形狀＋文字」，不靠顏色分辨（色盲友善）。
'use strict';

// ── 小工具 ───────────────────────────────────────────────────
const $ = (s, el = document) => el.querySelector(s);
const $$ = (s, el = document) => [...el.querySelectorAll(s)];
const esc = (t) => String(t ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
function linkify(t) {
  return esc(t).replace(/https?:\/\/[^\s<>"'）」】]+/g, (u) => {
    const clean = u.replace(/[.,;:!?。，、]+$/, '');
    return `<a href="${clean}" data-ext="1">${clean}</a>${u.slice(clean.length)}`;
  });
}
async function call(ch, ...args) {
  const r = await window.xiaozhuo.call(ch, ...args);
  if (!r.ok) { const e = new Error(r.error || '失敗'); e.status = r.status; throw e; }
  return r.value;
}
function toast(text, ms = 3200) {
  const t = $('#toast');
  t.textContent = text; t.classList.add('on');
  clearTimeout(toast.t); toast.t = setTimeout(() => t.classList.remove('on'), ms);
}
const pad = (n) => String(n).padStart(2, '0');
function hhmm(ms) { const d = new Date(ms); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; }
function dayText(ms) {
  const d = new Date(ms), now = new Date();
  const same = (a, b) => a.toDateString() === b.toDateString();
  if (same(d, now)) return '今天';
  const y = new Date(now); y.setDate(now.getDate() - 1);
  if (same(d, y)) return '昨天';
  return `${d.getMonth() + 1}月${d.getDate()}日（${'日一二三四五六'[d.getDay()]}）`;
}
function dateTime(ms) { const d = new Date(ms); return `${d.getMonth() + 1}/${d.getDate()} ${hhmm(ms)}`; }
function ago(ms) {
  const s = Math.max(0, Math.round((Date.now() - ms) / 1000));
  if (s < 60) return '剛剛';
  if (s < 3600) return `${Math.floor(s / 60)} 分鐘前`;
  if (s < 86400) return `${Math.floor(s / 3600)} 小時前`;
  return `${Math.floor(s / 86400)} 天前`;
}
function duration(sec) {
  if (sec < 60) return `${sec} 秒`;
  if (sec < 3600) return `${Math.floor(sec / 60)} 分鐘`;
  const m = Math.floor((sec % 3600) / 60);
  return m ? `${Math.floor(sec / 3600)} 小時 ${m} 分` : `${Math.floor(sec / 3600)} 小時`;
}
function size(n) {
  if (n < 1024) return n + ' B';
  if (n < 1048576) return (n / 1024).toFixed(0) + ' KB';
  return (n / 1048576).toFixed(n < 10485760 ? 1 : 0) + ' MB';
}
const short = (s, n = 60) => { const one = String(s || '').split('\n')[0].replace(/\s+/g, ' ').trim(); return one.length > n ? one.slice(0, n) + '…' : one; };

// ── 狀態文字和圖示（形狀都不一樣，一定配文字）────────────────
const TASK = {
  running: ['進行中', 'hourglass'], done: ['完成', 'check'], failed: ['沒有完成', 'alert'], cancelled: ['已取消', 'minus'],
  waiting: ['等網路重連中', 'wifiOff'], needs_input: ['等回覆', 'question'],
};
function taskShown(t) { return t.status === 'running' && t.state === 'needs_input' ? 'needs_input' : t.status === 'running' && t.waiting ? 'waiting' : t.status; }
// 前台狀態（電腦上 front.mjs；舊版電腦沒有 front）
function frontKind(b) { const f = b?.front; return f?.busy ? 'front' : f?.queued ? 'queued' : b?.running ? 'background' : 'idle'; }
function frontElapsed(f) { const s = f.startedAt ? Math.max(0, Math.round((Date.now() - f.startedAt) / 1000)) : f.seconds || 0; return s < 60 ? `${s} 秒` : `${Math.floor(s / 60)} 分鐘`; }
function frontLine(f) {
  const what = (f.trigger || f.label || '手上的事').trim();
  return `小桌正在處理：${what}（${f.steps ? `第 ${f.steps} 步，` : ''}已 ${frontElapsed(f)}）` + (f.queued ? `，另有 ${f.queued} 則訊息排隊中` : '');
}
function statusLine(b) {
  const k = frontKind(b), bg = b.running ? `；背景 ${b.running} 個進行中` : '';
  if (k === 'front') return frontLine(b.front) + bg;
  if (k === 'queued') return `有 ${b.front.queued} 則訊息準備處理` + bg;
  return b.running ? `${b.running} 個工作進行中` : '沒有進行中的工作';
}
function frontHtml(f) {
  let h = '';
  if (f?.busy) {
    const rec = f.recent || [];
    h += `<div class="section">${icon('person', 'sm')}小桌正在處理</div><div class="item front"><div class="body"><b>${esc(f.trigger || f.label || '手上的事')}</b>
      <div class="meta"><span class="pill">${icon('hourglass', 'sm')}處理中</span>${f.sourceText ? `<span>${icon('chat', 'sm')}來自${esc(f.sourceText)}</span>` : ''}${f.steps ? `<span>${icon('list', 'sm')}第 ${f.steps} 步</span>` : ''}<span>${icon('clock', 'sm')}已 <span data-front-since="${f.startedAt || 0}">${esc(frontElapsed(f))}</span></span></div>
      ${rec.length ? `<div class="sub">最近幾步（最新的在最下面）</div><ol class="steps">${rec.map((s, i) => `<li class="${i === rec.length - 1 ? 'now' : ''}">${icon(i === rec.length - 1 ? 'chevronR' : 'check', 'sm')}${esc(s.label)}<span class="t">${hhmm(s.at)}</span></li>`).join('')}</ol>` : `<div class="sub">剛開始，還在想要怎麼做</div>`}
      </div></div>`;
  }
  if (f?.queued) {
    h += `<div class="section">${icon('inbox', 'sm')}${f.busy ? `另有 ${f.queued} 則訊息排隊中，這一輪做完就處理` : `${f.queued} 則訊息準備處理`}</div>`
      + (f.queue || []).map((m) => `<div class="note">${icon('chat', 'sm')}${esc((m.from ? m.from + '：' : '') + (m.preview || ''))}</div>`).join('');
  }
  return h;
}
function taskPill(s) { const [t, i] = TASK[s] || [s, 'circle']; return `<span class="pill${s === 'running' ? '' : ' dashed'}">${icon(i, 'sm')}${esc(t)}</span>`; }
function reviewIcon(status, fixing, decision) {
  if (fixing) return 'hammer';
  if (decision && status === 'pending') return 'question';
  return { pending: 'eye', approved: 'seal', changes: 'pencil' }[status] || 'circle';
}
function reviewPill(r) { return `<span class="pill${r.status === 'pending' && !r.fixing ? '' : ' dashed'}" title="狀態：${esc(r.statusText)}">${icon(reviewIcon(r.status, r.fixing, r.kind === 'decision'), 'sm')}${esc(r.statusText)}</span>`; }
const CONN = { online: ['已連線', 'online'], connecting: ['連線中…', 'connecting'], offline: ['離線，重連中', 'offline'] };

// ── 全域狀態 ─────────────────────────────────────────────────
let S = { computers: [], settings: {} };
let cur = null;
let tab = 'chat';
const M = {};                       // 每台電腦的訊息 { messages, cached:Set }
const ui = {
  staged: {}, reply: {}, taskSel: null, taskDetail: null,
  reviewSel: null, reviewDetail: null, reviewVer: null, selecting: false, picked: new Set(), openGroups: {},
  todoShowDone: false, briefDay: '', brief: null, briefList: null,
};
const C = () => S.computers.find((c) => c.id === cur) || null;
const many = () => S.computers.length > 1;

const TABS = [
  { k: 'chat', t: '對話', i: 'chat' },
  { k: 'tasks', t: '背景工作', i: 'gear' },
  { k: 'reviews', t: '待驗收', i: 'checklist' },
  { k: 'todo', t: '待辦事項', i: 'clipboard' },
  { k: 'hosts', t: '主機狀態', i: 'server' },
  { k: 'briefing', t: '晨間簡報', i: 'sun' },
  { k: 'settings', t: '設定與配對', i: 'settings' },
];
function counts(c) {
  if (!c) return {};
  return {
    chat: c.unread + (c.creds?.requests?.length || 0), tasks: c.board?.running || 0, reviews: c.reviews?.pending || 0,
    todo: (c.inbox?.open || 0) + (c.todos?.open?.length || 0), creds: c.creds?.requests?.length || 0,
    hostsBad: c.hosts?.summary?.bad || 0,
  };
}

// ── 側邊欄 ───────────────────────────────────────────────────
function renderSide() {
  const hosts = $('#hosts');
  hosts.innerHTML = S.computers.length ? S.computers.map((c) => {
    const [t, i] = c.netWaiting ? ['電腦等網路重連中', 'wifiOff'] : CONN[c.conn] || CONN.offline;
    const n = counts(c);
    const sub = c.id === cur ? '' : [n.creds && `要填帳密 ${n.creds}`, n.reviews && `待驗收 ${n.reviews}`, n.todo && `待辦 ${n.todo}`].filter(Boolean).join('・');
    return `<button class="host${c.id === cur ? ' on' : ''}" data-host="${c.id}" role="option" aria-selected="${c.id === cur}">
      ${icon(i)}<span class="nm"><b>${esc(c.name)}</b><small>${esc(t)}</small>${sub ? `<small>${sub}</small>` : ''}</span>${n.chat ? `<span class="count" title="未讀訊息和等你填的帳密表單">${n.chat}</span>` : ''}</button>`;
  }).join('') : `<div class="note">${icon('plus', 'sm')}<span>還沒有配對的電腦</span></div>`;
  const c = C(), n = counts(c);
  $('#nav').innerHTML = TABS.map((x) => {
    let badge = '';
    if (x.k === 'hosts' && n.hostsBad) badge = `<span class="pill">${icon('octagonX', 'sm')}異常 ${n.hostsBad}</span>`;
    else if (n[x.k]) badge = `<span class="count">${n[x.k]}</span>`;
    return `<button class="navitem${tab === x.k ? ' on' : ''}" data-tab="${x.k}">${icon(x.i)}<span class="t">${x.t}</span>${badge}</button>`;
  }).join('');
  $('#sideFoot').textContent = `桌面版 ${S.version || ''}`;
}
document.addEventListener('click', (e) => {
  const h = e.target.closest('[data-host]');
  if (h) { setHost(h.dataset.host); return; }
  const t = e.target.closest('[data-tab]');
  if (t) { setTab(t.dataset.tab); return; }
  const a = e.target.closest('a[data-ext], a[href^="http"]');
  if (a) { e.preventDefault(); call('open:url', a.getAttribute('href')).catch(() => {}); }
});
function setHost(id) {
  if (id === cur) return;
  cur = id;
  ui.taskSel = ui.taskDetail = ui.reviewSel = ui.reviewDetail = null;
  ui.selecting = false; ui.picked.clear(); ui.brief = ui.briefList = null; ui.briefDay = '';
  render(true);
}
function setTab(k) {
  if (tab === k) return;
  tab = k;
  ui.selecting = false; ui.picked.clear();
  render(true);
}

// ── 畫面切換 ─────────────────────────────────────────────────
let mounted = '';
function render(force = false) {
  renderSide();
  if (!C() && tab !== 'settings') tab = 'settings';
  const key = tab + '|' + cur;
  const c = C();
  const titles = Object.fromEntries(TABS.map((x) => [x.k, x.t]));
  $('#title').textContent = (c && tab !== 'settings' ? `${titles[tab]}・${c.name}` : titles[tab]);
  const viewing = tab === 'chat' ? cur : null;
  if (viewing !== render.viewing) { render.viewing = viewing; call('view:set', viewing).catch(() => {}); }
  const fresh = force || mounted !== key;
  if (fresh) { mounted = key; $('#topRight').innerHTML = ''; }
  // 資料沒變就不重畫（保留展開、捲動、選取）
  const sigFn = DATA_SIG[tab];
  const sig = sigFn && c ? JSON.stringify(sigFn(c)) : null;
  if (!fresh && sig !== null && sig === render.sig) return;
  render.sig = sig;
  const fn = { chat: renderChat, tasks: renderTasks, reviews: renderReviews, todo: renderTodo, hosts: renderHosts, briefing: renderBriefing, settings: renderSettings }[tab];
  fn(fresh);
}
const DATA_SIG = {
  tasks: (c) => [c.board, c.tasksError, c.tasksSupported],
  reviews: (c) => [c.reviews, c.errors.reviews, c.missing],
  todo: (c) => [c.creds, c.inbox, c.todos, c.errors, c.missing],
  hosts: (c) => [c.hosts, c.errors.hosts, c.missing],
  briefing: () => [],
  settings: () => S.computers.map((x) => [x.id, x.name, x.conn, x.lastError, x.netWaiting]),
};

// 換整頁內容但保留捲動位置
function setView(html, keepScroll = true) {
  const v = $('#view');
  dropCredCards();                  // 離開對話：卡片裡打到一半的內容清掉，不留
  const pos = keepScroll ? $$('.scroll, .list, .detail', v).map((el) => el.scrollTop) : [];
  v.innerHTML = html;
  if (keepScroll) $$('.scroll, .list, .detail', v).forEach((el, i) => { if (pos[i] != null) el.scrollTop = pos[i]; });
}
function topButtons(html) { $('#topRight').innerHTML = html; }

// ═══ 對話 ═══════════════════════════════════════════════════
let chatSig = '';
function renderChat(fresh) {
  const c = C();
  if (fresh || !$('#msgs')) {
    setView(`<div id="taskbarSlot"></div><div id="connSlot"></div><div id="msgs" tabindex="-1"><div id="msgList"></div><div id="credCards"></div></div><div class="quick" id="quick"></div>
      <div id="composer"><div class="replying" id="replying"></div><div class="staged" id="staged"></div>
      <div class="inputrow">
        <button class="btn" id="attach" title="附加圖片或檔案（也可以直接拖進來或貼上）">${icon('clip')}附加</button>
        <textarea id="input" rows="1" placeholder="跟小桌說…（Enter 送出，Shift+Enter 換行）"></textarea>
        <button class="btn primary" id="sendBtn">${icon('send')}送出</button>
      </div></div>`, false);
    topButtons(`<button class="btn small" id="syncBtn" title="重新同步訊息">${icon('refresh', 'sm')}同步</button>`);
    $('#syncBtn').onclick = () => call('chat:sync', cur).then(() => toast('已經同步')).catch((e) => toast('同步失敗：' + e.message));
    const input = $('#input');
    input.value = localStorage.getItem('draft:' + cur) || '';
    grow(input);
    input.addEventListener('input', () => { grow(input); localStorage.setItem('draft:' + cur, input.value); });
    input.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing && e.keyCode !== 229) { e.preventDefault(); sendNow(); } });
    input.addEventListener('paste', onPaste);
    $('#sendBtn').onclick = sendNow;
    $('#attach').onclick = async () => { try { addStaged(await call('chat:pick')); } catch (e) { toast(e.message); } };
    const view = $('#view');
    view.addEventListener('dragover', (e) => { e.preventDefault(); view.classList.add('drop'); });
    view.addEventListener('dragleave', (e) => { if (e.target === view || !view.contains(e.relatedTarget)) view.classList.remove('drop'); });
    view.addEventListener('drop', (e) => { e.preventDefault(); view.classList.remove('drop'); addFiles([...e.dataTransfer.files]); });
    bindMsgEvents();
    chatSig = '';
    if (!M[cur]) call('messages:get', cur).then((r) => { M[r.id] = { messages: r.messages, cached: new Set(r.cached) }; renderChat(false); }).catch(() => {});
    setTimeout(() => input.focus(), 30);
  }
  if (!c) return;
  // 上方狀態列（實心背景）：前台（小桌自己這一輪）在忙就先講前台，再講排隊訊息、背景工作；都沒有才是「沒有進行中的工作」
  const b = c.board;
  const f = b?.front;
  if (c.tasksSupported && b && (b.tasks?.length || f?.busy || f?.queued)) {
    const k = frontKind(b);
    const t = b.tasks.find((x) => x.status === 'running');
    const step = k === 'front' ? (f.label ? '目前：' + short(f.label) : '') : t && t.steps?.length ? '・' + short(t.steps[t.steps.length - 1].label) : '';
    const ic = { front: 'person', queued: 'inbox', background: 'gearFill', idle: 'gear' }[k];
    $('#taskbarSlot').innerHTML = `<div class="taskbar ${k === 'idle' ? 'idle' : 'busy'}${k === 'front' ? ' front' : ''}" id="taskbar" role="button" tabindex="0" title="點一下看前台最近幾步和背景工作清單">
      ${icon(ic, 'sm')}<span class="main" ${k === 'front' ? `data-front="1"` : ''}>${esc(statusLine(b))}</span>
      <span class="step">${esc(step)}</span>${icon('chevronR', 'sm')}</div>`;
    $('#taskbar').onclick = () => setTab('tasks');
  } else $('#taskbarSlot').innerHTML = '';
  // 連線狀態
  let conn = '';
  if (c.lastError) conn = `${icon('alert', 'sm')}<span>${esc(c.lastError)}</span><button class="btn small" id="reconn">${icon('refresh', 'sm')}重新連線</button>`;
  else if (c.netWaiting) conn = `${icon('wifiOff', 'sm')}<span>${esc(c.name)} 在等網路重連中，訊息會先存著，連上就送</span>`;
  else if (c.conn !== 'online') conn = `${icon(CONN[c.conn][1], 'sm')}<span>${c.conn === 'connecting' ? '連線中…' : '離線，正在自動重連；訊息會先排隊'}</span><button class="btn small" id="reconn">${icon('refresh', 'sm')}馬上重連</button>`;
  $('#connSlot').innerHTML = conn ? `<div class="connbar">${conn}</div>` : '';
  const rc = $('#reconn'); if (rc) rc.onclick = () => call('computer:reconnect', cur);
  renderMessages(c);
  renderComposerBits();
}
function grow(el) { el.style.height = 'auto'; el.style.height = Math.min(220, el.scrollHeight + 2) + 'px'; }

function renderMessages(c) {
  const data = M[c.id];
  const box = $('#msgs'), list = $('#msgList');
  if (!data) { list.innerHTML = `<div class="empty">${icon('refresh', 'spin')}讀取中…</div>`; return; }
  const sig = [data.messages.length, data.messages.at(-1)?.seq, data.cached.size, JSON.stringify(c.pending), c.typing, c.loading.join(), JSON.stringify(c.creds?.recent || [])].join('|');
  const near = box.scrollHeight - box.scrollTop - box.clientHeight < 120 || !box.dataset.ready;
  const prevTop = box.scrollTop;
  const added = syncCredCards(c);
  if (added && near) box.scrollTop = box.scrollHeight;
  if (added && !near) toast('小桌要你填帳密，表單在對話最下面');
  if (sig === chatSig) return;
  chatSig = sig;
  // 處理完的帳密表單照處理的時間排在訊息之間，只有狀態、沒有值
  const done = (c.creds?.recent || []).filter((r) => r.at >= (data.messages[0]?.at || 0)).sort((a, b) => a.at - b.at);
  let html = '', lastDay = '';
  if (!data.messages.length && !c.pending.length && !done.length && !c.creds?.requests?.length) html = `<div class="empty">${icon('chat')}<div>還沒有對話。打字、貼圖、拖檔案進來，都會傳給 ${esc(c.name)} 的小桌。</div></div>`;
  const day = (at) => { const d = dayText(at); if (d !== lastDay) { html += `<div class="day">${d}</div>`; lastDay = d; } };
  const doneBefore = (at) => { while (done.length && done[0].at < at) { const r = done.shift(); day(r.at); html += credDoneHtml(r); } };
  for (const m of data.messages) {
    doneBefore(m.at);
    day(m.at);
    html += msgHtml(c, m, data);
  }
  doneBefore(Infinity);
  for (const p of c.pending) html += pendingHtml(p);
  if (c.typing) html += `<div class="typing">${icon('gear', 'sm spin')}<span class="dots">小桌正在處理</span></div>`;
  list.innerHTML = html;
  box.dataset.ready = '1';
  if (near) box.scrollTop = box.scrollHeight; else box.scrollTop = prevTop;
  // 圖片自動下載（15 MB 以下）
  for (const m of data.messages.slice(-80)) for (const f of m.files || []) {
    if ((f.kind === 'image' || String(f.mime || '').startsWith('image/')) && f.size < 15e6 && !data.cached.has(f.id) && !autoTried.has(f.id)) {
      autoTried.add(f.id);
      call('file:fetch', c.id, f).catch(() => {});
    }
  }
  // 快速回覆
  const last = data.messages.at(-1);
  const q = last && last.from !== 'me' && last.quick?.length ? last.quick : [];
  $('#quick').innerHTML = q.map((t, i) => `<button class="btn small" data-quick="${i}">${esc(t)}</button>`).join('');
  $$('#quick [data-quick]').forEach((b) => { b.onclick = () => call('chat:send', cur, { text: q[Number(b.dataset.quick)], files: [] }).catch((e) => toast(e.message)); });
}
const autoTried = new Set();

// ── 帳密表單卡片 ─────────────────────────────────────────────
// 還沒填的放在對話最下面。訊息重畫時不動它（打到一半的字和游標才不會不見）；值只在輸入框裡，
// 不進草稿、不進訊息、不能拷貝；送出、離開對話、表單在別處處理掉時就清空。
const credCards = new Map();        // 「電腦|表單編號」→ 卡片元素
const CRED_DONE = { saved: ['已加密存好', 'seal'], thirdparty: ['改用第三方登入', 'person'], declined: ['這次不要', 'x'], expired: ['逾時，沒有填', 'clock'] };
function credDoneHtml(r) {
  const [t, ic] = CRED_DONE[r.result] || ['已經處理', 'circle'];
  const label = r.result === 'thirdparty' && r.provider ? `改用 ${{ google: 'Google', apple: 'Apple', microsoft: 'Microsoft', line: 'LINE', facebook: 'Facebook', github: 'GitHub' }[r.provider] || r.provider} 登入` : t;
  const where = r.device ? `在「${r.device}」處理的` : r.via === 'desktop' ? '在電腦的小桌視窗處理的' : '';
  return `<div class="credcard done" data-cred-done="${esc(r.id)}"><h3>${icon('key')}${esc(r.service)}</h3>
    <div><span class="pill">${icon(ic, 'sm')}${esc(label)}</span></div><div class="meta"><span>${hhmm(r.at)}</span>${where ? `<span>${esc(where)}</span>` : ''}</div></div>`;
}
function wipeCard(el) { for (const i of $$('input', el)) i.value = ''; }
function shieldCards() {
  const on = [...credCards.values()].some((el) => el.isConnected && $$('input', el).some((i) => i.value || i === document.activeElement));
  if (on !== shieldCards.on) { shieldCards.on = on; call('creds:shield', on).catch(() => {}); }
}
function dropCredCards() {
  if (!credCards.size) return;
  for (const el of credCards.values()) { wipeCard(el); el.remove(); }
  credCards.clear();
  shieldCards();
}
// 照電腦給的清單補上、拿掉卡片。回傳有沒有新的。
function syncCredCards(c) {
  const box = $('#credCards');
  if (!box) return false;
  const reqs = [...(c.creds?.requests || [])].sort((a, b) => a.at - b.at);
  const want = new Set(reqs.map((r) => c.id + '|' + r.id));
  let added = false;
  for (const [k, el] of credCards) if (!want.has(k)) { wipeCard(el); el.remove(); credCards.delete(k); }
  for (const r of reqs) {
    const k = c.id + '|' + r.id;
    if (credCards.has(k)) continue;
    const el = credCard(c, r);
    credCards.set(k, el); box.appendChild(el); added = true;
  }
  shieldCards();
  return added;
}
function credCard(c, r) {
  const el = document.createElement('form');
  el.className = 'credcard';
  el.dataset.credId = r.id;
  el.autocomplete = 'off';
  el.setAttribute('aria-label', `要你填帳密：${r.service}`);
  el.innerHTML = `<h3>${icon('key')}${esc(r.service)}</h3>
    <div><span class="pill dashed">${icon('hourglass', 'sm')}等你填帳密</span></div>
    ${r.reason ? `<div class="why">${esc(r.reason)}</div>` : ''}
    <div class="meta"><span>${esc(r.name)}</span>${r.update ? `<span>${icon('refresh', 'sm')}要重新填</span>` : ''}</div>
    ${r.fields.map((f, k) => `<div class="field"><label for="cf-${esc(r.id)}-${k}">${esc(f.label)}</label><div class="inrow"><input id="cf-${esc(r.id)}-${k}" data-key="${esc(f.key)}" type="${f.secret ? 'password' : 'text'}" autocomplete="off" autocapitalize="off" spellcheck="false" maxlength="1000">${f.secret ? `<button type="button" class="btn small" data-eye="1" aria-pressed="false">${icon('eye', 'sm')}<span>顯示</span></button>` : ''}</div></div>`).join('')}
    <div class="row-actions"><button type="submit" class="btn primary">${icon('lock', 'sm')}<span>送出</span></button>
      ${(r.thirdParty || []).map((p) => `<button type="button" class="btn" data-tp="${esc(p.key)}">${icon('person', 'sm')}用 ${esc(p.label)} 登入</button>`).join('')}
      <button type="button" class="btn" data-no="1">${icon('x', 'sm')}這次不要</button></div>
    <div class="credmsg" role="status"></div>
    <div class="meta">${icon('lock', 'sm')}在這台電腦上先加密才送出，不會變成聊天訊息，小桌也看不到內容。</div>`;
  const msg = $('.credmsg', el);
  const say = (ic, t) => { msg.innerHTML = t ? icon(ic, 'sm') + `<span>${esc(t)}</span>` : ''; };
  const busy = (on) => { for (const x of $$('input, button', el)) x.disabled = on; };
  const act = async (label, fn) => {
    busy(true); say('hourglass', label);
    try { const res = await fn(); wipeCard(el); toast(res?.message || '送出了'); }
    catch (e) { busy(false); say('alert', '沒送出去：' + e.message); }     // 內容還在輸入框，可以直接再按一次
    shieldCards();
  };
  el.addEventListener('submit', (e) => {
    e.preventDefault();
    const values = {};
    for (const i of $$('input', el)) if (i.value) values[i.dataset.key] = i.value;
    if (!Object.keys(values).length) { say('alert', '還沒有填任何東西'); return; }
    for (const b of $$('[data-eye][aria-pressed="true"]', el)) b.click();
    act('加密送出中…', () => call('creds:save', c.id, r.id, values).finally(() => { for (const k of Object.keys(values)) values[k] = ''; }));
  });
  $$('[data-eye]', el).forEach((b) => { b.onclick = () => {
    const i = $('input', b.parentElement), on = i.type === 'password';
    i.type = on ? 'text' : 'password';
    b.setAttribute('aria-pressed', String(on)); $('span', b).textContent = on ? '隱藏' : '顯示';
  }; });
  $$('[data-tp]', el).forEach((b) => { b.onclick = () => act('送出中…', () => call('creds:thirdparty', c.id, { id: r.id }, b.dataset.tp)); });
  $('[data-no]', el).onclick = () => act('送出中…', () => call('creds:decline', c.id, { id: r.id }));
  for (const ev of ['copy', 'cut', 'dragstart']) el.addEventListener(ev, (e) => e.preventDefault());   // 帳密不進剪貼簿
  for (const ev of ['input', 'focusin']) el.addEventListener(ev, shieldCards);
  el.addEventListener('focusout', () => setTimeout(shieldCards, 0));
  return el;
}
// 從通知、待辦事項點過來：捲到那張卡片（剛開對話時訊息還在載入，等一下）。
async function goCred(id) {
  await new Promise((r) => setTimeout(r, 60));        // 等換頁時輸入框先拿走游標
  for (let n = 0; n < 20; n++) {
    const el = id ? $(`#msgs [data-cred-id="${CSS.escape(id)}"], #msgs [data-cred-done="${CSS.escape(id)}"]`) : $('#credCards .credcard');
    if (el && M[cur]) {
      el.scrollIntoView({ block: 'center' });
      el.classList.add('flash'); setTimeout(() => el.classList.remove('flash'), 1500);
      $('input:not([type=hidden])', el)?.focus({ preventScroll: true });
      return;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
}
function quoteHtml(r) {
  const who = r.from === 'me' ? '你' : '小桌';
  return `<div class="quote" data-goto="${r.seq || ''}" title="點一下跳到原訊息">${icon('reply', 'sm')}<b>回覆 ${who}</b>${esc(short(r.text, 80))}</div>`;
}
function msgHtml(c, m, data) {
  const mine = m.from === 'me';
  const files = (m.files || []).map((f) => fileHtml(c, f, data)).join('');
  const text = m.text ? linkify(m.text) : '';
  const bubble = text || m.replyTo ? `<div class="bubble">${m.replyTo ? quoteHtml(m.replyTo) : ''}${text}</div>` : '';
  const who = mine ? (m.call ? '你（通話）' : '你') : '小桌';
  return `<div class="msg ${mine ? 'mine' : 'theirs'}" data-seq="${m.seq}">
    <span class="swipe">${icon('reply')}</span>
    <div class="tools"><button class="iconbtn" data-act="reply" title="回覆這則">${icon('reply', 'sm')}回覆</button>${m.text ? `<button class="iconbtn" data-act="copy" title="拷貝整則">${icon('copy', 'sm')}拷貝</button>` : ''}</div>
    ${bubble}${files ? `<div class="files">${files}</div>` : ''}
    <div class="time">${esc(who)}・${hhmm(m.at)}</div></div>`;
}
function fileHtml(c, f, data) {
  const cached = data.cached.has(f.id);
  const loading = c.loading.includes(f.id);
  const src = `jfile://f/${encodeURIComponent(c.id)}/${encodeURIComponent(f.id)}`;
  const isImg = f.kind === 'image' || String(f.mime || '').startsWith('image/');
  const fj = esc(JSON.stringify({ id: f.id, name: f.name, size: f.size, mime: f.mime, kind: f.kind }));
  if (isImg && cached) return `<img src="${src}" alt="圖片：${esc(f.name)}" data-view="${src}" data-file="${fj}">`;
  if (f.kind === 'voice' && cached) return `<div class="fcard">${icon('wave', 'lg')}<div class="nm"><b>語音訊息</b><audio controls preload="none" src="${src}"></audio></div></div>`;
  const ic = f.kind === 'voice' ? 'wave' : isImg ? 'image' : 'file';
  const label = f.kind === 'voice' ? '語音訊息' : f.name;
  const state = loading ? `${icon('refresh', 'sm spin')}下載中` : cached ? `${icon('check', 'sm')}已下載` : '';
  return `<div class="fcard" data-file="${fj}">${icon(ic, 'lg')}<div class="nm"><b title="${esc(f.name)}">${esc(label)}</b><small>${size(f.size || 0)} ${state}</small></div>
    <button class="btn small" data-fact="open">${icon('open', 'sm')}開啟</button>
    <button class="btn small" data-fact="save">${icon('down', 'sm')}另存</button>
    <button class="iconbtn" data-fact="show" title="在資料夾中顯示">${icon('folder', 'sm')}</button></div>`;
}
function pendingHtml(p) {
  let st;
  if (p.state === 'sending') st = `${icon('hourglass', 'sm')}傳送中${p.files.length ? ` ${Math.round((p.progress || 0) * 100)}%` : ''}`;
  else if (p.state === 'waiting') st = `${icon('wifiOff', 'sm')}還沒送到小桌${p.error ? `（${esc(p.error)}）` : ''}，會自動重送 <button class="btn small" data-pend="discard" data-id="${p.id}">${icon('x', 'sm')}不送了</button>`;
  else st = `${icon('alert', 'sm')}沒送出：${esc(p.error || '')} <button class="btn small" data-pend="retry" data-id="${p.id}">${icon('refresh', 'sm')}重送</button><button class="btn small" data-pend="discard" data-id="${p.id}">${icon('x', 'sm')}不送了</button>`;
  const files = p.files.map((f) => `<div class="fcard">${icon(f.kind === 'image' ? 'image' : 'file', 'lg')}<div class="nm"><b>${esc(f.name)}</b></div></div>`).join('');
  return `<div class="msg mine pend">${p.text || p.replyTo ? `<div class="bubble">${p.replyTo ? quoteHtml(p.replyTo) : ''}${esc(p.text)}</div>` : ''}${files ? `<div class="files">${files}</div>` : ''}<div class="state">${st}</div></div>`;
}
function findMsg(seq) { return M[cur]?.messages.find((m) => m.seq === Number(seq)); }
function setReply(m) {
  const t = m.text || (m.files?.[0] ? (m.files[0].kind === 'voice' ? '〔語音〕' : m.files[0].kind === 'image' ? '〔圖片〕' : '〔檔案〕' + m.files[0].name) : '');
  ui.reply[cur] = { seq: m.seq, from: m.from, text: t.slice(0, 300) };
  renderComposerBits();
  $('#input')?.focus();
}
function bindMsgEvents() {
  const box = $('#msgs');
  box.addEventListener('click', async (e) => {
    const q = e.target.closest('[data-goto]');
    if (q) { jumpTo(q.dataset.goto); return; }
    const act = e.target.closest('[data-act]');
    if (act) {
      const m = findMsg(act.closest('.msg').dataset.seq);
      if (!m) return;
      if (act.dataset.act === 'reply') setReply(m);
      if (act.dataset.act === 'copy') { await call('clip:write', m.text || ''); toast('拷貝好了'); }
      return;
    }
    const pend = e.target.closest('[data-pend]');
    if (pend) { call(pend.dataset.pend === 'retry' ? 'chat:retry' : 'chat:discard', cur, pend.dataset.id); return; }
    const img = e.target.closest('img[data-view]');
    if (img) { viewImage(img.dataset.view, JSON.parse(img.dataset.file)); return; }
    const fa = e.target.closest('[data-fact]');
    if (fa) {
      const f = JSON.parse(fa.closest('[data-file]').dataset.file);
      try {
        if (fa.dataset.fact === 'open') await call('file:open', cur, f);
        if (fa.dataset.fact === 'show') await call('file:show', cur, f);
        if (fa.dataset.fact === 'save') { const p = await call('file:save', cur, f); if (p) toast('存好了：' + p); }
      } catch (err) { toast('沒辦法打開：' + err.message); }
    }
  });
  // 右鍵：回覆或拷貝
  box.addEventListener('contextmenu', (e) => {
    const el = e.target.closest('.msg[data-seq]');
    if (!el || window.getSelection().toString()) return;
    e.preventDefault();
    const m = findMsg(el.dataset.seq);
    if (m) setReply(m);
  });
  // 往右滑回覆（像 LINE）：滑鼠往右拖，或觸控板兩指往右滑
  let drag = null;
  box.addEventListener('pointerdown', (e) => {
    const el = e.target.closest('.msg[data-seq]');
    if (!el || e.button !== 0 || e.target.closest('button, a, audio, img')) return;
    drag = { el, x: e.clientX, y: e.clientY, on: false };
  });
  window.addEventListener('pointermove', (e) => {
    if (!drag) return;
    const dx = e.clientX - drag.x, dy = Math.abs(e.clientY - drag.y);
    if (!drag.on) {
      if (dy > 14) { drag = null; return; }
      if (dx > 18 && dx > dy * 2) { drag.on = true; window.getSelection().removeAllRanges(); drag.el.style.userSelect = 'none'; }
      else return;
    }
    const x = Math.max(0, Math.min(90, dx));
    drag.el.style.transform = `translateX(${x}px)`;
    drag.el.querySelector('.swipe').style.opacity = String(Math.min(1, x / 60));
  });
  window.addEventListener('pointerup', (e) => {
    if (!drag) return;
    const d = drag; drag = null;
    if (!d.on) return;
    d.el.style.transform = ''; d.el.style.userSelect = ''; d.el.querySelector('.swipe').style.opacity = '0';
    window.getSelection().removeAllRanges();
    if (e.clientX - d.x > 60) { const m = findMsg(d.el.dataset.seq); if (m) setReply(m); }
  });
  let wheel = { el: null, sum: 0, t: 0 };
  box.addEventListener('wheel', (e) => {
    if (Math.abs(e.deltaX) <= Math.abs(e.deltaY) * 1.5) return;
    const el = e.target.closest('.msg[data-seq]');
    if (!el) return;
    if (wheel.el !== el || Date.now() - wheel.t > 400) wheel = { el, sum: 0, t: 0, fired: false };
    wheel.t = Date.now();
    wheel.sum += -e.deltaX;
    const x = Math.max(0, Math.min(90, wheel.sum));
    el.style.transform = `translateX(${x}px)`;
    el.querySelector('.swipe').style.opacity = String(Math.min(1, x / 60));
    clearTimeout(wheel.timer);
    wheel.timer = setTimeout(() => { el.style.transform = ''; el.querySelector('.swipe').style.opacity = '0'; }, 220);
    if (wheel.sum > 80 && !wheel.fired) { wheel.fired = true; const m = findMsg(el.dataset.seq); if (m) setReply(m); }
  }, { passive: true });
}
function jumpTo(seq) {
  const el = $(`#msgs .msg[data-seq="${seq}"]`);
  if (!el) { toast('原訊息太舊，已經不在這裡了'); return; }
  el.scrollIntoView({ block: 'center', behavior: 'smooth' });
  el.classList.add('flash');
  setTimeout(() => el.classList.remove('flash'), 1500);
}
function viewImage(src, f) {
  const v = document.createElement('div');
  v.className = 'viewer';
  v.innerHTML = `<img src="${src}" alt="${esc(f.name)}">`;
  v.onclick = () => v.remove();
  document.addEventListener('keydown', function k(e) { if (e.key === 'Escape') { v.remove(); document.removeEventListener('keydown', k); } });
  document.body.appendChild(v);
}
function renderComposerBits() {
  const r = ui.reply[cur];
  const rep = $('#replying');
  if (!rep) return;
  rep.innerHTML = r ? `<span class="chip">${icon('reply', 'sm')}<span>回覆 ${r.from === 'me' ? '你' : '小桌'}：${esc(short(r.text, 50))}</span><button class="iconbtn" id="noReply" title="取消回覆">${icon('x', 'sm')}</button></span>` : '';
  if (r) $('#noReply').onclick = () => { delete ui.reply[cur]; renderComposerBits(); };
  const st = ui.staged[cur] || [];
  $('#staged').innerHTML = st.length ? `<span>${icon('clip', 'sm')}待送出的附件 ${st.length} 個：</span>` + st.map((f, i) => `<span class="chip">${icon(f.kind === 'image' ? 'image' : 'file', 'sm')}<span>${esc(f.name)}（${size(f.size || 0)}）</span><button class="iconbtn" data-unstage="${i}" title="拿掉「${esc(f.name)}」">${icon('x', 'sm')}</button></span>`).join('') : '';
  $$('#staged [data-unstage]').forEach((b) => { b.onclick = () => { st.splice(Number(b.dataset.unstage), 1); renderComposerBits(); }; });
}
function addStaged(list) {
  if (!list?.length) return;
  const st = (ui.staged[cur] = ui.staged[cur] || []);
  for (const f of list) {
    if (f.size > 200e6) { toast(`「${f.name}」太大了，最多 200 MB`); continue; }
    st.push(f);
  }
  renderComposerBits();
}
async function addFiles(files) {
  const out = [];
  for (const f of files) {
    const p = window.xiaozhuo.pathFor(f);
    const kind = f.type.startsWith('image/') ? 'image' : 'file';
    if (p) out.push({ path: p, name: f.name, size: f.size, kind });
    else {
      try { out.push(await call('chat:stash', { name: f.name || (kind === 'image' ? `貼上的圖片-${Date.now()}.png` : 'file'), data: new Uint8Array(await f.arrayBuffer()), kind })); }
      catch (e) { toast(e.message); }
    }
  }
  addStaged(out);
}
function onPaste(e) {
  const files = [...(e.clipboardData?.files || [])];
  if (!files.length) return;
  e.preventDefault();
  addFiles(files);
}
async function sendNow() {
  const input = $('#input');
  const text = input.value.trim();
  const files = ui.staged[cur] || [];
  if (!text && !files.length) return;
  try {
    await call('chat:send', cur, { text, files, replyTo: ui.reply[cur] || null });
    input.value = ''; grow(input);
    localStorage.removeItem('draft:' + cur);
    ui.staged[cur] = []; delete ui.reply[cur];
    renderComposerBits();
    const box = $('#msgs'); delete box.dataset.ready;
  } catch (e) { toast('沒送出去：' + e.message); }
}

// ═══ 背景工作 ═══════════════════════════════════════════════
function placeText(t, b) {
  if (t.where === 'peer') return `派給${t.peer || b.peer?.name || '另一台'}`;
  if (t.from) return `${t.from}交辦`;
  return '這台在做';
}
function renderTasks() {
  const c = C();
  topButtons(`<button class="btn small" id="tRefresh">${icon('refresh', 'sm')}重新整理</button>`);
  $('#tRefresh').onclick = () => { call('tasks:refresh', cur); if (ui.taskSel) loadTask(ui.taskSel); };
  if (!c.tasksSupported) { setView(`<div class="scroll"><div class="note">${icon('down', 'sm')}${esc(c.name)} 的小桌還沒更新，看不到背景工作清單</div></div>`); return; }
  const b = c.board;
  let list = '';
  if (c.tasksError) list += `<div class="note">${icon('alert', 'sm')}${esc(c.tasksError)}</div>`;
  if (b?.peer) list += `<div class="note">${icon(b.peer.online ? 'online' : 'offline', 'sm')}另一台（${esc(b.peer.name)}）${b.peer.online ? '在線上' : '目前連不到'}</div>`;
  if (b?.front) list += frontHtml(b.front);
  if (!b) list += `<div class="empty">${icon('refresh', 'spin')}讀取中…</div>`;
  else if (!b.tasks.length) list += `<div class="empty">${icon('gear')}目前沒有背景工作</div>`;
  else {
    const run = b.tasks.filter((t) => t.status === 'running'), old = b.tasks.filter((t) => t.status !== 'running');
    const row = (t) => `<div class="item${ui.taskSel === t.key ? ' on' : ''}" data-task="${esc(t.key)}">
      <div class="body"><b>${esc(t.title)}</b>
      <div class="meta">${taskPill(taskShown(t))}<span>${icon('person', 'sm')}${esc(placeText(t, b))}</span><span>${icon('clock', 'sm')}<span ${t.status === 'running' ? `data-since="${t.started}"` : ''}>${duration(t.status === 'running' ? Math.max(0, Math.round((Date.now() - t.started) / 1000)) : t.seconds)}</span></span></div>
      ${t.status === 'running' && t.state === 'needs_input' && t.question ? `<div class="sub">${icon('question', 'sm')}在問：${esc(short(t.question, 80))}</div>` : t.steps?.length ? `<div class="sub">${esc(short(t.steps[t.steps.length - 1].label, 80))}</div>` : ''}
      </div></div>`;
    list += `<div class="section">${icon('hourglass', 'sm')}進行中・${run.length} 件</div>` + (run.length ? run.map(row).join('') : `<div class="note">${icon('check', 'sm')}沒有進行中的工作</div>`);
    if (old.length) list += `<div class="section">${icon('list', 'sm')}之前做過的・${old.length} 件</div>` + old.map(row).join('');
  }
  const d = ui.taskDetail;
  let detail = `<div class="empty">${icon('chevronR')}點左邊一件看交代的內容、每個步驟和結果</div>`;
  if (ui.taskSel && (!d || d.key !== ui.taskSel)) detail = `<div class="empty">${icon('refresh', 'spin')}讀取中…</div>`;
  if (d && d.error) detail = `<div class="note">${icon('alert', 'sm')}${esc(d.error)}</div><button class="btn" id="tRetry">${icon('refresh', 'sm')}再試一次</button>`;
  else if (d && d.key === ui.taskSel) detail = taskDetailHtml(d, b);
  setView(`<div class="split"><div class="list">${list}</div><div class="detail">${detail}</div></div>`);
  const tr = $('#tRetry'); if (tr) tr.onclick = () => { ui.taskDetail = null; renderTasks(); loadTask(ui.taskSel); };
  $$('[data-task]').forEach((el) => { el.onclick = () => { ui.taskSel = el.dataset.task; ui.taskDetail = null; renderTasks(); loadTask(el.dataset.task); }; });
  // 選中那件有新步驟：重新讀
  if (ui.taskSel && d && !d.error && b) {
    const t = b.tasks.find((x) => x.key === ui.taskSel);
    if (t && (t.status !== d.status || (t.steps?.length || 0) !== (d.steps?.length || 0)) && !loadTask.busy) loadTask(ui.taskSel);
  }
}
async function loadTask(key) {
  loadTask.busy = true;
  try { ui.taskDetail = await call('tasks:detail', cur, key); }
  catch (e) { ui.taskDetail = { key, error: '讀不到這件：' + e.message }; }
  finally { loadTask.busy = false; }
  if (tab === 'tasks') renderTasks();
}
function taskDetailHtml(t, b) {
  const s = taskShown(t);
  let h = `<h2 style="margin:0 0 8px">${esc(t.title)}</h2>
    <div class="meta">${taskPill(s)}<span>#${t.id}</span><span>${icon('person', 'sm')}${esc(placeText(t, b || {}))}</span><span>${icon('clock', 'sm')}${dateTime(t.started)} 開始・花了 ${duration(t.status === 'running' ? Math.round((Date.now() - t.started) / 1000) : t.seconds)}</span>${t.changes ? `<span>${icon('pencil', 'sm')}改了 ${t.changes} 個檔案</span>` : ''}</div>`;
  if (t.waiting && t.status === 'running') h += `<div class="note">${icon('wifiOff', 'sm')}${esc(t.waiting)}</div>`;
  if (t.question) h += `<div class="card"><h3>${icon('question')}在等回覆</h3><div class="pre">${esc(t.question)}</div></div>`;
  if (t.instructions) h += `<div class="section">${icon('bubbleText', 'sm')}交代的內容</div><div class="card pre">${esc(t.instructions)}</div>`;
  h += `<div class="section">${icon('list', 'sm')}步驟・${t.steps?.length || 0} 個</div>`;
  h += t.steps?.length ? `<ol class="steps">${t.steps.map((x, i) => `<li><span class="n">${i + 1}.</span><span class="at">${hhmm(x.at)}</span><span>${esc(x.label)}</span></li>`).join('')}</ol>` : `<div class="note">剛開始，還在想要怎麼做</div>`;
  if (t.latest) h += `<div class="section">${icon('bubbleText', 'sm')}它最近寫的說明</div><div class="card pre">${linkify(t.latest)}</div>`;
  if (t.result) h += `<div class="section">${icon('check', 'sm')}結果</div><div class="card pre">${linkify(t.result)}</div>`;
  if (t.error) h += `<div class="section">${icon('alert', 'sm')}沒有完成的原因</div><div class="card pre">${esc(t.error)}</div>`;
  return h;
}

// ═══ 待驗收 ═════════════════════════════════════════════════
const batchable = (r) => r.status === 'pending' && !r.fixing && r.kind !== 'decision';
function renderReviews() {
  const c = C();
  topButtons(`<button class="btn small" id="rSel">${icon(ui.selecting ? 'x' : 'boxCheck', 'sm')}${ui.selecting ? '結束多選' : '多選'}</button><button class="btn small" id="rRefresh">${icon('refresh', 'sm')}重新整理</button>`);
  $('#rRefresh').onclick = () => { call('extras:refresh', cur, 'reviews'); if (ui.reviewSel) loadReview(ui.reviewSel); };
  $('#rSel').onclick = () => { ui.selecting = !ui.selecting; ui.picked.clear(); renderReviews(); };
  if (c.missing.includes('reviews')) { setView(`<div class="scroll"><div class="note">${icon('down', 'sm')}${esc(c.name)} 的小桌還沒更新，沒有待驗收</div></div>`); return; }
  const l = c.reviews;
  let list = '';
  if (c.errors.reviews) list += `<div class="note">${icon('alert', 'sm')}${esc(c.errors.reviews)}</div>`;
  if (ui.selecting) {
    const n = ui.picked.size;
    list += `<div class="selbar"><b>${icon('boxCheck', 'sm')}已選 ${n} 件</b><span style="flex:1"></span>
      <button class="btn small primary" id="rApproveSel" ${n ? '' : 'disabled'}>${icon('seal', 'sm')}通過這 ${n} 件</button>
      <button class="btn small" id="rClear">${icon('x', 'sm')}全部取消</button></div>
      <div class="note">${icon('checklist', 'sm')}點一下勾選或取消。只有「待驗收」的成果可以一次通過；要你決定的事和修改中的要點進去單獨處理。</div>`;
  }
  if (!l) list += `<div class="empty">${icon('refresh', 'spin')}讀取中…</div>`;
  else {
    const active = l.items.filter((r) => (r.status === 'pending') || r.status === 'changes' || r.fixing);
    const done = l.items.filter((r) => !active.includes(r));
    if (!active.length) list += `<div class="empty">${icon('seal')}現在沒有等你驗收的東西</div>`;
    const grouped = l.items.some((r) => r.group);
    const groups = new Map();
    for (const r of active) { const g = grouped ? (r.group || '其他') : ''; if (!groups.has(g)) groups.set(g, []); groups.get(g).push(r); }
    for (const [g, rows] of groups) {
      const waiting = rows.filter((r) => r.status === 'pending' && !r.fixing && r.kind !== 'decision').length;
      const dec = rows.filter((r) => r.status === 'pending' && !r.fixing && r.kind === 'decision').length;
      const working = rows.filter((r) => r.status === 'changes' || r.fixing).length;
      const parts = [waiting && `${icon('eye', 'sm')}待驗收 ${waiting}`, dec && `${icon('question', 'sm')}要你決定 ${dec}`, working && `${icon('hammer', 'sm')}修改中 ${working}`].filter(Boolean).join('　');
      const inner = rows.map(reviewRow).join('');
      if (!g) { list += inner; continue; }
      const open = ui.openGroups[g] !== false;
      list += `<details ${open ? 'open' : ''} data-group="${esc(g)}"><summary>${icon('chevronR', 'sm chev')}${icon('folder', 'sm')}<span>${esc(g)}</span><span class="meta" style="margin-left:6px">${parts}</span>
        ${waiting > 1 ? `<button class="btn small" style="margin-left:auto" data-groupapprove="${esc(g)}">${icon('seal', 'sm')}整個資料夾通過（${waiting} 件）</button>` : ''}</summary>${inner}</details>`;
    }
    if (done.length) list += `<details><summary>${icon('chevronR', 'sm chev')}${icon('seal', 'sm')}已通過・${done.length} 件</summary>${done.map(reviewRow).join('')}</details>`;
  }
  const d = ui.reviewDetail;
  let detail = `<div class="empty">${icon('chevronR')}點左邊一件看摘要、成果檔案和網址，然後按「通過」或留言要修改<br><small>長按一件（或按右上「多選」）可以一次勾好幾件</small></div>`;
  if (ui.reviewSel && (!d || d.id !== ui.reviewSel)) detail = `<div class="empty">${icon('refresh', 'spin')}讀取中…</div>`;
  if (d && d.error) detail = `<div class="note">${icon('alert', 'sm')}${esc(d.error)}</div><button class="btn" id="rRetry">${icon('refresh', 'sm')}再試一次</button>`;
  else if (d && d.id === ui.reviewSel) detail = reviewDetailHtml(d);
  setView(`<div class="split"><div class="list" id="rList">${list}</div><div class="detail" id="rDetail">${detail}</div></div>`);
  bindReviewList();
  bindReviewDetail();
  const rr = $('#rRetry'); if (rr) rr.onclick = () => { ui.reviewDetail = null; renderReviews(); loadReview(ui.reviewSel); };
  // 清單上那件有變（新版本、改好了）：重新讀
  if (ui.reviewSel && d && !d.error && l) {
    const r = l.items.find((x) => x.id === ui.reviewSel);
    if (r && (r.updated !== d.updated || r.fixing !== d.fixing || r.status !== d.status) && !loadReview.busy) loadReview(ui.reviewSel);
  }
}
function reviewRow(r) {
  const can = batchable(r);
  const box = ui.selecting ? `<span title="${can ? '' : '這件不能一次通過'}">${icon(ui.picked.has(r.id) ? 'boxCheck' : can ? 'box' : 'minus', 'lg')}</span>` : '';
  const bits = [r.files && `${icon('file', 'sm')}${r.files} 個檔案`, r.links && `${icon('link', 'sm')}${r.links} 個網址`, r.commits && `${icon('hash', 'sm')}${r.commits} 個 commit`, r.comments && `${icon('bubbleText', 'sm')}${r.comments} 則留言`].filter(Boolean).map((x) => `<span>${x}</span>`).join('');
  return `<div class="item${ui.reviewSel === r.id && !ui.selecting ? ' on' : ''}${ui.picked.has(r.id) ? ' selected' : ''}" data-review="${esc(r.id)}" aria-selected="${ui.picked.has(r.id)}">${box}
    <div class="body"><b>${esc(r.title)}</b><div class="meta">${reviewPill(r)}<span>${icon('person', 'sm')}${esc(r.source)}</span>${r.version > 1 ? `<span>第 ${r.version} 版</span>` : ''}<span>${ago(r.finished || r.updated)}</span></div>
    ${r.summary ? `<div class="sub">${esc(short(r.summary, 90))}</div>` : ''}<div class="meta">${bits}</div></div></div>`;
}
function bindReviewList() {
  const listEl = $('#rList');
  $$('details[data-group]', listEl).forEach((d) => d.addEventListener('toggle', () => { ui.openGroups[d.dataset.group] = d.open; }));
  $$('[data-review]', listEl).forEach((el) => {
    let timer = null, longed = false;
    el.addEventListener('pointerdown', (e) => {
      if (e.button !== 0) return;
      longed = false;
      timer = setTimeout(() => { longed = true; startSelect(el.dataset.review); }, 550);
    });
    const stop = () => clearTimeout(timer);
    el.addEventListener('pointerup', stop); el.addEventListener('pointerleave', stop);
    el.addEventListener('click', (e) => {
      if (longed) { longed = false; return; }
      if (ui.selecting || e.ctrlKey || e.metaKey) { if (!ui.selecting) ui.selecting = true; toggle(el.dataset.review); return; }
      ui.reviewSel = el.dataset.review; ui.reviewDetail = null; ui.reviewVer = null;
      renderReviews(); loadReview(el.dataset.review);
    });
  });
  $$('[data-groupapprove]', listEl).forEach((b) => b.addEventListener('click', (e) => {
    e.preventDefault(); e.stopPropagation();
    const g = b.dataset.groupapprove;
    const ids = C().reviews.items.filter((r) => (r.group || '其他') === g && batchable(r)).map((r) => r.id);
    approveMany(ids, `整個「${g}」資料夾`);
  }));
  const a = $('#rApproveSel'); if (a) a.onclick = () => approveMany([...ui.picked], '勾選的');
  const cl = $('#rClear'); if (cl) cl.onclick = () => { ui.picked.clear(); renderReviews(); };
}
function startSelect(id) { ui.selecting = true; ui.picked.clear(); toggle(id); }
function toggle(id) {
  const r = C().reviews?.items.find((x) => x.id === id);
  if (!r) return;
  if (!batchable(r)) { toast(r.kind === 'decision' ? '要你決定的事不能一次通過，請點進去單獨處理' : '這件現在不是待驗收，不能一次通過'); renderReviews(); return; }
  if (ui.picked.has(id)) ui.picked.delete(id); else ui.picked.add(id);
  renderReviews();
}
async function approveMany(ids, what) {
  if (!ids.length) return;
  const titles = C().reviews.items.filter((r) => ids.includes(r.id)).map((r) => '・' + r.title).join('\n');
  if (!await call('confirm', { message: `${what} ${ids.length} 件一起通過驗收？`, detail: titles.slice(0, 1500), yes: `通過這 ${ids.length} 件` })) return;
  try {
    const r = await call('reviews:approveMany', cur, ids);
    const skipped = (r.skipped || []).map((s) => `・${s.title}：${s.why}`).join('\n');
    toast(`通過了 ${r.approved?.length || 0} 件${skipped ? `\n沒過的：\n${skipped}` : ''}`, 6000);
    ui.picked.clear(); ui.selecting = false;
  } catch (e) { toast('沒通過：' + e.message, 5000); }
  renderReviews();
}
async function loadReview(id) {
  loadReview.busy = true;
  try { ui.reviewDetail = await call('reviews:detail', cur, id); }
  catch (e) { ui.reviewDetail = { id, error: '讀不到這件：' + e.message }; }
  finally { loadReview.busy = false; }
  if (tab === 'reviews') renderReviews();
}
function linksOf(v) {
  const seen = new Set();
  return (Array.isArray(v.links) ? v.links : []).map((l) => (typeof l === 'string' ? { url: l } : l && typeof l === 'object' ? { url: l.url || l.href || '', label: l.label || l.title } : null))
    .filter((l) => l && /^https?:\/\/[^/\s]+/i.test(String(l.url).trim()) && !seen.has(l.url) && seen.add(l.url));
}
function reviewDetailHtml(i) {
  const vers = i.versions || [];
  const v = vers.find((x) => x.n === ui.reviewVer) || vers[vers.length - 1];
  let h = `<h2 style="margin:0 0 8px">${esc(i.title)}</h2><div class="meta">${reviewPill(i)}<span>${icon('person', 'sm')}${esc(i.source)}</span>${v ? `<span>${dateTime(v.at)}</span>` : ''}</div>`;
  if (vers.length > 1) h += `<div class="verbar">${vers.map((x) => `<button class="btn small${x === v ? ' on' : ''}" data-ver="${x.n}">${x === v ? icon('check', 'sm') : ''}第 ${x.n} 版</button>`).join('')}</div>`;
  if (v) h += `<div class="section">${icon('bubbleText', 'sm')}摘要</div><div class="card pre">${linkify(v.summary || i.summary || '')}</div>`;
  // 動作
  h += '<div class="row-actions">';
  if (i.fixing) h += `<div class="note" style="width:100%">${icon('hammer', 'sm')}正在照你的留言修改（背景工作 #${i.fixingTask}），改好會回到待驗收並通知你</div><button class="btn" id="rComment">${icon('bubbleText', 'sm')}再補一句修改意見</button>`;
  else {
    if (i.status !== 'approved') h += `<button class="btn primary" id="rApprove">${icon('seal', 'sm')}通過</button>`;
    h += `<button class="btn" id="rComment">${icon('pencil', 'sm')}留言要修改</button>`;
  }
  h += '</div>';
  if (!i.fixing && i.status !== 'approved') h += `<div class="meta" style="margin-top:6px">留言後小桌會開一件背景工作照你的意見改，改好同一件會多一個版本。</div>`;
  if (v?.files?.length) h += `<div class="section">${icon('file', 'sm')}成果檔案・點一下打開</div>` + v.files.map((f, k) => `<div class="fcard" style="margin:6px 0">${icon(/^image\//.test(f.mime) ? 'image' : 'file', 'lg')}<div class="nm"><b>${esc(f.name)}</b><small>${size(f.size)}${f.ok ? '' : `・${icon('octagonX', 'sm')}檔案已經不在了`}</small></div>${f.ok ? `<button class="btn small" data-rfile="${k}">${icon('open', 'sm')}打開</button>` : ''}</div>`).join('');
  const links = v ? linksOf(v) : [];
  if (links.length) h += `<div class="section">${icon('link', 'sm')}網址</div>` + links.map((l) => `<div><a href="${esc(l.url.trim())}" data-ext="1">${icon('link', 'sm')} ${esc(l.label || l.url)}</a></div>`).join('');
  if (v && (v.commits?.length || v.branches?.length)) h += `<div class="section">${icon('hash', 'sm')}程式碼</div>` + (v.commits || []).map((x) => `<div>${icon('hash', 'sm')} commit <code>${esc(x)}</code> <button class="iconbtn" data-copy="${esc(x)}">${icon('copy', 'sm')}拷貝</button></div>`).join('') + (v.branches || []).map((x) => `<div>${icon('branch', 'sm')} 分支 <code>${esc(x)}</code> <button class="iconbtn" data-copy="${esc(x)}">${icon('copy', 'sm')}拷貝</button></div>`).join('');
  if (v?.result) h += `<details style="margin-top:12px"><summary>${icon('chevronR', 'sm chev')}${icon('file', 'sm')}看完整結果（第 ${v.n} 版）</summary><div class="card pre">${linkify(v.result)}</div></details>`;
  if (i.comments?.length) {
    const kind = { change: ['要修改', 'pencil'], approve: ['通過', 'seal'], note: ['說明', 'bubbleText'] };
    h += `<div class="section">${icon('bubbleText', 'sm')}留言和紀錄</div>` + i.comments.map((cm) => {
      const [kt, ki] = kind[cm.kind] || [cm.kind, 'bubbleText'];
      return `<div class="comment ${cm.by === 'me' ? 'me' : ''}"><div class="meta"><span>${icon(cm.by === 'me' ? 'person' : 'gear', 'sm')}${cm.by === 'me' ? '你' : '小桌'}</span><span>${icon(ki, 'sm')}${kt}</span><span>第 ${cm.version} 版</span><span>${dateTime(cm.at)}</span></div><div class="pre">${linkify(cm.text)}</div></div>`;
    }).join('');
  }
  return h;
}
function bindReviewDetail() {
  const i = ui.reviewDetail;
  if (!i || i.error) return;
  $$('[data-ver]').forEach((b) => { b.onclick = () => { ui.reviewVer = Number(b.dataset.ver); renderReviews(); }; });
  $$('[data-copy]').forEach((b) => { b.onclick = () => call('clip:write', b.dataset.copy).then(() => toast('拷貝好了')); });
  const vers = i.versions || [];
  const v = vers.find((x) => x.n === ui.reviewVer) || vers[vers.length - 1];
  $$('[data-rfile]').forEach((b) => {
    b.onclick = async () => {
      const f = v.files[Number(b.dataset.rfile)];
      b.disabled = true; b.innerHTML = `${icon('refresh', 'sm spin')}下載中`;
      try { await call('reviews:file', cur, i.id, f); } catch (e) { toast('打不開：' + e.message); }
      b.disabled = false; b.innerHTML = `${icon('open', 'sm')}打開`;
    };
  });
  const ap = $('#rApprove');
  if (ap) ap.onclick = async () => {
    if (!await call('confirm', { message: '這件通過驗收？', detail: i.title, yes: '通過' })) return;
    try { const r = await call('reviews:approve', cur, i.id); toast(r.message || '通過了'); ui.reviewDetail = r.item || null; if (!r.item) loadReview(i.id); }
    catch (e) { toast('沒通過：' + e.message); }
    renderReviews();
  };
  const cm = $('#rComment');
  if (cm) cm.onclick = async () => {
    const r = await modal({ title: '留言要修改', icon: 'pencil', html: `<div class="meta">${esc(i.title)}</div><div class="field"><label>要怎麼改？</label><textarea name="text" placeholder="寫清楚哪裡要改、改成什麼樣子"></textarea></div>`, ok: '送出' });
    if (!r || !r.text.trim()) return;
    try { const x = await call('reviews:comment', cur, i.id, r.text.trim()); toast(x.message || '送出了，小桌會照你的意見改'); ui.reviewDetail = x.item || ui.reviewDetail; }
    catch (e) { toast('沒送出去：' + e.message); }
    renderReviews();
  };
}

// ═══ 待辦事項（帳密表單只留一行提示、需要你決定、待辦）═════════════════════
function renderTodo() {
  const c = C();
  topButtons(`<button class="btn small" id="tdAdd">${icon('plus', 'sm')}新增待辦</button><button class="btn small" id="tdTime">${icon('clock', 'sm')}每日追蹤</button><button class="btn small" id="tdVault">${icon('key', 'sm')}帳密保管庫${c.creds?.saved ? `（${c.creds.saved.length}）` : ''}</button><button class="btn small" id="tdRefresh">${icon('refresh', 'sm')}重新整理</button>`);
  $('#tdRefresh').onclick = () => call('extras:refresh', cur);
  $('#tdAdd').onclick = addTodo;
  $('#tdTime').onclick = followSettings;
  $('#tdVault').onclick = vault;
  let h = '';
  // 要你填帳密：表單在對話裡，這裡只留一行提示
  const reqs = c.creds?.requests || [];
  if (reqs.length) h += `<button class="credhint" id="credHint">${icon('key', 'sm')}<span>要你填帳密・${reqs.length} 張，到對話裡填</span>${icon('chevronR', 'sm')}</button>`;
  if (c.errors.creds) h += `<div class="note">${icon('alert', 'sm')}帳密表單：${esc(c.errors.creds)}</div>`;
  // 需要你決定
  const open = (c.inbox?.items || []).filter((x) => x.status === 'open');
  if (open.length) {
    h += `<div class="section">${icon('question', 'sm')}需要你決定・${open.length} 件</div>`;
    h += open.map((x, k) => `<div class="card"><h3>${icon('question')}${esc(x.title)}</h3>
      ${x.background ? `<div class="pre" style="color:var(--muted)">${linkify(x.background)}</div>` : ''}
      ${x.detail ? `<details><summary>${icon('chevronR', 'sm chev')}詳細內容</summary><div class="pre">${linkify(x.detail)}</div></details>` : ''}
      <div class="meta" style="margin-top:6px">${x.source ? `<span>${icon('inbox', 'sm')}${esc(x.source)}</span>` : ''}<span>${ago(x.at)}</span></div>
      <div class="row-actions"><button class="btn primary" data-dec="yes" data-k="${k}">${icon('thumbUp', 'sm')}同意</button><button class="btn" data-dec="no" data-k="${k}">${icon('thumbDown', 'sm')}不同意</button><button class="btn" data-dec="text" data-k="${k}">${icon('bubbleText', 'sm')}回一句話</button></div></div>`).join('');
  }
  if (c.errors.inbox) h += `<div class="note">${icon('alert', 'sm')}需要你決定：${esc(c.errors.inbox)}</div>`;
  // 待辦
  const td = c.todos;
  if (td?.open?.length) {
    h += `<div class="section">${icon('clipboard', 'sm')}待辦・${td.open.length} 項</div>`;
    h += td.open.map((x, k) => `<div class="card"><h3>${icon('circle')}${esc(x.text)}</h3>
      <div class="meta"><span>${icon('clock', 'sm')}${esc(x.age)}</span>${x.source ? `<span>${esc({ voice: '語音交代', phone: '手機交代', line: 'LINE 交代' }[x.source] || x.source)}</span>` : ''}</div>
      ${x.progress ? `<div style="margin-top:6px">${icon(taskIcon(x.task), 'sm')} 進度：${linkify(x.progress)}</div>` : ''}
      ${x.suggestion ? `<div style="margin-top:6px">${icon('bulb', 'sm')} 建議：${linkify(x.suggestion)}</div>` : ''}
      ${x.notes?.length ? `<details><summary>${icon('chevronR', 'sm chev')}之前的紀錄・${x.notes.length} 則</summary>${x.notes.map((n) => `<div class="comment ${n.by === 'me' ? 'me' : ''}"><div class="meta"><span>${icon(n.by === 'me' ? 'person' : 'gear', 'sm')}${n.by === 'me' ? '你' : '小桌'}</span><span>${dateTime(n.at)}</span></div><div class="pre">${linkify(n.text)}</div></div>`).join('')}</details>` : ''}
      <div class="row-actions"><button class="btn" data-todo="done" data-k="${k}">${icon('check', 'sm')}完成</button>${x.suggestion ? `<button class="btn" data-todo="follow" data-k="${k}">${icon('thumbUp', 'sm')}照建議做</button>` : ''}<button class="btn" data-todo="note" data-k="${k}">${icon('bubbleText', 'sm')}留言</button></div></div>`).join('');
    h += `<div class="meta">${td.settings?.enabled ? `每天 ${esc(td.settings.at)} 會把沒完成的整理一則傳到對話和 LINE。` : '每日待辦追蹤已關閉。'}</div>`;
  }
  if (c.errors.todos) h += `<div class="note">${icon('alert', 'sm')}待辦：${esc(c.errors.todos)}</div>`;
  if (c.missing.includes('todos')) h += `<div class="note">${icon('down', 'sm')}${esc(c.name)} 的小桌還沒更新，看不到它的待辦</div>`;
  if (!reqs.length && !open.length && !td?.open?.length && c.todos && c.inbox) h += `<div class="empty">${icon('check')}現在沒有待辦，也沒有等你決定的事</div>`;
  if (!c.todos && !c.errors.todos && !c.missing.includes('todos')) h += `<div class="empty">${icon('refresh', 'spin')}讀取中…</div>`;
  // 已完成、最近處理過的決定
  if (td?.done?.length) h += `<details ${ui.todoShowDone ? 'open' : ''} id="tdDone"><summary>${icon('chevronR', 'sm chev')}${icon('check', 'sm')}已完成（${td.done.length} 項）</summary>${td.done.map((x, k) => `<div class="card"><h3>${icon('check')}${esc(x.text)}</h3><div class="meta"><span>${x.done ? dateTime(x.done) + ' 完成' : ''}</span>${x.doneWhy ? `<span>${esc(x.doneWhy)}</span>` : ''}</div><div class="row-actions"><button class="btn small" data-todo="reopen" data-k="${k}">${icon('undo', 'sm')}改回未完成</button></div></div>`).join('')}</details>`;
  const answered = (c.inbox?.items || []).filter((x) => x.status !== 'open').slice(0, 10);
  if (answered.length) h += `<details><summary>${icon('chevronR', 'sm chev')}${icon('inbox', 'sm')}最近處理過的決定（${answered.length}）</summary>${answered.map((x) => `<div class="card"><h3>${icon(x.status === 'expired' ? 'clock' : x.answer === 'yes' ? 'thumbUp' : x.answer === 'no' ? 'thumbDown' : 'check')}${esc(x.title)}</h3><div class="meta"><span>${esc(x.answer === 'yes' ? '你回了：同意' : x.answer === 'no' ? '你回了：不同意' : x.answer === 'text' ? '你回了：' + (x.answerText || '') : x.statusText || '')}</span><span>${ago(x.doneAt || x.at)}</span></div></div>`).join('')}</details>`;
  setView(`<div class="scroll">${h}</div>`);
  const done = $('#tdDone'); if (done) done.addEventListener('toggle', () => { ui.todoShowDone = done.open; });
  const hint = $('#credHint'); if (hint) hint.onclick = () => { setTab('chat'); goCred(''); };
  $$('[data-dec]').forEach((b) => { b.onclick = () => decide(open[Number(b.dataset.k)], b.dataset.dec); });
  $$('[data-todo]').forEach((b) => {
    b.onclick = () => {
      const list = b.dataset.todo === 'reopen' ? td.done : td.open;
      todoAction(b.dataset.todo, list[Number(b.dataset.k)]);
    };
  });
}
function taskIcon(t) { return { running: 'gear', done: 'check', failed: 'alert', cancelled: 'offline' }[t?.status] || 'circleBang'; }
async function decide(x, action) {
  let text = '';
  if (action === 'yes' && !await call('confirm', { message: '同意這件？', detail: x.title, yes: '同意，照做' })) return;
  if (action === 'text') {
    const r = await modal({ title: '回一句話', icon: 'bubbleText', html: `<div class="meta">${esc(x.title)}</div><div class="field"><label>你的回覆</label><textarea name="text"></textarea></div>`, ok: '送出' });
    if (!r || !r.text.trim()) return;
    text = r.text.trim();
  }
  try { const r = await call('inbox:reply', cur, x.id, action, text); toast(r.message || '送出了'); }
  catch (e) { toast('沒送出去：' + e.message); call('extras:refresh', cur, 'inbox'); }
}
async function todoAction(kind, x) {
  try {
    if (kind === 'done') {
      if (!await call('confirm', { message: '這項標成完成？', detail: x.text, yes: '標成完成' })) return;
      await call('todos:done', cur, x.id); toast('標成完成了');
    }
    if (kind === 'reopen') { await call('todos:reopen', cur, x.id); toast('改回未完成了'); }
    if (kind === 'follow') { const r = await call('todos:comment', cur, x.id, '就照你的建議做：' + x.suggestion); toast(r.forwarded ? '已經交給小桌，它會在對話裡回你。' : '留言記下來了。'); }
    if (kind === 'note') {
      const r = await modal({ title: '留言', icon: 'bubbleText', html: `<div class="meta">${esc(x.text)}</div><div class="field"><label>要小桌怎麼做？（會交給小桌去辦：派工、改內容、標完成）</label><textarea name="text"></textarea></div>`, ok: '送出' });
      if (!r || !r.text.trim()) return;
      const res = await call('todos:comment', cur, x.id, r.text.trim());
      toast(res.forwarded ? '已經交給小桌，它會在對話裡回你。' : '留言記下來了。');
    }
  } catch (e) { toast('沒成功：' + e.message); }
}
async function addTodo() {
  const r = await modal({ title: '新增一項待辦', icon: 'plus', html: `<div class="field"><label>要做什麼？</label><textarea name="text"></textarea></div>`, ok: '加進去' });
  if (!r || !r.text.trim()) return;
  try { await call('todos:add', cur, r.text.trim()); toast('加好了'); } catch (e) { toast('沒加成功：' + e.message); }
}
async function followSettings() {
  const s = C().todos?.settings || { at: '08:30', enabled: true };
  const r = await modal({ title: '每日待辦追蹤', icon: 'clock', html: `<label class="toggle"><input type="checkbox" name="enabled" ${s.enabled ? 'checked' : ''}>每天整理沒完成的待辦，傳到對話和 LINE</label>
    <div class="field"><label>幾點傳</label><input type="time" name="at" value="${esc(s.at)}"></div>
    <div class="row-actions"><button class="btn" type="button" data-now="1">${icon('paper', 'sm')}現在傳一次追蹤</button></div>`, ok: '儲存',
    onOpen: (el, close) => { $('[data-now]', el).onclick = async () => { close(null); try { const x = await call('todos:followupNow', cur); toast(x.sent ? '傳出去了' : (x.reason || '這次沒有要傳的')); } catch (e) { toast('沒傳出去：' + e.message); } }; } });
  if (!r) return;
  try { await call('todos:settings', cur, { at: r.at, enabled: r.enabled }); toast('存好了'); } catch (e) { toast('沒存成功：' + e.message); }
}
async function vault() {
  const c = C();
  const saved = c.creds?.saved || [];
  const html = saved.length ? saved.map((x, k) => `<div class="card"><h3>${icon('key')}${esc(x.service)}</h3><div class="meta"><span>${esc(x.name)}</span>${x.thirdParty ? `<span>${icon('person', 'sm')}用 ${esc(x.thirdParty)} 登入</span>` : `<span>${x.fields.map((f) => esc(f.label)).join('、')}</span>`}${x.updated ? `<span>${ago(x.updated)}更新</span>` : ''}</div>
    <div class="row-actions"><button class="btn small" data-vu="${k}">${icon('refresh', 'sm')}更新（重新填）</button><button class="btn small danger" data-vd="${k}">${icon('trash', 'sm')}刪除</button></div></div>`).join('') : `<div class="empty">${icon('key')}還沒有存任何帳密</div>`;
  await modal({ title: `帳密保管庫（${esc(c.name)}）`, icon: 'key', html: `<div class="meta">只列名稱和服務，沒有值。</div>${html}`, ok: '關閉', noCancel: true,
    onOpen: (el, close) => {
      $$('[data-vu]', el).forEach((b) => { b.onclick = async () => { const x = saved[Number(b.dataset.vu)]; close(null); try { const u = await call('creds:update', cur, x.name); setTab('chat'); goCred(u.request?.id || ''); } catch (e) { toast(e.message); } }; });
      $$('[data-vd]', el).forEach((b) => { b.onclick = async () => { const x = saved[Number(b.dataset.vd)]; close(null); if (!await call('confirm', { message: `確定要刪除「${x.service}」的帳密嗎？`, detail: x.name, yes: '刪除' })) return; try { await call('creds:delete', cur, x.name); toast('刪掉了'); } catch (e) { toast(e.message); } }; });
    } });
}

// ═══ 主機狀態 ═══════════════════════════════════════════════
function renderHosts() {
  const c = C();
  topButtons(`<button class="btn small" id="hCheck">${icon('refresh', 'sm')}現在檢查</button>`);
  $('#hCheck').onclick = async () => { const b = $('#hCheck'); b.disabled = true; b.innerHTML = `${icon('refresh', 'sm spin')}檢查中`; try { await call('hosts:check', cur); } catch (e) { toast('檢查失敗：' + e.message); } renderHosts(); };
  if (c.missing.includes('hosts')) { setView(`<div class="scroll"><div class="note">${icon('down', 'sm')}${esc(c.name)} 沒有開主機狀態檢查（或小桌還沒更新）${many() ? '，可以切到另一台看' : ''}</div></div>`); return; }
  const h = c.hosts;
  if (!h) { setView(`<div class="scroll">${c.errors.hosts ? `<div class="note">${icon('alert', 'sm')}${esc(c.errors.hosts)}</div>` : `<div class="empty">${icon('refresh', 'spin')}讀取中…</div>`}</div>`); return; }
  let out = `<div class="card"><h3>${icon(h.summary.bad ? 'octagonX' : 'check')}${esc(h.summary.text)}</h3><div class="meta"><span>${esc(c.name)} 檢查的</span><span>${dateTime(h.at)}</span><span>每 ${h.minutes} 分鐘檢查一次</span></div></div>`;
  if (h.owner) out += `<div class="section">${icon('server', 'sm')}主機現在給誰用</div><div class="card"><div>${esc(h.owner.text)}</div><div class="meta">${esc(h.owner.schedule || '')}</div></div>`;
  if (h.note) out += `<div class="note">${icon('circleBang', 'sm')}${esc(h.note)}</div>`;
  const groups = new Map();
  for (const x of h.checks) { if (!groups.has(x.group)) groups.set(x.group, []); groups.get(x.group).push(x); }
  for (const [g, list] of groups) {
    out += `<div class="section">${esc(g)}</div>` + list.map((x) => {
      const ic = x.state === 'bad' ? 'octagonX' : x.flaky ? 'circleBang' : 'check';
      const lab = x.statusText || (x.state === 'bad' ? '異常' : '正常');
      return `<div class="check ${x.state === 'bad' ? 'bad' : ''}">${icon(ic, 'lg')}<div style="flex:1"><b>${esc(x.name)}</b>　<span class="pill${x.state === 'bad' ? '' : ' dashed'}">${esc(lab)}</span><div>${esc(x.text)}</div>
        ${x.details?.length ? `<dl class="kv" style="margin-top:6px">${x.details.map((d) => `<dt>${esc(d.label)}</dt><dd>${d.ok === false ? icon('octagonX', 'sm') + ' ' : ''}${esc(d.value)}</dd>`).join('')}</dl>` : ''}</div></div>`;
    }).join('');
  }
  setView(`<div class="scroll">${out}</div>`);
}

// ═══ 晨間簡報 ═══════════════════════════════════════════════
async function loadBrief(day) {
  ui.briefDay = day || '';
  ui.brief = { loading: true };
  if (tab === 'briefing') renderBriefing();
  try {
    const [b, l] = await Promise.all([call('briefing:get', cur, day || ''), ui.briefList ? Promise.resolve(ui.briefList) : call('briefing:list', cur).catch(() => null)]);
    ui.brief = b; ui.briefList = l;
  } catch (e) { ui.brief = { error: e.message }; }
  if (tab === 'briefing') renderBriefing();
}
function renderBriefing(fresh) {
  topButtons(`<button class="btn small" id="bRefresh">${icon('refresh', 'sm')}重新整理</button>`);
  $('#bRefresh').onclick = () => { ui.briefList = null; loadBrief(ui.briefDay); };
  if (!ui.brief) { loadBrief(''); return; }
  const b = ui.brief;
  let h = '';
  if (b.loading) h = `<div class="empty">${icon('refresh', 'spin')}讀取中…</div>`;
  else if (b.error) h = `<div class="note">${icon('alert', 'sm')}${esc(b.error)}</div>`;
  else {
    const card = b.card;
    if (ui.briefList?.cards?.length) h += `<div class="verbar">${ui.briefList.cards.slice(0, 14).map((x) => `<button class="btn small${(ui.briefDay || ui.briefList.cards[0].id) === x.id ? ' on' : ''}" data-day="${esc(x.id)}">${esc(x.id)}</button>`).join('')}</div>`;
    h += `<div class="card"><h3>${icon('sun')}${esc(card.title)}</h3><div class="meta"><span>${dateTime(card.at)}</span>${b.preview ? '<span>（預覽，還沒到發送時間）</span>' : ''}${b.settings ? `<span>${b.settings.enabled ? `每天 ${esc(b.settings.at)}` : '每日簡報已關閉'}</span>` : ''}</div><div class="pre" style="margin-top:8px">${linkify(card.summary)}</div></div>`;
    for (const s of card.sections || []) {
      h += `<div class="section">${esc(s.title)}${s.count != null ? `・${s.count}` : ''}</div><div class="card">${s.lines.map((l) => `<div style="margin:4px 0">${l.warn ? icon('alert', 'sm') + ' ' : '・'}${l.url ? `<a href="${esc(l.url)}" data-ext="1">${esc(l.text)}</a>` : linkify(l.text)}</div>`).join('') || '<div class="meta">沒有</div>'}</div>`;
    }
    if (card.missing?.length) h += `<div class="note">${icon('circleBang', 'sm')}這幾項讀不到：${esc(card.missing.join('、'))}</div>`;
  }
  setView(`<div class="scroll">${h}</div>`, !fresh);
  $$('[data-day]').forEach((x) => { x.onclick = () => loadBrief(x.dataset.day); });
}

// ═══ 設定與配對 ═════════════════════════════════════════════
let pairPrefill = null;
async function renderSettings(fresh) {
  if (!fresh && $('#compList')) {
    // 只更新電腦清單，不動輸入框
    $('#compList').innerHTML = compListHtml();
    bindCompList();
    return;
  }
  const st = await call('settings:get').catch(() => ({}));
  const p = pairPrefill || {};
  const html = `<div class="scroll">
    <div class="section">${icon('server', 'sm')}配對過的電腦</div><div id="compList">${compListHtml()}</div>
    <div class="section">${icon('plus', 'sm')}配對一台電腦</div>
    <div class="card">
      <div>先在那台電腦的小桌系統匣（選單列）選「手機 App → 配對新的 iPhone」，會跳出一個有 QR code 和配對碼的視窗（10 分鐘內有效、只能用一次）。然後用下面任一種方式：</div>
      <div class="row-actions"><button class="btn primary" id="pScan">${icon('scan', 'sm')}① 掃描螢幕上的 QR code</button></div>
      <div class="field"><label>② 或貼上配對連結（xiaozhuoapp://pair…）</label><input id="pLink" placeholder="xiaozhuoapp://pair?u=…&c=…" value="${esc(p.link || '')}"></div>
      <div style="display:flex;gap:10px;flex-wrap:wrap">
        <div class="field" style="flex:2;min-width:240px"><label>③ 或手動輸入：電腦網址</label><input id="pUrl" placeholder="https://xiaozhuo.example.com" value="${esc(p.url || '')}"></div>
        <div class="field" style="flex:1;min-width:160px"><label>配對碼</label><input id="pCode" placeholder="10 碼英文數字" value="${esc(p.code || '')}" style="letter-spacing:2px;text-transform:uppercase"></div>
      </div>
      <div class="row-actions"><button class="btn primary" id="pGo">${icon('link', 'sm')}配對</button></div>
    </div>
    <div class="section">${icon('settings', 'sm')}這台桌機</div>
    <div class="card">
      <div class="field"><label>這台在電腦上叫什麼（配對時用）</label><input id="sName" value="${esc(st.deviceName || '')}" maxlength="40"></div>
      <label class="toggle"><input type="checkbox" id="sNotify" ${st.notify ? 'checked' : ''}>新訊息、待驗收、要你決定、要你填帳密時跳通知</label>
      <label class="toggle"><input type="checkbox" id="sLogin" ${st.login ? 'checked' : ''}>開機時自動啟動（縮在系統匣）</label>
      <div class="meta">私鑰只存在這台電腦，用${S.platform === 'darwin' ? ' Mac 鑰匙圈' : ' Windows 的使用者加密（DPAPI）'}保護；電腦那邊只有公鑰。關掉視窗會縮到系統匣，要結束請在系統匣選「結束」。</div>
    </div></div>`;
  setView(html, !fresh);
  pairPrefill = null;
  bindCompList();
  $('#pScan').onclick = async () => {
    const b = $('#pScan'); b.disabled = true; b.innerHTML = `${icon('refresh', 'sm spin')}掃描中…`;
    try { const r = await call('pair:scan'); await confirmPair(r); }
    catch (e) { toast(e.message, 7000); }
    b.disabled = false; b.innerHTML = `${icon('scan', 'sm')}① 掃描螢幕上的 QR code`;
  };
  $('#pGo').onclick = async () => {
    const link = $('#pLink').value.trim();
    if (link) {
      const r = await call('pair:parse', link).catch(() => null);
      if (!r) { toast('配對連結看不懂，要是 xiaozhuoapp://pair 開頭、網址是 https'); return; }
      await confirmPair(r);
      return;
    }
    const url = $('#pUrl').value.trim(), code = $('#pCode').value.trim();
    if (!url || !code) { toast('請貼上配對連結，或填電腦網址和配對碼'); return; }
    await confirmPair({ url: /^https?:\/\//i.test(url) ? url : 'https://' + url, code, name: '' });
  };
  $('#sName').onchange = () => call('settings:set', { deviceName: $('#sName').value.trim() || st.defaultName });
  $('#sNotify').onchange = () => call('settings:set', { notify: $('#sNotify').checked });
  $('#sLogin').onchange = () => call('settings:set', { login: $('#sLogin').checked });
}
function compListHtml() {
  if (!S.computers.length) return `<div class="note">${icon('plus', 'sm')}還沒有配對的電腦。照下面的步驟配對 Windows 和 Mac 兩台的小桌，之後在左上角切換。</div>`;
  return S.computers.map((c) => {
    const [t, i] = c.netWaiting ? ['電腦等網路重連中', 'wifiOff'] : CONN[c.conn] || CONN.offline;
    return `<div class="card"><h3>${icon('server')}${esc(c.name)}</h3><div class="meta"><span>${icon(i, 'sm')}${esc(t)}</span><span>${esc(c.baseURL)}</span></div>
      ${c.lastError ? `<div class="note">${icon('alert', 'sm')}${esc(c.lastError)}</div>` : ''}
      <div class="row-actions"><button class="btn small" data-reconn="${c.id}">${icon('refresh', 'sm')}重新連線</button><button class="btn small danger" data-unpair="${c.id}">${icon('x', 'sm')}取消配對</button></div></div>`;
  }).join('');
}
function bindCompList() {
  $$('[data-reconn]').forEach((b) => { b.onclick = () => call('computer:reconnect', b.dataset.reconn).then(() => toast('重新連線中')); });
  $$('[data-unpair]').forEach((b) => {
    b.onclick = async () => {
      const c = S.computers.find((x) => x.id === b.dataset.unpair);
      if (!await call('confirm', { message: `取消跟「${c.name}」的配對？`, detail: '這台桌機就連不到它了，這裡存的聊天紀錄和下載的檔案也會清掉。之後要用得重新配對。', yes: '取消配對' })) return;
      try { await call('computer:remove', c.id); toast('取消配對了'); } catch (e) { toast(e.message); }
    };
  });
}
async function confirmPair(p) {
  const host = (() => { try { return new URL(p.url).host; } catch { return p.url; } })();
  if (!await call('confirm', { message: `要跟「${p.name || host}」配對嗎？`, detail: `網址：${p.url}\n配對之後，這台電腦上的小桌就能收到你從這台桌機傳的訊息和檔案。只跟你自己的電腦配對。`, yes: '配對' })) return;
  toast('配對中…', 20000);
  try {
    const r = await call('pair:do', p);
    toast(`配對好了：${r.name}`);
    cur = r.id; tab = 'chat';
    render(true);
  } catch (e) { toast('配對失敗：' + e.message, 6000); }
}

// ── 對話框 ───────────────────────────────────────────────────
function modal({ title, icon: ic, html, ok = '好', cancel = '取消', noCancel = false, onOpen }) {
  return new Promise((resolve) => {
    const root = $('#modalRoot');
    const back = document.createElement('div');
    back.className = 'back';
    back.innerHTML = `<form class="modal" role="dialog" aria-label="${esc(title)}"><h2>${ic ? icon(ic) : ''}${title}</h2>${html}
      <div class="btns">${noCancel ? '' : `<button type="button" class="btn" data-x="1">${esc(cancel)}</button>`}<button type="submit" class="btn primary">${esc(ok)}</button></div></form>`;
    root.appendChild(back);
    const form = $('form', back);
    let done = false;
    const close = (v) => { if (done) return; done = true; back.remove(); document.removeEventListener('keydown', onKey); resolve(v); };
    const onKey = (e) => { if (e.key === 'Escape') close(null); };
    document.addEventListener('keydown', onKey);
    $('[data-x]', back)?.addEventListener('click', () => close(null));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      const out = {};
      for (const el of form.elements) if (el.name) out[el.name] = el.type === 'checkbox' ? el.checked : el.value;
      for (const el of form.elements) if (el.type === 'password') el.value = '';
      close(out);
    });
    form.addEventListener('keydown', (e) => { if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) form.requestSubmit(); });
    onOpen?.(form, close);
    setTimeout(() => $('textarea, input:not([type=checkbox])', form)?.focus(), 30);
  });
}

// ── 主程式送來的事件 ─────────────────────────────────────────
window.xiaozhuo.onState((s) => {
  S = s;
  if (!cur || !S.computers.some((c) => c.id === cur)) cur = (S.settings.selected && S.computers.some((c) => c.id === S.settings.selected)) ? S.settings.selected : S.computers[0]?.id || null;
  if (document.querySelector('#modalRoot .back') && tab !== 'chat') { renderSide(); return; }   // 對話框開著時不換整頁
  render(false);
});
window.xiaozhuo.onMessages((r) => {
  M[r.id] = { messages: r.messages, cached: new Set(r.cached) };
  if (tab === 'chat' && r.id === cur) { const c = C(); if (c) renderMessages(c); }
});
window.xiaozhuo.onGo((g) => {
  if (g.cred && tab === 'chat' && g.computer === cur) { goCred(g.cred); return; }     // 已經在這個對話：不重畫，填到一半的不會不見
  if (g.computer && S.computers.some((c) => c.id === g.computer)) cur = g.computer;
  if (g.pair) { pairPrefill = { link: '', url: g.pair.url, code: g.pair.code }; tab = 'settings'; render(true); confirmPair(g.pair); return; }
  if (g.review) { ui.reviewSel = g.review; ui.reviewDetail = null; loadReview(g.review); }
  tab = g.tab || tab;
  render(true);
  if (g.seq) setTimeout(() => jumpTo(g.seq), 300);
  if (g.cred) goCred(g.cred);
});
// 進行中的工作時間每秒跳一次
// 前台「已 M 分鐘」跟著時間跑
setInterval(() => {
  $$('[data-front-since]').forEach((el) => { const v = Number(el.dataset.frontSince); if (v) el.textContent = frontElapsed({ startedAt: v }); });
  const b = C()?.board, m = $('#taskbar .main[data-front]');
  if (m && b?.front?.busy) m.textContent = statusLine(b);
}, 15000);
setInterval(() => { $$('[data-since]').forEach((el) => { el.textContent = duration(Math.max(0, Math.round((Date.now() - Number(el.dataset.since)) / 1000))); }); }, 1000);
// 鍵盤快捷鍵：Ctrl/⌘ + 1…7 切換分頁
document.addEventListener('keydown', (e) => {
  if ((e.ctrlKey || e.metaKey) && /^[1-7]$/.test(e.key)) { e.preventDefault(); setTab(TABS[Number(e.key) - 1].k); }
});

call('state:get').then((s) => {
  S = s;
  cur = (s.settings.selected && s.computers.some((c) => c.id === s.settings.selected)) ? s.settings.selected : s.computers[0]?.id || null;
  if (!cur) tab = 'settings';
  render(true);
});
