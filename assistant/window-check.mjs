// control.mjs 用的判斷：按鍵、視窗清單、動手前目標視窗有沒有換掉。不碰 Electron，可以直接測。
export const VK = {
  ctrl: 17, control: 17, alt: 18, shift: 16, win: 91, enter: 13, return: 13, tab: 9, esc: 27, escape: 27, space: 32,
  backspace: 8, delete: 46, del: 46, insert: 45, home: 36, end: 35, pageup: 33, pagedown: 34,
  left: 37, up: 38, right: 39, down: 40, printscreen: 44,
  '-': 189, '=': 187, ',': 188, '.': 190, '/': 191, ';': 186, "'": 222, '[': 219, ']': 221, '\\': 220, '`': 192,
};
for (let i = 1; i <= 12; i++) VK['f' + i] = 111 + i;

// 會影響整個系統、不屬於某個視窗的按鍵：win、alt+tab、alt+esc、ctrl+esc、PrintScreen
export function globalKeys(vks) {
  const has = (k) => vks.includes(VK[k]);
  return has('win') || has('printscreen') || (has('alt') && (has('tab') || has('esc'))) || (has('ctrl') && has('esc'));
}

// 小幫手的 wins 回覆 → { fg, list: [{ hwnd, pid, l, t, r, b, title }] }，由上到下
export function parseWins(line) {
  const [fg, ...rest] = String(line).replace(/^OK /, '').split(';');
  return { fg: Number(fg), list: rest.filter(Boolean).map((s) => {
    const [hwnd, pid, l, t, r, b, title = ''] = s.split(',');
    return { hwnd: +hwnd, pid: +pid, l: +l, t: +t, r: +r, b: +b, title: Buffer.from(title, 'base64').toString('utf8') };
  }) };
}

// 標題裡會自己跳動的部分（未讀數、轉圈圈的符號）不算換頁
const plainTitle = (s) => String(s).replace(/[^\p{L}]+/gu, '');

// 截圖時（shot）和現在（now）相比，p 這個位置的視窗 root 有沒有換掉、移動、換頁或被蓋住。回傳原因，沒變回空字串。
export function windowChanged(p, root, shot, now) {
  const at = (w) => p.x >= w.l && p.x < w.r && p.y >= w.t && p.y < w.b;
  const cur = now.list.find((w) => w.hwnd === root);
  const old = shot.list.find((w) => w.hwnd === root);
  if (!root || !cur) return '這個位置現在沒有視窗';
  if (!old || !at(old)) return `這個位置現在是另一個視窗「${cur.title.slice(0, 40)}」，截圖時不在這裡`;
  if (old.l !== cur.l || old.t !== cur.t || old.r !== cur.r || old.b !== cur.b) return '目標視窗被移動或改了大小';
  // 截圖時蓋在它上面的視窗，現在不在上面了：截圖上看到的是那個視窗，不是 root
  const above = new Set(now.list.slice(0, now.list.indexOf(cur)).filter(at).map((w) => w.hwnd));
  for (const w of shot.list.slice(0, shot.list.indexOf(old)).filter(at)) if (!above.has(w.hwnd)) return '截圖時這個位置是別的視窗，現在換掉了';
  if (plainTitle(old.title) !== plainTitle(cur.title)) return '目標視窗換了頁面或分頁（標題變了）';
  return '';
}
