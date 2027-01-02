// All credentials, attachments and workspaces are synthetic. No VM or model required.
import assert from 'node:assert/strict'
import { test } from 'node:test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { Agent } from '../agent.mjs'
import { startHost } from '../server.mjs'
import { detectSandboxMode, SandboxManager } from '../sandbox.mjs'
import { toolEnvironment } from '../tool-env.mjs'

process.env.VANGUARD_SANDBOX = 'local'
process.env.DEEPSEEK_API_KEY = 'synthetic-env-987'
process.env.SYNTHETIC_TOKEN = 'synthetic-token-321'
delete process.env.ZHIPU_API_KEY

async function fixture(t) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'vg-security-'))
  const home = path.join(tmp, 'home')
  const root = path.join(tmp, 'work')
  fs.mkdirSync(home)
  fs.mkdirSync(root)
  const host = await startHost({ home, port: 0 })
  t.after(async () => {
    await host.close()
    fs.rmSync(tmp, { recursive: true, force: true })
  })
  // A failed authorization assertion must never invoke Windows setup on the test machine.
  host.context.sandbox.installWsl2Support = () => { throw new Error('Unexpected WSL setup request') }
  host.context.llm.stream = async function* () { throw new Error('Unexpected model call') }
  const base = 'http://127.0.0.1:' + host.port
  const auth = { 'X-Vanguard-Token': host.token }
  function post(route, body, headers = {}) {
    return fetch(base + route, {
      method: 'POST', body: JSON.stringify(body),
      headers: { ...auth, 'content-type': 'application/json', origin: base, ...headers },
    })
  }
  const agent = new Agent(host.context, { sessionId: 'synthetic' })
  agent.workingDir = root
  agent.stallGuidance = {}
  return { host, base, auth, post, home, root, agent, sandbox: host.context.sandbox }
}

test('P0-01 explicit backend unavailable, queue, legacy, follow-up and immediate start all fail closed', async t => {
  const unavailable = () => { throw new Error('simulated missing backend') }
  for (const mode of ['docker', 'wsl', 'typo']) assert.equal(detectSandboxMode(mode, unavailable).mode, 'blocked')
  assert.equal(detectSandboxMode('auto', unavailable).mode, 'local')
  const { host, post, root, agent, sandbox } = await fixture(t)
  assert.equal((await post('/host/workspaces/create', { name: 'Test', root })).status, 200)
  const body = { title: 'Test', category: 'Misc', description: 'Synthetic', startImmediately: false }
  const { challengeId } = await (await post('/host/challenge/create', body)).json()
  assert.ok(challengeId)
  const controller = host.context.controller
  const challenge = controller.state.challenges[challengeId]
  const marker = path.join(root, 'not-created')
  const command = 'echo synthetic > not-created'
  for (const backend of ['docker', 'wsl']) {
    sandbox.preferredMode = backend
    sandbox.info = detectSandboxMode(backend, unavailable)
    assert.throws(() => sandbox.authorizeLocal())
    assert.equal((await post('/app/sandbox/authorize-local', { acceptHostFileAccess: true })).status, 409)
    for (const route of ['/host/challenge/start', '/host/challenge/start-all',
      '/host/session/send', '/host/challenge/create', '/ctf-plugin/api/challenge/start']) {
      const res = await post(route, { ...body, challengeId, startImmediately: true, sessionId: 'test', text: 'test' })
      assert.equal(res.status, 409, route)
      assert.equal((await res.json()).code, 'sandbox_unavailable')
    }
    assert.equal(challenge.status, 'staged')
    challenge.status = 'queued'
    controller.pumpSolverQueue()
    assert.equal(challenge.status, 'queued')
    challenge.status = 'staged'
    assert.equal(Object.keys(controller.state.challenges).length, 1)
    await assert.rejects(controller.startChallengeSession(challengeId), { code: 'sandbox_unavailable' })
    assert.throws(() => agent.followup('test'), { code: 'sandbox_unavailable' })
    assert.match(await agent._executeTool('bash', { command }), /阻止/)
    assert.equal(fs.existsSync(marker), false)
    assert.equal(sandbox.sandboxStatus().mode, 'blocked')
    assert.equal(host.context.agents.list().length, 0)
  }
  // Exercise the retained development backend separately from desktop permissions.
  const guest = new SandboxManager({ forkRoot: root, preferredMode: 'local', home: host.home })
  guest.info = { mode: 'docker', image: 'synthetic' }
  guest.createMcpClientFor = () => { throw new Error('guest unavailable') }
  host.context.sandbox = guest
  let calls = 0
  host.context.mcp.callTool = async () => { calls++ }
  const sample = { absDir: root, attachments: [{ file: 'dummy.txt' }] }
  await assert.rejects(controller.runAutoTriage(sample, agent), /guest unavailable/)
  assert.equal(await controller.runAutoTriage(sample, null), null)
  assert.equal(calls, 0)
})

