const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('kiosk', {
  getConfig: () => ipcRenderer.invoke('get-config'),
  saveConfig: (serverUrl) => ipcRenderer.invoke('save-config', serverUrl),
  discoverServer: () => ipcRenderer.invoke('discover-server'),
});
