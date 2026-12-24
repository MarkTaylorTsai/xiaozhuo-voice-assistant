// 畫面上小桌自己的游標：標示它正在操作哪裡。只是一張圖，不是真的游標：
// 點得穿、不搶焦點、不進工作列，也不會出現在小桌自己的截圖裡（setContentProtection）。
// 靠形狀（空心大箭頭加雙圈）和文字「小桌」辨識，不靠顏色。
import path from 'node:path';
import { BrowserWindow, screen } from 'electron';

const W = 210, H = 92, TIP = 28;   // 箭頭尖端（雙圈圓心）在視窗裡的位置

export class Pointer {
  constructor(dir, { stay = 4000, capturable = false } = {}) { Object.assign(this, { dir, stay, capturable, win: null, timer: null, ready: null }); }

  open() {
    if (this.win && !this.win.isDestroyed()) return this.ready;
    const w = this.win = new BrowserWindow({ width: W, height: H, frame: false, transparent: true, resizable: false, movable: false, minimizable: false, maximizable: false,
      focusable: false, skipTaskbar: true, alwaysOnTop: true, hasShadow: false, show: false, title: '小桌游標',
      webPreferences: { sandbox: true, contextIsolation: true, backgroundThrottling: false } });
    w.setAlwaysOnTop(true, 'screen-saver');
    w.setIgnoreMouseEvents(true);
    if (!this.capturable) w.setContentProtection(true);
    this.ready = w.loadFile(path.join(this.dir, 'web', 'pointer.html')).catch(() => {});
    return this.ready;
  }

  // dip：螢幕座標（Electron 的 DIP）。text：正在做什麼。
  async show(dip, text = '') {
    try {
      await this.open();
      const w = this.win;
      if (!w || w.isDestroyed()) return;
      // 靠右或靠下時，標籤翻到另一邊，才不會跑出螢幕
      const a = screen.getDisplayNearestPoint({ x: Math.round(dip.x), y: Math.round(dip.y) }).bounds;
      const fx = dip.x + W - TIP > a.x + a.width, fy = dip.y + H - TIP > a.y + a.height;
      await w.webContents.executeJavaScript(`setPointer(${JSON.stringify(String(text))}, ${fx}, ${fy})`);
      w.setBounds({ x: Math.round(dip.x - (fx ? W - TIP : TIP)), y: Math.round(dip.y - (fy ? H - TIP : TIP)), width: W, height: H });
      w.showInactive();
      clearTimeout(this.timer);
      this.timer = setTimeout(() => this.hide(), this.stay);
    } catch {}
  }

  hide() { clearTimeout(this.timer); try { if (this.win && !this.win.isDestroyed()) this.win.hide(); } catch {} }
}
