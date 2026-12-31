const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('vanguardAccess', () => ipcRenderer.invoke('vanguard:access'))
if (location.pathname === '/' && location.hostname === '127.0.0.1') contextBridge.exposeInMainWorld('vanguardDesktop', {
  isDesktop: true,
  selectDirectory: () => ipcRenderer.invoke('vanguard:select-directory'),
  openDirectory: target => ipcRenderer.invoke('vanguard:open-directory', target),
  openLegacyWorkbench: () => ipcRenderer.invoke('vanguard:open-legacy'),
})
