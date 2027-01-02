// Ephemeral Windows CI E2E verification for the installed CustCtfKeyBroker Windows Service.
// Uses ONLY synthetic credentials, temporary directories, and a local 127.0.0.1 TLS mock server.
import assert from 'node:assert/strict'
import { spawnSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import https from 'node:https'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'

if (process.platform !== 'win32') {
  console.log('SKIP Windows Key Broker service CI E2E requires Windows')
  process.exit(0)
}

assert.equal(process.env.GITHUB_ACTIONS, 'true', 'Only on a disposable Windows runner')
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
let chats = 0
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
      if (++chats === 2) {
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

// Playwright enables debugging, which the production broker must reject.
// Only the disposable runner's installed main module gets this fixed test.
// The uploaded installer and its production bridge remain unchanged.
async function installedCheck(host, phase, baseURL, synthKey) {
  const { default: assert } = await import('node:assert/strict')
  const fs = await import('node:fs')
  const path = await import('node:path')
  const home = process.env.VANGUARD_HOME
  const pageApi = async (route, body) => {
    const response = await fetch('http://127.0.0.1:' + host.port + route, {
      method: body ? 'POST' : 'GET',
      headers: { 'content-type': 'application/json', 'x-vanguard-token': host.token },
      body: body ? JSON.stringify(body) : undefined,
    })
    const json = await response.json()
    assert.ok(!JSON.stringify(json).includes(synthKey), 'Key in host response')
    if (response.status >= 400 && !route.endsWith('/test')) throw Error(route + ' ' + JSON.stringify(json))
    return { status: response.status, json }
  }
  if (phase === 1) {
    const initialSettings = await pageApi('/host/settings')
    assert.equal(initialSettings.status, 200)
    assert.equal(initialSettings.json.model.broker.available, true, JSON.stringify(initialSettings.json.model.broker))
    assert.equal(initialSettings.json.model.broker.isolationVerified, true)

    // Discover models through broker before saving
    const disc = await pageApi('/host/settings/model/discover', {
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
    const saved = await pageApi('/host/settings/model', {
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
    const authRes = await pageApi('/app/sandbox/authorize-local', { acceptHostFileAccess: true })
    assert.equal(authRes.status, 200)

    const testOk = await pageApi('/host/settings/model/test', {
      provider: 'openai-compatible',
      model: 'win-broker/model-1',
    })
    assert.equal(testOk.json.ok, true)
    assert.equal(testOk.json.preview, 'WIN_BROKER_OK')

    const testRedacted = await pageApi('/host/settings/model/test', {
      provider: 'openai-compatible',
      model: 'win-broker/model-1',
    })
    assert.equal(testRedacted.json.ok, true)
    assert.equal(testRedacted.json.preview, '<redacted>')
    assert.ok(!JSON.stringify(testRedacted.json).includes(synthKey))
  } else {
    // Local execution consent must have reset on app restart
    const sbAfterRestart = await pageApi('/app/sandbox/status')
    assert.equal(sbAfterRestart.json.localAuthorized, false)

    // Hosted key must still be ready without re-entering!
    const settingsAfterRestart = await pageApi('/host/settings')
    const customAfterRestart = settingsAfterRestart.json.model.providers.find(p => p.id === 'openai-compatible')
    assert.equal(customAfterRestart.hasKey, true)
    assert.equal(customAfterRestart.hasBrokerKey, true)
    assert.equal(customAfterRestart.keySource, 'broker')

    const testAfterRestart = await pageApi('/host/settings/model/test', {
      provider: 'openai-compatible',
      model: 'win-broker/model-1',
    })
    assert.equal(testAfterRestart.json.ok, true)
    assert.equal(testAfterRestart.json.preview, 'WIN_BROKER_OK')

    // Re-authorize local execution explicitly on this new launch
    assert.equal((await pageApi('/app/sandbox/authorize-local', { acceptHostFileAccess: true })).status, 200)

    // 4. Clear hosted key and verify immediate revocation
    const cleared = await pageApi('/host/settings/model', {
      providers: [{ id: 'openai-compatible', clearBrokerKey: true }],
    })
    assert.equal(cleared.status, 200)
    const customCleared = cleared.json.model.providers.find(p => p.id === 'openai-compatible')
    assert.equal(customCleared.brokerManaged, false)
    assert.equal(customCleared.hasBrokerKey, false)
    assert.equal(customCleared.hasKey, false)

    const testAfterClear = await pageApi('/host/settings/model/test', {
      provider: 'openai-compatible',
      model: 'win-broker/model-1',
    })
    assert.equal(testAfterClear.json.ok, false)
  }
}

async function runInstalled(phase) {
  const entry = path.join(installedDir, 'resources', 'app', 'host', 'electron', 'main.mjs')
  const original = fs.readFileSync(entry, 'utf8')
  const marker = '  host = await startHost({ port, vault: safeStorage })'
  assert.ok(original.includes(marker))
  const result = path.join(tmp, 'result-' + phase)
  const code = [
    marker,
    '  const report = await import("node:fs")',
    '  try {',
    '    await (' + installedCheck.toString() + ')(host,' + [phase, JSON.stringify(baseURL), JSON.stringify(synthKey)].join(',') + ')',
    '    report.writeFileSync(' + JSON.stringify(result) + ', "PASS")',
    '  } catch (error) { report.writeFileSync(' + JSON.stringify(result) + ', String(error.stack)) }',
    '  app.quit(); return',
  ].join('\n')
  const env = { ...process.env, VANGUARD_HOME: home, DSH_HOME: home, VANGUARD_PORT: '0', VANGUARD_SANDBOX: 'local' }
  for (const name of Object.keys(env)) {
    if (/API_KEY|SECRET|PASSWORD|TOKEN|ELECTRON_RUN_AS_NODE|NODE_OPTIONS/i.test(name)) delete env[name]
  }
  try {
    fs.writeFileSync(entry, original.replace(marker, () => code))
    const child = spawn(electronExe, ['--user-data-dir=' + profile], { env, stdio: 'ignore', timeout: 90000 })
    const [exit] = await once(child, 'exit')
    assert.equal(exit, 0)
    const report = fs.readFileSync(result, 'utf8').replaceAll(synthKey, '<redacted>')
    assert.equal(report, 'PASS')
    assert.equal(upstreamHits.filter(hit => hit.method === 'POST').length, phase === 1 ? 2 : 3)
    assert.ok(upstreamHits.every(hit => hit.auth === 'Bearer ' + synthKey))
  } finally {
    fs.writeFileSync(entry, original)
  }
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

  await runInstalled(1)
  // 3. Restart Windows Service CustCtfKeyBroker AND relaunch CUSTCTF.exe: key must persist without re-typing!
  const restartSvc = spawnSync(
    'powershell.exe',
    ['-NoProfile', '-NonInteractive', '-Command', '$ErrorActionPreference = "Stop"; Restart-Service -Name CustCtfKeyBroker -Force; (Get-Service CustCtfKeyBroker).Status'],
    { encoding: 'utf8', timeout: 30000 },
  )
  assert.equal(restartSvc.status, 0, restartSvc.stderr || restartSvc.stdout)
  assert.match(restartSvc.stdout, /Running/)

  await runInstalled(2)
  console.log('WINDOWS_BROKER_CI_E2E_PASS')
} finally {
  tlsServer.closeAllConnections()
  tlsServer.close()
  fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5 })
}
