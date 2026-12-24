const $ = (id) => document.getElementById(id);
const n = { btn: 0, dbl: 0, right: 0, div: 0, menu: 0, enter: 0, untrusted: 0, drag: 0 };
for (const t of ['click', 'pointerdown', 'dblclick']) addEventListener(t, (e) => { if (!e.isTrusted) n.untrusted++; }, true);
$('btn').onclick = () => { n.btn++; $('btn').textContent = '按了 ' + n.btn; $('btn').style.fontWeight = n.btn % 4 < 2 ? 400 : 900; };
$('btn').ondblclick = () => n.dbl++;
$('dv').onclick = () => n.div++;
$('menu').onpointerdown = () => n.menu++;       // 有些選單元件只聽 pointerdown
$('cv').oncontextmenu = (e) => { e.preventDefault(); n.right++; };
let down = false; $('cv').onpointerdown = (e) => { down = e.button === 0; }; $('cv').onpointermove = () => { if (down) n.drag++; }; addEventListener('pointerup', () => { down = false; });
$('box').onkeydown = (e) => { if (e.key === 'Enter') n.enter++; };
window.readState = () => ({ ...n, chk: $('chk').checked, box: $('box').value, pw: $('pw').value, ta: $('ta').value, ce: $('ce').textContent, sc: $('sc').scrollTop, act: document.activeElement.id });
window.rectOf = (id) => { const r = $(id).getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; };
// 放在真的瀏覽器裡測時，沒有 Electron 可以問狀態，改成自己回報給本機測試伺服器
if (location.protocol === 'http:') setInterval(() => {
  const at = {}; for (const id of ['btn', 'menu', 'chk', 'dv', 'box', 'pw', 'ta', 'ce', 'sc', 'dead', 'cv']) at[id] = rectOf(id);
  fetch('/state', { method: 'POST', body: JSON.stringify({ ...readState(), at, sx: screenX + (outerWidth - innerWidth) / 2, sy: screenY + outerHeight - innerHeight - (outerWidth - innerWidth) / 2, focus: document.hasFocus() }) }).catch(() => {});
}, 150);