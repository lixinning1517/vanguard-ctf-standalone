import { createRequire } from 'node:module'
import path from 'node:path'
import fs from 'node:fs'

const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core')
const url = process.argv[2] || 'http://127.0.0.1:17343/'
const sample = path.join(process.env.TEMP, 'vanguard-sample-attachment.txt')
if (!fs.existsSync(sample)) fs.writeFileSync(sample, 'hello attachment from ui test\n')

const browser = await chromium.launch({
  executablePath: process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: true,
})
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const errors = []
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  page.on('pageerror', error => errors.push('pageerror: ' + error.message))
  await page.goto(url, { waitUntil: 'load', timeout: 30000 })
  await page.waitForTimeout(2500)

  await page.getByRole('button', { name: '导入附件', exact: true }).click()
  await page.waitForTimeout(400)
  const modal = page.locator('.modal')
  await modal.locator('input').first().fill('附件界面测试')
  await modal.locator('input[type=file]').setInputFiles(sample)
  await modal.locator('input[type=checkbox]').uncheck()
  await modal.getByRole('button', { name: '创建题目' }).click()
  await page.waitForTimeout(2200)

  let state = await page.evaluate(async () => (await fetch('/ctf-plugin/api/state?x=1')).json())
  const created = (state.challenges || []).find(item => item.title === '附件界面测试')
  console.log('created:', JSON.stringify({ found: Boolean(created), status: created?.status, attachments: created?.attachments?.length }))
  if (!created || created.attachments.length < 1) throw new Error('created challenge/attachment not found via UI')

  const card = page.locator('.card').filter({ hasText: '附件界面测试' }).first()
  await card.getByRole('button', { name: '编辑', exact: true }).click()
  await page.waitForTimeout(400)
  const editModal = page.locator('.modal')
  await editModal.getByPlaceholder('例如 http://host:port 或 nc host port').fill('http://127.0.0.1:9999')
  await editModal.getByRole('button', { name: '保存修改' }).click()
  await page.waitForTimeout(2200)
  state = await page.evaluate(async () => (await fetch('/ctf-plugin/api/state?x=1')).json())
  const updated = (state.challenges || []).find(item => item.id === created.id)
  console.log('updated:', JSON.stringify({ remoteText: updated?.remoteText, needsRemote: updated?.needsRemote }))
  if (updated?.remoteText !== 'http://127.0.0.1:9999' || updated?.needsRemote !== true) throw new Error('remote text was not stored via UI')
  console.log('errors:', errors.length)
  for (const item of errors) console.log('ERR', item.slice(0, 300))
  if (errors.length) process.exitCode = 1
} finally {
  await browser.close()
}