test('P0-02 local consent, credential guard, environment and built-in file boundaries', async t => {
  const { host, agent, root, home, post, sandbox } = await fixture(t)
  const outside = path.join(home, 'outside.txt')
  fs.writeFileSync(outside, 'synthetic-private')
  const read = process.platform === 'win32' ? 'Get-Content' : 'cat'
  const command = read + ' "' + outside + '"'
  const consent = () => post('/app/sandbox/authorize-local', { acceptHostFileAccess: true })
  assert.match(await agent._executeTool('bash', { command }), /确认风险/)
  assert.equal((await post('/host/challenge/start-all', {})).status, 403)
  assert.equal((await post('/app/sandbox/authorize-local', {})).status, 403)
  assert.throws(() => agent._mcpClient(), { code: 'local_consent_required' })
  assert.equal((await consent()).status, 200)
  const envCheck = process.platform === 'win32'
    ? 'Write-Output "ok $env:DEEPSEEK_API_KEY $env:SYNTHETIC_TOKEN"'
    : 'echo "ok $DEEPSEEK_API_KEY $SYNTHETIC_TOKEN"'
  const result = await agent._executeTool('bash', { command: envCheck })
  assert.match(result, /退出码 0\s+ok\s*$/)
  assert.deepEqual(toolEnvironment({ PATH: 'bin', API_KEY: 'fake', SECRET: 'fake', HTTP_PROXY: 'fake', BASH_ENV: 'fake' }),
    { PATH: 'bin', PYTHONIOENCODING: 'utf-8', PYTHONUTF8: '1' })
  assert.match(await agent._executeTool('read_file', { path: outside }), /超出/)
  fs.symlinkSync(home, path.join(root, 'linked'), 'junction')
  assert.match(await agent._executeTool('read_file', { path: 'linked/outside.txt' }), /链接/)
  assert.match(await agent._executeTool('write_file', { path: 'linked/new.txt', content: 'test' }), /链接/)
  assert.equal(fs.existsSync(path.join(home, 'new.txt')), false)
  assert.match(await agent._executeTool('write_file', { path: 'inside/note', content: 'ok' }), /已写入/)
  assert.equal(await agent._executeTool('read_file', { path: '/work/inside/note' }), 'ok')
  assert.equal((await post('/host/settings/model', { providers: [{ id: 'deepseek', apiKey: 'synthetic-key' }] })).status, 400)
  fs.writeFileSync(host.configFile, JSON.stringify({ providers: [{ apiKey: 'synthetic-key' }] }))
  assert.match(await agent._executeTool('bash', { command: read + ' "' + host.configFile + '"' }), /含有密钥/)
  assert.throws(() => sandbox.assertExecutionAllowed(), { code: 'local_credentials_present' })
  assert.equal((await consent()).status, 403)
})

