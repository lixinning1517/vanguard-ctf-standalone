// Interactive smoke test for the standalone grid workbench.
import { createRequire } from 'node:module'

const require = createRequire(import.meta.url)
const playwrightPath = process.env.PLAYWRIGHT_CORE
  || 'playwright-core'
const edge = process.env.EDGE_PATH
  || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const url = process.argv[2] || 'http://127.0.0.1:17336/'

const { chromium } = require(playwrightPath)
const browser = await chromium.launch({ executablePath: edge, headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const errors = []
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  page.on('pageerror', error => errors.push('pageerror: ' + error.message))
  await page.goto(url, { waitUntil: 'load', timeout: 30000 })
  await page.waitForTimeout(2500)

  await page.getByRole('button', { name: '原工作台' }).click()
  await page.waitForTimeout(900)
  let text = await page.evaluate(() => document.body.innerText)
  const workbenchShown = text.includes('CTF 工作台') || text.includes('检查新题')
  console.log('original workbench drawer:', workbenchShown ? 'OK' : 'MISSING')

  await page.getByRole('button', { name: '收起原工作台' }).click()
  await page.waitForTimeout(300)

  await page.getByRole('button', { name: '导入平台' }).click()
  await page.waitForTimeout(400)
  text = await page.evaluate(() => document.body.innerText)
  console.log('import modal:', text.includes('接入平台并自动拉题') ? 'OK' : 'MISSING')
  await page.getByRole('button', { name: '取消' }).click()
  await page.waitForTimeout(300)

  const wpButtons = page.getByRole('button', { name: 'WP' })
  console.log('wp buttons:', await wpButtons.count())
  await wpButtons.first().click()
  await page.waitForTimeout(900)
  text = await page.evaluate(() => document.body.innerText)
  console.log('wp modal:', text.includes('题目描述') ? 'OK' : 'MISSING')
  await page.getByRole('button', { name: '关闭' }).last().click()
  await page.waitForTimeout(300)

  console.log('errors:', errors.length)
  for (const item of errors) console.log('ERR', item.slice(0, 300))

  if (!workbenchShown || errors.length > 0) process.exitCode = 1
} finally {
  await browser.close()
}
