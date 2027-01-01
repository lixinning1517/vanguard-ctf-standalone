process.env.VANGUARD_SANDBOX = 'local'
// Deterministic browser E2E for the Vanguard CTF 0.2 workspace UI.
// The LLM is scripted inside this test only; workspaces, challenges, files and sessions are real.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { startHost } from '../server.mjs'

const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core')
const edge = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const root = process.cwd()
const shots = process.env.VANGUARD_SHOTS || path.join(root, 'docs', 'screenshots')
fs.mkdirSync(shots, { recursive: true })

const home = path.join(os.tmpdir(), 'vanguard-ui2-home-' + Date.now())
const rootA = path.join(os.tmpdir(), 'vanguard-ui2-a-' + Date.now())
const rootB = path.join(os.tmpdir(), 'vanguard-ui2-b-' + Date.now())
const sampleNote = path.join(os.tmpdir(), 'vanguard-ui2-note.txt')
const sampleHint = path.join(os.tmpdir(), 'vanguard-ui2-hint.txt')
const extraFile = path.join(os.tmpdir(), 'vanguard-ui2-extra.txt')
fs.writeFileSync(sampleNote, '本题是界面验收用的本地题目。\n请阅读说明，并把分析写入 分析/notes.md。\n候选结果：flag{ui_demo}\n', 'utf8')
fs.writeFileSync(sampleHint, '提示：先用 list_dir 查看目录结构，再整理题解。\n', 'utf8')
fs.writeFileSync(extraFile, '这是通过会话输入区追加的附件。\n', 'utf8')

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
const OUT = process.env.VANGUARD_SHOTS ? shots : path.join(root, 'docs', 'screenshots')

let scripted = async function* (selection, payload) {
  const messages = payload.messages || []
  const last = messages[messages.length - 1]
  const tools = messages.filter(message => message.role === 'tool').length
  await sleep(90)
  const finish = (prompt, completion) => [
    { type: 'usage', usage: { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion } },
    { type: 'finish', reason: { kind: 'completed' } },
  ]
  const toolCall = (id, name, args, text = '') => [
    ...(text ? [{ type: 'text-delta', text }] : []),
    { type: 'tool-call-delta', index: 0, id, name, arguments: JSON.stringify(args) },
    ...finish(240, 60),
  ]
  let chunks = []
  if (last?.role === 'user') {
    if (messages.length === 1 && tools === 0) {
      chunks = toolCall('ui_call_1', 'list_dir', { path: '.' }, '我会先查看题目目录，再整理分析笔记和题解。')
    } else if (String(last.content || '').startsWith('flag 已记录为本题解出')) {
      chunks = [
        { type: 'text-delta', text: '已根据平台结果完成收尾：题解和解题记录均已确认，无需进一步操作。' },
        ...finish(120, 40),
      ]
    } else {
      chunks = [
        { type: 'text-delta', text: '已收到补充信息。当前会话会继续保留题目上下文，并按照新的说明检查已有结果。' },
        ...finish(180, 50),
      ]
    }
  } else if (last?.role === 'tool') {
    if (tools === 1) {
      chunks = toolCall('ui_call_2', 'write_file', {
        path: '分析/notes.md',
        content: '# 分析笔记\n\n- 已读取目录列表\n- 已阅读题目附件 note.txt\n- 候选结果：`flag{ui_demo}`\n',
      }, '目录已读取。接下来把分析结果写入题目自己的 `分析/` 目录。')
    } else if (tools === 2) {
      chunks = toolCall('ui_call_3', 'write_file', {
        path: 'wp.md',
        content: '# 界面验收题解\n\n## 思路\n\n题目附件直接给出了候选结果。\n\n## 复现\n\n```python\nprint("flag{ui_demo}")\n```\n\n## 结论\n\n候选 Flag：`flag{ui_demo}`。\n',
      }, '分析笔记已写入。接下来生成 `wp.md` 题解文档。')
    } else if (tools === 3) {
      chunks = toolCall('ui_call_4', 'ctf_report_flag', {
        flag: 'flag{ui_demo}',
        evidence: '附件 note.txt 第 3 行给出了候选结果；已写入 分析/notes.md 和 wp.md。',
      }, '题解已生成。附件明确给出了候选 Flag，我现在上报结果。')
    } else {
      chunks = [
        { type: 'text-delta', text: '# 分析完成\n\n附件、分析笔记和题解文档都已准备好。\n\n- 候选结果：`flag{ui_demo}`\n- 分析记录：`分析/notes.md`\n- 题解文档：`wp.md`\n\n```python\nprint("UI acceptance complete")\n```' },
        ...finish(320, 90),
      ]
    }
  } else {
    chunks = [
      { type: 'text-delta', text: '工具执行完成，等待下一步。' },
      ...finish(150, 30),
    ]
  }
  for (const chunk of chunks) yield chunk
}

