// Browser test for the unconfigured-model state and the guided path into model settings.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { startHost } from '../server.mjs'

process.env.VANGUARD_SANDBOX = 'local'
const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core')
const edge = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const home = path.join(os.tmpdir(), 'vanguard-ui2-nomodel-home-' + Date.now())
const root = path.join(os.tmpdir(), 'vanguard-ui2-nomodel-root-' + Date.now())
const shots = process.env.VANGUARD_SHOTS || path.join(process.cwd(), 'docs', 'screenshots')
flashEnv()
function flashEnv() {
  delete process.env.DEEPSEEK_API_KEY
  delete process.env.ZHIPU_API_KEY
}
let host = null
try {
  fs.mkdirSync(home, { recursive: true })
  host = await startHost({ home, port: 0 })
  const base = `http://127.0.0.1:${host.port}`
  async function call(pathname, body) {
    const response = await fetch(base + pathname, {
      method: 'POST', headers: { 'x-vanguard-token': host.token, 'content-type': 'application/json' }, body: JSON.stringify(body),
    })
    return response.json()
  }
  await call('/host/workspaces/create', { name: '无模型工作空间', root })
  await call('/host/challenge/create', { title: 'NoModelChallenge', category: 'Misc', description: '验证没有配置模型时的引导状态。', startImmediately: false })

  const browser = await chromium.launch({ executablePath: edge, headless: true })
  try {
    const page = await browser.newPage({ viewport: { width: 1440, height: 920 } })
    const errors = []
    page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
    page.on('pageerror', error => errors.push('pageerror: ' + error.message))
    await page.goto(base + '/#access=' + host.token, { waitUntil: 'load', timeout: 30000 })
    await page.locator('.overview h1', { hasText: '无模型工作空间' }).waitFor({ timeout: 20000 })
    await page.getByText('还没有配置可用的模型供应商', { exact: false }).waitFor({ timeout: 15000 })
    if (page.url().includes(host.token)) throw new Error('launch token still visible')
    const consent = page.getByRole('button', { name: '确认风险并允许本地执行' })
    page.once('dialog', dialog => dialog.dismiss())
    await consent.click()
    if (host.context.sandbox.localAuthorized) throw new Error('cancelled consent was applied')
    page.once('dialog', dialog => dialog.accept())
    await consent.click()
    await page.getByText('本次运行已授权', { exact: false }).waitFor({ timeout: 5000 })
    if (!host.context.sandbox.localAuthorized) throw new Error('local consent not applied')
    await page.locator('.challenge-card').filter({ hasText: 'NoModelChallenge' }).click()
    await page.locator('.session-page').waitFor({ timeout: 15000 })
    await page.getByRole('button', { name: '开始任务', exact: true }).first().click()
    await page.locator('.modal').waitFor({ state: 'visible', timeout: 10000 })
    await page.getByText('模型设置', { exact: true }).first().waitFor({ timeout: 5000 })
    await page.locator('.provider-card').first().waitFor({ timeout: 10000 })
    await page.locator('.modal-head').getByText('模型设置', { exact: true }).waitFor({ timeout: 5000 })
    const text = await page.locator('.modal').innerText()
    if (!text.includes('尚未配置 Key')) throw new Error('model settings did not show the unconfigured provider state')
    await page.screenshot({ path: path.join(shots, '18-no-model-model-settings.png'), animations: 'disabled' })
    const current = host.context.llm.provider('deepseek').baseURL
    const address = 'http://127.0.0.1:9/v1'
    const input = page.locator('.provider-card').first().locator('input:not([type=password])').last()
    await input.fill(address)
    const save = page.getByRole('button', { name: '保存模型配置' })
    let confirmation = ''
    page.once('dialog', dialog => { confirmation = dialog.message(); return dialog.dismiss() })
    await save.click()
    if (!confirmation.includes(current) || !confirmation.includes(address) || host.context.llm.provider('deepseek').baseURL !== current) {
      throw new Error('URL change cancellation failed')
    }
    page.once('dialog', dialog => dialog.accept())
    await save.click()
    await page.getByText('模型配置已保存，之后', { exact: false }).waitFor({ timeout: 5000 })
    if (host.context.llm.provider('deepseek').baseURL !== address) throw new Error('confirmed URL was not saved')
    host.context.sandbox.info = { mode: 'blocked', reason: 'docker_image_missing:synthetic' }
    await page.reload()
    await page.getByText('任务已阻止 · 未找到 Docker 镜像', { exact: false }).waitFor({ timeout: 5000 })
    if (await consent.count()) throw new Error('blocked backend offered local override')
    console.log('UI_V2_NOMODEL_PASS')
    console.log('console errors:', errors.length)
    for (const item of errors) console.log('ERR', item.slice(0, 400))
    if (errors.length) process.exitCode = 1
  } finally {
    await browser.close().catch(() => {})
  }
} finally {
  try { if (host) await host.close() } catch { /* ignore */ }
  for (const dir of [home, root]) {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}