test('P0-03 all API families require a token, loopback Host, same origin and JSON', async t => {
  const { host, post, base, auth, root, sandbox } = await fixture(t)
  const original = fs.readFileSync(host.configFile, 'utf8')
  for (const route of ['/health', '/host/overview', '/host/events', '/app/sandbox/status',
    '/ctf-plugin/api/state', '/ctf-plugin/api/events']) {
    assert.equal((await fetch(base + route)).status, 401, route)
  }
  for (const route of ['/', '/legacy', '/ui/security.js']) {
    const page = await fetch(base + route)
    assert.equal(page.status, 200)
    assert.ok(!(await page.text()).includes(host.token))
  }
  assert.equal((await fetch(base + '/host/overview', { headers: auth })).status, 200)
  const foreign = { origin: 'https://foreign.invalid', 'content-type': 'text/plain' }
  const body = { providers: [{ id: 'deepseek', baseURL: 'http://127.0.0.1:9' }], root, name: 'Test', acceptHostFileAccess: true }
  for (const route of ['/host/settings/model', '/host/workspaces/create', '/host/workspaces/delete',
    '/host/challenge/stop', '/ctf-plugin/api/challenge/start', '/app/sandbox/authorize-local', '/app/sandbox/enable-wsl']) {
    assert.equal((await post(route, body, foreign)).status, 403, route)
  }
  for (const [headers, code] of [[{ 'content-type': 'text/plain' }, 415], [{ origin: 'null' }, 403],
    [{ 'X-Vanguard-Token': '0'.repeat(64) }, 401], [{ referer: 'http://localhost:9999/' }, 403],
    [{ 'sec-fetch-site': 'cross-site' }, 403]]) {
    assert.equal((await post('/host/settings/model', body, headers)).status, code)
  }
  const status = await new Promise((resolve, reject) => {
    http.get(base + '/health', { headers: { ...auth, host: 'other.invalid:' + host.port } }, res => {
      res.resume()
      resolve(res.statusCode)
    }).on('error', reject)
  })
  assert.equal(status, 403)
  assert.equal(fs.readFileSync(host.configFile, 'utf8'), original)
  assert.equal(sandbox.localAuthorized, false)
  assert.deepEqual((await (await fetch(base + '/host/workspaces', { headers: auth })).json()).workspaces, [])
})

test('P0-03 provider change is confirmed, atomic, audited and never inherits disk or environment keys', async t => {
  const { host, post, home } = await fixture(t)
  const llm = host.context.llm
  const old = llm.provider('deepseek').baseURL
  const route = '/host/settings/model'
  assert.equal((await post(route, { limits: { sessionTokens: -1 } })).status, 400)
  assert.equal((await post(route, { limits: { timeoutSeconds: 0 } })).status, 400)
  assert.equal((await post(route, { limits: { sessionTokens: 800, workspaceTokens: 1300 } })).status, 200)
  assert.equal(JSON.parse(fs.readFileSync(host.configFile, 'utf8')).limits.workspaceTokens, 1300)
  const edit = { id: 'deepseek', baseURL: 'http://127.0.0.1:9/v1' }
  const secret = 'synthetic-disk-key'
  assert.equal((await post(route, { providers: [{ id: 'deepseek', apiKey: secret }] })).status, 200)
  const original = fs.readFileSync(host.configFile, 'utf8')
  assert.equal((await post(route, { providers: [{ id: 'zhipu', apiKey: secret }, edit] })).status, 409)
  assert.equal(llm.provider('zhipu').apiKey, '')
  assert.equal(llm.provider('deepseek').baseURL, old)
  assert.equal(fs.readFileSync(host.configFile, 'utf8'), original)
  edit.confirmPreviousBaseURL = old
  assert.equal((await post(route, { providers: [edit] })).status, 200)
  llm.reload()
  assert.equal(llm.provider('deepseek').baseURL, edit.baseURL)
  assert.equal(llm.apiKey(llm.provider('deepseek')), '')
  const audit = fs.readFileSync(path.join(home, 'logs', 'provider-changes.jsonl'), 'utf8')
  assert.ok(audit.includes('127.0.0.1:9') && !audit.includes(secret))
})

test('P2-01 default and explicit debug container arguments retain seccomp and never share names', () => {
  const manager = new SandboxManager({ forkRoot: '.', preferredMode: 'local' })
  const normal = manager.dockerRunArgs('.')
  const debug = manager.dockerRunArgs('.', { allowPtrace: true })
  assert.ok(!normal.includes('--cap-add') && !normal.includes('SYS_PTRACE'))
  assert.ok(debug.includes('SYS_PTRACE'))
  assert.notEqual(normal[normal.indexOf('--name') + 1], debug[debug.indexOf('--name') + 1])
  for (const args of [normal, debug]) {
    assert.ok(args.includes('no-new-privileges') && args.includes('--cap-drop'))
    assert.ok(!args.some(value => value.startsWith('seccomp=')))
  }
})