process.env.DEEPSEEK_API_KEY = 'ui-test-placeholder-key'
let host = await startHost({ home, port: 0 })
host.context.sandbox.authorizeLocal()
host.context.llm.stream = scripted
const port = host.port
let base = `http://127.0.0.1:${port}`

const browser = await chromium.launch({ executablePath: edge, headless: true })
const page = await browser.newPage({ viewport: { width: 1480, height: 940 }, deviceScaleFactor: 1 })
const errors = []
let inSimulatedOutage = false
page.on('console', message => { if (message.type() === 'error' && !inSimulatedOutage) errors.push(`console: ${message.text()} @ ${message.location().url || 'unknown'}`) })
page.on('pageerror', error => errors.push('pageerror: ' + error.message))

async function shot(name) {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const button = page.locator('.toast button').first()
    if (!(await button.count())) break
    await button.click({ timeout: 1500 }).catch(() => {})
  }
  await page.waitForTimeout(250)
  await page.screenshot({ path: path.join(OUT, name), animations: 'disabled' })
  console.log('SHOT', name)
}
async function waitText(text, timeout = 20000) {
  await page.getByText(text, { exact: false }).first().waitFor({ timeout })
}
async function modal() {
  await page.locator('.modal').waitFor({ state: 'visible' })
  return page.locator('.modal')
}
async function fillField(scope, label, value, selector = 'input') {
  const field = scope.locator('.field').filter({ has: scope.page().locator('.field-label', { hasText: label }) }).first()
  const input = field.locator(selector).first()
  if (selector === 'select') await input.selectOption(value)
  else await input.fill(value)
}
async function createWorkspace(name, folder, icon = 'shield') {
  const m = await modal()
  await m.locator('input[spellcheck="false"]').first().fill(folder)
  await fillField(m, '工作空间名称', name)
  await m.locator('.form-extra summary').click()
  const iconButton = m.getByRole('button', { name: icon, exact: true })
  if (await iconButton.count()) await iconButton.first().click()
  await m.getByRole('button', { name: '创建工作空间', exact: true }).click()
  await page.locator('.overview h1', { hasText: name }).waitFor({ timeout: 15000 })
  await page.locator('.modal').waitFor({ state: 'hidden' }).catch(() => {})
}
async function clickSidebarWorkspace(name) {
  const node = page.locator('.workspace-node').filter({ has: page.locator('.workspace-name', { hasText: name }) }).first()
  await node.locator('.workspace-main').click()
  await page.locator('.overview h1', { hasText: name }).waitFor({ timeout: 15000 })
}

