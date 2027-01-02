// 0.3.1 boundary regression test (no real LLM, local fallback backend):
// - auto-triage unpacks a payload, refreshes routing/stallGuidance, and emits
//   concrete first-tool hints for the extracted file
// - web_fetch is hidden/rejected for offline static challenges and hard-blocks
//   search engines (including redirects) for solver sessions
// - per-challenge runtime is released after the solved finalization queue
//   drains, and on pause/freeze/delete
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startHost } from '../server.mjs'
import { Agent } from '../agent.mjs'

process.env.VANGUARD_SANDBOX = 'local'

function assert(condition, message) {
  if (!condition) throw new Error(message)
}

function crc32(buf) {
  let c = 0xffffffff
  for (const b of buf) {
    c ^= b
    for (let k = 0; k < 8; k += 1) c = (c >>> 1) ^ (0xedb88320 & -(c & 1))
  }
  return (c ^ 0xffffffff) >>> 0
}

function makeZip(files) {
  const parts = []
  const central = []
  let offset = 0
  for (const [name, content] of files) {
    const nameBuf = Buffer.from(name, 'utf8')
    const data = Buffer.isBuffer(content) ? content : Buffer.from(String(content), 'utf8')
    const crc = crc32(data)
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50, 0)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(0, 6)
    local.writeUInt16LE(0, 8)
    local.writeUInt16LE(0, 10)
    local.writeUInt16LE(0, 12)
    local.writeUInt32LE(crc, 14)
    local.writeUInt32LE(data.length, 18)
    local.writeUInt32LE(data.length, 22)
    local.writeUInt16LE(nameBuf.length, 26)
    local.writeUInt16LE(0, 28)
    parts.push(local, nameBuf, data)
    const entry = Buffer.alloc(46)
    entry.writeUInt32LE(0x02014b50, 0)
    entry.writeUInt16LE(20, 4)
    entry.writeUInt16LE(20, 6)
    entry.writeUInt16LE(0, 8)
    entry.writeUInt16LE(0, 10)
    entry.writeUInt16LE(0, 12)
    entry.writeUInt16LE(0, 14)
    entry.writeUInt32LE(crc, 16)
    entry.writeUInt32LE(data.length, 20)
    entry.writeUInt32LE(data.length, 24)
    entry.writeUInt16LE(nameBuf.length, 28)
    entry.writeUInt16LE(0, 30)
    entry.writeUInt16LE(0, 32)
    entry.writeUInt16LE(0, 34)
    entry.writeUInt16LE(0, 36)
    entry.writeUInt32LE(0, 38)
    entry.writeUInt32LE(offset, 42)
    central.push(entry, nameBuf)
    offset += 30 + nameBuf.length + data.length
  }
  const centralBuf = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0)
  end.writeUInt16LE(0, 4)
  end.writeUInt16LE(0, 6)
  end.writeUInt16LE(files.length, 8)
  end.writeUInt16LE(files.length, 10)
  end.writeUInt32LE(centralBuf.length, 12)
  end.writeUInt32LE(offset, 16)
  end.writeUInt16LE(0, 20)
  return Buffer.concat([...parts, centralBuf, end])
}

function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms))
}

const stamp = Date.now()
const home = path.join(os.tmpdir(), 'vanguard-lifecycle-' + stamp)
const root = path.join(os.tmpdir(), 'vanguard-lifecycle-ws-' + stamp)
fs.mkdirSync(home, { recursive: true })

const disposeEvents = []
const sandboxDisposeEvents = []
const originalAgentDispose = Agent.prototype.dispose
Agent.prototype.dispose = function patchedDispose(...args) {
  disposeEvents.push({ id: this.id, status: this.status || '', running: Boolean(this._running) })
  return originalAgentDispose.apply(this, args)
}

