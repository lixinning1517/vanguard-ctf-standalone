const { contextBridge, ipcRenderer } = require('electron')

contextBridge.exposeInMainWorld('vanguardDesktop', {
  isDesktop: true,
  selectDirectory: () => ipcRenderer.invoke('vanguard:select-directory'),
  openDirectory: target => ipcRenderer.invoke('vanguard:open-directory', target),
  openLegacyWorkbench: () => ipcRenderer.invoke('vanguard:open-legacy'),
})
