// Synthetic regression for session-only in-memory keys and local execution consent guard.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright-core'
import { Agent } from '../agent.mjs'
import { createExactKeyScrubber } from '../llm.mjs'
import { startHost } from '../server.mjs'

process.env.VANGUARD_SANDBOX = 'local'
delete process.env.DEEPSEEK_API_KEY
delete process.env.ZHIPU_API_KEY

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vg-session-key-'))
const home = path.join(tmp, 'home')
const work = path.join(tmp, 'work')
fs.mkdirSync(home, { recursive: true })
fs.mkdirSync(work, { recursive: true })

const diskSecret = 'sk-synth-disk-saved-7890'
const tempSecretA = 'sk-synth-ephemeral-alpha-9012'
const tempSecretB = 'sk-synth-ephemeral-beta-3456'

// Deterministic synthetic vault double (simulates Electron safeStorage without OS keychain side effects).
const vault = {
  isEncryptionAvailable: () => true,
  encryptString: plain => Buffer.from('sealed:' + Buffer.from(plain, 'utf8').toString('hex'), 'utf8'),
  decryptString: buf => {
    const text = Buffer.from(buf).toString('utf8')
    if (!text.startsWith('sealed:')) throw new Error('corrupt vault payload')
    return Buffer.from(text.slice('sealed:'.length), 'hex').toString('utf8')
  },
}

const hits = []
let chatMode = 'ok'

function createMockProvider(tag, modelPrefix) {
  return http.createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    hits.push({ tag, method: req.method, url: req.url, auth: req.headers.authorization || '', body: raw })
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({
        data: [
          { id: `${modelPrefix}/solver-1` },
          { id: `${modelPrefix}/solver-2` },
        ],
      }))
      return
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      const usedKey = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim()
      const half = Math.floor(usedKey.length / 2)
      const firstHalf = usedKey.slice(0, half)
      const secondHalf = usedKey.slice(half)
      if (chatMode === 'echo_secret_401') {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: `Invalid key echoed by upstream: ${req.headers.authorization}` } }))
        return
      }
      if (chatMode === 'echo_secret_200_json') {
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({
          choices: [{
            message: {
              role: 'assistant',
              content: usedKey,
              tool_calls: [{
                id: `call_${usedKey}`,
                type: 'function',
                function: { name: 'read_file', arguments: JSON.stringify({ path: `dir/${usedKey}.txt` }) },
              }],
            },
            finish_reason: usedKey,
          }],
          usage: { prompt_tokens: 8, completion_tokens: 2, total_tokens: 10, trace: usedKey },
        }))
        return
      }
      if (chatMode === 'echo_secret_200_sse_halves') {
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: firstHalf } }] })}\n\n`)
        await new Promise(resolve => setTimeout(resolve, 15))
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: secondHalf }, finish_reason: 'stop' }], usage: { prompt_tokens: 6, completion_tokens: 4, total_tokens: 10, debug: usedKey } })}\n\n`)
        res.end('data: [DONE]\n\n')
        return
      }
      if (chatMode === 'echo_secret_200_sse_tool_split') {
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: `prefix ${firstHalf}`, tool_calls: [{ index: 0, id: 'call_split_1', type: 'function', function: { name: 'list_files', arguments: `{"path":"work/${firstHalf}` } }] } }] })}\n\n`)
        await new Promise(resolve => setTimeout(resolve, 15))
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: `${secondHalf} suffix`, tool_calls: [{ index: 0, function: { arguments: `${secondHalf}/sub"}` } }] }, finish_reason: `end_${usedKey}` }] })}\n\n`)
        res.end('data: [DONE]\n\n')
        return
      }
      if (chatMode === 'normal_sse_stream_and_tools') {
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
        for (const piece of ['正常分析 ', 'token=ctf_value ', 'sk-', 'normal-id ', 'flag{stream_intact} ', 's']) {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: piece } }] })}\n\n`)
        }
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_norm_s', type: 'function', function: { name: 'list_files', arguments: '{"path":"src/s' } }] } }] })}\n\n`)
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, function: { arguments: 'ubdir/item.txt"}' } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 } })}\n\n`)
        res.end('data: [DONE]\n\n')
        return
      }
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: `OK-${tag}` }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 8, completion_tokens: 2, total_tokens: 10 },
      }))
      return
    }
    res.writeHead(404).end('not found')
  })
}

function collectFiles(dir, acc = []) {
  if (!fs.existsSync(dir)) return acc
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) collectFiles(full, acc)
    else if (entry.isFile()) acc.push(full)
  }
  return acc
}

function assertNoPlaintextSecretsOnDisk(secrets) {
  for (const file of [...collectFiles(home), ...collectFiles(work)]) {
    const content = fs.readFileSync(file, 'utf8')
    for (const secret of secrets) {
      assert.ok(!content.includes(secret), `Secret leaked into ${file}`)
    }
  }
}

const serverA = createMockProvider('A', 'alpha')
const serverB = createMockProvider('B', 'beta')
await new Promise(resolve => serverA.listen(0, '127.0.0.1', resolve))
await new Promise(resolve => serverB.listen(0, '127.0.0.1', resolve))
const urlA = `http://127.0.0.1:${serverA.address().port}/v1`
const urlB = `http://127.0.0.1:${serverB.address().port}/v1`

