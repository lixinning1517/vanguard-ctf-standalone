// Browser E2E for the Windows one-click WSL2 setup surface.
// Uses a simulated "WSL2 kernel missing" sandbox status and a stubbed
// installWsl2Support so no real UAC prompt or WSL installation is triggered.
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
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

let host = null
let browser = null
try {
  fs.mkdirSync(home, { recursive: true })
  host = await startHost({ home, port: 0 })
  const base = `http://127.0.0.1:${host.port}`

  const fakeStatus = {
    ok: true,
    platform: 'win32',
    isWindows: true,
    mode: 'local',
    reason: 'no_sandbox_backend_ready',
    preferredMode: 'auto',
    image: '',
    distro: 'vanguard-ctf-box',
    distroExists: false,
    wslDistros: [],
    wsl: { available: false, installed: false, kernelVersion: '', wslVersion: '', defaultVersion: null, reason: 'wsl_not_installed' },
    bundledRootfs: { exists: true, path: 'C:/fake/vanguard-rootfs.tar.gz', filename: 'vanguard-rootfs.tar.gz', sizeBytes: 200 * 1024 * 1024, compressed: true },
    import: { inProgress: false, startedAt: null, finishedAt: null, ok: null, error: '', message: '', trigger: '', installDir: 'C:/fake/wsl-box' },
    setupRecommended: true,
    canEnableWsl2: true,
    canImportBundled: false,
  }
  host.context.sandbox.sandboxStatus = () => fakeStatus
  let installCalls = 0
  host.context.sandbox.installWsl2Support = async () => {
    installCalls += 1
    return { ok: true, started: true, requiresRestart: true, message: '已发起 WSL2 安装（浏览器测试桩）。' }
  }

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
  const errors = []
  page.on('console', message => { if (message.type() === 'error') errors.push(`${message.text()} @ ${message.location().url || 'unknown'}`) })
  page.on('pageerror', error => errors.push('pageerror: ' + error.message))
  await page.goto(base + '/#access=' + host.token, { waitUntil: 'load', timeout: 30000 })

  const banner = page.locator('.sandbox-setup-banner')
  await page.locator('.setup-details summary').click()
  await banner.waitFor({ timeout: 15000 })
  await banner.getByText('Windows 内置 Linux 沙盒尚未启用', { exact: true }).waitFor({ timeout: 10000 })
  const enableButton = banner.getByRole('button', { name: /一键开启 Windows 内置 Linux 沙盒支持（仅首次需重启电脑）/ })
  await enableButton.waitFor({ timeout: 10000 })
  assert(await enableButton.isVisible(), 'enable WSL2 button is not visible in the top banner')

  await enableButton.click()
  await banner.getByRole('button', { name: '已发起安装，等待重启电脑', exact: true }).waitFor({ timeout: 15000 })
  for (let i = 0; i < 20 && installCalls === 0; i += 1) await sleep(100)
  assert(installCalls === 1, 'POST /app/sandbox/enable-wsl was not called exactly once, got ' + installCalls)
  await banner.getByText('已发起安装。请在 UAC 提示中确认；安装完成后重启电脑，之后会自动导入离线沙盒。', { exact: true }).waitFor({ timeout: 5000 })

  await page.getByRole('button', { name: '应用设置', exact: true }).click()
  const modal = page.locator('.modal, [role="dialog"]').last()
  await modal.getByText('Linux 沙盒', { exact: true }).waitFor({ timeout: 10000 })
  await modal.getByText('WSL2 内核', { exact: true }).waitFor({ timeout: 10000 })
  await modal.getByText('未安装或未启用 WSL2', { exact: true }).waitFor({ timeout: 10000 })
  const settingsButton = modal.getByRole('button', { name: '已发起安装，等待重启电脑', exact: true })
  await settingsButton.waitFor({ timeout: 10000 })
  assert(await settingsButton.isDisabled(), 'settings enable button should reflect the shared started state')
  assert(errors.length === 0, 'browser console errors: ' + errors.join(' | '))

  console.log('UI_SANDBOX_SETUP_PASS')
} finally {
  try { await browser?.close?.() } catch { /* ignore */ }
  try { await host?.close?.() } catch { /* ignore */ }
  try { fs.rmSync(home, { recursive: true, force: true }) } catch { /* ignore */ }
  try { fs.rmSync(root, { recursive: true, force: true }) } catch { /* ignore */ }
}
