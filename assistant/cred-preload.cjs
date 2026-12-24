// 帳密表單視窗的 preload：只開兩個功能給頁面用，拿這張表單的內容、送出回答。
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('credForm', {
  load: () => ipcRenderer.invoke('cred:get'),
  answer: (a) => ipcRenderer.invoke('cred:answer', a),
});
