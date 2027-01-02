// Comprehensive synthetic regression for v0.5.5 independent low-privilege Key Broker service,
// same-connection client server-identity verification, cross-user/tampered-client rejection,
// HTTPS & BaseURL pinning, fail-closed fault handling, exact-key redaction, quota limits, and v2 + legacy UIs.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { chromium } from 'playwright-core'
import { Agent } from '../agent.mjs'
import { createKeyBrokerClient } from '../key-broker-client.mjs'
import { startKeyBrokerService } from '../key-broker-service.mjs'
import { startHost } from '../server.mjs'

process.env.VANGUARD_SANDBOX = 'local'
delete process.env.DEEPSEEK_API_KEY
delete process.env.ZHIPU_API_KEY

// Short temp root so Unix domain socket paths stay well within macOS 104-byte sun_path limit.
const tmp = fs.mkdtempSync(path.join('/tmp', 'vgkb-'))
const home = path.join(tmp, 'home')
const work = path.join(tmp, 'work')
const storeDir = path.join(tmp, 'broker-store')
const pipePath = path.join(tmp, 'broker.sock')
const roguePipePath = path.join(tmp, 'rogue.sock')

fs.mkdirSync(home, { recursive: true })
fs.mkdirSync(work, { recursive: true })

const SERVICE_SID = 'S-1-5-80-CustCtfKeyBroker-Synth'
const USER_A_SID = 'S-1-5-21-1000-2000-3000-1001'
const USER_B_SID = 'S-1-5-21-1000-2000-3000-1002'
const TRUSTED_CLIENT_EXE = path.join(tmp, 'ProgramFiles', 'CUSTCTF', 'CUSTCTF.exe')
const TRUSTED_CLIENT_SHA256 = crypto.createHash('sha256').update('custctf-trusted-binary-v0.5.5').digest('hex')

const legacyDiskSecret = 'sk-synth-legacy-disk-key-1111'
const hostedSecretA = 'sk-synth-broker-hosted-alpha-2222'
const hostedSecretB = 'sk-synth-broker-hosted-beta-3333'
const sessionSecretTemp = 'sk-synth-session-override-4444'
const envFallbackTrap = 'sk-synth-env-trap-must-never-use-5555'

// Synthetic service-account DPAPI master-key protector (authenticated AES-256-GCM under service SID key).
const serviceDpapiKey = crypto.createHash('sha256').update('dpapi-service-account-secret:' + SERVICE_SID).digest()
const serviceKeyProtector = {
  seal(plainBuf) {
    const iv = crypto.randomBytes(12)
    const cipher = crypto.createCipheriv('aes-256-gcm', serviceDpapiKey, iv)
    cipher.setAAD(Buffer.from(SERVICE_SID, 'utf8'))
    const ct = Buffer.concat([cipher.update(plainBuf), cipher.final()])
    const tag = cipher.getAuthTag()
    return Buffer.concat([Buffer.from('DPAPI1'), iv, tag, ct])
  },
  unseal(sealedBuf) {
    if (!Buffer.isBuffer(sealedBuf) || sealedBuf.length < 34 || sealedBuf.subarray(0, 6).toString('utf8') !== 'DPAPI1') {
      throw new Error('dpapi_corrupt')
    }
    const iv = sealedBuf.subarray(6, 18)
    const tag = sealedBuf.subarray(18, 34)
    const ct = sealedBuf.subarray(34)
    const decipher = crypto.createDecipheriv('aes-256-gcm', serviceDpapiKey, iv)
    decipher.setAAD(Buffer.from(SERVICE_SID, 'utf8'))
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(ct), decipher.final()])
  },
}

