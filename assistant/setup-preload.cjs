const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('setup', {
  load: () => ipcRenderer.invoke('setup:get'),
  link: (id) => ipcRenderer.invoke('setup:link', id),
  save: (a) => ipcRenderer.invoke('setup:save', a),
});