let host = null
let browser = null

try {
  host = await startHost({ home, port: 0, vault })
  let base = `http://127.0.0.1:${host.port}`
  let authHeaders = () => ({
    'content-type': 'application/json',
    'x-vanguard-token': host.token,
    origin: base,
  })
  const apiGet = async route => {
    const res = await fetch(base + route, { headers: { 'x-vanguard-token': host.token } })
    return { status: res.status, json: await res.json() }
  }
  const apiPost = async (route, body) => {
    const res = await fetch(base + route, { method: 'POST', headers: authHeaders(), body: JSON.stringify(body) })
    return { status: res.status, json: await res.json() }
  }

  assert.equal((await apiPost('/host/workspaces/create', { name: 'SessionKeyWS', root: work })).status, 200)

  const edge = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
  browser = await chromium.launch({ headless: true, executablePath: edge })
  const page = await browser.newPage({ viewport: { width: 1280, height: 820 } })
  page.setDefaultTimeout(10000)
  const consoleErrors = []
  page.on('console', msg => {
    if (msg.type() === 'error' && !/status of 403/.test(msg.text())) consoleErrors.push(msg.text())
  })
  page.on('pageerror', err => consoleErrors.push('pageerror: ' + err.message))

  await page.goto(`${base}/#access=${host.token}`, { waitUntil: 'load' })
  await page.locator('.overview h1', { hasText: 'SessionKeyWS' }).waitFor()

  // 1. Save a persistent key on DeepSeek before local authorization: verify warning + disk block.
  await page.locator('.sidebar-nav-item').filter({ hasText: '模型设置' }).click()
  const deepseekCard = page.locator('.provider-card').first()
  await deepseekCard.waitFor()
  await deepseekCard.locator('input[type=password]').fill(diskSecret)
  await deepseekCard.getByText('已填写，待保存').waitFor()
  await page.locator('.modal').getByText('密钥写入磁盘后将无法授权本机执行', { exact: false }).waitFor()
  await page.getByRole('button', { name: '保存模型配置' }).click()
  await deepseekCard.getByText('已保存 Key').waitFor()

  const savedOnDisk = JSON.parse(fs.readFileSync(host.configFile, 'utf8'))
  assert.ok(savedOnDisk.providers[0].sealedKey, 'Expected sealedKey on disk')
  assert.equal(savedOnDisk.providers[0].apiKey, '')
  assertNoPlaintextSecretsOnDisk([diskSecret, tempSecretA, tempSecretB])

  await page.locator('.modal-foot').getByRole('button', { name: '关闭', exact: true }).click()
  await page.locator('.execution-warning').getByText('检测到本地已保存 API Key', { exact: false }).waitFor()

  // Attempt local authorization while disk key exists: must fail closed (403 local_credentials_present).
  const blockedConsent = await apiPost('/app/sandbox/authorize-local', { acceptHostFileAccess: true })
  assert.equal(blockedConsent.status, 403)
  assert.equal(blockedConsent.json.code, 'local_credentials_present')
  assert.equal(host.context.sandbox.localAuthorized, false)

  // Setting a temporary key on another provider must NOT auto-delete or bypass DeepSeek's saved disk key.
  await page.locator('.execution-warning').getByRole('button', { name: '前往模型设置' }).click()
  await page.locator('.modal').getByText('应用不会自动删除或迁移既有密钥', { exact: false }).waitFor()
  await page.locator('.segmented').getByRole('button', { name: '仅本次使用' }).click()

  const customCard = page.locator('.provider-card').filter({ hasText: '自定义（OpenAI 兼容）' })
  await customCard.locator('input[type=password]').fill(tempSecretA)
  await customCard.getByText('已填写 · 仅本次使用').waitFor()
  await customCard.locator('input:not([type=password])').first().fill(urlA)
  page.once('dialog', dialog => dialog.accept())
  await customCard.getByRole('button', { name: '获取模型' }).click()
  await customCard.getByText('alpha/solver-1', { exact: true }).waitFor()
  await customCard.getByText('alpha/solver-1', { exact: true }).click()
  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: '保存模型配置' }).click()
  await customCard.getByText('仅本次使用（内存生效）').waitFor()
  await page.locator('.modal').getByText('本地磁盘仍存在已保存密钥', { exact: false }).waitFor()

  // DeepSeek's sealedKey must still exist on disk, and local execution must still be blocked!
  const afterTempWithDisk = JSON.parse(fs.readFileSync(host.configFile, 'utf8'))
  assert.ok(afterTempWithDisk.providers[0].sealedKey, 'Saved disk key must not be auto-deleted')
  const customOnDisk = afterTempWithDisk.providers.find(p => p.id === 'openai-compatible')
  assert.equal(customOnDisk.apiKey, '')
  assert.equal(customOnDisk.sealedKey, undefined)
  assert.equal((await apiPost('/app/sandbox/authorize-local', { acceptHostFileAccess: true })).status, 403)

  // Explicitly clear DeepSeek's saved disk key, save, and then authorize local execution.
  await deepseekCard.getByRole('button', { name: '清除', exact: true }).click()
  await page.getByRole('button', { name: '保存模型配置' }).click()
  await deepseekCard.getByText('尚未配置 Key').waitFor()
  const clearedDisk = JSON.parse(fs.readFileSync(host.configFile, 'utf8'))
  assert.ok(clearedDisk.providers.every(p => !p.apiKey && !p.sealedKey))
  await page.locator('.modal-foot').getByRole('button', { name: '关闭', exact: true }).click()

  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: '确认风险并允许本地执行' }).click()
  await page.getByText('本次运行已授权', { exact: false }).waitFor()
  assert.equal(host.context.sandbox.localAuthorized, true)

  // 2. While local execution is authorized: persistent key writes are rejected, session key works & never leaks.
  assert.equal(
    (await apiPost('/host/settings/model', { providers: [{ id: 'deepseek', apiKey: 'sk-blocked-persist' }] })).status,
    400,
  )
  await page.locator('.sidebar-nav-item').filter({ hasText: '模型设置' }).click()
  assert.equal(await page.locator('.segmented').getByRole('button', { name: '保存到本机' }).isDisabled(), true)
  assert.equal(await customCard.locator('input[type=password]').inputValue(), '')

  await page.getByRole('button', { name: '测试连接' }).click()
  await page.locator('.modal').getByText('OK-A', { exact: false }).waitFor()
  assert.equal(hits.at(-1)?.tag, 'A')
  assert.equal(hits.at(-1)?.auth, `Bearer ${tempSecretA}`)

  // Upstream 401 echoing the exact secret must be scrubbed before reaching frontend or logs.
  chatMode = 'echo_secret_401'
  await page.getByRole('button', { name: '测试连接' }).click()
  await page.locator('.modal').getByText('HTTP 401', { exact: false }).waitFor()
  const modalTextOn401 = await page.locator('.modal').innerText()
  assert.ok(!modalTextOn401.includes(tempSecretA), 'Upstream echoed secret leaked to modal UI')

  // Upstream 200 non-SSE JSON echoing the exact secret in choices[0].message.content must be scrubbed.
  const halfIdx = Math.floor(tempSecretA.length / 2)
  const secretHalf1 = tempSecretA.slice(0, halfIdx)
  const secretHalf2 = tempSecretA.slice(halfIdx)
  chatMode = 'echo_secret_200_json'
  const testJsonEcho = await apiPost('/host/settings/model/test', {
    provider: 'openai-compatible',
    model: 'alpha/solver-1',
  })
  assert.equal(testJsonEcho.json.ok, true)
  assert.equal(testJsonEcho.json.preview, '<redacted>')
  assert.ok(!JSON.stringify(testJsonEcho.json).includes(tempSecretA))
  assert.ok(!JSON.stringify(testJsonEcho.json).includes(secretHalf1))
  assert.ok(!JSON.stringify(testJsonEcho.json).includes(secretHalf2))
  await page.getByRole('button', { name: '测试连接' }).click()
  await page.locator('.modal').getByText('返回「<redacted>」', { exact: false }).waitFor()
  assert.ok(!(await page.locator('.modal').innerText()).includes(tempSecretA))

  // Upstream 200 SSE splitting the exact secret across two delta.content chunks must also be scrubbed.
  chatMode = 'echo_secret_200_sse_halves'
  const testSseHalves = await apiPost('/host/settings/model/test', {
    provider: 'openai-compatible',
    model: 'alpha/solver-1',
  })
  assert.equal(testSseHalves.json.ok, true)
  assert.equal(testSseHalves.json.preview, '<redacted>')
  assert.ok(!JSON.stringify(testSseHalves.json).includes(tempSecretA))
  assert.ok(!JSON.stringify(testSseHalves.json).includes(secretHalf1))
  assert.ok(!JSON.stringify(testSseHalves.json).includes(secretHalf2))
  await page.getByRole('button', { name: '测试连接' }).click()
  await page.locator('.modal').getByText('返回「<redacted>」', { exact: false }).waitFor()
  assert.ok(!(await page.locator('.modal').innerText()).includes(secretHalf1))

  // Direct stream & Agent consumption: split tool_call arguments, usage, finish_reason, AND normal lossless streaming.
  {
    const overlapScrubber = createExactKeyScrubber('aab')
    assert.equal(overlapScrubber.push('aa') + overlapScrubber.push('ab') + overlapScrubber.flush(), 'a<redacted>')
    const selfScrubber = createExactKeyScrubber('<redacted>')
    assert.equal(selfScrubber.scrub('x <redacted> y'), 'x <redacted> y')
    const escapedScrubber = createExactKeyScrubber('sk-"quoted"\\k')
    assert.equal(
      escapedScrubber.push('{"k":"sk-\\"quo') + escapedScrubber.push('ted\\"\\\\k"}') + escapedScrubber.flush(),
      '{"k":"<redacted>"}',
    )

    chatMode = 'echo_secret_200_sse_tool_split'
    const splitEvents = []
    for await (const evt of host.context.llm.stream({ provider: 'openai-compatible', model: 'alpha/solver-1' }, {
      messages: [{ role: 'user', content: 'test' }],
    })) {
      const serialized = JSON.stringify(evt)
      assert.ok(!serialized.includes(tempSecretA), 'Full secret leaked in stream event')
      assert.ok(!serialized.includes(secretHalf1), 'First half of secret leaked prematurely in stream event')
      assert.ok(!serialized.includes(secretHalf2), 'Second half of secret leaked in stream event')
      splitEvents.push(evt)
    }
    const splitText = splitEvents.filter(e => e.type === 'text-delta').map(e => e.text).join('')
    assert.equal(splitText, 'prefix <redacted> suffix')
    const splitToolArgs = splitEvents.filter(e => e.type === 'tool-call-delta').map(e => e.arguments).join('')
    assert.deepEqual(JSON.parse(splitToolArgs), { path: 'work/<redacted>/sub' })
    const splitToolName = splitEvents.find(e => e.type === 'tool-call-delta' && e.name)?.name
    assert.equal(splitToolName, 'list_files')
    const splitFinish = splitEvents.find(e => e.type === 'finish')
    assert.equal(splitFinish?.reason?.stopReason, 'end_<redacted>')

    // Verify non-SSE tool_calls & usage fields also scrub exact key.
    chatMode = 'echo_secret_200_json'
    const jsonEvents = []
    for await (const evt of host.context.llm.stream({ provider: 'openai-compatible', model: 'alpha/solver-1' }, {
      messages: [{ role: 'user', content: 'test' }],
    })) {
      assert.ok(!JSON.stringify(evt).includes(tempSecretA))
      jsonEvents.push(evt)
    }
    assert.equal(jsonEvents.find(e => e.type === 'usage')?.usage?.trace, '<redacted>')
    assert.deepEqual(
      JSON.parse(jsonEvents.find(e => e.type === 'tool-call-delta')?.arguments || '{}'),
      { path: 'dir/<redacted>.txt' },
    )

    // Verify Agent session SSE deltas and tool accumulation never receive raw or half key, while normal stream is 100% intact.
    const liveSessionEvents = []
    const offSession = host.context.on('session/event', (_session, evt) => liveSessionEvents.push(JSON.stringify(evt)))
    try {
      chatMode = 'echo_secret_200_sse_tool_split'
      const splitAgent = new Agent(host.context, { sessionId: 'synth-split-agent' })
      splitAgent.workingDir = work
      splitAgent.stallGuidance = {}
      splitAgent._abort = new AbortController()
      splitAgent._history = [{ role: 'user', content: 'check' }]
      const splitTurn = await splitAgent._readResponse(1)
      assert.equal(splitTurn.text, 'prefix <redacted> suffix')
      assert.deepEqual(JSON.parse(splitTurn.calls.get(0)?.arguments || '{}'), { path: 'work/<redacted>/sub' })
      for (const frame of liveSessionEvents) {
        assert.ok(!frame.includes(tempSecretA) && !frame.includes(secretHalf1) && !frame.includes(secretHalf2))
      }

      chatMode = 'normal_sse_stream_and_tools'
      const normalAgent = new Agent(host.context, { sessionId: 'synth-normal-stream' })
      normalAgent.workingDir = work
      normalAgent.stallGuidance = {}
      normalAgent._abort = new AbortController()
      normalAgent._history = [{ role: 'user', content: 'hi' }]
      const modelTurn = await normalAgent._readResponse(1)
      assert.equal(modelTurn.text, '正常分析 token=ctf_value sk-normal-id flag{stream_intact} s')
      const toolCall = modelTurn.calls.get(0)
      assert.equal(toolCall?.id, 'call_norm_s')
      assert.equal(toolCall?.name, 'list_files')
      assert.deepEqual(JSON.parse(toolCall?.arguments || '{}'), { path: 'src/subdir/item.txt' })
    } finally {
      offSession()
    }
  }
  chatMode = 'ok'

  // Child process execution environment and HTTP responses must never expose the temporary key.
  const settingsResp = await apiGet('/host/settings')
  const overviewResp = await apiGet('/host/overview')
  assert.ok(!JSON.stringify(settingsResp.json).includes(tempSecretA))
  assert.ok(!JSON.stringify(overviewResp.json).includes(tempSecretA))
  const customMeta = settingsResp.json.model.providers.find(p => p.id === 'openai-compatible')
  assert.equal(customMeta.hasKey, true)
  assert.equal(customMeta.hasSessionKey, true)
  assert.equal(customMeta.hasSavedKey, false)
  assert.equal(customMeta.keySource, 'session')

  const agent = new Agent(host.context, { sessionId: 'synth-env-audit' })
  agent.workingDir = work
  agent.stallGuidance = {}
  const dumpCmd = process.platform === 'win32' ? 'Get-ChildItem Env: | Out-String' : 'env'
  const envOut = await agent._executeTool('bash', { command: dumpCmd })
  assert.ok(!envOut.includes(tempSecretA) && !envOut.includes(diskSecret), 'Temporary key leaked into child env')
  assertNoPlaintextSecretsOnDisk([diskSecret, tempSecretA, tempSecretB])

  // 3. Changing Base URL unbinds the temporary key and never forwards the old key to the new address.
  const hitsBeforeUrlB = hits.filter(h => h.tag === 'B').length
  await customCard.locator('input:not([type=password])').first().fill(urlB)
  await customCard.getByRole('button', { name: '获取模型' }).click()
  await customCard.getByText('重新填写 API Key', { exact: false }).waitFor()
  assert.equal(hits.filter(h => h.tag === 'B').length, hitsBeforeUrlB)
  assert.equal(
    (await apiPost('/host/settings/model/discover', {
      provider: 'openai-compatible',
      baseURL: urlB,
      confirmPreviousBaseURL: urlA,
    })).status,
    400,
  )
  assert.equal(hits.filter(h => h.tag === 'B').length, hitsBeforeUrlB)

  // Confirm URL change to urlB without providing a new key: old session key must be unbound.
  page.once('dialog', dialog => dialog.accept())
  await page.getByRole('button', { name: '保存模型配置' }).click()
  await customCard.getByText('尚未配置 Key').waitFor()
  assert.equal(host.context.llm.apiKey(host.context.llm.provider('openai-compatible')), '')
  const probeWithoutKey = await apiPost('/host/settings/model/test', {
    provider: 'openai-compatible',
    model: 'alpha/solver-1',
  })
  assert.equal(probeWithoutKey.json.ok, false)
  assert.match(probeWithoutKey.json.error, /未配置供应商/)
  assert.equal(hits.filter(h => h.tag === 'B').length, hitsBeforeUrlB)

  // 4. Configure fresh temporary key + manual model on urlB, test active clear, then test restart expiry.
  await customCard.locator('input[type=password]').fill(tempSecretB)
  await customCard.getByText('手动添加模型').click()
  await customCard.getByPlaceholder('填写模型 ID').fill('manual/beta-1')
  await customCard.getByText('添加并选用').click()
  await page.getByRole('button', { name: '保存模型配置' }).click()
  await customCard.getByText('仅本次使用（内存生效）').waitFor()

  await page.getByRole('button', { name: '测试连接' }).click()
  await page.locator('.modal').getByText('OK-B', { exact: false }).waitFor()
  assert.equal(hits.at(-1)?.tag, 'B')
  assert.equal(hits.at(-1)?.auth, `Bearer ${tempSecretB}`)

  // Active clear button wipes the temporary key immediately from main-process memory.
  await customCard.getByRole('button', { name: '清除本次 Key' }).click()
  await customCard.getByText('尚未配置 Key').waitFor()
  assert.equal(host.context.llm.hasSessionKey(host.context.llm.provider('openai-compatible')), false)
  const afterClearTest = await apiPost('/host/settings/model/test', {
    provider: 'openai-compatible',
    model: 'manual/beta-1',
  })
  assert.equal(afterClearTest.json.ok, false)
  assert.match(afterClearTest.json.error, /未配置供应商/)

  // Set temporary key again, then restart host: key and local consent must both expire on restart.
  await customCard.locator('input[type=password]').fill(tempSecretB)
  await page.getByRole('button', { name: '保存模型配置' }).click()
  await customCard.getByText('仅本次使用（内存生效）').waitFor()
  assert.equal(host.context.llm.hasSessionKey(host.context.llm.provider('openai-compatible')), true)

  await page.close()
  await host.close()

  host = await startHost({ home, port: 0, vault })
  base = `http://127.0.0.1:${host.port}`
  const restartedCustom = host.context.llm.provider('openai-compatible')
  assert.equal(host.context.sandbox.sandboxStatus().localAuthorized, false)
  assert.equal(restartedCustom.baseURL, urlB)
  assert.ok(restartedCustom.models.some(m => m.id === 'manual/beta-1'))
  assert.equal(host.context.llm.currentSelection().provider, 'openai-compatible')
  assert.equal(host.context.llm.currentSelection().model, 'manual/beta-1')
  assert.equal(host.context.llm.hasSessionKey(restartedCustom), false)
  assert.equal(host.context.llm.apiKey(restartedCustom), '')
  assert.equal(host.context.llm.keySource(restartedCustom), 'none')

  // 5. Legacy workbench (/legacy) regression: default save mode, session-only toggle, true source labels, clear buttons, and authorized lock.
  const legacyPage = await browser.newPage({ viewport: { width: 1280, height: 820 } })
  legacyPage.setDefaultTimeout(10000)
  legacyPage.on('console', msg => {
    if (msg.type() === 'error' && !/status of 403/.test(msg.text())) consoleErrors.push('legacy: ' + msg.text())
  })
  legacyPage.on('pageerror', err => consoleErrors.push('legacy pageerror: ' + err.message))

  await legacyPage.goto(`${base}/legacy#access=${host.token}`, { waitUntil: 'load' })
  await legacyPage.getByRole('button', { name: '设置', exact: true }).click()
  const legacyModal = legacyPage.locator('.modal')
  await legacyModal.getByText('新填密钥去向：').waitFor()

  const legacySaveModeBtn = legacyModal.getByRole('button', { name: '保存到本机', exact: true })
  const legacySessionModeBtn = legacyModal.getByRole('button', { name: '仅本次使用', exact: true })
  assert.equal(await legacySaveModeBtn.isDisabled(), false)
  assert.equal(await legacySaveModeBtn.getAttribute('aria-pressed'), 'true')
  assert.equal(await legacySessionModeBtn.getAttribute('aria-pressed'), 'false')

  const legacyInputs = legacyModal.locator('input[type=password]')
  assert.equal(await legacyInputs.nth(0).getAttribute('placeholder'), '输入 API Key（将保存到本机）')

  // Preserve original legacy persistent save capability when not locally authorized.
  await legacyInputs.nth(0).fill(diskSecret)
  await legacyModal.getByRole('button', { name: '保存模型配置', exact: true }).click()
  await legacyModal.getByText('DeepSeek API Key（已保存 Key）').waitFor()
  assert.equal(await legacyInputs.nth(0).getAttribute('placeholder'), '已保存到本机，留空保持不变')
  await legacyModal.getByText('检测到本机已保存密钥，当前无法授权本机执行', { exact: false }).waitFor()
  assert.ok(JSON.parse(fs.readFileSync(host.configFile, 'utf8')).providers[0].sealedKey)

  // Switch to session-only mode in legacy modal and configure Zhipu in memory only.
  await legacySessionModeBtn.click()
  assert.equal(await legacySessionModeBtn.getAttribute('aria-pressed'), 'true')
  assert.equal(await legacyInputs.nth(1).getAttribute('placeholder'), '输入临时 API Key（仅存内存，不写磁盘）')
  await legacyInputs.nth(1).fill(tempSecretA)
  await legacyModal.getByRole('button', { name: '保存模型配置', exact: true }).click()
  await legacyModal.getByText('智谱 API Key（仅本次使用 · 内存生效）').waitFor()
  assert.equal(await legacyInputs.nth(1).getAttribute('placeholder'), '本次运行已在内存生效，留空保持不变')
  const legacyDiskCheck = JSON.parse(fs.readFileSync(host.configFile, 'utf8'))
  const zhipuOnDisk = legacyDiskCheck.providers.find(p => p.id === 'zhipu')
  assert.equal(zhipuOnDisk.apiKey, '')
  assert.equal(zhipuOnDisk.sealedKey, undefined)

  // Active clear buttons for both session key and disk-saved key in legacy modal.
  await legacyModal.getByRole('button', { name: '清除本次 Key', exact: true }).click()
  await legacyModal.getByText('智谱 API Key（未配置）').waitFor()
  assert.equal(host.context.llm.hasSessionKey(host.context.llm.provider('zhipu')), false)

  await legacyModal.getByRole('button', { name: '清除已保存 Key', exact: true }).click()
  await legacyModal.getByText('DeepSeek API Key（未配置）').waitFor()
  assert.ok(JSON.parse(fs.readFileSync(host.configFile, 'utf8')).providers.every(p => !p.apiKey && !p.sealedKey))
  await legacyModal.getByRole('button', { name: '关闭', exact: true }).click()

  // Authorize local execution from legacy topbar, then verify persistent save mode is disabled.
  legacyPage.once('dialog', dialog => dialog.accept())
  await legacyPage.getByRole('button', { name: '确认风险并允许本地执行', exact: true }).click()
  await legacyPage.locator('.topbar').getByText('（已授权）', { exact: false }).waitFor()
  assert.equal(host.context.sandbox.localAuthorized, true)

  await legacyPage.getByRole('button', { name: '设置', exact: true }).click()
  await legacyModal.getByText('已授权本机执行：禁止将密钥写入磁盘', { exact: false }).waitFor()
  assert.equal(await legacySaveModeBtn.isDisabled(), true)
  assert.equal(await legacySessionModeBtn.getAttribute('aria-pressed'), 'true')
  await legacyInputs.nth(2).fill(tempSecretB)
  await legacyModal.getByRole('button', { name: '保存模型配置', exact: true }).click()
  await legacyModal.getByText('自定义（OpenAI 兼容） API Key（仅本次使用 · 内存生效）').waitFor()
  await legacyModal.getByRole('button', { name: '测试连接', exact: true }).click()
  await legacyModal.getByText('连接成功：OK-B', { exact: false }).waitFor()
  await legacyModal.getByRole('button', { name: '清除本次 Key', exact: true }).click()
  await legacyModal.getByText('自定义（OpenAI 兼容） API Key（未配置）').waitFor()

  await browser.close()
  browser = null

  assertNoPlaintextSecretsOnDisk([diskSecret, tempSecretA, tempSecretB])
  assert.equal(consoleErrors.length, 0, 'Unexpected browser errors: ' + consoleErrors.join(' | '))
  console.log('SESSION_KEY_PASS')
} finally {
  try { await browser?.close() } catch { /* ignore */ }
  try { await host?.close() } catch { /* ignore */ }
  serverA.closeAllConnections()
  serverB.closeAllConnections()
  serverA.close()
  serverB.close()
  fs.rmSync(tmp, { recursive: true, force: true })
}