let host = null
let originalSandboxDispose = null
try {
  host = await startHost({ home, port: 0 })
  host.context.sandbox.authorizeLocal()
  const base = 'http://127.0.0.1:' + host.port
  async function call(pathname, options = {}) {
    const response = await fetch(base + pathname, {
      method: options.method || 'GET',
      headers: { 'x-vanguard-token': host.token, 'content-type': 'application/json' },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    })
    return await response.json()
  }

  const controller = host.context.controller
  const sandbox = host.context.sandbox
  originalSandboxDispose = sandbox.disposeChallenge
  sandbox.disposeChallenge = (challengeRoot) => {
    sandboxDisposeEvents.push(String(challengeRoot || ''))
    return originalSandboxDispose?.call(sandbox, challengeRoot)
  }

  // Fake model: report a synthetic flag on the first call. The follow-up
  // finalization turn (and the turn after the report) only return text.
  let reportAttempted = false
  const promptPayloads = []
  host.context.llm.stream = async function* (_selection, payload) {
    // Agent passes its live history array; snapshot the fields we assert on
    // before later turns mutate the array.
    const userMessages = Array.isArray(payload.messages) ? payload.messages.filter(m => m.role === 'user') : []
    promptPayloads.push({
      system: String(payload.system || ''),
      lastUser: String(userMessages.at(-1)?.content || ''),
    })
    if (!reportAttempted) {
      reportAttempted = true
      yield {
        type: 'tool-call-delta',
        index: 0,
        id: 'call_report_flag_031',
        name: 'ctf_report_flag',
        arguments: JSON.stringify({ flag: 'flag{synthetic_031_patch}', evidence: 'synthetic regression test' }),
      }
      yield { type: 'usage', usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } }
      yield { type: 'finish', reason: { kind: 'completed' } }
      return
    }
    yield { type: 'text-delta', text: '收尾完成。' }
    yield { type: 'usage', usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } }
    yield { type: 'finish', reason: { kind: 'completed' } }
  }

  const ws = await call('/host/workspaces/create', { method: 'POST', body: { name: 'LifecycleTest', root } })
  assert(ws.ok, 'workspace create failed: ' + JSON.stringify(ws))

  // A ZIP containing one PE-looking payload. The initial route only sees
  // bundle.zip; after unpacking, routing should switch to the PE rule.
  const payload = makeZip([
    ['shell.exe', Buffer.concat([Buffer.from('MZ'), Buffer.alloc(1024, 0x90)])],
    ['notes.txt', 'synthetic payload notes\n'],
  ])
  const created = await call('/host/challenge/create', {
    method: 'POST',
    body: {
      title: 'PayloadRoute',
      category: 'Re',
      description: 'Synthetic archive with an extracted executable payload.',
      needsRemote: true,
      attachments: [{ name: 'bundle.zip', dataBase64: payload.toString('base64') }],
      startImmediately: true,
    },
  })
  assert(created.challengeId, 'challenge create failed: ' + JSON.stringify(created))
  const challengeId = created.challengeId

  let challenge = null
  let stateChallenge = null
  let verified = false
  for (let i = 0; i < 300; i += 1) {
    await sleep(100)
    const ov = await call('/host/overview')
    challenge = ov.state.challenges.find(item => item.id === challengeId)
    stateChallenge = controller.state.challenges[challengeId]
    if (!stateChallenge) continue
    if (!verified && stateChallenge.status === 'candidate' && !challenge?.solverRunning) {
      assert(stateChallenge.candidateFlag === 'flag{synthetic_031_patch}', 'local candidate missing')
      const result = await call('/ctf-plugin/api/challenge/verify', { method: 'POST', body: { challengeId, verdict: 'correct' } })
      assert(result.ok, 'synthetic manual confirmation failed')
      verified = true
      continue
    }
    if (stateChallenge.status !== 'solved') continue
    if (challenge?.solverRunning) continue
    if (!Array.isArray(stateChallenge.autoTriage?.unpackedFiles)) continue
    const solverId = stateChallenge.solverSessionId
    const solvedDisposed = disposeEvents.some(event => event.id === solverId)
    const solvedSandbox = sandboxDisposeEvents.some(dir => path.resolve(dir).toLowerCase() === path.resolve(stateChallenge.absDir).toLowerCase())
    if (solvedDisposed && solvedSandbox) break
  }
  assert(stateChallenge?.autoTriage?.triage?.ok === true, 'triage_file should succeed')
  assert(stateChallenge.autoTriage.unpack?.ok === true, 'unpack_archive should succeed: ' + JSON.stringify(stateChallenge.autoTriage.unpack))
  assert(verified && stateChallenge.status === 'solved' && stateChallenge.submissionStatus === 'user_confirmed',
    'local result must require manual confirmation, got ' + stateChallenge.status)

  // --- automatic unpack payload collection + route/hint refresh ---------------
  const unpacked = stateChallenge.autoTriage.unpackedFiles
  assert(Array.isArray(unpacked) && unpacked.length === 2, 'unpackedFiles should contain both extracted files: ' + JSON.stringify(unpacked))
  assert(unpacked.some(file => file.path === '分析/unpack/shell.exe' && file.name === 'shell.exe'), 'shell.exe path not collected: ' + JSON.stringify(unpacked))
  assert(unpacked.some(file => file.path === '分析/unpack/notes.txt' && file.name === 'notes.txt'), 'notes.txt path not collected: ' + JSON.stringify(unpacked))
  assert(stateChallenge.routing.archetypeId === 're_windows_pe', 'routing was not refreshed to the PE rule: ' + JSON.stringify(stateChallenge.routing))
  assert(stateChallenge.routing.references[0] === 'reverse.md', 'refreshed routing references wrong: ' + JSON.stringify(stateChallenge.routing.references))
  const solverId = stateChallenge.solverSessionId
  const solverAgent = host.context.agents.get(solverId)
  assert(solverAgent?.stallGuidance?.primaryReference === 'reverse.md', 'stallGuidance.primaryReference was not refreshed: ' + JSON.stringify(solverAgent?.stallGuidance))

  const firstPayload = promptPayloads[0] || {}
  const firstPrompt = String(firstPayload.lastUser || '')
  assert(firstPrompt.includes('解压产物'), 'initial prompt missing the unpacked file list')
  assert(firstPrompt.includes('分析/unpack/shell.exe'), 'initial prompt missing the extracted payload path')
  assert(firstPrompt.includes('vanguard_ctf_bin_analyze({ "action": "bininfo", "file": "分析/unpack/shell.exe" })'),
    'first-tool hint did not point at the extracted binary: ' + firstPrompt.slice(0, 500))

  // Type-specific hints and fallback to the original attachment.
  const dummy = {
    attachments: [{ file: 'bundle.zip' }],
    absDir: stateChallenge.absDir,
    autoTriage: {
      unpackedFiles: [
        { name: 'shell.exe', path: '分析/unpack/shell.exe' },
        { name: 'capture.pcap', path: '分析/unpack/capture.pcap' },
        { name: 'picture.png', path: '分析/unpack/picture.png' },
        { name: 'voice.wav', path: '分析/unpack/voice.wav' },
        { name: 'nested.zip', path: '分析/unpack/nested.zip' },
      ],
    },
  }
  const hint = (tool, ch = dummy) => controller._firstToolCallHint(tool, ch)
  assert(hint('vanguard_ctf_bin_analyze').includes('"file": "分析/unpack/shell.exe"'), 'binary hint did not select the exe: ' + hint('vanguard_ctf_bin_analyze'))
  assert(hint('vanguard_ctf_misc_pcap_analyze').includes('"file": "分析/unpack/capture.pcap"'), 'pcap hint did not select the pcap')
  assert(hint('vanguard_ctf_misc_png_inspect').includes('"file": "分析/unpack/picture.png"'), 'PNG hint did not select the image')
  assert(hint('vanguard_ctf_misc_image_deep').includes('"file": "分析/unpack/picture.png"'), 'image-deep hint did not select the image')
  assert(hint('vanguard_ctf_misc_audio_analyze').includes('"file": "分析/unpack/voice.wav"'), 'audio hint did not select the wav')
  assert(hint('vanguard_ctf_misc_zip_attack').includes('"file": "分析/unpack/nested.zip"'), 'archive hint did not select the nested zip')
  assert(hint('vanguard_ctf_ai_model_forensics').includes('"file": "附件/bundle.zip"'), 'missing payload type should fall back to the original attachment')

  // _collectUnpackedFiles caps at 8 even when more files exist.
  const capRoot = path.join(root, 'CTF', 'Misc', 'CapCase')
  const capDir = path.join(capRoot, '分析', 'unpack')
  fs.mkdirSync(capDir, { recursive: true })
  for (let i = 0; i < 12; i += 1) fs.writeFileSync(path.join(capDir, `file${String(i).padStart(2, '0')}.txt`), 'x')
  const capped = controller._collectUnpackedFiles({ absDir: capRoot }, 8)
  assert(capped.length === 8, 'unpacked file collection should cap at 8, got ' + capped.length)

  // --- web_fetch policy (solver role) ---------------------------------------
  assert(solverAgent._isSolverRole(), 'expected a solver-role agent for web_fetch checks')
  assert(solverAgent._allowNetwork(), 'this challenge should allow network by default')
  const originalFetch = globalThis.fetch
  const fetchCalls = []
  globalThis.fetch = async (input, init) => {
    const url = String(input)
    fetchCalls.push({ url, redirect: init?.redirect, method: init?.method })
    if (url.includes('redirector.example')) {
      return new Response(null, { status: 302, headers: { location: 'https://www.baidu.com/s?wd=redirected' } })
    }
    return new Response('fake web body', { status: 200, headers: { 'content-type': 'text/plain' } })
  }
  try {
    const blockedUrls = [
      'https://www.google.com/search?q=writeup',
      'https://www.google.com.hk/search?q=writeup',
      'https://cn.bing.com/search?q=writeup',
      'https://www.baidu.com/s?wd=writeup',
      'https://duckduckgo.com/?q=writeup',
      'https://www.sogou.com/web?query=writeup',
      'https://yandex.com/search/?text=writeup',
      'https://search.yahoo.com/search?p=writeup',
    ]
    for (const url of blockedUrls) {
      const result = await solverAgent._executeTool('web_fetch', { url }, '{}')
      assert(result.startsWith('工具执行失败：') && result.includes('公平竞赛策略') && result.includes('搜索引擎'), 'search engine was not blocked (' + url + '): ' + result.slice(0, 200))
    }
    assert(fetchCalls.length === 0, 'blocked search engine URLs must not issue network requests: ' + JSON.stringify(fetchCalls))

    const redirected = await solverAgent._executeTool('web_fetch', { url: 'https://redirector.example/go' }, '{}')
    assert(redirected.includes('公平竞赛策略') && redirected.includes('baidu'), 'redirect to a search engine was not blocked: ' + redirected.slice(0, 200))
    assert(fetchCalls.length === 1 && fetchCalls[0].redirect === 'manual', 'redirect chain was followed instead of being inspected: ' + JSON.stringify(fetchCalls))

    const allowed = await solverAgent._executeTool('web_fetch', { url: 'https://example.com/doc' }, '{}')
    assert(allowed.startsWith('HTTP 200') && allowed.includes('fake web body'), 'allowed URL failed: ' + allowed.slice(0, 200))
    const lookalike = await solverAgent._executeTool('web_fetch', { url: 'https://google.com.evil.example/' }, '{}')
    assert(lookalike.startsWith('HTTP 200'), 'lookalike domain was over-blocked: ' + lookalike.slice(0, 200))

    const beforeOffline = fetchCalls.length
    solverAgent.setChallengeNetworkPolicy(false)
    const offlineSpecs = solverAgent._toolSpecs().map(spec => spec.function.name)
    assert(!offlineSpecs.includes('web_fetch'), 'web_fetch must be removed from solver tool specs while offline')
    const offlineResult = await solverAgent._executeTool('web_fetch', { url: 'https://example.com/doc' }, '{}')
    assert(offlineResult.startsWith('工具执行失败：') && offlineResult.includes('离线静态题'), 'offline web_fetch was not rejected: ' + offlineResult.slice(0, 200))
    assert(fetchCalls.length === beforeOffline, 'offline web_fetch must not issue network requests')
    solverAgent.setChallengeNetworkPolicy(null)
    const onlineSpecs = solverAgent._toolSpecs().map(spec => spec.function.name)
    assert(onlineSpecs.includes('web_fetch'), 'web_fetch should return to the tool specs when network is allowed')
  } finally {
    globalThis.fetch = originalFetch
  }

  // --- runtime release lifecycle --------------------------------------------
  assert(disposeEvents.some(event => event.id === solverId), 'solved finalization did not dispose the solver agent')
  assert(sandboxDisposeEvents.some(dir => path.resolve(dir).toLowerCase() === path.resolve(stateChallenge.absDir).toLowerCase()), 'solved finalization did not dispose the challenge sandbox')
  const solvedAgentDisposes = disposeEvents.filter(event => event.id === solverId)
  assert(solvedAgentDisposes.every(event => !event.running && event.status === 'idle'),
    'solved cleanup must run only after the agent becomes idle: ' + JSON.stringify(solvedAgentDisposes))

  const absDir = stateChallenge.absDir
  const count = () => ({
    agent: disposeEvents.filter(event => event.id === solverId).length,
    sandbox: sandboxDisposeEvents.filter(dir => path.resolve(dir).toLowerCase() === path.resolve(absDir).toLowerCase()).length,
  })

  const beforePause = count()
  await call('/host/challenge/stop', { method: 'POST', body: { challengeId, mode: 'pause' } })
  const afterPause = count()
  assert(afterPause.agent > beforePause.agent && afterPause.sandbox > beforePause.sandbox, 'pause did not release the challenge runtime: ' + JSON.stringify({ beforePause, afterPause }))

  const beforeFreeze = count()
  // The standalone host update whitelist does not expose excludeFromAuto (the
  // legacy workbench does), so exercise the controller hook directly.
  controller.updateChallenge(challengeId, { excludeFromAuto: true })
  assert(controller.state.challenges[challengeId].excludeFromAuto === true, 'freeze flag was not stored')
  for (let i = 0; i < 20; i += 1) {
    const current = count()
    if (current.agent > beforeFreeze.agent && current.sandbox > beforeFreeze.sandbox) break
    await sleep(50)
  }
  const afterFreeze = count()
  assert(afterFreeze.agent > beforeFreeze.agent && afterFreeze.sandbox > beforeFreeze.sandbox, 'freeze did not release the challenge runtime: ' + JSON.stringify({ beforeFreeze, afterFreeze }))

  const beforeArchive = count()
  const archiveResponse = await call('/host/challenge/archive', { method: 'POST', body: { challengeId, archived: true } })
  assert(archiveResponse.ok && archiveResponse.archived === true, 'archive failed: ' + JSON.stringify(archiveResponse))
  for (let i = 0; i < 20; i += 1) {
    const current = count()
    if (current.agent > beforeArchive.agent && current.sandbox > beforeArchive.sandbox) break
    await sleep(50)
  }
  const afterArchive = count()
  assert(afterArchive.agent > beforeArchive.agent && afterArchive.sandbox > beforeArchive.sandbox, 'archive did not release the challenge runtime: ' + JSON.stringify({ beforeArchive, afterArchive }))

  const beforeDelete = count()
  const deleteResponse = await call('/host/challenge/delete', { method: 'POST', body: { challengeId, confirm: true } })
  assert(deleteResponse.ok, 'delete failed: ' + JSON.stringify(deleteResponse))
  const afterDelete = count()
  assert(afterDelete.agent > beforeDelete.agent && afterDelete.sandbox > beforeDelete.sandbox, 'delete did not release the challenge runtime: ' + JSON.stringify({ beforeDelete, afterDelete }))
  assert(!fs.existsSync(absDir), 'challenge directory should be removed after delete')

  console.log('SANDBOX_LIFECYCLE_PASS')
} finally {
  Agent.prototype.dispose = originalAgentDispose
  if (host) {
    try {
      if (originalSandboxDispose) host.context.sandbox.disposeChallenge = originalSandboxDispose
    } catch { /* ignore */ }
    try { await host.close?.() } catch { /* ignore */ }
  }
  try { fs.rmSync(home, { recursive: true, force: true }) } catch { /* ignore */ }
  try { fs.rmSync(root, { recursive: true, force: true }) } catch { /* ignore */ }
}
