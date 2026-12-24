// preload.js — loaded in the first-run BrowserWindow only.
// Exposes a minimal, typed bridge so the renderer cannot access Node APIs directly.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('serverSetup', {
  /**
   * Submit first-run configuration data to the main process.
   * @param {{ schoolName: string, adminUsername: string, adminPassword: string, port: number }} data
   * @returns {Promise<{ ok: boolean, error?: string }>}
   */
  submit: (data) => ipcRenderer.invoke('first-run-submit', data),

  /**
   * Retrieve the list of LAN IPv4 addresses for display in the wizard.
   * @returns {Promise<string[]>}
   */
  getLocalIPs: () => ipcRenderer.invoke('get-local-ips'),
});
