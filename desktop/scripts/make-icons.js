// 產生 App 圖示：npx electron scripts/make-icons.js
// 主程式、桌面版、iPhone 版共用同一個圖案。
'use strict';
const { app, BrowserWindow } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..', '..');
// 圖案：對話泡泡裡放一張小桌子。全部用幾何圖形畫，不用任何字型或外部素材。
const draw = (size, kind) => `(() => {
  const c = document.createElement('canvas'); c.width = c.height = ${size};
  const g = c.getContext('2d', { alpha: ${kind !== 'ios'} }); const s = ${size};
  const box = (x, y, w, h, r) => { g.beginPath(); g.roundRect(x * s, y * s, w * s, h * s, r * s); g.fill(); };
  const line = '${kind}' === 'template';
  if (!line) { const m = '${kind}' === 'app' ? 0.06 : 0; g.fillStyle = '#17595a'; box(m, m, 1 - 2 * m, 1 - 2 * m, '${kind}' === 'ios' ? 0 : 0.22); }
  g.fillStyle = line ? '#000' : '#fff6e6';                         // 泡泡
  box(0.18, 0.2, 0.64, 0.5, 0.13);
  g.beginPath(); g.moveTo(0.3 * s, 0.66 * s); g.lineTo(0.3 * s, 0.84 * s); g.lineTo(0.48 * s, 0.68 * s); g.closePath(); g.fill();
  if (line) g.globalCompositeOperation = 'destination-out';
  g.fillStyle = '#17595a';                                          // 桌子
  box(0.29, 0.35, 0.42, 0.075, 0.02); box(0.34, 0.4, 0.06, 0.19, 0.015); box(0.6, 0.4, 0.06, 0.19, 0.015);
  return c.toDataURL('image/png');
})()`;

app.whenReady().then(async () => {
  const w = new BrowserWindow({ show: false, webPreferences: { offscreen: true } });
  await w.loadURL('data:text/html,<html><body></body></html>');
  const build = 'desktop/build/';
  const jobs = [[build + 'icon.png', 1024, 'app'], [build + 'tray.png', 32, 'tray'], [build + 'trayTemplate.png', 16, 'template'], [build + 'trayTemplate@2x.png', 32, 'template'],
    ['assistant/web/icon.png', 256, 'app'], ['packaging/icon.png', 1024, 'app'], ['ios/XiaoZhuo/Assets.xcassets/AppIcon.appiconset/icon.png', 1024, 'ios']];
  for (const [name, size, kind] of jobs) {
    const url = await w.webContents.executeJavaScript(draw(size, kind));
    fs.writeFileSync(path.join(root, name), Buffer.from(url.split(',')[1], 'base64'));
    console.log('寫好了', name);
  }
  app.quit();
});
