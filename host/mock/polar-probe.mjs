// Probe polarctf.com in a real browser and print its API traffic (no login yet).
import { createRequire } from 'node:module'
import path from 'node:path'

const require = createRequire(import.meta.url)
const { chromium } = require(process.env.PLAYWRIGHT_CORE || 'playwright-core')
const edge = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'

const browser = await chromium.launch({ executablePath: edge, headless: true })
try {
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  })
  const page = await context.newPage()
  const seen = []
  page.on('request', request => {
    const url = request.url()
    if (/\.(js|css|png|jpe?g|svg|ico|woff2?|ttf)(\?|$)/i.test(url)) return
    seen.push('REQ ' + request.method() + ' ' + url)
  })
  page.on('response', async response => {
    const url = response.url()
    if (/\.(js|css|png|jpe?g|svg|ico|woff2?|ttf)(\?|$)/i.test(url)) return
    let snippet = ''
    try {
      const type = response.headers()['content-type'] || ''
      if (type.includes('json')) snippet = ' ' + (await response.text()).slice(0, 220).replace(/\s+/g, ' ')
    } catch { /* ignore */ }
    seen.push('RES ' + response.status() + ' ' + url + snippet)
  })
  await page.goto('https://www.polarctf.com/#/page/challenges', { waitUntil: 'domcontentloaded', timeout: 60000 })
  await page.waitForTimeout(7000)
  console.log('URL:', page.url())
  console.log('TITLE:', await page.title())
  console.log('TEXT:', (await page.evaluate(() => document.body.innerText)).slice(0, 700).replace(/\n+/g, ' | '))
  console.log('--- network ---')
  for (const line of seen.slice(0, 80)) console.log(line)
  const out = path.join(process.cwd(), 'polar-probe.png')
  await page.screenshot({ path: out, fullPage: false })
  console.log('screenshot:', out)
  console.log('inputs:', await page.evaluate(() => [...document.querySelectorAll('input')].map(el => ({
    type: el.type, name: el.name, placeholder: el.placeholder, id: el.id, autocomplete: el.autocomplete,
  }))))
} finally {
  await browser.close()
}
