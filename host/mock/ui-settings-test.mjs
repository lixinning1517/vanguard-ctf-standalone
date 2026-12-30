import { createRequire } from 'node:module'
const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core')
const url = process.argv[2] || 'http://127.0.0.1:17336/'
const browser = await chromium.launch({
  executablePath: process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  headless: true,
})
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  await page.goto(url, { waitUntil: 'load', timeout: 30000 })
  await page.waitForTimeout(2500)
  await page.getByRole('button', { name: '设置', exact: true }).click()
  await page.waitForTimeout(1200)
  const text = await page.evaluate(() => document.body.innerText)
  const checks = {
    model: text.includes('模型配置'),
    saveModel: text.includes('保存模型配置'),
    test: text.includes('测试连接'),
    noBudget: !text.includes('单题预算'),
  }
  console.log('settings modal:', JSON.stringify(checks))
  console.log('errors:', errors.length)
  for (const item of errors) console.log('ERR', item.slice(0, 300))
  if (Object.values(checks).some(value => !value) || errors.length) process.exitCode = 1
} finally {
  await browser.close()
}
