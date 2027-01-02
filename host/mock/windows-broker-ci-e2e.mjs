// Ephemeral Windows CI E2E verification for the installed CustCtfKeyBroker Windows Service.
// Uses ONLY synthetic credentials, temporary directories, and a local 127.0.0.1 TLS mock server.
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import https from 'node:https'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'

if (process.platform !== 'win32') {
  console.log('SKIP Windows Key Broker service CI E2E requires Windows')
  process.exit(0)
}

const require = createRequire(import.meta.url)
const { _electron } = require('playwright-core')

const installedDir = process.env.CUSTCTF_INSTALLED_DIR || 'C:\\Program Files\\CUSTCTF'
const electronExe = path.join(installedDir, 'CUSTCTF.exe')
const brokerExe = path.join(installedDir, 'CustCtfKeyBroker.exe')
const pfxPath = process.env.CUSTCTF_TEST_PFX || ''
const pfxPassword = process.env.CUSTCTF_TEST_PFX_PASSWORD || ''

assert.ok(fs.existsSync(electronExe), `Missing installed CUSTCTF.exe at ${electronExe}`)
assert.ok(fs.existsSync(brokerExe), `Missing installed CustCtfKeyBroker.exe at ${brokerExe}`)
assert.ok(pfxPath && fs.existsSync(pfxPath), 'Missing temporary loopback TLS PFX for HTTPS mock server')

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'cust-win-broker-ci-'))
const home = path.join(tmp, 'home')
const profile = path.join(tmp, 'profile')
const work = path.join(tmp, 'work')
fs.mkdirSync(home, { recursive: true })
fs.mkdirSync(profile, { recursive: true })
fs.mkdirSync(work, { recursive: true })

const synthKey = 'sk-win-ci-broker-synth-987654321'
let chatBehavior = 'ok'
const upstreamHits = []

const tlsServer = https.createServer(
  {
    pfx: fs.readFileSync(pfxPath),
    passphrase: pfxPassword,
  },
  async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    upstreamHits.push({ method: req.method, url: req.url, auth: req.headers.authorization || '', body: raw })
    if (req.method === 'GET' && req.url === '/v1/models') {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ data: [{ id: 'win-broker/model-1' }, { id: synthKey }] }))
      return
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      if (chatBehavior === 'echo_split_sse') {
        const half = Math.floor(synthKey.length / 2)
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: synthKey.slice(0, half) } }] })}\n\n`)
        await new Promise(r => setTimeout(r, 20))
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: synthKey.slice(half) }, finish_reason: 'stop' }], usage: { total_tokens: 12 } })}\n\n`)
        res.end('data: [DONE]\n\n')
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: 'WIN_BROKER_OK' }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 },
      }))
      return
    }
    res.writeHead(404).end('not found')
  },
)

await new Promise(resolve => tlsServer.listen(0, '127.0.0.1', resolve))
const baseURL = `https://127.0.0.1:${tlsServer.address().port}/v1`

function launchInstalledElectron() {
  const env = {
    ...process.env,
    VANGUARD_HOME: home,
    DSH_HOME: home,
    VANGUARD_PORT: '0',
    VANGUARD_SANDBOX: 'local',
  }
  for (const name of ['DEEPSEEK_API_KEY', 'ZHIPU_API_KEY', 'ELECTRON_RUN_AS_NODE', 'NODE_OPTIONS']) {
    delete env[name]
  }
  return _electron.launch({
    executablePath: electronExe,
    args: [`--user-data-dir=${profile}`],
    env,
  })
}

async function pageApi(page, route, payload) {
  return page.evaluate(
    async ({ r, p }) => {
      const opts = p !== undefined
        ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(p) }
        : { method: 'GET' }
      const res = await window.vanguardHttp.request(r, opts)
      return { status: res.status, json: await res.json() }
    },
    { r: route, p: payload },
  )
}