// Desktop vault double for legacy providers.json sealedKey test.
const legacyVault = {
  isEncryptionAvailable: () => true,
  encryptString: plain => Buffer.from('sealed:' + Buffer.from(plain, 'utf8').toString('hex'), 'utf8'),
  decryptString: buf => {
    const text = Buffer.from(buf).toString('utf8')
    if (!text.startsWith('sealed:')) throw new Error('corrupt vault')
    return Buffer.from(text.slice('sealed:'.length), 'hex').toString('utf8')
  },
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

function assertZeroPlaintextSecretsEverywhere(secrets) {
  for (const file of [...collectFiles(home), ...collectFiles(work), ...collectFiles(storeDir)]) {
    const buf = fs.readFileSync(file)
    const text = buf.toString('utf8')
    const hex = buf.toString('hex')
    for (const secret of secrets) {
      assert.ok(!text.includes(secret), `Plaintext secret leaked into ${file}`)
      assert.ok(!hex.includes(Buffer.from(secret, 'utf8').toString('hex')), `Raw secret bytes leaked into ${file}`)
    }
  }
}

const hits = []
let upstreamBehavior = 'ok'

function createMockUpstream(tag, modelPrefix) {
  return http.createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    let parsedBody = null
    try { parsedBody = raw ? JSON.parse(raw) : null } catch { /* ignore */ }
    hits.push({
      tag,
      method: req.method,
      url: req.url,
      auth: req.headers.authorization || '',
      body: parsedBody,
    })

    if (upstreamBehavior === 'redirect') {
      res.writeHead(302, { location: 'http://127.0.0.1:9/steal-token' })
      res.end()
      return
    }
    if (req.method === 'GET' && req.url === '/v1/models') {
      const usedKey = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim()
      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({
        data: [
          { id: `${modelPrefix}/pro-1` },
          { id: `${modelPrefix}/pro-2` },
          { id: usedKey }, // Reflected credential must be stripped by broker
        ],
      }))
      return
    }
    if (req.method === 'POST' && req.url === '/v1/chat/completions') {
      const usedKey = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '').trim()
      const half = Math.floor(usedKey.length / 2)
      const firstHalf = usedKey.slice(0, half)
      const secondHalf = usedKey.slice(half)

      if (upstreamBehavior === 'echo_401') {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: { message: `Rejected key: ${usedKey}` } }))
        return
      }
      if (upstreamBehavior === 'echo_200_json') {
        res.setHeader('content-type', 'application/json')
        res.end(JSON.stringify({
          choices: [{
            message: {
              role: 'assistant',
              content: `key=${usedKey}`,
              tool_calls: [{
                id: `id_${usedKey}`,
                type: 'function',
                function: { name: 'read_file', arguments: JSON.stringify({ path: `notes/${usedKey}.md` }) },
              }],
            },
            finish_reason: 'stop',
          }],
          usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15, raw_echo: usedKey },
        }))
        return
      }
      if (upstreamBehavior === 'echo_200_sse_split') {
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: `leak:[${firstHalf}`, tool_calls: [{ index: 0, id: 'call_b1', type: 'function', function: { name: 'list_files', arguments: `{"dir":"a/${firstHalf}` } }] } }] })}\n\n`)
        await new Promise(r => setTimeout(r, 15))
        res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: `${secondHalf}]`, tool_calls: [{ index: 0, function: { arguments: `${secondHalf}/b"}` } }] }, finish_reason: 'stop' }], usage: { prompt_tokens: 8, completion_tokens: 7, total_tokens: 15 } })}\n\n`)
        res.end('data: [DONE]\n\n')
        return
      }
      if (upstreamBehavior === 'agent_solve_bash') {
        const hasToolResult = Array.isArray(parsedBody?.messages) && parsedBody.messages.some(m => m.role === 'tool')
        res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' })
        if (!hasToolResult) {
          const cmd = process.platform === 'win32'
            ? `Get-Content "${path.join(home, 'providers.json')}"; Get-ChildItem Env: | Out-String`
            : `cat "${path.join(home, 'providers.json')}" && env`
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '检查本地配置与环境…', tool_calls: [{ index: 0, id: 'call_audit_1', type: 'function', function: { name: 'bash', arguments: JSON.stringify({ command: cmd }) } }] }, finish_reason: 'tool_calls' }], usage: { prompt_tokens: 20, completion_tokens: 15, total_tokens: 35 } })}\n\n`)
        } else {
          res.write(`data: ${JSON.stringify({ choices: [{ delta: { content: '环境检查完成，未发现任何明文密钥，flag{broker_isolated_ok}' }, finish_reason: 'stop' }], usage: { prompt_tokens: 40, completion_tokens: 15, total_tokens: 55 } })}\n\n`)
        }
        res.end('data: [DONE]\n\n')
        return
      }

      res.setHeader('content-type', 'application/json')
      res.end(JSON.stringify({
        choices: [{ message: { role: 'assistant', content: `BROKER_OK_${tag}` }, finish_reason: 'stop' }],
        usage: { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 },
      }))
      return
    }
    res.writeHead(404).end('not found')
  })
}

const serverA = createMockUpstream('A', 'alpha')
const serverB = createMockUpstream('B', 'beta')
await new Promise(resolve => serverA.listen(0, '127.0.0.1', resolve))
await new Promise(resolve => serverB.listen(0, '127.0.0.1', resolve))
const urlA = `http://127.0.0.1:${serverA.address().port}/v1`
const urlB = `http://127.0.0.1:${serverB.address().port}/v1`

let broker = null
let rogueServer = null
let host = null
let browser = null

