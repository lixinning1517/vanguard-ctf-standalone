process.env.VANGUARD_SANDBOX = 'local'
// Browser test for run controls, candidate confirmation, challenge archive, and workspace deletion.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { startHost } from '../server.mjs'

const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core')
const edge = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const home = path.join(os.tmpdir(), 'vanguard-ui2-controls-' + Date.now())
const root = path.join(os.tmpdir(), 'vanguard-ui2-controls-root-' + Date.now())
const rootDelete = path.join(os.tmpdir(), 'vanguard-ui2-delete-root-' + Date.now())
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

process.env.DEEPSEEK_API_KEY = 'ui-test-placeholder-key'
let host = await startHost({ home, port: 0 })
host.context.sandbox.authorizeLocal()
host.context.llm.stream = async function* (_selection, payload) {
  const messages = payload.messages || []
  const last = messages[messages.length - 1]
  if (last?.role !== 'user') {
    yield { type: 'text-delta', text: '该测试题目只用于验证运行控制。' }
    yield { type: 'finish', reason: { kind: 'completed' } }
    return
  }
  yield { type: 'text-delta', text: '正在执行一个耗时的本地分析步骤，等待用户控制任务。' }
  for (let index = 0; index < 400; index += 1) {
    if (payload.signal?.aborted) {
      yield { type: 'finish', reason: { kind: 'aborted' } }
      return
    }
    await sleep(100)
  }
  yield { type: 'usage', usage: { prompt_tokens: 80, completion_tokens: 20, total_tokens: 100 } }
  yield { type: 'finish', reason: { kind: 'completed' } }
}

const base = `http://127.0.0.1:${host.port}`
async function call(pathname, options = {}) {
  const response = await fetch(base + pathname, {
    method: options.method || 'GET',
    headers: { 'x-vanguard-token': host.token, 'content-type': 'application/json' },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
  })
  const data = await response.json()
  if (!response.ok || data.ok === false) throw new Error(`${pathname} failed: ${data.error || response.status}`)
  return data
}
const browser = await chromium.launch({ executablePath: edge, headless: true })
const page = await browser.newPage({ viewport: { width: 1440, height: 920 } })
const errors = []
page.on('console', message => { if (message.type() === 'error') errors.push(`${message.text()} @ ${message.location().url || 'unknown'}`) })
page.on('pageerror', error => errors.push('pageerror: ' + error.message))

