import { safeStorage, app, BrowserWindow, Menu, shell, dialog, ipcMain } from 'electron'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { startHost } from '../server.mjs'

let host = null
let win = null
let legacyWin = null
const here = path.dirname(fileURLToPath(import.meta.url))
const appIcon = path.join(here, '..', 'assets', process.platform === 'win32' ? 'cust-emblem.ico' : 'cust-emblem.png')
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
    dialog.showErrorBox('CUST CTF 启动失败', String(error?.stack || error))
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
  if (process.platform === 'darwin') {
    try { app.dock?.setIcon?.(appIcon) } catch { /* ignore */ }
  }
  if (!process.env.VANGUARD_HOME) process.env.VANGUARD_HOME = path.join(app.getPath('userData'), 'harness')
  const port = process.env.VANGUARD_PORT ? Number(process.env.VANGUARD_PORT) : 0
  host = await startHost({ port, vault: safeStorage })
  Menu.setApplicationMenu(null)
  ipcMain.handle('vanguard:access', event => {
    const frame = event.senderFrame
    const trusted = host && frame && frame === event.sender.mainFrame
      && (event.sender === win?.webContents || event.sender === legacyWin?.webContents)
      && new URL(frame.url).origin === 'http://127.0.0.1:' + host.port
    return trusted ? host.token : ''
  })
  ipcMain.handle('vanguard:select-directory', async () => {
    const result = await dialog.showOpenDialog(win, {
      title: '选择本地工作目录',
      properties: ['openDirectory', 'createDirectory'],
    })
    return result.canceled ? null : (result.filePaths[0] || null)
  })
  ipcMain.handle('vanguard:open-directory', async (_event, target) => {
    const value = String(target || '')
    if (!value) return { ok: false, error: '缺少目录路径' }
    const error = await shell.openPath(value)
    return error ? { ok: false, error } : { ok: true }
  })
  ipcMain.handle('vanguard:open-legacy', async () => {
    if (!host) return { ok: false }
    if (legacyWin && !legacyWin.isDestroyed()) {
      legacyWin.show()
      legacyWin.focus()
      return { ok: true }
    }
    legacyWin = new BrowserWindow({
      width: 1500,
      height: 940,
      minWidth: 1024,
      minHeight: 680,
      backgroundColor: '#0f1115',
      icon: appIcon,
      title: 'CUST CTF 高级工作台',
      autoHideMenuBar: true,
      webPreferences: {
        preload: path.join(here, 'preload.cjs'),
        contextIsolation: true,
        nodeIntegration: false,
        sandbox: true,
      },
    })
    legacyWin.setMenuBarVisibility(false)
    legacyWin.loadURL(`http://127.0.0.1:${host.port}/legacy`)
    legacyWin.on('closed', () => { legacyWin = null })
    return { ok: true }
  })
  win = new BrowserWindow({
    width: 1440,
    height: 920,
    minWidth: 1024,
    minHeight: 680,
    backgroundColor: '#0f1115',
    icon: appIcon,
    title: 'CUST CTF 解题工作台',
    autoHideMenuBar: true,
    webPreferences: {
      preload: path.join(here, 'preload.cjs'),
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
  win.on('closed', () => {
    win = null
    if (legacyWin && !legacyWin.isDestroyed()) legacyWin.close()
  })
}