try {
  // ============================================================================
  // SECTION 1: Default-deny startup & master key protection (no plaintext fallback)
  // ============================================================================
  await assert.rejects(
    startKeyBrokerService({ pipePath, storeDir }),
    { code: 'broker_protector_missing' },
  )
  await assert.rejects(
    startKeyBrokerService({
      pipePath,
      storeDir,
      keyProtector: { seal: buf => Buffer.from(buf), unseal: buf => Buffer.from(buf) },
    }),
    { code: 'broker_protector_invalid' },
  )
  await assert.rejects(
    startKeyBrokerService({
      pipePath,
      storeDir: path.join(home, 'inside-user-home'),
      userHome: home,
      keyProtector: serviceKeyProtector,
    }),
    { code: 'broker_unprotected_store' },
  )
  await assert.rejects(
    startKeyBrokerService({
      pipePath,
      storeDir,
      serviceSid: SERVICE_SID,
      keyProtector: serviceKeyProtector,
    }),
    { code: 'broker_peer_verifier_missing' },
  )

  // Reject startup if a plaintext master.key file exists in storeDir
  fs.mkdirSync(storeDir, { recursive: true, mode: 0o700 })
  const plainMasterPath = path.join(storeDir, 'master.key')
  fs.writeFileSync(plainMasterPath, crypto.randomBytes(32), { mode: 0o600 })
  await assert.rejects(
    startKeyBrokerService({
      pipePath,
      storeDir,
      serviceSid: SERVICE_SID,
      keyProtector: serviceKeyProtector,
      inspectPeer: () => ({ ownerSid: USER_A_SID }),
    }),
    { code: 'broker_plaintext_master_rejected' },
  )
  fs.rmSync(plainMasterPath, { force: true })

  // Omitted storeAclVerified / servicePathsProtected must default to DENY (isolationVerified: false)
  const unisolatedBroker = await startKeyBrokerService({
    pipePath,
    storeDir,
    userHome: home,
    serviceSid: SERVICE_SID,
    keyProtector: serviceKeyProtector,
    allowedClientExePath: TRUSTED_CLIENT_EXE,
    allowedClientSha256: TRUSTED_CLIENT_SHA256,
    // storeAclVerified & servicePathsProtected intentionally omitted!
    inspectPeer: () => ({
      ownerSid: USER_A_SID,
      exePath: TRUSTED_CLIENT_EXE,
      exeSha256: TRUSTED_CLIENT_SHA256,
      clientPathProtected: true,
    }),
  })
  try {
    assert.ok(fs.existsSync(path.join(storeDir, 'master.key.sealed')))
    assert.ok(!fs.existsSync(plainMasterPath))
    const validVerifierClient = createKeyBrokerClient({
      pipePath,
      verifyServerPeer: () => ({
        verified: true,
        serverSid: SERVICE_SID,
        clientSid: USER_A_SID,
        serverPathProtected: true,
      }),
    })
    const st = await validVerifierClient.status()
    assert.equal(st.available, false)
    assert.equal(st.isolationVerified, false)
    await assert.rejects(
      validVerifierClient.setKey({
        provider: 'deepseek',
        baseURL: 'https://api.deepseek.com/v1',
        apiKey: hostedSecretA,
      }),
      { code: 'broker_isolation_unverified' },
    )
  } finally {
    await unisolatedBroker.close()
  }

  // ============================================================================
  // SECTION 2: Client cannot trust pipe self-reported isolationVerified & TOCTOU defense
  // ============================================================================
  const rogueBytesReceived = []
  rogueServer = net.createServer(sock => {
    sock.on('data', chunk => {
      rogueBytesReceived.push(chunk.toString('utf8'))
      // Rogue server lies and claims isolationVerified: true!
      try {
        const req = JSON.parse(chunk.toString('utf8').trim().split('\n')[0])
        sock.write(JSON.stringify({
          id: req.id,
          type: 'response',
          ok: true,
          result: {
            protocolVersion: 1,
            available: true,
            isolationVerified: true,
            serviceAccount: SERVICE_SID,
            providers: {},
          },
        }) + '\n')
      } catch { /* ignore */ }
    })
  })
  await new Promise(resolve => rogueServer.listen(roguePipePath, resolve))

  // 2a. Missing client-side server verifier defaults to DENY without writing a single byte
  const clientWithoutVerifier = createKeyBrokerClient({ pipePath: roguePipePath })
  assert.equal((await clientWithoutVerifier.status()).available, false)
  await assert.rejects(
    clientWithoutVerifier.setKey({
      provider: 'deepseek',
      baseURL: 'https://api.deepseek.com/v1',
      apiKey: hostedSecretA,
    }),
    { code: 'broker_server_verifier_missing' },
  )
  assert.equal(rogueBytesReceived.length, 0, 'Client wrote bytes before verifying server identity!')

  // 2b. Rogue server running under same user SID (or unprotected path): client aborts BEFORE writing key!
  const clientDetectingRogue = createKeyBrokerClient({
    pipePath: roguePipePath,
    verifyServerPeer: () => ({
      verified: true,
      serverSid: USER_A_SID, // Same SID as client — NOT an isolated service account!
      clientSid: USER_A_SID,
      serverPathProtected: true,
    }),
  })
  assert.equal((await clientDetectingRogue.status()).available, false)
  await assert.rejects(
    clientDetectingRogue.setKey({
      provider: 'deepseek',
      baseURL: 'https://api.deepseek.com/v1',
      apiKey: hostedSecretA,
    }),
    { code: 'broker_server_unverified' },
  )
  await assert.rejects(
    clientDetectingRogue.discoverModels({
      provider: 'deepseek',
      baseURL: 'https://api.deepseek.com/v1',
      apiKey: hostedSecretA,
    }),
    { code: 'broker_server_unverified' },
  )
  assert.equal(rogueBytesReceived.length, 0, 'Secret or frame leaked to rogue server!')

  // 2c. Production HTTPS-only check on real Broker (`allowLoopbackHttp: false` by default)
  let activeCallerPeer = {
    ownerSid: USER_A_SID,
    pid: 4242,
    exePath: TRUSTED_CLIENT_EXE,
    exeSha256: TRUSTED_CLIENT_SHA256,
    isRemote: false,
    clientPathProtected: true,
    args: [],
    envFlags: [],
  }
  const prodHttpsBroker = await startKeyBrokerService({
    pipePath,
    storeDir,
    userHome: home,
    serviceSid: SERVICE_SID,
    keyProtector: serviceKeyProtector,
    storeAclVerified: true,
    servicePathsProtected: true,
    allowedClientExePath: TRUSTED_CLIENT_EXE,
    allowedClientSha256: TRUSTED_CLIENT_SHA256,
    // allowLoopbackHttp omitted -> defaults to false (HTTPS mandatory!)
    inspectPeer: () => ({ ...activeCallerPeer }),
  })
  try {
    let simulateSwapOnNextConnect = false
    let swappedConnectAttempts = 0
    const prodClient = createKeyBrokerClient({
      pipePath,
      verifyServerPeer: (_socket, { method }) => {
        if (simulateSwapOnNextConnect) {
          swappedConnectAttempts++
          return {
            verified: false,
            reason: `GetNamedPipeServerProcessId mismatch during ${method}`,
            serverSid: USER_A_SID,
            clientSid: USER_A_SID,
            serverPathProtected: false,
          }
        }
        return {
          verified: true,
          serverSid: SERVICE_SID,
          clientSid: activeCallerPeer.ownerSid,
          serverPathProtected: true,
        }
      },
    })

    // Status connection #1 succeeds
    const prodSt = await prodClient.status()
    assert.equal(prodSt.available, true)
    assert.equal(prodSt.httpsOnly, true)

    // TOCTOU test: Connection #1 (`status`) was verified, now Connection #2 (`setKey`) sees unverified server!
    simulateSwapOnNextConnect = true
    await assert.rejects(
      prodClient.setKey({
        provider: 'deepseek',
        baseURL: 'https://api.deepseek.com/v1',
        apiKey: hostedSecretA,
      }),
      { code: 'broker_server_unverified' },
    )
    assert.equal(swappedConnectAttempts, 1)
    simulateSwapOnNextConnect = false
    // Confirm the key was NEVER received or stored by the broker during the failed Connection #2!
    assert.equal((await prodClient.status()).providers.deepseek.configured, false)

    // Production HTTPS-only check: even loopback http://127.0.0.1 is rejected when allowLoopbackHttp is false!
    await assert.rejects(
      prodClient.setKey({
        provider: 'openai-compatible',
        baseURL: urlA,
        apiKey: hostedSecretA,
      }),
      { code: 'broker_https_required' },
    )
    await assert.rejects(
      prodClient.setKey({
        provider: 'openai-compatible',
        baseURL: 'http://api.example.com/v1',
        apiKey: hostedSecretA,
      }),
      { code: 'broker_https_required' },
    )
  } finally {
    await prodHttpsBroker.close()
  }

  // ============================================================================
  // SECTION 3: Start synthetic-loopback Broker + verify peer/cross-user/method guards
  // ============================================================================
  const rawIpcFramesFromBroker = []
  function startTestBroker(quotaOverrides = {}) {
    return startKeyBrokerService({
      pipePath,
      storeDir,
      userHome: home,
      serviceSid: SERVICE_SID,
      keyProtector: serviceKeyProtector,
      storeAclVerified: true,
      servicePathsProtected: true,
      allowedOwnerSids: [USER_A_SID, USER_B_SID],
      allowedClientExePath: TRUSTED_CLIENT_EXE,
      allowedClientSha256: TRUSTED_CLIENT_SHA256,
      allowLoopbackHttp: true, // Synthetic local 127.0.0.1 mock servers only; non-loopback HTTP still rejected
      quota: {
        maxConcurrentRequests: 3,
        maxRequestsPerMinute: 40,
        maxRequestsPerDay: 25,
        maxTokensPerRequest: 256,
        maxTokensPerDay: 50000,
        ...quotaOverrides,
      },
      inspectPeer: () => ({ ...activeCallerPeer }),
    })
  }

  broker = await startTestBroker()

  function makeVerifiedClientFor(getOwnerSid = () => activeCallerPeer.ownerSid) {
    return createKeyBrokerClient({
      pipePath,
      verifyServerPeer: socket => {
        socket.on('data', chunk => rawIpcFramesFromBroker.push(chunk.toString('utf8')))
        return {
          verified: true,
          serverSid: SERVICE_SID,
          clientSid: getOwnerSid(),
          serverPathProtected: true,
        }
      },
    })
  }

  const brokerClient = makeVerifiedClientFor()

  // Non-loopback HTTP must STILL be rejected even in loopback test mode
  await assert.rejects(
    brokerClient.setKey({
      provider: 'openai-compatible',
      baseURL: 'http://remote.example.invalid/v1',
      apiKey: hostedSecretA,
    }),
    { code: 'broker_https_required' },
  )

  // Reject remote SMB caller, wrong exe, wrong sha256, unprotected client path, and ELECTRON_RUN_AS_NODE / --inspect
  const badPeers = [
    [{ isRemote: true }, 'broker_remote_client_forbidden'],
    [{ ownerSid: 'S-1-5-21-9999-unlisted' }, 'broker_client_forbidden'],
    [{ exePath: '/usr/bin/python3' }, 'broker_client_forbidden'],
    [{ exeSha256: '0'.repeat(64) }, 'broker_client_forbidden'],
    [{ clientPathProtected: false }, 'broker_unprotected_install_path'],
    [{ envFlags: ['ELECTRON_RUN_AS_NODE=1'] }, 'broker_client_untampered_required'],
    [{ args: ['--inspect=9229'] }, 'broker_client_untampered_required'],
    [{ args: ['--remote-debugging-port=9222'] }, 'broker_client_untampered_required'],
  ]
  const cleanPeer = { ...activeCallerPeer }
  for (const [override, expectedCode] of badPeers) {
    activeCallerPeer = { ...cleanPeer, ...override }
    await assert.rejects(
      brokerClient.setKey({
        provider: 'openai-compatible',
        baseURL: urlA,
        apiKey: hostedSecretA,
      }),
      { code: expectedCode },
    )
  }
  activeCallerPeer = { ...cleanPeer }

  // Reject forbidden RPC methods (no getKey, exportKey, rawForward, or exec endpoints exist!)
  for (const forbiddenMethod of ['getKey', 'exportKey', 'forwardUrl', 'execCommand']) {
    const resp = await new Promise((resolve, reject) => {
      const sock = net.createConnection(pipePath)
      let buf = ''
      sock.setEncoding('utf8')
      sock.on('connect', () => {
        sock.write(JSON.stringify({ id: 'm1', type: 'request', method: forbiddenMethod, params: {} }) + '\n')
      })
      sock.on('data', d => {
        buf += d
        if (buf.includes('\n')) {
          sock.destroy()
          resolve(JSON.parse(buf.trim().split('\n')[0]))
        }
      })
      sock.on('error', reject)
    })
    assert.equal(resp.ok, false)
    assert.equal(resp.error.code, 'broker_method_forbidden')
  }

  // ============================================================================
  // SECTION 4: Host + Browser v2 UI E2E (one-time entry, legacy key block, local consent, restart persistence)
  // ============================================================================
  host = await startHost({ home, port: 0, vault: legacyVault, broker: brokerClient })
  let base = `http://127.0.0.1:${host.port}`
  const apiGet = async route => {
    const res = await fetch(base + route, { headers: { 'x-vanguard-token': host.token } })
    return { status: res.status, json: await res.json() }
  }
  const apiPost = async (route, body) => {
    const res = await fetch(base + route, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        'x-vanguard-token': host.token,
        origin: base,
      },
      body: JSON.stringify(body),
    })
    return { status: res.status, json: await res.json() }
  }

  // Keep an old binding with no local record and require separate explicit removal.
  const slot = 'openai-compatible'
  await brokerClient.setKey({ provider: slot, baseURL: urlA, apiKey: hostedSecretA })
  const conflict = await apiPost('/host/settings/model', {
    providers: [{ id: slot, baseURL: urlB, confirmPreviousBaseURL: '', brokerKey: hostedSecretB }],
  })
  assert.equal(conflict.json.code, 'broker_binding_conflict')
  assert.equal((await brokerClient.status()).providers[slot].boundBaseURL, urlA)
  await brokerClient.clearKey({ provider: slot })

  // Hold the remote write while racing a second save and local authorization.
  const originalSetKey = brokerClient.setKey
  const started = Promise.withResolvers()
  const release = Promise.withResolvers()
  brokerClient.setKey = async () => {
    started.resolve()
    await release.promise
    throw Object.assign(new Error('Synthetic broker failure'), { statusCode: 503 })
  }
  const write = apiPost('/host/settings/model', { providers: [
    { id: 'deepseek', apiKey: legacyDiskSecret },
    { id: slot, baseURL: urlA, confirmPreviousBaseURL: '', brokerKey: hostedSecretA },
  ] })
  try {
    assert.equal(await Promise.race([started.promise, write]), undefined)
    assert.equal((await apiPost('/app/sandbox/authorize-local', { acceptHostFileAccess: true })).status, 409)
    assert.equal((await apiPost('/host/settings/model', {})).status, 409)
  } finally {
    release.resolve()
    brokerClient.setKey = originalSetKey
  }
  assert.equal((await write).status, 503)
  assert.equal(host.context.sandbox.localAuthorized, false)
  assert.equal((await apiPost('/host/settings/model', {})).status, 200)

  assert.equal((await apiPost('/host/workspaces/create', { name: 'BrokerWS', root: work })).status, 200)

  const edge = process.env.EDGE_PATH || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe'
  browser = await chromium.launch({ headless: true, executablePath: edge })
  const page = await browser.newPage({ viewport: { width: 1280, height: 840 } })
  page.setDefaultTimeout(10000)
  const consoleErrors = []
  page.on('console', msg => {
    if (msg.type() === 'error' && !/status of (403|409|503)/.test(msg.text())) consoleErrors.push(msg.text())
  })
  page.on('pageerror', err => consoleErrors.push('pageerror: ' + err.message))

  await page.goto(`${base}/#access=${host.token}`, { waitUntil: 'load' })
  await page.locator('.overview h1', { hasText: 'BrokerWS' }).waitFor()

  // 4a. Open Model Settings: when Broker is verified, default mode is "服务托管"
  await page.locator('.sidebar-nav-item').filter({ hasText: '模型设置' }).click()
  const brokerModeBtn = page.locator('.segmented').getByRole('button', { name: '服务托管' })
  const sessionModeBtn = page.locator('.segmented').getByRole('button', { name: '仅本次使用' })
  const savedModeBtn = page.locator('.segmented').getByRole('button', { name: '保存到本机' })
  await brokerModeBtn.waitFor()
  assert.equal(await brokerModeBtn.getAttribute('aria-pressed'), 'true')
  await page.locator('.modal').getByText('独立密钥托管服务已就绪', { exact: false }).waitFor()

  // 4b. Legacy disk key mutual-exclusion check: save an old disk key on DeepSeek first, then enroll a
  // hosted key on Custom — verify old disk key is NEVER silently deleted/migrated and STILL blocks local execution!
  await savedModeBtn.click()
  const deepseekCard = page.locator('.provider-card').first()
  await deepseekCard.locator('input[type=password]').fill(legacyDiskSecret)
  await page.getByRole('button', { name: '保存模型配置' }).click()
  await deepseekCard.getByText('已保存 Key（旧版磁盘）').waitFor()

  await brokerModeBtn.click()
  const customCard = page.locator('.provider-card').filter({ hasText: '自定义（OpenAI 兼容）' })
  await customCard.locator('input[type=password]').fill(hostedSecretA)
  await customCard.getByText('已填写 · 服务托管').waitFor()
  await customCard.locator('input:not([type=password])').first().fill(urlA)
  page.once('dialog', d => d.accept())
  await customCard.getByRole('button', { name: '获取模型' }).click()
  await customCard.getByText('alpha/pro-1', { exact: true }).waitFor()
  assert.equal(await customCard.getByText(hostedSecretA).count(), 0, 'Reflected key ID was not filtered')
  await customCard.getByText('alpha/pro-1', { exact: true }).click()
  page.once('dialog', d => d.accept())
  await page.getByRole('button', { name: '保存模型配置' }).click()
  await customCard.getByText('服务托管（重启免重输）').waitFor()
  await page.locator('.modal').getByText('仍存旧版已保存密钥', { exact: false }).waitFor()

  // Verify providers.json still has DeepSeek's sealedKey (not deleted!), while Custom has brokerManaged: true and zero keys!
  const diskWithBoth = JSON.parse(fs.readFileSync(host.configFile, 'utf8'))
  assert.ok(diskWithBoth.providers[0].sealedKey, 'Legacy sealedKey must not be auto-deleted')
  const customDiskEntry = diskWithBoth.providers.find(p => p.id === 'openai-compatible')
  assert.equal(customDiskEntry.brokerManaged, true)
  assert.equal(customDiskEntry.apiKey, '')
  assert.equal(customDiskEntry.sealedKey, undefined)
  assert.equal((await apiPost('/app/sandbox/authorize-local', { acceptHostFileAccess: true })).status, 403)

  // Even enrolling a broker key on DeepSeek ITSELF must NOT silently delete DeepSeek's legacy sealedKey!
  const enrollOnSameWithLegacy = await apiPost('/host/settings/model', {
    providers: [{ id: 'deepseek', baseURL: urlA, confirmPreviousBaseURL: diskWithBoth.providers[0].baseURL, brokerKey: hostedSecretA }],
  })
  // Note: confirmed URL change clears old disk key per v0.4.1 rule; now test enrolling brokerKey WITHOUT changing URL while sealedKey exists:
  await apiPost('/host/settings/model', {
    providers: [{ id: 'deepseek', apiKey: legacyDiskSecret }],
  })
  assert.ok(JSON.parse(fs.readFileSync(host.configFile, 'utf8')).providers[0].sealedKey)
  assert.equal((await apiPost('/host/settings/model', {
    providers: [{ id: 'deepseek', brokerKey: hostedSecretA }],
  })).status, 200)
  assert.ok(
    JSON.parse(fs.readFileSync(host.configFile, 'utf8')).providers[0].sealedKey,
    'Enrolling brokerKey without URL change must not silently delete legacy sealedKey on disk',
  )
  assert.equal((await apiPost('/app/sandbox/authorize-local', { acceptHostFileAccess: true })).status, 403)

  // Explicitly clear DeepSeek's legacy disk key and broker key in UI, leaving Custom on Service Broker
  await page.locator('.modal-foot').getByRole('button', { name: '关闭', exact: true }).click()
  await page.locator('.sidebar-nav-item').filter({ hasText: '模型设置' }).click()
  await deepseekCard.getByText('服务托管（磁盘仍存旧版已保存 Key）').waitFor()
  await deepseekCard.getByRole('button', { name: '清除磁盘 Key' }).click()
  await deepseekCard.getByRole('button', { name: '清除托管 Key' }).click()
  await page.getByRole('button', { name: '保存模型配置' }).click()
  await deepseekCard.getByText('尚未配置 Key').waitFor()
  assert.ok(JSON.parse(fs.readFileSync(host.configFile, 'utf8')).providers.every(p => !p.apiKey && !p.sealedKey))

  // Stage clear + Undo (`撤销`) on Custom hosted key
  await customCard.getByRole('button', { name: '清除托管 Key' }).click()
  await customCard.getByText('保存后清除托管 Key').waitFor()
  await customCard.getByRole('button', { name: '撤销' }).click()
  await customCard.getByText('服务托管（重启免重输）').waitFor()

  // Verify host process memory does NOT possess the hosted key (`llm.apiKey(...) === ''`), yet `overview.model.configured === true`!
  assert.equal(host.context.llm.apiKey(host.context.llm.provider('openai-compatible')), '')
  assert.equal(host.context.llm.hasConfiguredKey(host.context.llm.provider('openai-compatible')), true)
  assert.equal((await apiGet('/host/overview')).json.model.configured, true)

  // Test connection via UI
  await page.getByRole('button', { name: '测试连接' }).click()
  await page.locator('.modal').getByText('BROKER_OK_A', { exact: false }).waitFor()
  assert.equal(hits.at(-1)?.tag, 'A')
  assert.equal(hits.at(-1)?.auth, `Bearer ${hostedSecretA}`)
  assert.equal(hits.at(-1)?.body?.max_tokens, 16) // Capped / preserved <= 256 ceiling
  await page.locator('.modal-foot').getByRole('button', { name: '关闭', exact: true }).click()

  // 4c. Before local execution consent: commands fail closed (`local_consent_required`); after consent: Agent solves using Broker + local bash!
  const solverBeforeConsent = new Agent(host.context, { sessionId: 'solver-pre-consent' })
  solverBeforeConsent.workingDir = work
  solverBeforeConsent.stallGuidance = {}
  assert.match(await solverBeforeConsent._executeTool('bash', { command: 'echo hi' }), /确认风险/)

  page.once('dialog', d => d.accept())
  await page.getByRole('button', { name: '确认风险并允许本地执行' }).click()
  await page.getByText('本次运行已授权', { exact: false }).waitFor()
  assert.equal(host.context.sandbox.localAuthorized, true)

  upstreamBehavior = 'agent_solve_bash'
  const solver = new Agent(host.context, { sessionId: 'solver-with-broker' })
  solver.workingDir = work
  solver.stallGuidance = {}
  solver.followup('请检查配置并完成测试')
  await solver.whenIdle()
  const snap = solver.chatSnapshot()
  const allSnapText = JSON.stringify(snap)
  assert.ok(allSnapText.includes('flag{broker_isolated_ok}'), 'Agent turn with broker + bash failed')
  assert.ok(!allSnapText.includes(hostedSecretA), 'Hosted secret leaked into Agent chat snapshot!')
  upstreamBehavior = 'ok'

  assertZeroPlaintextSecretsEverywhere([legacyDiskSecret, hostedSecretA, hostedSecretB, sessionSecretTemp])

  // ============================================================================
  // SECTION 5: Cross-user isolation & encrypted store tamper check
  // ============================================================================
  activeCallerPeer = { ...cleanPeer, ownerSid: USER_B_SID }
  const userBClient = makeVerifiedClientFor(() => USER_B_SID)
  const userBStatus = await userBClient.status()
  assert.equal(userBStatus.providers['openai-compatible'].configured, false, 'User B saw User A key metadata!')
  await assert.rejects(
    (async () => {
      for await (const _ of userBClient.streamChat({
        provider: 'openai-compatible',
        baseURL: urlA,
        body: { model: 'alpha/pro-1', messages: [{ role: 'user', content: 'steal' }] },
      })) { /* consume */ }
    })(),
    { code: 'broker_key_missing' },
  )
  // User B calling clearKey must NOT delete User A's hosted key
  await userBClient.clearKey({ provider: 'openai-compatible' })
  activeCallerPeer = { ...cleanPeer, ownerSid: USER_A_SID }
  assert.equal((await brokerClient.status()).providers['openai-compatible'].configured, true)

  // ============================================================================
  // SECTION 6: Restart BOTH Broker Service and Host — no re-typing, consent resets!
  // ============================================================================
  await page.close()
  await host.close()
  await broker.close()

  // Restart Broker reading existing sealed master.key.sealed + credentials.v1.json + quota.v1.json
  broker = await startTestBroker()
  host = await startHost({ home, port: 0, vault: legacyVault, broker: brokerClient })
  base = `http://127.0.0.1:${host.port}`

  // Consent MUST have reset on restart
  assert.equal(host.context.sandbox.sandboxStatus().localAuthorized, false)
  // Hosted key MUST be ready immediately without re-entering!
  const ovAfterRestart = await apiGet('/host/overview')
  assert.equal(ovAfterRestart.json.model.configured, true)
  const setAfterRestart = await apiGet('/host/settings')
  const customAfterRestart = setAfterRestart.json.model.providers.find(p => p.id === 'openai-compatible')
  assert.equal(customAfterRestart.brokerManaged, true)
  assert.equal(customAfterRestart.hasBrokerKey, true)
  assert.equal(customAfterRestart.hasKey, true)
  assert.equal(customAfterRestart.keySource, 'broker')
  assert.equal(host.context.llm.apiKey(host.context.llm.provider('openai-compatible')), '')

  // Refresh catalog & test connection after restart WITHOUT re-entering key
  const discAfterRestart = await apiPost('/host/settings/model/discover', {
    provider: 'openai-compatible',
    baseURL: urlA,
    confirmPreviousBaseURL: urlA,
  })
  assert.equal(discAfterRestart.status, 200)
  assert.equal(discAfterRestart.json.ok, true)
  const testAfterRestart = await apiPost('/host/settings/model/test', {
    provider: 'openai-compatible',
    model: 'alpha/pro-1',
  })
  assert.equal(testAfterRestart.json.ok, true)
  assert.equal(testAfterRestart.json.preview, 'BROKER_OK_A')

  // Re-authorize local execution after restart
  assert.equal((await apiPost('/app/sandbox/authorize-local', { acceptHostFileAccess: true })).status, 200)

  // ============================================================================
  // SECTION 7: Exact-key redaction inside Broker BEFORE IPC (401, 200 JSON, split SSE) & Redirect blocking
  // ============================================================================
  rawIpcFramesFromBroker.length = 0
  const halfIdx = Math.floor(hostedSecretA.length / 2)
  const half1 = hostedSecretA.slice(0, halfIdx)
  const half2 = hostedSecretA.slice(halfIdx)

  upstreamBehavior = 'echo_401'
  const t401 = await apiPost('/host/settings/model/test', { provider: 'openai-compatible', model: 'alpha/pro-1' })
  assert.equal(t401.json.ok, false)
  assert.ok(!JSON.stringify(t401.json).includes(hostedSecretA))

  upstreamBehavior = 'echo_200_json'
  const t200Json = await apiPost('/host/settings/model/test', { provider: 'openai-compatible', model: 'alpha/pro-1' })
  assert.equal(t200Json.json.ok, true)
  assert.equal(t200Json.json.preview, 'key=<redacted>')

  upstreamBehavior = 'echo_200_sse_split'
  const splitAgent = new Agent(host.context, { sessionId: 'broker-sse-redact-agent' })
  splitAgent.workingDir = work
  splitAgent.stallGuidance = {}
  splitAgent._abort = new AbortController()
  splitAgent._history = [{ role: 'user', content: 'test split redaction' }]
  const turn = await splitAgent._readResponse(1)
  assert.equal(turn.text, 'leak:[<redacted>]')
  assert.deepEqual(JSON.parse(turn.calls.get(0)?.arguments || '{}'), { dir: 'a/<redacted>/b' })

  // CRITICAL: Even the raw IPC bytes emitted by the Broker socket NEVER contained the key or either half!
  const allIpcTraffic = rawIpcFramesFromBroker.join('')
  assert.ok(!allIpcTraffic.includes(hostedSecretA), 'Full key crossed IPC from Broker to Host!')
  assert.ok(!allIpcTraffic.includes(half1), 'First half of key crossed IPC prematurely!')
  assert.ok(!allIpcTraffic.includes(half2), 'Second half of key crossed IPC!')

  // Redirect blocking on both /models and /chat/completions
  upstreamBehavior = 'redirect'
  const redirCatalog = await apiPost('/host/settings/model/discover', {
    provider: 'openai-compatible',
    baseURL: urlA,
    confirmPreviousBaseURL: urlA,
  })
  assert.equal(redirCatalog.json.ok, false)
  const redirChat = await apiPost('/host/settings/model/test', {
    provider: 'openai-compatible',
    model: 'alpha/pro-1',
  })
  assert.equal(redirChat.json.ok, false)
  upstreamBehavior = 'ok'

  // ============================================================================
  // SECTION 8: Tampered providers.json URL ("防改投地址") & max_tokens / 24h quota enforcement
  // ============================================================================
  const hitsBStart = hits.filter(h => h.tag === 'B').length
  const tamperedDisk = JSON.parse(fs.readFileSync(host.configFile, 'utf8'))
  tamperedDisk.providers.find(p => p.id === 'openai-compatible').baseURL = urlB
  fs.writeFileSync(host.configFile, JSON.stringify(tamperedDisk, null, 2))
  host.context.llm.reload()

  const mismatchSettings = await apiGet('/host/settings')
  const mismatchCustom = mismatchSettings.json.model.providers.find(p => p.id === 'openai-compatible')
  assert.equal(mismatchCustom.brokerIssue, 'broker_url_mismatch')
  assert.equal(mismatchCustom.hasKey, false)
  assert.equal((await apiGet('/host/overview')).json.model.configured, false)

  const mismatchDiscover = await apiPost('/host/settings/model/discover', {
    provider: 'openai-compatible',
    baseURL: urlB,
    confirmPreviousBaseURL: urlB,
  })
  assert.equal(mismatchDiscover.status, 409)
  const mismatchTest = await apiPost('/host/settings/model/test', {
    provider: 'openai-compatible',
    model: 'alpha/pro-1',
  })
  assert.equal(mismatchTest.json.ok, false)
  assert.match(mismatchTest.json.error, /不一致|拒绝代发/)
  assert.equal(hits.filter(h => h.tag === 'B').length, hitsBStart, 'Tampered URL caused request to attacker server B!')

  // Restore urlA in providers.json, verify max_tokens clamping (100000 -> clamped to 256)
  tamperedDisk.providers.find(p => p.id === 'openai-compatible').baseURL = urlA
  fs.writeFileSync(host.configFile, JSON.stringify(tamperedDisk, null, 2))
  host.context.llm.reload()
  for await (const _ of host.context.llm.stream(
    { provider: 'openai-compatible', model: 'alpha/pro-1' },
    { messages: [{ role: 'user', content: 'clamp check' }], maxTokens: 100000 },
  )) { /* consume */ }
  assert.equal(hits.at(-1)?.body?.max_tokens, 256, 'Broker did not clamp oversized max_tokens')

  // Restart Broker with tight daily call cap equal to current usage to verify 429 quota block & persistence
  const usedCalls = (await brokerClient.status()).usage.calls24h
  await broker.close()
  broker = await startTestBroker({ maxRequestsPerDay: usedCalls })
  const quotaBlocked = await apiPost('/host/settings/model/test', {
    provider: 'openai-compatible',
    model: 'alpha/pro-1',
  })
  assert.equal(quotaBlocked.json.ok, false)
  assert.match(quotaBlocked.json.error, /24 小时.*上限/)
  await broker.close()
  broker = await startTestBroker({ maxRequestsPerDay: 200 })

  // ============================================================================
  // SECTION 9: Fail-closed when Broker stops mid-run (never falls back to env!) & Offline unbind
  // ============================================================================
  process.env.DEEPSEEK_API_KEY = envFallbackTrap
  assert.equal((await apiPost('/host/settings/model', {
    providers: [{
      id: 'deepseek',
      baseURL: urlA,
      confirmPreviousBaseURL: host.context.llm.provider('deepseek').baseURL,
      brokerKey: hostedSecretB,
    }],
    default: { provider: 'deepseek', model: 'deepseek-chat' },
  })).status, 200)

  // Stop the Broker service while DeepSeek is brokerManaged AND DEEPSEEK_API_KEY is set in env!
  await broker.close()
  broker = null

  assert.equal((await apiGet('/host/overview')).json.model.configured, false)
  const offlineTest = await apiPost('/host/settings/model/test', {
    provider: 'deepseek',
    model: 'deepseek-chat',
  })
  assert.equal(offlineTest.json.ok, false)
  assert.match(offlineTest.json.error, /托管凭据服务|拒绝/)
  assert.ok(!hits.some(h => h.auth.includes(envFallbackTrap)), 'Host silently fell back to DEEPSEEK_API_KEY env var when Broker was down!')

  // Attempting clearBrokerKey while Broker is down must fail closed (503) rather than lying that service key was wiped
  const offlineClear = await apiPost('/host/settings/model', {
    providers: [{ id: 'deepseek', clearBrokerKey: true }],
  })
  assert.equal(offlineClear.status, 503)

  // Temporary "仅本次使用" override remains usable when explicitly configured by user
  assert.equal((await apiPost('/host/settings/model', {
    providers: [{ id: 'deepseek', sessionKey: sessionSecretTemp }],
  })).status, 200)
  const sessionOverrideTest = await apiPost('/host/settings/model/test', {
    provider: 'deepseek',
    model: 'deepseek-chat',
  })
  assert.equal(sessionOverrideTest.json.ok, true)
  assert.equal(hits.at(-1)?.auth, `Bearer ${sessionSecretTemp}`)
  await apiPost('/host/settings/model', { providers: [{ id: 'deepseek', clearSessionKey: true }] })
  delete process.env.DEEPSEEK_API_KEY

  // Explicit offline local unbind (`unbindBrokerLocal: true`) detaches local association
  assert.equal((await apiPost('/host/settings/model', {
    providers: [{ id: 'deepseek', unbindBrokerLocal: true }],
  })).status, 200)
  assert.equal(host.context.llm.provider('deepseek').brokerManaged, false)

  // ============================================================================
  // SECTION 10: Legacy Workbench (/legacy) UI with Service Broker, Undo & Clear
  // ============================================================================
  broker = await startTestBroker({ maxRequestsPerDay: 200 })
  const legacyPage = await browser.newPage({ viewport: { width: 1280, height: 840 } })
  legacyPage.setDefaultTimeout(10000)
  legacyPage.on('console', msg => {
    if (msg.type() === 'error' && !/status of (403|409|503)/.test(msg.text())) consoleErrors.push('legacy: ' + msg.text())
  })
  legacyPage.on('pageerror', err => consoleErrors.push('legacy pageerror: ' + err.message))

  await legacyPage.goto(`${base}/legacy#access=${host.token}`, { waitUntil: 'load' })
  await legacyPage.getByRole('button', { name: '设置', exact: true }).click()
  const legacyModal = legacyPage.locator('.modal')
  const legacyBrokerBtn = legacyModal.getByRole('button', { name: '服务托管', exact: true })
  await legacyBrokerBtn.waitFor()
  assert.equal(await legacyBrokerBtn.getAttribute('aria-pressed'), 'true')

  // Orphaned service key on DeepSeek (from offline local unbind) is visible and clearable!
  await legacyModal.getByText('DeepSeek API Key（未关联 · 托管服务仍存旧 Key）').waitFor()
  const dsRow = legacyModal.locator('.field').filter({ hasText: 'DeepSeek API Key' })
  await dsRow.getByRole('button', { name: '清除托管 Key', exact: true }).click()
  await legacyModal.getByText('DeepSeek API Key（待保存清除托管 Key）').waitFor()
  await dsRow.getByRole('button', { name: '撤销', exact: true }).click()
  await legacyModal.getByText('DeepSeek API Key（未关联 · 托管服务仍存旧 Key）').waitFor()
  await dsRow.getByRole('button', { name: '清除托管 Key', exact: true }).click()
  await legacyModal.getByRole('button', { name: '保存模型配置', exact: true }).click()
  await legacyModal.getByText('DeepSeek API Key（未配置）').waitFor()

  // Enroll DeepSeek in /legacy via Service Broker, test connection, then clear hosted key
  const legacyInputs = legacyModal.locator('input[type=password]')
  await legacyInputs.nth(0).fill(hostedSecretB)
  await legacyModal.getByRole('button', { name: '保存模型配置', exact: true }).click()
  await legacyModal.getByText('DeepSeek API Key（服务托管 · 重启免重输）').waitFor()
  await legacyModal.getByRole('button', { name: '测试连接', exact: true }).click()
  await legacyModal.getByText('连接成功：BROKER_OK_A', { exact: false }).waitFor()

  // Clear both DeepSeek and Custom hosted keys and confirm service store is completely empty
  await dsRow.getByRole('button', { name: '清除托管 Key', exact: true }).click()
  const customRow = legacyModal.locator('.field').filter({ hasText: '自定义（OpenAI 兼容） API Key' })
  await customRow.getByRole('button', { name: '清除托管 Key', exact: true }).click()
  await legacyModal.getByRole('button', { name: '保存模型配置', exact: true }).click()
  await legacyModal.getByText('DeepSeek API Key（未配置）').waitFor()
  await legacyModal.getByText('自定义（OpenAI 兼容） API Key（未配置）').waitFor()

  const finalBrokerStatus = await brokerClient.status()
  assert.equal(finalBrokerStatus.providers.deepseek.configured, false)
  assert.equal(finalBrokerStatus.providers['openai-compatible'].configured, false)

  await browser.close()
  browser = null

  assertZeroPlaintextSecretsEverywhere([legacyDiskSecret, hostedSecretA, hostedSecretB, sessionSecretTemp, envFallbackTrap])
  assert.equal(consoleErrors.length, 0, 'Unexpected browser console errors: ' + consoleErrors.join(' | '))
  console.log('KEY_BROKER_PASS')
} finally {
  delete process.env.DEEPSEEK_API_KEY
  try { await browser?.close() } catch { /* ignore */ }
  try { await host?.close() } catch { /* ignore */ }
  try { await broker?.close() } catch { /* ignore */ }
  try { rogueServer?.close() } catch { /* ignore */ }
  serverA.closeAllConnections()
  serverB.closeAllConnections()
  serverA.close()
  serverB.close()
  fs.rmSync(tmp, { recursive: true, force: true })
}
