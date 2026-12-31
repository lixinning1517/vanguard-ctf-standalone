// Launches the real Electron shell and checks that the workbench renders.
import { createRequire } from 'node:module'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const require = createRequire(import.meta.url)
const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..', '..')
const playwrightPath = process.env.PLAYWRIGHT_CORE
  || 'playwright-core'
const { _electron: electron } = require(playwrightPath)

const out = process.argv[2] || path.join(root, 'electron-smoke.png')
const env = {
  ...process.env,
  VANGUARD_HOME: process.env.VANGUARD_HOME || path.join(root, '.dev-home3'),
}
delete env.ELECTRON_RUN_AS_NODE
delete env.VANGUARD_PYTHON
if (process.env.VANGUARD_TEST_MIN_PATH === '1') {
  env.PATH = 'C:\\Windows\\System32;C:\\Windows'
}
const packagedExe = process.env.VANGUARD_ELECTRON_EXE || ''
const electronApp = await electron.launch({
  executablePath: packagedExe || path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe'),
  args: packagedExe ? [] : [path.join(root, 'host', 'electron', 'main.mjs')],
  cwd: packagedExe ? path.dirname(packagedExe) : root,
  env,
  timeout: 90000,
})
try {
  const page = await electronApp.firstWindow({ timeout: 90000 })
  const errors = []
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  page.on('pageerror', error => errors.push('pageerror: ' + error.message))
  await page.waitForTimeout(5000)
  const text = await page.evaluate(() => document.body.innerText)
  await page.screenshot({ path: out, fullPage: false })
  const health = await page.evaluate(async () => {
    try {
      const response = await window.vanguardHttp.request('/health')
      return await response.json()
    } catch (error) {
      return { ok: false, error: String(error) }
    }
  })
  console.log('WINDOW:', await electronApp.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0]
    return win ? win.getTitle() : '(no window)'
  }))
  console.log('TEXT_START')
  console.log(text.slice(0, 1500))
  console.log('TEXT_END')
  console.log('errors:', errors.length)
  for (const item of errors) console.log('ERR', item.slice(0, 300))
  console.log('health:', JSON.stringify({ ok: health.ok, model: health.model, mcp: health.mcp }))
  if (!text.includes('Vanguard CTF 解题工作台') || !text.includes('flag{')) {
    console.error('electron smoke failed: workbench or flags missing')
    process.exitCode = 1
  }
} finally {
  await electronApp.close()
}
