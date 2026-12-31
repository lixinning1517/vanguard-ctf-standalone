// Real Electron shell smoke test for the 0.2 workspace UI, preload bridge, and legacy workbench entry.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..', '..')
const { _electron: electron } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core')
const out = process.argv[2] || path.join(root, 'docs', 'screenshots', '17-electron-desktop.png')

const home = path.join(os.tmpdir(), 'vanguard-electron2-home-' + Date.now())
const workspaceRoot = path.join(os.tmpdir(), 'vanguard-electron2-ws-' + Date.now())
const env = {
  ...process.env,
  VANGUARD_HOME: home,
  DEEPSEEK_API_KEY: 'electron-test-placeholder-key',
}
delete env.ELECTRON_RUN_AS_NODE
delete env.VANGUARD_PYTHON
if (process.env.VANGUARD_TEST_MIN_PATH === '1') env.PATH = 'C:\\Windows\\System32;C:\\Windows'
const packagedExe = process.env.VANGUARD_ELECTRON_EXE || ''
const app = await electron.launch({
  executablePath: packagedExe || process.env.VANGUARD_DEV_ELECTRON || require('electron'),
  args: packagedExe ? [] : [path.join(root, 'host', 'electron', 'main.mjs')],
  cwd: packagedExe ? path.dirname(packagedExe) : root,
  env,
  timeout: 120000,
})
try {
  const page = await app.firstWindow({ timeout: 120000 })
  const errors = []
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  page.on('pageerror', error => errors.push('pageerror: ' + error.message))
  await page.locator('.welcome-hero').waitFor({ timeout: 60000 })
  const bridge = await page.evaluate(() => ({
    desktop: Boolean(window.vanguardDesktop?.isDesktop),
    selectDirectory: typeof window.vanguardDesktop?.selectDirectory,
    openDirectory: typeof window.vanguardDesktop?.openDirectory,
    openLegacyWorkbench: typeof window.vanguardDesktop?.openLegacyWorkbench,
  }))
  if (!bridge.desktop || bridge.selectDirectory !== 'function' || bridge.openDirectory !== 'function' || bridge.openLegacyWorkbench !== 'function') {
    throw new Error('preload bridge is incomplete: ' + JSON.stringify(bridge))
  }
  await page.getByRole('button', { name: '创建第一个工作空间', exact: true }).click()
  const modal = page.locator('.modal')
  await modal.locator('input[spellcheck="false"]').first().fill(workspaceRoot)
  const nameField = modal.locator('.field').filter({ has: page.locator('.field-label', { hasText: '工作空间名称' }) }).locator('input').first()
  await nameField.fill('桌面端验收')
  await modal.getByRole('button', { name: '创建工作空间', exact: true }).click()
  await page.locator('.overview h1', { hasText: '桌面端验收' }).waitFor({ timeout: 30000 })
  await page.getByRole('button', { name: '新建题目', exact: true }).click()
  const composer = page.locator('.modal')
  await composer.locator('.field').filter({ has: page.locator('.field-label', { hasText: '题目名称' }) }).locator('input').first().fill('DesktopChallenge')
  await composer.locator('.field').filter({ has: page.locator('.field-label', { hasText: '题目分类' }) }).locator('select').first().selectOption('Misc')
  await composer.locator('.field').filter({ has: page.locator('.field-label', { hasText: '题目描述' }) }).locator('textarea').first().fill('这是 Electron 桌面端验收创建的本地题目，用于验证新工作台、题目卡片和独立会话入口。')
  await composer.locator('.checkbox-row').filter({ hasText: '创建后自动开始解题' }).locator('input[type=checkbox]').uncheck()
  await composer.getByRole('button', { name: '创建题目', exact: true }).click()
  await page.locator('.modal').waitFor({ state: 'hidden', timeout: 20000 })
  await page.locator('.challenge-card').filter({ hasText: 'DesktopChallenge' }).waitFor({ timeout: 20000 })
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const button = page.locator('.toast button').first()
    if (!(await button.count())) break
    await button.click({ timeout: 1500 }).catch(() => {})
  }
  await page.waitForTimeout(500)
  fs.mkdirSync(path.dirname(out), { recursive: true })
  await page.screenshot({ path: out, animations: 'disabled' })
  const title = await page.title()
  if (!title.includes('桌面端验收')) throw new Error('window title did not follow active workspace: ' + title)

  // The old advanced workbench is still available through the preload bridge in its own window.
  const legacyPromise = app.waitForEvent('window', { timeout: 45000 })
  const opened = await page.evaluate(() => window.vanguardDesktop.openLegacyWorkbench())
  if (!opened?.ok) throw new Error('legacy workbench IPC failed')
  const legacyPage = await legacyPromise
  await legacyPage.waitForLoadState('domcontentloaded', { timeout: 30000 })
  if (!legacyPage.url().endsWith('/legacy')) throw new Error('legacy window loaded wrong URL: ' + legacyPage.url())
  await legacyPage.getByText('Vanguard CTF 解题工作台', { exact: false }).first().waitFor({ timeout: 20000 })
  await legacyPage.getByText('DesktopChallenge', { exact: true }).first().waitFor({ timeout: 10000 })
  console.log('LEGACY_URL', legacyPage.url())

  console.log('DESKTOP_SCREENSHOT', out)
  console.log('window title:', title)
  console.log('bridge:', JSON.stringify(bridge))
  console.log('console errors:', errors.length)
  for (const item of errors) console.log('ERR', item.slice(0, 400))
  if (errors.length) process.exitCode = 1
  console.log('ELECTRON_V2_PASS')
} finally {
  await app.close().catch(() => {})
  for (const dir of [home, workspaceRoot]) {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}
