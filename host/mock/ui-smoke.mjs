// Headless browser smoke test for the standalone workbench page.
// Usage: node host/mock/ui-smoke.mjs [url] [screenshot-path]
import { createRequire } from 'node:module'
import path from 'node:path'

const require = createRequire(import.meta.url)
const playwrightPath = process.env.PLAYWRIGHT_CORE
  || 'playwright-core'
const edge = process.env.EDGE_PATH
  || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
const url = process.argv[2] || 'http://127.0.0.1:17336/'
const out = process.argv[3] || path.join(process.cwd(), 'ui-smoke.png')

const { chromium } = require(playwrightPath)
const browser = await chromium.launch({ executablePath: edge, headless: true })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const errors = []
  page.on('console', message => { if (message.type() === 'error') errors.push(message.text()) })
  page.on('pageerror', error => errors.push('pageerror: ' + error.message))
  const target = new URL(url)
  if (process.env.VANGUARD_TEST_TOKEN && target.hostname === '127.0.0.1') {
    target.hash = 'access=' + process.env.VANGUARD_TEST_TOKEN
  }
  await page.goto(target.href, { waitUntil: 'load', timeout: 30000 })
  await page.waitForTimeout(4000)
  const text = await page.evaluate(() => document.body.innerText.slice(0, 6000))
  await page.screenshot({ path: out, fullPage: false })
  console.log('TEXT_START')
  console.log(text)
  console.log('TEXT_END')
  console.log('errors:', errors.length)
  for (const item of errors) console.log('ERR', item.slice(0, 400))
  if (!text.includes('flag{mock_import_ok}')) {
    console.error('smoke failed: solved flag not found in page text')
    process.exitCode = 1
  }
} finally {
  await browser.close()
}
