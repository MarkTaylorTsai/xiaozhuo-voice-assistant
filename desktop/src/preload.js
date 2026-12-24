// 畫面能用的功能：只開放固定的幾個管道，畫面本身碰不到 Node、檔案或金鑰。
'use strict';
const { contextBridge, ipcRenderer, webUtils } = require('electron');

const listen = (ch) => (fn) => { const h = (_e, v) => fn(v); ipcRenderer.on(ch, h); return () => ipcRenderer.removeListener(ch, h); };

contextBridge.exposeInMainWorld('xiaozhuo', {
  // 回傳 { ok, value } 或 { ok:false, error }
  call: (ch, ...args) => ipcRenderer.invoke(ch, ...args),
  onState: listen('state'),
  onMessages: listen('messages'),
  onGo: listen('go'),
  // 拖進來的檔案：拿到在這台電腦上的路徑
  pathFor: (file) => { try { return webUtils.getPathForFile(file); } catch { return ''; } },
});
