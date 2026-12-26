const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('kiosk', {
  getConfig: () => ipcRenderer.invoke('get-config'),
  saveConfig: (serverUrl) => ipcRenderer.invoke('save-config', serverUrl),
  discoverServer: () => ipcRenderer.invoke('discover-server'),
  getStatus: () => ipcRenderer.invoke('get-status'),
  refreshStatus: () => ipcRenderer.invoke('refresh-status'),
  checkUpdate: () => ipcRenderer.invoke('check-update'),
  installUpdate: () => ipcRenderer.invoke('install-update'),
  openKiosk: () => ipcRenderer.invoke('open-kiosk'),
  closeKiosk: () => ipcRenderer.invoke('close-kiosk'),
  onStatus: (callback) => ipcRenderer.on('kiosk-status', (_event, status) => callback(status)),
});
