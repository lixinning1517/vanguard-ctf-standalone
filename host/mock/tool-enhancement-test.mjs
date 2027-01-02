// Verifies the tool-use enhancement layer without calling any real LLM:
// router normalization, path remapping, env probe, auto triage, system/challenge
// prompts, and the stall nudge (12th / 28th generic step).
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startHost } from '../server.mjs'
import { classifyAndRouteChallenge } from '../../dsh-ctf/lib/router.js'
import { resolveMcpPathArgs, guestToHostPath, hostToGuestPath } from '../paths.mjs'
import { detectSandboxMode, SandboxManager } from '../sandbox.mjs'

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

// Minimal valid ZIP (stored entries) so auto-triage can exercise unpack_archive
// without depending on an external archiver.
function makeZip(files) {
  const parts = []
  const central = []
  let offset = 0
  for (const [name, text] of files) {
    const nameBuf = Buffer.from(name, 'utf8')
    const data = Buffer.from(text, 'utf8')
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

function sleep(ms) { return new Promise(resolve => setTimeout(resolve, ms)) }

const home = path.join(os.tmpdir(), 'vanguard-tool-enhance-' + Date.now())
const root = path.join(os.tmpdir(), 'vanguard-tool-enhance-ws-' + Date.now())
const caseRoot = path.join(root, 'CTF', 'Misc', 'LocalCase')
fs.mkdirSync(path.join(caseRoot, '附件'), { recursive: true })
let host = null

try {
  // --- router normalization -------------------------------------------------
  const route = classifyAndRouteChallenge({
    title: 'shell', description: 'upx packed exe reverse', category: 'Reverse', filenames: ['shell.zip'],
  })
  assert(route.firstTools.every(name => name.startsWith('vanguard_ctf_')), 'router firstTools must be prefixed: ' + JSON.stringify(route.firstTools))
  assert(route.skills.includes('guosai-2026'), 'router must expose the real guosai-2026 skill')
  assert(!route.skills.some(name => /^ctf-(web|crypto|reverse|pwn|misc|forensics|ai-ml|osint)$/.test(name)), 'router still exposes phantom skills: ' + JSON.stringify(route.skills))
  assert(route.firstTools.includes('vanguard_ctf_bin_analyze'), 'bin_inspect alias must normalize to bin_analyze')
  assert(!route.firstTools.includes('vanguard_ctf_bin_inspect'), 'ghost bin_inspect must not be emitted')

  // --- path remapping -------------------------------------------------------
  const local = resolveMcpPathArgs('misc_pcap_analyze', { file: '附件/a.zip', out_dir: '分析/out' }, caseRoot)
  assert(local.file === path.join(caseRoot, '附件', 'a.zip'), 'relative MCP file did not resolve against challenge root')
  assert(local.out_dir === path.join(caseRoot, '分析', 'out'), 'relative MCP out_dir did not resolve against challenge root')
  const guest = resolveMcpPathArgs('misc_pcap_analyze', { file: '/work/附件/a.zip', out_dir: '分析/out' }, caseRoot, { toGuest: true })
  assert(guest.file === '/work/附件/a.zip' && guest.out_dir === '/work/分析/out', 'sandbox path mapping failed: ' + JSON.stringify(guest))
  assert(guestToHostPath(caseRoot, '/work/分析/x.py') === path.join(caseRoot, '分析', 'x.py'), 'guestToHostPath failed')
  assert(hostToGuestPath(caseRoot, path.join(caseRoot, '分析', 'x.py')) === '/work/分析/x.py', 'hostToGuestPath failed')
  const urlTarget = resolveMcpPathArgs('web_js_recon', { target: 'https://example.com/a.js' }, caseRoot, { toGuest: true })
  assert(urlTarget.target === 'https://example.com/a.js', 'URL target must not be rewritten')
  const kbTarget = resolveMcpPathArgs('kb_lookup', { target: 'cve' }, caseRoot, { toGuest: true })
  assert(kbTarget.target === 'cve', 'enum target must not be rewritten')
  let escaped = false
  try { resolveMcpPathArgs('misc_pcap_analyze', { file: '../outside.txt' }, caseRoot, { toGuest: true }) } catch { escaped = true }
  assert(escaped, 'MCP path escaping the challenge root should be rejected')
  assert(detectSandboxMode('local').mode === 'local' && detectSandboxMode('off').mode === 'local', 'local sandbox mode should be selectable')

  // --- real host with fake LLM ---------------------------------------------
  fs.mkdirSync(home, { recursive: true })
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
  const captured = []
  host.context.llm.stream = async function* (selection, payload) {
    captured.push(payload)
    yield { type: 'text-delta', text: 'PROMPT_PROBE_DONE' }
    yield { type: 'usage', usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } }
    yield { type: 'finish', reason: { kind: 'completed' } }
  }
  const ws = await call('/host/workspaces/create', { method: 'POST', body: { name: 'EnhancementTest', root } })
  assert(ws.ok, 'workspace create failed: ' + JSON.stringify(ws))
  const challengeZip = makeZip([['hint.txt', 'synthetic archive for auto triage\n'], ['sample.txt', 'second file\n']])
  const created = await call('/host/challenge/create', {
    method: 'POST',
    body: {
      title: 'AutoTriageCase', category: 'Misc', description: 'Synthetic attachment for prompt checks.',
      attachments: [{ name: 'sample.zip', dataBase64: challengeZip.toString('base64') }], startImmediately: true,
    },
  })
  assert(created.challengeId, 'challenge create failed: ' + JSON.stringify(created))
  let challenge = null
  for (let i = 0; i < 200; i += 1) {
    await sleep(100)
    const ov = await call('/host/overview')
    challenge = ov.state.challenges.find(item => item.id === created.challengeId)
    if (challenge && challenge.usage?.modelCalls >= 1 && !challenge.solverRunning) break
  }
  assert(captured.length >= 1, 'fake LLM was never called')
  assert(challenge?.usage?.modelCalls >= 1, 'fake model call count not recorded')
  const stateChallenge = host.context.controller.state.challenges[created.challengeId]
  assert(stateChallenge?.autoTriage, 'auto triage snapshot missing')
  assert(stateChallenge.autoTriage.triage?.ok === true, 'triage_file should succeed: ' + JSON.stringify(stateChallenge.autoTriage.triage))
  assert(stateChallenge.autoTriage.unpack?.ok === true, 'unpack_archive should succeed: ' + JSON.stringify(stateChallenge.autoTriage.unpack))

  const first = captured[0]
  const system = String(first?.system || '')
  const userPrompt = String(first?.messages?.filter(m => m.role === 'user').at(-1)?.content || '')
  assert(system.includes('VANGUARD · 全赛制 CTF 独立解题引擎'), 'solver system prompt did not use the new persona')
  assert(system.includes('启动实况探测'), 'solver system prompt missing env probe summary')
  assert(system.includes('guosai-2026') && system.includes('vanguard_ctf_'), 'solver system prompt missing tools/skills')
  assert(system.includes('ctf_report_flag'), 'solver system prompt missing controller tools')
  assert(!system.includes('mcp__vanguard_ctf__') && !system.includes('你是 DSH CTF 模式'), 'solver system prompt still contains legacy DSH tool/prompt names')
  assert(userPrompt.startsWith('你是 Vanguard CTF 独立解题会话，仅负责攻克当前这一道赛题。'), 'challenge prompt prefix is wrong')
  assert(userPrompt.includes('宿主 0 步自动预分诊'), 'challenge prompt missing auto triage block')
  assert(userPrompt.includes('triage_file 输出开始') && userPrompt.includes('unpack_archive 输出开始'), 'auto triage outputs missing from prompt')
  assert(userPrompt.includes('## 本题切入路由') && userPrompt.includes('配套参考卡'), 'challenge prompt missing route/reference guidance')
  assert(userPrompt.includes('skill({ name: "guosai-2026", reference:'), 'challenge prompt missing a real skill call')
  assert(userPrompt.includes('vanguard_ctf_') && !userPrompt.includes('mcp__vanguard_ctf__'), 'challenge prompt has wrong tool namespace')
  assert(/vanguard_ctf_[a-z_]+/.test(userPrompt), 'no prefixed Vanguard tool in prompt')
  assert(stateChallenge.routing.firstTools.every(name => name.startsWith('vanguard_ctf_')), 'stored routing tools are not prefixed')

  // Integration: Agent -> MCP path resolution + targeted error hint.
  const autoAgent = host.context.agents.get(challenge.solverSessionId)
  const originalCallTool = host.context.mcp.callTool.bind(host.context.mcp)
  const capturedCalls = []
  host.context.mcp.callTool = async (name, callArgs) => {
    capturedCalls.push({ name, args: callArgs })
    return { isError: true, text: "Traceback ... ModuleNotFoundError: No module named 'dpkt'" }
  }
  try {
    const mcpResult = await autoAgent._executeTool('vanguard_ctf_misc_pcap_analyze', { file: '附件/sample.zip', out_dir: '分析/pcapout' }, '{}')
    assert(mcpResult.startsWith('工具返回错误：'), 'MCP error result format changed: ' + mcpResult.slice(0, 100))
    assert(mcpResult.includes('[宿主提示]') && mcpResult.includes('可选第三方库'), 'MCP missing-module hint was not appended')
    assert(capturedCalls.length === 1, 'MCP call not forwarded once')
    assert(capturedCalls[0].name === 'misc_pcap_analyze', 'MCP short name changed')
    assert(capturedCalls[0].args.file === path.join(stateChallenge.absDir, '附件', 'sample.zip'), 'Agent did not resolve MCP file path: ' + JSON.stringify(capturedCalls[0].args))
    assert(capturedCalls[0].args.out_dir === path.join(stateChallenge.absDir, '分析', 'pcapout'), 'Agent did not resolve MCP out_dir: ' + JSON.stringify(capturedCalls[0].args))
  } finally {
    host.context.mcp.callTool = originalCallTool
  }

  // environment probe is visible and used by health
  const health = await call('/health')
  assert(health.env && typeof health.env.wslAvailable === 'boolean', 'health.env missing probe fields')
  assert(Array.isArray(health.env.pythonMissing), 'health.env.pythonMissing should be an array')
  assert(health.sandbox?.mode === 'local', 'test should run in local sandbox mode')

  // --- stall nudge ----------------------------------------------------------
  let stallCalls = 0
  host.context.llm.stream = async function* () {
    stallCalls += 1
    if (stallCalls <= 12) {
      yield {
        type: 'tool-call-delta', index: 0, id: 'stall_call_' + stallCalls, name: 'write_file',
        arguments: JSON.stringify({ path: 'probe-' + stallCalls + '.txt', content: 'step ' + stallCalls }),
      }
      yield { type: 'usage', usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } }
      yield { type: 'finish', reason: { kind: 'completed' } }
      return
    }
    yield { type: 'text-delta', text: 'STALL_PROBE_DONE' }
    yield { type: 'usage', usage: { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 } }
    yield { type: 'finish', reason: { kind: 'completed' } }
  }
  const stallCreated = await call('/host/challenge/create', {
    method: 'POST',
    body: { title: 'StallCase', category: 'Misc', description: 'No attachment; exercises the stall nudge.', attachments: [], startImmediately: true },
  })
  assert(stallCreated.challengeId, 'stall challenge create failed')
  let stallChallenge = null
  for (let i = 0; i < 200; i += 1) {
    await sleep(100)
    const ov = await call('/host/overview')
    stallChallenge = ov.state.challenges.find(item => item.id === stallCreated.challengeId)
    if (stallChallenge && stallChallenge.usage?.modelCalls >= 13 && !stallChallenge.solverRunning) break
  }
  assert(stallChallenge?.usage?.modelCalls >= 13, 'stall probe did not reach 13 model calls')
  const stallAgent = host.context.agents.get(stallChallenge.solverSessionId)
  assert(stallAgent?._stall?.nudgeCount === 1, 'stall nudge was not fired once: ' + JSON.stringify(stallAgent?._stall))
  assert(stallAgent._stall.bashStreak === 12, 'stall streak should be 12')
  const toolMessages = stallAgent._history.filter(m => m.role === 'tool')
  assert(toolMessages.length === 12, 'expected 12 write_file tool results')
  assert(String(toolMessages.at(-1).content).includes('Vanguard 战术督导提醒'), '12th tool result does not contain the stall nudge')
  assert(!toolMessages.slice(0, -1).some(m => String(m.content).includes('Vanguard 战术督导提醒')), 'nudge should be appended only to the last tool result')
  for (let i = 0; i < 16; i += 1) stallAgent._planStallNudge(['bash'])
  assert(stallAgent._stall.nudgeCount === 2, 'second stall nudge should fire at streak 28: ' + JSON.stringify(stallAgent._stall))
  if (stallAgent._planStallNudge(['bash'])) throw new Error('stall nudge should not fire a third time')

  // --- sandbox prompt mode (pure prompt check; no container is started) ----
  const localExecution = host.context.sandbox
  try {
    host.context.sandbox = new SandboxManager({ forkRoot: root, preferredMode: 'local', home })
    host.context.sandbox.info = { mode: 'docker', image: 'vanguard-ctf-sandbox:test', reason: '' }
    const sandboxPrompt = host.context.controller.buildChallengePrompt(stateChallenge)
    assert(sandboxPrompt.includes('工作目录（所有相对路径基准）：/work'), 'sandbox challenge prompt must show /work')
    assert(sandboxPrompt.includes('已断网') || sandboxPrompt.includes('允许网络'), 'sandbox challenge prompt missing network policy')
    const solverAgent = host.context.agents.get(challenge.solverSessionId)
    const sandboxSystem = solverAgent._systemPrompt()
    assert(sandboxSystem.includes('执行环境：Docker（镜像 vanguard-ctf-sandbox:test）'), 'sandbox system prompt missing Docker env')
    assert(sandboxSystem.includes('当前题目工作目录：`/work`'), 'sandbox system prompt must show /work')
  } finally {
    host.context.sandbox = localExecution
  }

  console.log('TOOL_ENHANCEMENT_PASS')
} finally {
  try { await host?.close?.() } catch { /* ignore */ }
  try { fs.rmSync(home, { recursive: true, force: true }) } catch { /* ignore */ }
  try { fs.rmSync(root, { recursive: true, force: true }) } catch { /* ignore */ }
}
