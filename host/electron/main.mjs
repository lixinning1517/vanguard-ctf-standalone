import { app, BrowserWindow, Menu, shell, dialog } from 'electron'
import path from 'node:path'
import { startHost } from '../server.mjs'

let host = null
let win = null
let quitting = false

if (!app.requestSingleInstanceLock()) {
  app.quit()
} else {
  app.on('second-instance', () => {
    if (!win) return
    if (win.isMinimized()) win.restore()
    win.focus()
  })
  app.whenReady().then(boot).catch(error => {
    console.error('[electron] boot failed', error)
    dialog.showErrorBox('Vanguard CTF 启动失败', String(error?.stack || error))
    app.quit()
  })
  app.on('window-all-closed', () => app.quit())
  app.on('before-quit', event => {
    if (quitting || !host) return
    event.preventDefault()
    quitting = true
    const current = host
    host = null
    current.close().catch(() => {}).finally(() => app.quit())
  })
}

async function boot() {
  if (!process.env.VANGUARD_HOME) process.env.VANGUARD_HOME = path.join(app.getPath('userData'), 'harness')
  const port = process.env.VANGUARD_PORT ? Number(process.env.VANGUARD_PORT) : 0
  host = await startHost({ port })
  Menu.setApplicationMenu(null)
  win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 680,
    backgroundColor: '#0d1015',
    title: 'Vanguard CTF 解题工作台',
    autoHideMenuBar: true,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  })
  win.setMenuBarVisibility(false)
  win.loadURL(`http://127.0.0.1:${host.port}/`)
  win.webContents.setWindowOpenHandler(({ url }) => {
    try { shell.openExternal(url) } catch { /* ignore */ }
    return { action: 'deny' }
  })
  win.on('closed', () => { win = null })
}