try {
  await page.goto(base + '/#access=' + host.token, { waitUntil: 'load', timeout: 30000 })
  await page.getByRole('button', { name: '创建第一个工作空间', exact: true }).waitFor({ timeout: 20000 })
  await page.locator('html[data-theme="light"] .welcome-hero').waitFor({ timeout: 5000 })
  await shot('00-welcome-light.png')
  await page.getByRole('button', { name: '切换为深色' }).click()
  await page.locator('html[data-theme="dark"] .welcome-hero').waitFor({ timeout: 5000 })
  await shot('01-welcome-dark.png')

  await page.getByRole('button', { name: '创建第一个工作空间', exact: true }).click()
  await createWorkspace('2026 国赛初赛', rootA, 'shield')
  await waitText('把第一道题放进这个工作空间')
  await shot('02-empty-workspace-dark.png')

  await page.getByRole('button', { name: '导入题目', exact: true }).click()
  let m = await modal()
  await m.locator('input[type=file]').setInputFiles([sampleNote, sampleHint])
  await fillField(m, '题目名称', 'EasyWeb')
  if (await m.locator('select').first().inputValue() || await m.getByRole('button',{name:'创建并开始'}).isEnabled()) throw new Error('分类必须手选')
  await fillField(m, '题目分类', 'Reverse', 'select')
  await shot('02b-import.png')
  await m.locator('.form-extra summary').click()
  if (await m.locator('.form-extra textarea').getAttribute('placeholder')) throw new Error('人工备注不应预设示例')
  await fillField(m, '题目描述', '这是一道用于界面验收的本地题目：阅读附件中的说明，补全分析并生成题解。', 'textarea')
  await fillField(m, '题目分值', '300')
  await fillField(m, '自定义标签', 'web, UI验收')
  await fillField(m, '人工备注', '先查看附件中的说明。', 'textarea')
  await m.getByRole('button', { name: '创建并开始', exact: true }).click()
  await page.locator('.modal').waitFor({ state: 'hidden', timeout: 20000 })
  await page.locator('.challenge-card').filter({ hasText: 'EasyWeb' }).waitFor({ timeout: 15000 })
  await page.waitForFunction(() => {
    const card = [...document.querySelectorAll('.challenge-card')].find(item => item.textContent?.includes('EasyWeb'))
    return card?.textContent?.includes('待确认')
  }, null, { timeout: 30000 })
  await page.locator('.challenge-collection.view-list').waitFor({ timeout: 5000 })
  await shot('03-overview-candidate-dark.png')

  await page.locator('.challenge-card').filter({ hasText: 'EasyWeb' }).click()
  await page.locator('.session-page').waitFor({ timeout: 15000 })
  await page.locator('.crumb-category').filter({hasText:'Reverse'}).waitFor()
  await page.getByRole('button', {name:'执行记录 4'}).click()
  await page.locator('.tool-card').nth(3).waitFor({ timeout: 30000 })
  await page.locator('.tool-head').first().click()
  await page.locator('.tool-detail').first().waitFor({ timeout: 5000 })
  await shot('04a-records.png')
  await page.keyboard.press('Escape')
  await page.locator('.modal').waitFor({state:'hidden'})
  await page.getByRole('tab',{name:'进展'}).click()
  await page.getByText('当前发现',{exact:true}).waitFor()
  if (await page.locator('.tool-card').count() || (await page.locator('.session-right').innerText()).includes('分析/notes.md')) throw new Error('工具记录泄漏到默认界面')
  await shot('04-session-progress-dark.png')

  // Append an attachment directly from the composer.
  await page.locator('.composer-tools-left input[type=file]').setInputFiles(extraFile)
  await page.getByText('已追加 1 个附件', { exact: false }).waitFor({ timeout: 15000 })
  const easyState = () => Object.values(host.context.controller.state.challenges).find(item => item.title === 'EasyWeb')
  if (!easyState()?.attachments?.some(item => item.name === 'vanguard-ui2-extra.txt')) throw new Error('composer attachment was not saved to the challenge')

  // Supplement content from inside the session and verify the challenge record updates.
  await page.locator('.composer-tools-left').getByRole('button', { name: '补充信息', exact: true }).click()
  m = await modal()
  await fillField(m, '远程环境 / 容器地址', 'http://127.0.0.1:18888')
  await m.getByRole('button', { name: '保存修改', exact: true }).click()
  await page.locator('.modal').waitFor({ state: 'hidden', timeout: 15000 })
  if (easyState()?.remoteText !== 'http://127.0.0.1:18888') throw new Error('remote environment was not saved from the session editor')

  // Files: expandable tree, Markdown preview, refresh and code preview.
  await page.getByRole('tab', { name: '文件' }).click()
  await page.locator('.file-panel').waitFor({ timeout: 10000 })
  await page.locator('.tree-file').filter({ hasText: 'wp.md' }).waitFor({ timeout: 15000 })
  await page.locator('.tree-file').filter({ hasText: 'wp.md' }).click()
  await page.locator('.file-preview .markdown').getByText('界面验收题解', { exact: false }).waitFor({ timeout: 10000 })
  await page.locator('.tree-dir').filter({ hasText: '分析' }).click()
  await shot('05-session-files-dark.png')

  // Results: confirmed result and Markdown writeup.
  await page.getByRole('tab', { name: '题解' }).click()
  await page.getByText('候选结果 · 待确认', { exact: false }).waitFor()
  if (easyState().finalFlag || easyState().status !== 'candidate') throw new Error('自报结果被当作已验证')
  await page.getByRole('button', { name: '确认正确', exact: true }).click()
  await page.getByText('已确认结果 · 用户确认', { exact: false }).first().waitFor({ timeout: 15000 })
  if (easyState().submissionStatus !== 'user_confirmed') throw new Error('手动确认被标记为平台接受')
  await page.getByText('flag{ui_demo}', { exact: true }).first().waitFor()
  await page.locator('.wp-preview').getByText('界面验收题解', { exact: false }).first().waitFor({ timeout: 15000 })
  await shot('06-session-result-solved-dark.png')

  await page.getByRole('tab', { name: '用量' }).click()
  await page.getByText('总 Token 消耗', { exact: true }).waitFor({ timeout: 10000 })
  await page.locator('.usage-tile').first().locator('strong').filter({hasText: /^5$/}).waitFor({timeout:5000})
  await page.getByText(/接口 5 次/).waitFor({ timeout: 5000 })
  await shot('07-session-usage-dark.png')

  // Live follow-up message through SSE.
  const composer = page.locator('.composer-input')
  await composer.fill('补充：请再检查一次是否有遗漏。')
  await composer.press('Enter')
  await page.locator('.timeline-user').filter({ hasText: '补充：请再检查一次是否有遗漏。' }).waitFor({ timeout: 15000 })
  await page.getByText('已收到补充信息。当前会话会继续保留题目上下文', { exact: false }).waitFor({ timeout: 20000 })
  await shot('08-session-followup-dark.png')

  // Back to overview; completed card.
  await page.getByRole('button', { name: '返回工作空间', exact: true }).click()
  await page.locator('.overview h1', { hasText: '2026 国赛初赛' }).waitFor({ timeout: 15000 })
  await page.waitForFunction(() => {
    const card = [...document.querySelectorAll('.challenge-card')].find(item => item.textContent?.includes('EasyWeb'))
    return card?.textContent?.includes('已完成')
  }, null, { timeout: 20000 })
  // Additional real staged/archived records make the overview acceptance data representative.
  const control = host.context.controller
  await control.createChallenge({ title: 'CryptoWarmup', category: 'Crypto', description: '用于验证总览筛选的本地密码学练习。', startImmediately: false })
  await control.createChallenge({ title: 'PwnNote', category: 'Pwn', description: '用于验证总览筛选的本地二进制练习。', startImmediately: false })
  await control.createChallenge({ title: 'OldForensics', category: 'Forensics', description: '归档状态的示例题目。', startImmediately: false })
  const oldForensics = Object.values(control.state.challenges).find(item => item.title === 'OldForensics')
  control.updateChallenge(oldForensics.id, { archived: true })
  control.emitEvent('state_changed', { reason: 'ui_acceptance_fixture', updatedAt: new Date().toISOString() })
  await page.getByRole('button', { name: '刷新工作空间数据', exact: true }).click()
  await page.locator('.challenge-card').filter({ hasText: 'CryptoWarmup' }).waitFor({ timeout: 15000 })
  await page.locator('.challenge-card').filter({ hasText: 'PwnNote' }).waitFor({ timeout: 10000 })
  await shot('09-overview-solved-dark.png')

  // Search and card/list views are functional.
  await page.locator('.segmented button').nth(0).click()
  await page.locator('.challenge-collection.view-grid').waitFor({ timeout: 10000 })
  await page.locator('.segmented button').nth(1).click()
  await page.locator('.challenge-collection.view-list').waitFor({ timeout: 10000 })
  await page.locator('.segmented button').nth(0).click()
  await page.locator('.challenge-collection.view-grid').waitFor({ timeout: 10000 })
  await page.locator('.search-box input').fill('Easy')
  await page.locator('.challenge-card').filter({ hasText: 'EasyWeb' }).waitFor({ timeout: 10000 })
  await page.locator('.search-box input').fill('没有这道题')
  await page.getByText('没有符合条件的题目', { exact: false }).waitFor({ timeout: 10000 })
  await page.getByRole('button', { name: '清空搜索', exact: true }).click()
  await page.locator('.challenge-card').filter({ hasText: 'EasyWeb' }).waitFor({ timeout: 10000 })

  // Second workspace created via sidebar; manually create a staged challenge.
  await page.locator('.new-workspace-btn').click()
  await createWorkspace('校内训练赛', rootB, 'flag')
  await waitText('把第一道题放进这个工作空间')
  await page.getByRole('button', { name: '新建题目', exact: true }).click()
  m = await modal()
  await fillField(m, '题目名称', 'BabyRSA')
  await fillField(m, '题目分类', 'Crypto', 'select')
  await fillField(m, '题目描述', '一道用于验证手动建题和会话隔离的 RSA 练习。', 'textarea')
  await m.locator('.form-extra summary').click()
  await fillField(m, '题目分值', '200')
  await fillField(m, '自定义标签', 'crypto, 待复现')
  await fillField(m, '人工备注', '先本地分析，不要扫描平台。', 'textarea')
  await m.getByRole('button', { name: '仅创建', exact: true }).click()
  await page.locator('.modal').waitFor({ state: 'hidden', timeout: 15000 })
  await page.locator('.challenge-card').filter({ hasText: 'BabyRSA' }).waitFor({ timeout: 15000 })
  await page.waitForFunction(() => document.querySelector('.challenge-card')?.textContent?.includes('待开始'))
  await shot('10-second-workspace-dark.png')
  if ((await page.locator('.challenge-card').count()) !== 1) throw new Error('workspace isolation failed: second workspace should show only one challenge')
  if ((await page.locator('.overview').getByText('EasyWeb', { exact: true }).count())) throw new Error('workspace isolation failed: EasyWeb leaked into workspace B overview')

  // Switch back to workspace A and confirm the session history is restored.
  await clickSidebarWorkspace('2026 国赛初赛')
  await page.locator('.challenge-card').filter({ hasText: 'EasyWeb' }).click()
  await page.locator('.session-page').waitFor({ timeout: 15000 })
  await page.locator('.timeline-user').filter({ hasText: '补充：请再检查一次是否有遗漏。' }).waitFor({ timeout: 15000 })
  await page.getByRole('button',{name:'执行记录 4'}).waitFor()
  await shot('11-session-restored-dark.png')
  await page.getByRole('button', { name: '返回工作空间', exact: true }).click()

  // Workspace settings and model settings dialogs are real, editable and close cleanly.
  await page.getByRole('button', { name: '工作空间设置', exact: true }).click()
  m = await modal()
  await m.getByRole('button', { name: 'target', exact: true }).click()
  await shot('12-workspace-settings-dark.png')
  await m.getByRole('button', { name: '保存', exact: true }).click()
  await page.locator('.modal').waitFor({ state: 'hidden', timeout: 10000 })

  await page.locator('.sidebar-nav-item').filter({ hasText: '模型设置' }).click()
  m = await modal()
  await m.locator('.provider-card').first().waitFor({ timeout: 10000 })
  await m.getByText('会话预算与超时').click()
  await m.locator('input[type=number]').first().fill('900000')
  await m.getByRole('button', { name: '保存模型配置' }).click()
  await m.getByText(/模型配置已保存/).first().waitFor({ timeout: 5000 })
  if (host.context.llm.config.limits.sessionTokens !== 900000) throw new Error('session budget not saved')
  await shot('13-model-settings-dark.png')
  await m.locator('.modal-foot').getByRole('button', { name: '关闭', exact: true }).click()
  await page.locator('.modal').waitFor({ state: 'hidden', timeout: 10000 })

  // Theme switch and persistence.
  await page.locator('.sidebar-nav-item').filter({ hasText: '应用设置' }).click()
  m = await modal()
  await m.locator('.theme-option').filter({ hasText: '浅色' }).click()
  const theme = await page.evaluate(() => document.documentElement.dataset.theme)
  if (theme !== 'light') throw new Error('light theme was not applied')
  await m.locator('.modal-foot').getByRole('button', { name: '关闭', exact: true }).click()
  await page.locator('.modal').waitFor({ state: 'hidden', timeout: 10000 })
  await waitText('EasyWeb')
  await shot('14-overview-light.png')
  // Replay a busy session without running any additional commands.
  await page.route('**/host/session?*', async route => {
    const response = await route.fetch()
    const json = await response.json()
    for (let i = 0; i < 43; i++) {
      json.timeline.push({kind:'tool', id:'demo-' + i, seq:1000 + i, name:'demo',
        arguments:'{}', status:'done', result:'record-only-marker'})
    }
    await route.fulfill({response, json})
  })
  await page.locator('.challenge-card').filter({ hasText: 'EasyWeb' }).click()
  await page.locator('.session-page').waitFor()
  await page.locator('.timeline-user').first().waitFor({ timeout: 15000 })
  const shortMessage = page.locator('.timeline-user .long-content').last()
  if (await shortMessage.evaluate(el => getComputedStyle(el).maskImage !== 'none')) {
    throw new Error('a short message was faded despite fitting in the chat')
  }
  await page.getByRole('button', {name:'执行记录 47'}).waitFor({timeout:6000})
  if (await page.locator('.tool-card').count()) throw new Error('unexpected records in chat')
  await shot('15-session-light.png')
  await page.getByRole('button', {name:'执行记录 47'}).click()
  await page.locator('.tool-head').last().click()
  await page.getByText('record-only-marker', {exact:true}).waitFor()
  await page.keyboard.press('Escape')
  await page.unroute('**/host/session?*')

  // The desktop app permits 1024 × 680. Keep navigation and send controls reachable.
  await page.setViewportSize({ width: 1024, height: 680 })
  await page.getByRole('tab', { name: '文件' }).click()
  await page.locator('.file-panel').waitFor()
  for (const selector of ['.session-header', '.right-tabs', '.composer-toolbar', '.chat-column']) {
    if (await page.locator(selector).evaluate(el => el.scrollWidth > el.clientWidth + 1)) {
      throw new Error('horizontal overflow at minimum desktop width in ' + selector)
    }
  }
  await page.locator('.session-header').getByRole('button', { name: '收起右侧信息栏' }).click()
  await page.locator('.right-rail').getByRole('button', { name: '进展' }).click()
  await page.locator('.session-right').waitFor()
  await shot('15b-compact.png')
  await page.setViewportSize({ width: 1480, height: 940 })
  await page.getByRole('button', { name: '返回工作空间', exact: true }).click()

  // Export the real wp.md through the card menu (browser download event).
  await page.locator('.challenge-card').filter({ hasText: 'EasyWeb' }).getByRole('button', { name: /更多操作/ }).click()
  const downloadPromise = page.waitForEvent('download', { timeout: 15000 })
  await page.getByRole('menuitem', { name: '导出题解', exact: true }).click()
  const download = await downloadPromise
  const exported = await download.createReadStream()
  let exportedText = ''
  for await (const chunk of exported) exportedText += chunk.toString('utf8')
  if (!exportedText.includes('界面验收题解')) throw new Error('exported writeup does not contain expected content')
  await page.waitForTimeout(300)

  // Restart the actual host process, reload the page, and verify product data and history.
  const previousPort = host.port
  await host.close()
  host = await startHost({ home, port: previousPort })
  host.context.sandbox.authorizeLocal()
  host.context.llm.stream = scripted
  base = `http://127.0.0.1:${host.port}`
  await page.goto('about:blank')
  await page.goto(base + '/#access=' + host.token, { waitUntil: 'load', timeout: 30000 })
  await page.locator('.overview h1', { hasText: '2026 国赛初赛' }).waitFor({ timeout: 20000 })
  await page.locator('.challenge-card').filter({ hasText: 'EasyWeb' }).waitFor({ timeout: 15000 })
  const afterRestartTheme = await page.evaluate(() => document.documentElement.dataset.theme)
  if (afterRestartTheme !== 'light') throw new Error('theme choice was not restored after reload')
  await page.locator('.challenge-card').filter({ hasText: 'EasyWeb' }).click()
  await page.locator('.session-page').waitFor({ timeout: 15000 })
  await page.locator('.timeline-user').filter({ hasText: '补充：请再检查一次是否有遗漏。' }).waitFor({ timeout: 15000 })
  await page.getByRole('tab', { name: '题解' }).click()
  await page.getByText('已确认结果', { exact: false }).first().waitFor({ timeout: 15000 })
  await shot('16-after-restart-light.png')

  // Real SSE outage/recovery on the same page (no reload): go offline briefly, then send another message.
  inSimulatedOutage = true
  await page.context().setOffline(true)
  await page.waitForTimeout(1200)
  await page.locator('.live-banner').waitFor({ timeout: 8000 }).catch(() => {})
  await page.context().setOffline(false)
  await page.locator('.live-banner').waitFor({ state: 'hidden', timeout: 25000 })
  await page.waitForTimeout(500)
  inSimulatedOutage = false
  await page.locator('.composer-input').fill('离线恢复后的补充消息')
  await page.locator('.composer-input').press('Enter')
  await page.locator('.timeline-user').filter({ hasText: '离线恢复后的补充消息' }).waitFor({ timeout: 20000 })
  await page.getByText('已收到补充信息。当前会话会继续保留题目上下文', { exact: false }).last().waitFor({ timeout: 30000 })
  console.log('SSE_RECONNECT_PASS')

  console.log('UI_V2_PASS')
} finally {
  await browser.close().catch(() => {})
  await host?.close().catch(() => {})
  for (const dir of [home, rootA, rootB]) {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
  try { fs.rmSync(sampleNote, { force: true }); fs.rmSync(sampleHint, { force: true }); fs.rmSync(extraFile, { force: true }) } catch { /* ignore */ }
}

console.log('console errors:', errors.length)
for (const item of errors) console.log('ERR', item.slice(0, 500))
if (errors.length) process.exitCode = 1
