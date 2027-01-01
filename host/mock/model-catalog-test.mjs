import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright-core'
import { startHost } from '../server.mjs'
import { discoverModels } from '../model-catalog.mjs'

process.env.VANGUARD_SANDBOX = 'local'
process.env.DEEPSEEK_API_KEY = 'fixture-original-key'
delete process.env.ZHIPU_API_KEY
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vg-catalog-'))
const key = 'fixture-catalog-key'
const requests = []
let behavior = 'ok'
const provider = http.createServer((req, res) => {
  requests.push([req.method, req.url, req.headers.authorization])
  if (behavior === 'timeout') return
  if (behavior === 'redirect') return res.writeHead(302, { location: '/secret' }).end()
  if (behavior === 'denied') return res.writeHead(401).end(key)
  if (behavior === 'html') return res.end('<html>' + key)
  if (behavior === 'oversize') return res.end('x'.repeat(2100000))
  if (behavior === 'empty') return res.end('{"data":[]}')
  if (behavior === 'short') {
    res.setHeader('content-type', 'application/json')
    return res.end(JSON.stringify({ data: Array.from({ length: 5 }, (_, i) => ({ id: 'fixture/short-' + i })) }))
  }
  const ids = Array.from({ length: 9 }, (_, i) => ({ id: 'fixture/model-' + i }))
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify({ data: [...ids, ids[2], null, { id: key }, { id: ' ' }, { id: '<x>' }] }))
})
await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve))
const address = 'http://127.0.0.1:' + provider.address().port + '/custom/v1/'
let host, browser
try {
  host = await startHost({ home, port: 0 })
  const base = 'http://127.0.0.1:' + host.port
  const route = base + '/host/settings/model/discover'
  const saveRoute = base + '/host/settings/model'
  const llm = host.context.llm
  const original = address + 'original'
  llm.provider('deepseek').baseURL = original
  const before = fs.readFileSync(host.configFile, 'utf8')
  const draft = { provider: 'deepseek', baseURL: address, confirmPreviousBaseURL: original }
  const post = (body, token = host.token) => fetch(route, { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-vanguard-token': token }, body: JSON.stringify(body) })
  const postSave = body => fetch(saveRoute, { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-vanguard-token': host.token }, body: JSON.stringify(body) })
  assert.ok([401, 403].includes((await post(draft, 'wrong')).status))
  for (const body of [draft, { ...draft, apiKey: key, confirmPreviousBaseURL: 'wrong' },
    { ...draft, apiKey: key, baseURL: 'http://example.invalid' },
    { ...draft, apiKey: key, baseURL: address + '?redirect' }]) {
    assert.equal((await post(body)).status, 400)
  }
  for (const badUrl of ['http://example.invalid/v1', address + '?', address + '#frag', 'https://example.invalid\\evil/v1']) {
    assert.equal((await postSave({ providers: [{ id: 'deepseek', baseURL: badUrl, confirmPreviousBaseURL: original, apiKey: key }] })).status, 400)
  }
  llm.provider('deepseek').baseURL = 'http://example.invalid/v1'
  await assert.rejects(async () => {
    for await (const _ of llm.stream({ provider: 'deepseek', model: 'deepseek-chat' }, { messages: [{ role: 'user', content: 'hi' }] })) { /* unreachable */ }
  }, /HTTPS/)
  llm.provider('deepseek').baseURL = original
  assert.equal(requests.length, 0)
  const valid = { ...draft, apiKey: key }
  for (behavior of ['redirect', 'denied', 'html', 'oversize', 'empty']) {
    const previous = requests.length
    const result = await (await post(valid)).json()
    assert.equal(result.ok, false)
    assert.ok(!JSON.stringify(result).includes(key))
    assert.equal(requests.length, previous + 1)
  }
  behavior = 'timeout'
  await assert.rejects(discoverModels(llm, valid, 60), /超时/)
  behavior = 'ok'
  const list = await (await post(valid)).json()
  assert.equal(list.ids.length, 9)
  assert.ok(!JSON.stringify(list).includes(key))
  assert.equal(fs.readFileSync(host.configFile, 'utf8'), before)
  assert.equal(llm.provider('deepseek').baseURL, original)
  browser = await chromium.launch({ headless: true, executablePath: process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe' })
  const page = await browser.newPage({ viewport: { width: 1160, height: 820 } })
  page.setDefaultTimeout(8000)
  await page.goto(base + '/#access=' + host.token)
  await page.locator('.sidebar-nav-item').filter({ hasText: '模型设置' }).waitFor()
  await page.route('**/host/settings', async route => {
    await new Promise(resolve => setTimeout(resolve, 350))
    await route.continue()
  })
  await page.locator('.sidebar-nav-item').filter({ hasText: '模型设置' }).click()
  await page.getByText('正在读取模型配置…').waitFor()
  assert.equal(await page.locator('.provider-card').count(), 0)
  await page.locator('.provider-card').first().waitFor()
  await page.unroute('**/host/settings')
  const card = page.locator('.provider-card').first()
  const lookup = card.getByRole('button', { name: '获取模型' })
  const save = page.getByRole('button', { name: '保存模型配置' })
  const count = requests.length
  await card.locator('input:not([type=password])').first().fill(address)
  await lookup.click()
  await card.getByText(/重新填写 API Key/).waitFor()
  await card.locator('input[type=password]').fill(key)
  await card.getByText('已填写，待保存').waitFor()
  page.once('dialog', dialog => dialog.dismiss())
  await lookup.click()
  assert.equal(requests.length, count)
  page.once('dialog', dialog => dialog.accept())
  await lookup.click()
  await card.getByText(/已获取 9 个模型/).waitFor()
  assert.equal(await card.locator('.model-chip').count(), 9)
  const selection = page.locator('.modal select').nth(1)
  assert.equal(await selection.inputValue(), 'fixture/model-0')
  assert.equal(llm.provider('deepseek').models.length, JSON.parse(before).providers[0].models.length)
  await card.getByPlaceholder('搜索模型 ID').fill('model-8')
  assert.equal(await card.locator('.model-chip').count(), 1)
  behavior = 'short'
  page.once('dialog', dialog => dialog.accept())
  await lookup.click()
  await card.getByText(/已获取 5 个模型/).waitFor()
  assert.equal(await card.locator('.model-chip').count(), 5)
  behavior = 'ok'
  page.once('dialog', dialog => dialog.accept())
  await lookup.click()
  await card.getByText(/已获取 9 个模型/).waitFor()
  await card.getByPlaceholder('搜索模型 ID').fill('model-7')
  assert.equal(await card.locator('.model-chip').count(), 1)
  await card.locator('.model-chip').click()
  assert.equal(await selection.inputValue(), 'fixture/model-7')
  await card.getByPlaceholder('搜索模型 ID').fill('')
  if (process.env.VANGUARD_SHOTS) await page.screenshot({ path: path.join(process.env.VANGUARD_SHOTS, 'model-catalog.png') })
  page.once('dialog', dialog => dialog.accept())
  await save.click()
  await page.getByText('模型配置已保存，之后', { exact: false }).waitFor()
  assert.equal(await card.locator('input[type=password]').inputValue(), '')
  assert.equal(llm.currentSelection().model, 'fixture/model-7')
  assert.ok(llm.provider('deepseek').models.some(m => m.id === 'deepseek-chat'))
  await lookup.click()
  await card.getByText(/已获取 9 个模型/).waitFor()
  behavior = 'denied'
  await lookup.click()
  await card.getByText(/HTTP 401/).waitFor()
  assert.equal(await selection.inputValue(), 'fixture/model-7')
  await card.getByText('手动添加模型').click()
  await card.getByPlaceholder('填写模型 ID').fill('manual/item')
  await card.getByText('添加并选用').click()
  behavior = 'short'
  await lookup.click()
  await card.getByText(/已获取 5 个模型/).waitFor()
  assert.equal(await card.locator('.model-chip').count(), 6)
  await page.setViewportSize({ width: 1024, height: 680 })
  await save.click()
  await page.getByText('模型配置已保存，之后', { exact: false }).waitFor()
  await page.locator('.toast').first().waitFor()
  const footerClear = await page.evaluate(() => {
    const btn = Array.from(document.querySelectorAll('.modal-foot button')).find(b => b.textContent.trim() === '关闭')
    const r = btn.getBoundingClientRect()
    return !document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest('.toast')
  })
  assert.equal(footerClear, true)
  assert.equal(llm.currentSelection().model, 'manual/item')
  for (const row of requests) assert.deepEqual(row, ['GET', '/custom/v1/models', 'Bearer ' + key])
  await host.close()
  host = await startHost({ home, port: 0 })
  const saved = host.context.llm.provider('deepseek')
  assert.equal(saved.models.filter(m => m.id === 'fixture/model-7').length, 1)
  assert.equal(host.context.llm.currentSelection().model, 'manual/item')
  assert.equal(saved.apiKeyEnv, '')
  console.log('MODEL_CATALOG_PASS')
} finally {
  await browser?.close()
  await host?.close()
  provider.closeAllConnections()
  provider.close()
  fs.rmSync(home, { recursive: true, force: true })
}