try {
  fs.mkdirSync(home, { recursive: true })
  await call('/host/workspaces/create', { method: 'POST', body: { name: '运行控制测试', root, icon: 'terminal' } })
  const slow = await call('/host/challenge/create', {
    method: 'POST',
    body: { title: 'SlowPwn', category: 'Pwn', description: '用于验证运行、暂停、继续和停止的真实题目目录。', startImmediately: true },
  })
  const candidate = await call('/host/challenge/create', {
    method: 'POST',
    body: { title: 'CandidateFlow', category: 'Crypto', description: '用于验证候选结果确认界面的题目。', startImmediately: false },
  })
  const archiveMe = await call('/host/challenge/create', {
    method: 'POST',
    body: { title: 'ArchiveMe', category: 'Misc', description: '用于验证题目归档和取消归档。', startImmediately: false },
  })
  const controller = host.context.controller
  const candidateState = controller.state.challenges[candidate.challengeId]
  candidateState.status = 'candidate'
  candidateState.candidateFlag = 'flag{candidate_demo}'
  candidateState.candidateEvidence = '测试夹具：模拟 Agent 已找到候选结果，等待用户确认。'
  candidateState.candidateAt = new Date().toISOString()
  candidateState.updatedAt = new Date().toISOString()
  controller.saveState()
  controller.emitEvent('state_changed', { reason: 'test_candidate_fixture', challengeId: candidateState.id })

  await sleep(250)
  await page.goto(base + '/#access=' + host.token, { waitUntil: 'load', timeout: 30000 })
  await page.locator('.overview h1', { hasText: '运行控制测试' }).waitFor({ timeout: 20000 })

  // Running task state and pause.
  const slowCard = page.locator('.challenge-card').filter({ hasText: 'SlowPwn' })
  await slowCard.waitFor({ timeout: 15000 })
  await page.waitForFunction(() => {
    const card = [...document.querySelectorAll('.challenge-card')].find(item => item.textContent?.includes('SlowPwn'))
    return card?.textContent?.includes('运行中')
  }, null, { timeout: 15000 })
  await page.locator('.new-workspace-btn').click()
  const add = page.getByRole('dialog')
  await add.locator('input[spellcheck="false"]').first().fill(root + '-preview')
  await add.getByRole('button', { name: '加入侧栏' }).click()
  await page.locator('.workspace-main').filter({ hasText: '-preview' }).click()
  await page.getByRole('dialog', { name: /只读概览/ }).waitFor()
  await page.keyboard.press('Escape')
  await slowCard.click()
  await page.locator('.session-page').waitFor({ timeout: 15000 })
  await page.locator('.session-header .status-badge').filter({ hasText: '运行中' }).waitFor({ timeout: 15000 })
  await page.locator('.composer-tools-right').getByRole('button', { name: '暂停', exact: true }).waitFor({ timeout: 10000 })
  await page.locator('.composer-tools-right').getByRole('button', { name: '暂停', exact: true }).click()
  await page.locator('.session-header .status-badge').filter({ hasText: '已暂停' }).waitFor({ timeout: 15000 })
  await page.locator('.composer-tools-right').getByRole('button', { name: '继续任务', exact: true }).waitFor({ timeout: 10000 })

  // Switch the current session model without changing the global default.
  await page.locator('.composer-model-select select').selectOption('deepseek::deepseek-reasoner')
  await sleep(400)
  const slowAgent = host.context.agents.get(controller.state.challenges[slow.challengeId].solverSessionId)
  if (slowAgent?.model.current().model !== 'deepseek-reasoner') throw new Error('session model switch did not reach the agent')

  // Continue, wait for running, then stop and drop queued messages.
  await page.locator('.composer-tools-right').getByRole('button', { name: '继续任务', exact: true }).click()
  await page.locator('.session-header .status-badge').filter({ hasText: '运行中' }).waitFor({ timeout: 15000 })
  await page.locator('.composer-input').fill('排队消息：请在当前步骤结束后检查。')
  await page.locator('.composer-input').press('Enter')
  await page.getByRole('button', { name: '停止任务并清空排队消息', exact: true }).click()
  await page.locator('.session-header .status-badge').filter({ hasText: '已暂停' }).waitFor({ timeout: 15000 })

  // Candidate confirmation from the right panel.
  await page.getByRole('button', { name: '返回工作空间', exact: true }).click()
  await page.locator('.challenge-card').filter({ hasText: 'CandidateFlow' }).click()
  await page.locator('.session-page').waitFor({ timeout: 15000 })
  await page.getByRole('tab', { name: '题解' }).click()
  await page.getByText('候选结果 · 待确认', { exact: false }).waitFor({ timeout: 10000 })
  await page.getByText('flag{candidate_demo}', { exact: true }).first().waitFor()
  await page.getByRole('button', { name: '确认正确', exact: true }).click()
  await page.getByText('已确认结果', { exact: false }).first().waitFor({ timeout: 15000 })
  const stateAfterConfirm = controller.state.challenges[candidate.challengeId]
  if (stateAfterConfirm.status !== 'solved' || stateAfterConfirm.finalFlag !== 'flag{candidate_demo}') throw new Error('candidate confirmation did not update the challenge')

  // Archive and restore a challenge from the more menu.
  await page.getByRole('button', { name: '返回工作空间', exact: true }).click()
  const archiveCard = page.locator('.challenge-card').filter({ hasText: 'ArchiveMe' })
  await archiveCard.waitFor()
  await archiveCard.getByRole('button', { name: /更多操作/ }).click()
  await page.getByRole('menuitem', { name: '归档题目', exact: true }).click()
  await archiveCard.waitFor({ state: 'detached', timeout: 15000 })
  await page.locator('.archived-toggle').click()
  await page.locator('.challenge-card').filter({ hasText: 'ArchiveMe' }).waitFor({ timeout: 10000 })
  await page.locator('.challenge-card').filter({ hasText: 'ArchiveMe' }).getByRole('button', { name: /更多操作/ }).click()
  await page.getByRole('menuitem', { name: '取消归档', exact: true }).click()
  await page.locator('.challenge-card').filter({ hasText: 'ArchiveMe' }).waitFor({ state: 'detached', timeout: 15000 })
  await page.locator('.archived-toggle').click()
  await page.locator('.challenge-card').filter({ hasText: 'ArchiveMe' }).waitFor({ timeout: 10000 })

  // Delete an active workspace including its Vanguard local data.
  await page.locator('.new-workspace-btn').click()
  const modal = page.locator('.modal')
  await modal.locator('input[spellcheck="false"]').first().fill(rootDelete)
  const nameField = modal.locator('.field').filter({ has: page.locator('.field-label', { hasText: '工作空间名称' }) }).locator('input').first()
  await nameField.fill('临时删除空间')
  await modal.getByRole('button', { name: '创建工作空间', exact: true }).click()
  await page.locator('.overview h1', { hasText: '临时删除空间' }).waitFor({ timeout: 15000 })
  await page.getByRole('button', { name: '工作空间设置', exact: true }).click()
  let settings = page.locator('.modal')
  await settings.locator('.danger-zone-row.danger').getByRole('button', { name: '删除', exact: true }).click()
  const dialogs = page.locator('.modal')
  await page.locator('.delete-options').waitFor({ timeout: 5000 })
  await dialogs.last().locator('.delete-option').filter({ hasText: '同时删除 CUST CTF 本地数据' }).click()
  await dialogs.last().locator('.field input').fill('临时删除空间')
  await dialogs.last().getByRole('button', { name: '永久删除工作空间与本地数据', exact: true }).click()
  await page.locator('.overview h1', { hasText: '运行控制测试' }).waitFor({ timeout: 20000 })
  if (await page.locator('.workspace-node .workspace-name', { hasText: '临时删除空间' }).count()) throw new Error('deleted workspace still visible in sidebar')
  if (fs.existsSync(path.join(rootDelete, 'CTF')) || fs.existsSync(path.join(rootDelete, '.ctf'))) throw new Error('workspace local Vanguard data was not deleted')
  if (!fs.existsSync(rootDelete)) throw new Error('workspace root itself should be kept')

  console.log('UI_V2_CONTROLS_PASS')
} finally {
  await browser.close().catch(() => {})
  await host?.close().catch(() => {})
  for (const dir of [home, root, rootDelete, root + '-preview']) {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}

console.log('console errors:', errors.length)
for (const item of errors) console.log('ERR', item.slice(0, 500))
if (errors.length) process.exitCode = 1
