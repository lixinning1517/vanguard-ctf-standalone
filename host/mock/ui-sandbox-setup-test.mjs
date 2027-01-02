// The desktop UI must not expose installation or import actions, even with stale setup data.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { startHost } from '../server.mjs'

process.env.VANGUARD_SANDBOX = 'local'
process.env.DEEPSEEK_API_KEY = 'ui-test-placeholder-key'

const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core')
const edge = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const home = path.join(os.tmpdir(), 'vanguard-ui-sandbox-home-' + Date.now())
const root = path.join(os.tmpdir(), 'vanguard-ui-sandbox-root-' + Date.now())

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

let host = null
let browser = null
try {
  fs.mkdirSync(home, { recursive: true })
  host = await startHost({ home, port: 0 })
  const base = `http://127.0.0.1:${host.port}`

  const status = host.context.sandbox.sandboxStatus()
  host.context.sandbox.sandboxStatus = () => ({
    ...status, isWindows: true, setupRecommended: true, canEnableWsl2: true,
    wsl: { available: false }, bundledRootfs: { exists: true },
  })

  async function call(pathname, options = {}) {
    const response = await fetch(base + pathname, {
      method: options.method || 'GET',
      headers: { 'x-vanguard-token': host.token, 'content-type': 'application/json' },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    })
    return await response.json()
  }
  const ws = await call('/host/workspaces/create', { method: 'POST', body: { name: 'SandboxSetupUI', root, icon: 'terminal' } })
  assert(ws.ok, 'workspace create failed: ' + JSON.stringify(ws))

  browser = await chromium.launch({ executablePath: edge, headless: true })
  const page = await browser.newPage({ viewport: { width: 1440, height: 920 } })
  const requests = []
  page.on('request', request => requests.push(request.url()))
  const errors = []
  page.on('console', message => { if (message.type() === 'error') errors.push(`${message.text()} @ ${message.location().url || 'unknown'}`) })
  page.on('pageerror', error => errors.push('pageerror: ' + error.message))
  await page.goto(base + '/#access=' + host.token, { waitUntil: 'load', timeout: 30000 })

  await page.getByText('本机执行 · 无隔离', { exact: true }).waitFor()
  assert(await page.getByRole('button', { name: '确认风险并允许本地执行' }).isVisible(), 'local consent missing')
  await page.getByRole('button', { name: '应用设置', exact: true }).click()
  await page.locator('.modal').getByText('数据与版本', { exact: true }).waitFor()
  assert(!/WSL|Docker|沙盒|隔离环境设置/i.test(await page.locator('body').innerText()), 'setup text still visible')
  assert(await page.locator('.setup-details, .sandbox-setup-banner, .sandbox-enable-btn').count() === 0, 'hidden setup controls')
  assert(!requests.some(url => /enable-wsl|import-bundled/.test(url)), 'setup request from the UI')
  assert(errors.length === 0, 'browser console errors: ' + errors.join(' | '))

  console.log('UI_SANDBOX_SETUP_PASS')
} finally {
  try { await browser?.close?.() } catch { /* ignore */ }
  try { await host?.close?.() } catch { /* ignore */ }
  try { fs.rmSync(home, { recursive: true, force: true }) } catch { /* ignore */ }
  try { fs.rmSync(root, { recursive: true, force: true }) } catch { /* ignore */ }
}
