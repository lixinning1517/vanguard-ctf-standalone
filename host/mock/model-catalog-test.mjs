import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright-core'
import { startHost } from '../server.mjs'
import { discoverModels, parseProviderBaseUrl } from '../model-catalog.mjs'
import { LocalLlm } from '../llm.mjs'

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
  const ids = Array.from({ length: ['short', 'partial'].includes(behavior) ? 5 : 9 }, (_, i) => ({ id: 'fixture/model-' + i }))
  res.setHeader('content-type', 'application/json')
  res.end(JSON.stringify({ has_more: behavior === 'partial', data: [...ids, ids[2], null, { id: key }, { id: ' ' }, { id: '<x>' }] }))
})
await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve))
const address = 'http://127.0.0.1:' + provider.address().port + '/custom/v1/'
let host, browser
try {
  host = await startHost({ home, port: 0 })
  const base = 'http://127.0.0.1:' + host.port
  const route = base + '/host/settings/model/discover'
  const llm = host.context.llm
  const original = address + 'original'
  llm.provider('deepseek').baseURL = original
  const before = fs.readFileSync(host.configFile, 'utf8')
  const draft = { provider: 'deepseek', baseURL: address, confirmPreviousBaseURL: original }
  const post = (body, token = host.token) => fetch(route, { method: 'POST',
    headers: { 'content-type': 'application/json', 'x-vanguard-token': token }, body: JSON.stringify(body) })
  assert.ok([401, 403].includes((await post(draft, 'wrong')).status))
  for (const body of [draft, { ...draft, apiKey: key, confirmPreviousBaseURL: 'wrong' },
    { ...draft, apiKey: key, baseURL: 'http://example.invalid' },
    { ...draft, apiKey: key, baseURL: address + '?redirect' }]) {
    assert.equal((await post(body)).status, 400)
  }
  assert.equal(requests.length, 0)
  // Even a legacy config loaded from disk must fail before invoking fetch.
  const invalid = ['http://example.invalid/v1', 'https://example.invalid/v1?', 'https://example.invalid/v1#',
    'https://example.invalid/a\\b', 'https://example.invalid/a b', 'https://user@example.invalid/v1',
    address + '?', address + '#frag', 'https://example.invalid\\evil/v1', 'https:example.invalid',
    'https://@example.invalid', 'https://example.invalid/v1\u0000path']
  const nativeFetch = globalThis.fetch
  const postProvider = (id, baseURL) => nativeFetch(base + '/host/settings/model', {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-vanguard-token': host.token },
    body: JSON.stringify({ providers: [{ id, baseURL, confirmPreviousBaseURL: original, apiKey: key }] }),
  })
  assert.equal((await postProvider('openai-compatible', '')).status, 400)
  assert.equal((await postProvider('deepseek', '  ')).status, 400)
  for (const baseURL of invalid) {
    assert.equal((await postProvider('deepseek', baseURL)).status, 400)
    assert.equal(llm.provider('deepseek').baseURL, original)
    assert.equal(fs.readFileSync(host.configFile, 'utf8'), before)
    let attempted = false
    try {
      globalThis.fetch = async () => { attempted = true; throw new Error('unexpected transport') }
      await assert.rejects(discoverModels(llm, { ...draft, baseURL, apiKey: key }), /地址|HTTPS/)
      llm.provider('deepseek').baseURL = baseURL
      assert.equal((await postProvider('deepseek', baseURL)).status, 400)
      assert.equal(fs.readFileSync(host.configFile, 'utf8'), before)
      await assert.rejects(llm.stream(llm.currentSelection(), {}).next(), /地址|HTTPS/)
      assert.equal(attempted, false)
    } finally {
      globalThis.fetch = nativeFetch
      llm.provider('deepseek').baseURL = original
    }
  }
  for (const origin of ['https://example.invalid', 'http://localhost', 'http://127.0.0.1', 'http://[::1]']) {
    assert.equal(parseProviderBaseUrl(origin + '/v1/').href, origin + '/v1/')
  }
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
  const selection = page.locator('.modal select').nth(1)
  assert.equal(await selection.inputValue(), 'fixture/model-0')
  assert.equal(await card.locator('.model-chip').count(), 9)
  assert.equal(llm.provider('deepseek').models.length, JSON.parse(before).providers[0].models.length)
  await card.getByPlaceholder('搜索模型 ID').fill('model-7')
  assert.equal(await card.locator('.model-chip').count(), 1)
  await card.locator('.model-chip').click()
  assert.equal(await selection.inputValue(), 'fixture/model-7')
  // A successful refresh must clear filters, including when the input is no longer rendered.
  behavior = 'short'
  page.once('dialog', dialog => dialog.accept())
  await lookup.click()
  await card.getByText(/已获取 5 个模型/).waitFor()
  assert.equal(await card.getByPlaceholder('搜索模型 ID').count(), 0)
  assert.equal(await card.locator('.model-chip').count(), 5)
  assert.equal(await selection.inputValue(), 'fixture/model-0')
  behavior = 'ok'
  page.once('dialog', dialog => dialog.accept())
  await lookup.click()
  await card.getByText(/已获取 9 个模型/).waitFor()
  assert.equal(await card.getByPlaceholder('搜索模型 ID').inputValue(), '')
  await card.getByText('fixture/model-7', { exact: true }).click()
  await page.setViewportSize({ width: 1024, height: 680 })
  if (process.env.VANGUARD_SHOTS) await page.screenshot({ path: path.join(process.env.VANGUARD_SHOTS, 'model-catalog.png') })
  page.once('dialog', dialog => dialog.accept())
  await save.click()
  await page.getByText('模型配置已保存，之后', { exact: false }).waitFor()
  assert.equal(await card.locator('input[type=password]').inputValue(), '')
  assert.equal(llm.currentSelection().model, 'fixture/model-7')
  assert.ok(llm.provider('deepseek').models.some(m => m.id === 'deepseek-chat'))
  // Assert actual hit targets during the notification, without waiting for automatic dismissal.
  await page.locator('.toast').first().waitFor()
  const menu = page.locator('.modal-foot')
  for (const label of ['关闭', '保存模型配置']) {
    const hit = await menu.getByRole('button', { name: label, exact: true }).evaluate(btn => {
      const r = btn.getBoundingClientRect()
      return btn.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2))
    })
    assert.ok(hit, 'Toast covered ' + label)
  }
  assert.ok(await page.locator('.toast').count())
  await menu.getByRole('button', { name: '关闭', exact: true }).click({ timeout: 1500 })
  await page.locator('.sidebar-nav-item').filter({ hasText: '模型设置' }).click()
  await lookup.click()
  await card.getByText(/已获取 9 个模型/).waitFor()
  behavior = 'denied'
  await lookup.click()
  await card.getByText(/HTTP 401/).waitFor()
  assert.equal(await card.getByText(/已获取/).count(), 0)
  assert.equal(await card.locator('.checkbox-row').count(), 0)
  assert.equal(await selection.inputValue(), 'fixture/model-7')
  await card.getByText('手动添加模型').click()
  await card.getByPlaceholder('填写模型 ID').fill('manual/item')
  await card.getByText('添加并选用').click()
  const assertManual = async () => {
    await card.getByText(/另有 1 个手动添加项/).waitFor()
    assert.equal(await card.locator('.model-chip').count(), 10)
    assert.equal(await card.getByText('manual/item', { exact: true }).count(), 1)
    assert.equal(await card.getByText('deepseek-chat', { exact: true }).count(), 0)
    assert.equal(await selection.inputValue(), 'manual/item')
  }
  behavior = 'short'
  await lookup.click()
  await card.getByText(/已获取 5 个模型/).waitFor()
  assert.equal(await card.locator('.model-chip').count(), 6)
  assert.equal(await selection.inputValue(), 'manual/item')
  behavior = 'ok'
  await lookup.click()
  await card.getByText(/已获取 9 个模型/).waitFor()
  await assertManual()
  await card.getByText('手动添加模型').click()
  await card.getByPlaceholder('填写模型 ID').fill('manual/item')
  await card.getByText('添加并选用').click()
  await card.getByText(/已获取 9 个模型/).waitFor()
  await assertManual()
  await save.click()
  await page.getByText('模型配置已保存，之后', { exact: false }).waitFor()
  assert.equal(llm.currentSelection().model, 'manual/item')
  const reloaded = new LocalLlm(home)
  assert.equal(reloaded.currentSelection().model, 'manual/item')
  assert.equal(reloaded.provider('deepseek').models.filter(m => m.id === 'fixture/model-7').length, 1)
  assert.equal(reloaded.provider('deepseek').models.filter(m => m.id === 'manual/item').length, 1)
  // Only a fresh, complete catalogue can offer opt-in cleanup. Keep other providers independent.
  behavior = 'partial'
  await lookup.click()
  await card.getByText(/仅首批/).waitFor()
  assert.equal(await card.locator('.checkbox-row').count(), 0)
  behavior = 'short'
  await lookup.click()
  await card.getByText(/保存时移除/).waitFor()
  assert.equal(await card.locator('.checkbox-row input').isChecked(), false)
  await card.getByText(/保存时移除/).click()
  assert.equal(await selection.inputValue(), 'fixture/model-0')
  assert.equal(await selection.locator('option').count(), 5)
  behavior = 'denied'
  await lookup.click()
  await card.getByText(/HTTP 401/).waitFor()
  assert.equal(await card.locator('.checkbox-row').count(), 0)
  assert.equal(await selection.locator('option').count(), 12)
  behavior = 'short'
  await lookup.click()
  await card.getByText(/保存时移除/).click()
  await save.click()
  await page.getByText('模型配置已保存，之后', { exact: false }).waitFor()
  assert.equal(llm.provider('deepseek').models.length, 5)
  const custom = page.locator('.provider-card').filter({ hasText: '自定义（OpenAI 兼容）' })
  await custom.locator('input[type=password]').fill(key)
  await custom.locator('input:not([type=password])').first().fill(address)
  behavior = 'ok'
  page.once('dialog', dialog => dialog.accept())
  await custom.getByRole('button', { name: '获取模型' }).click()
  await custom.getByText(/已获取 9 个模型/).waitFor()
  await custom.getByText('fixture/model-7', { exact: true }).click()
  behavior = 'denied'
  page.once('dialog', dialog => dialog.accept())
  await custom.getByRole('button', { name: '获取模型' }).click()
  await custom.getByText(/HTTP 401/).waitFor()
  assert.equal(await custom.locator('.model-chip').count(), 0)
  assert.equal(await selection.inputValue(), '')
  behavior = 'ok'
  page.once('dialog', dialog => dialog.accept())
  await custom.getByRole('button', { name: '获取模型' }).click()
  await custom.getByText('fixture/model-7', { exact: true }).click()
  page.once('dialog', dialog => dialog.accept())
  await save.click()
  await page.getByText('模型配置已保存，之后', { exact: false }).waitFor()
  assert.equal(llm.currentSelection().provider, 'openai-compatible')
  for (const row of requests) assert.deepEqual(row, ['GET', '/custom/v1/models', 'Bearer ' + key])
  await host.close()
  host = await startHost({ home, port: 0 })
  const saved = host.context.llm.provider('deepseek')
  assert.equal(saved.models.length, 5)
  assert.equal(saved.models.filter(m => m.id === 'fixture/model-7').length, 0)
  assert.equal(host.context.llm.provider('openai-compatible').models.length, 9)
  assert.equal(host.context.llm.currentSelection().provider, 'openai-compatible')
  assert.equal(host.context.llm.currentSelection().model, 'fixture/model-7')
  assert.equal(saved.apiKeyEnv, '')
  console.log('MODEL_CATALOG_PASS')
} finally {
  await browser?.close()
  await host?.close()
  provider.closeAllConnections()
  provider.close()
  fs.rmSync(home, { recursive: true, force: true })
}