try {
  // 1. Verify wrong client rejection: node.exe invoking CustCtfKeyBroker.exe --client-request directly must get 403!
  const directHelper = spawnSync(
    brokerExe,
    ['--client-request'],
    {
      input: JSON.stringify({ id: 'probe1', type: 'request', method: 'status', params: {} }) + '\n',
      encoding: 'utf8',
      timeout: 8000,
    },
  )
  const helperFrame = JSON.parse(directHelper.stdout.trim().split(/\r?\n/)[0])
  assert.equal(helperFrame.ok, false)
  assert.equal(helperFrame.error.statusCode, 403)
  assert.equal(helperFrame.error.code, 'broker_client_forbidden')

  // Direct raw socket connection from node.exe to \\.\pipe\CustCtfKeyBrokerV1 must also be rejected 403!
  const rawPipeReply = await new Promise((resolve, reject) => {
    const sock = net.createConnection('\\\\.\\pipe\\CustCtfKeyBrokerV1')
    let buf = ''
    sock.setEncoding('utf8')
    sock.on('connect', () => {
      sock.write(JSON.stringify({ id: 'raw1', type: 'request', method: 'status', params: {} }) + '\n')
    })
    sock.on('data', chunk => {
      buf += chunk
      if (buf.includes('\n')) {
        sock.destroy()
        resolve(JSON.parse(buf.trim().split(/\r?\n/)[0]))
      }
    })
    sock.on('error', err => resolve({ ok: false, error: { statusCode: 403, code: err.code } }))
    setTimeout(() => { sock.destroy(); reject(new Error('raw pipe timeout')) }, 5000)
  })
  assert.equal(rawPipeReply.ok, false)
  assert.equal(rawPipeReply.error.statusCode, 403)

  // 2. First launch of installed CUSTCTF.exe: verify broker ready, enroll key once, test redaction & local consent.
  let app = await launchInstalledElectron()
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('load')
    await page.locator('.sidebar-nav-item').filter({ hasText: '模型设置' }).waitFor({ timeout: 20000 })

    const initialSettings = await pageApi(page, '/host/settings')
    assert.equal(initialSettings.status, 200)
    assert.equal(initialSettings.json.model.broker.available, true, JSON.stringify(initialSettings.json.model.broker))
    assert.equal(initialSettings.json.model.broker.isolationVerified, true)

    // Discover models through broker before saving
    const disc = await pageApi(page, '/host/settings/model/discover', {
      provider: 'openai-compatible',
      baseURL,
      apiKey: synthKey,
      confirmPreviousBaseURL: '',
      useBroker: true,
    })
    assert.equal(disc.status, 200)
    assert.equal(disc.json.ok, true)
    assert.deepEqual(disc.json.ids, ['win-broker/model-1'])

    // Enroll hosted key once
    const saved = await pageApi(page, '/host/settings/model', {
      providers: [{
        id: 'openai-compatible',
        baseURL,
        confirmPreviousBaseURL: '',
        brokerKey: synthKey,
        models: [{ id: 'win-broker/model-1', name: 'win-broker/model-1' }],
      }],
      default: { provider: 'openai-compatible', model: 'win-broker/model-1' },
    })
    assert.equal(saved.status, 200, JSON.stringify(saved.json))
    const customProv = saved.json.model.providers.find(p => p.id === 'openai-compatible')
    assert.equal(customProv.brokerManaged, true)
    assert.equal(customProv.hasBrokerKey, true)
    assert.equal(customProv.keySource, 'broker')

    const diskProviders = fs.readFileSync(path.join(home, 'providers.json'), 'utf8')
    assert.ok(!diskProviders.includes(synthKey), 'Synthetic key must never be written to providers.json')
    const parsedDisk = JSON.parse(diskProviders)
    const diskCustom = parsedDisk.providers.find(p => p.id === 'openai-compatible')
    assert.equal(diskCustom.brokerManaged, true)
    assert.equal(diskCustom.apiKey, '')
    assert.equal(diskCustom.sealedKey, undefined)

    // Authorize local execution and test connectivity + split-SSE exact key scrubbing
    const authRes = await pageApi(page, '/app/sandbox/authorize-local', { acceptHostFileAccess: true })
    assert.equal(authRes.status, 200)

    const testOk = await pageApi(page, '/host/settings/model/test', {
      provider: 'openai-compatible',
      model: 'win-broker/model-1',
    })
    assert.equal(testOk.json.ok, true)
    assert.equal(testOk.json.preview, 'WIN_BROKER_OK')
    assert.equal(upstreamHits.at(-1)?.auth, `Bearer ${synthKey}`)

    chatBehavior = 'echo_split_sse'
    const testRedacted = await pageApi(page, '/host/settings/model/test', {
      provider: 'openai-compatible',
      model: 'win-broker/model-1',
    })
    assert.equal(testRedacted.json.ok, true)
    assert.equal(testRedacted.json.preview, '<redacted>')
    assert.ok(!JSON.stringify(testRedacted.json).includes(synthKey))
    chatBehavior = 'ok'
  } finally {
    await app.close()
  }

  // 3. Restart Windows Service CustCtfKeyBroker AND relaunch CUSTCTF.exe: key must persist without re-typing!
  const restartSvc = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', 'Restart-Service -Name CustCtfKeyBroker -Force; (Get-Service CustCtfKeyBroker).Status'],
    { encoding: 'utf8', timeout: 30000 },
  )
  assert.equal(restartSvc.status, 0, restartSvc.stderr || restartSvc.stdout)
  assert.match(restartSvc.stdout, /Running/)

  app = await launchInstalledElectron()
  try {
    const page = await app.firstWindow()
    await page.waitForLoadState('load')
    await page.locator('.sidebar-nav-item').filter({ hasText: '模型设置' }).waitFor({ timeout: 20000 })

    // Local execution consent must have reset on app restart
    const sbAfterRestart = await pageApi(page, '/app/sandbox/status')
    assert.equal(sbAfterRestart.json.localAuthorized, false)

    // Hosted key must still be ready without re-entering!
    const settingsAfterRestart = await pageApi(page, '/host/settings')
    const customAfterRestart = settingsAfterRestart.json.model.providers.find(p => p.id === 'openai-compatible')
    assert.equal(customAfterRestart.hasKey, true)
    assert.equal(customAfterRestart.hasBrokerKey, true)
    assert.equal(customAfterRestart.keySource, 'broker')

    const testAfterRestart = await pageApi(page, '/host/settings/model/test', {
      provider: 'openai-compatible',
      model: 'win-broker/model-1',
    })
    assert.equal(testAfterRestart.json.ok, true)
    assert.equal(testAfterRestart.json.preview, 'WIN_BROKER_OK')

    // Re-authorize local execution explicitly on this new launch
    assert.equal((await pageApi(page, '/app/sandbox/authorize-local', { acceptHostFileAccess: true })).status, 200)

    // 4. Clear hosted key and verify immediate revocation
    const cleared = await pageApi(page, '/host/settings/model', {
      providers: [{ id: 'openai-compatible', clearBrokerKey: true }],
    })
    assert.equal(cleared.status, 200)
    const customCleared = cleared.json.model.providers.find(p => p.id === 'openai-compatible')
    assert.equal(customCleared.brokerManaged, false)
    assert.equal(customCleared.hasBrokerKey, false)
    assert.equal(customCleared.hasKey, false)

    const testAfterClear = await pageApi(page, '/host/settings/model/test', {
      provider: 'openai-compatible',
      model: 'win-broker/model-1',
    })
    assert.equal(testAfterClear.json.ok, false)
  } finally {
    await app.close()
  }

  console.log('WINDOWS_BROKER_CI_E2E_PASS')
} finally {
  tlsServer.closeAllConnections()
  tlsServer.close()
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 })
}
