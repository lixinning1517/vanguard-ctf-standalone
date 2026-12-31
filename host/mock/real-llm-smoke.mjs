// Optional real-model smoke test. Requires DEEPSEEK_API_KEY in the environment.
// Uses a synthetic Base64 flag and a temporary workspace; never touches real challenge data.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { startHost } from '../server.mjs'

if (!process.env.DEEPSEEK_API_KEY) {
  console.log('REAL_LLM_SMOKE_SKIP: DEEPSEEK_API_KEY is not set')
  process.exit(0)
}
const home = path.join(os.tmpdir(), 'vanguard-real-llm-home-' + Date.now())
const root = path.join(os.tmpdir(), 'vanguard-real-llm-root-' + Date.now())
const flag = 'flag{ui_real_smoke}'
const encoded = Buffer.from(flag, 'utf8').toString('base64')
let host = null
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))
try {
  fs.mkdirSync(home, { recursive: true })
  host = await startHost({ home, port: 0 })
  const base = `http://127.0.0.1:${host.port}`
  async function call(pathname, body) {
    const response = await fetch(base + pathname, {
      method: body ? 'POST' : 'GET',
      headers: { 'x-vanguard-token': host.token, 'content-type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    })
    const data = await response.json()
    if (!response.ok || data.ok === false) throw new Error(`${pathname}: ${data.error || response.status}`)
    return data
  }
  await call('/host/workspaces/create', { name: '真实模型冒烟', root })
  const created = await call('/host/challenge/create', {
    title: 'Base64Warmup',
    category: 'Misc',
    description: `附件 note.txt 里是一个 Base64 编码的字符串，解码后就是本题的 flag。请解出并上报。`,
    customNotes: '这是一个本地题目，只需要读取附件、做 Base64 解码并上报 flag。',
    attachments: [{ name: 'note.txt', dataBase64: Buffer.from(`编码后的 flag：${encoded}\n`, 'utf8').toString('base64') }],
    startImmediately: true,
  })
  console.log('challenge:', created.challengeId)
  const deadline = Date.now() + 180000
  let result = null
  while (Date.now() < deadline) {
    await sleep(1500)
    const overview = await call('/host/overview')
    result = overview.state.challenges.find(item => item.id === created.challengeId)
    console.log('status:', result?.status, 'running:', result?.solverRunning, 'calls:', result?.usage?.modelCalls, 'tokens:', result?.usage?.totalTokens)
    if (['solved', 'candidate', 'error'].includes(result?.status) && !result.solverRunning) break
  }
  if (!result || !['solved', 'candidate'].includes(result.status)) {
    throw new Error(`real model did not solve the smoke challenge: ${JSON.stringify({ status: result?.status, error: result?.error, modelError: result?.modelError, calls: result?.usage?.modelCalls })}`)
  }
  const found = result.finalFlag || result.candidateFlag || ''
  if (found !== flag) throw new Error('real model returned an unexpected flag: ' + found)
  const session = await call(`/host/session?id=${encodeURIComponent(result.solverSessionId)}`)
  if (!session.timeline?.some(entry => entry.kind === 'tool') || !session.timeline?.some(entry => entry.kind === 'assistant')) {
    throw new Error('real model session timeline missing tool/assistant events')
  }
  if (!(session.usage?.totalTokens > 0) || !(session.usage?.inputTokens > 0) || !(session.usage?.outputTokens > 0)) {
    throw new Error('real model usage split was not recorded: ' + JSON.stringify(session.usage))
  }
  console.log('model:', session.model.provider, session.model.model, 'calls:', session.usage.modelCalls, 'tokens:', session.usage.totalTokens, 'tools:', session.timeline.filter(entry => entry.kind === 'tool').length)
  console.log('REAL_LLM_SMOKE_PASS')
} finally {
  try { if (host) await host.close() } catch { /* ignore */ }
  for (const dir of [home, root]) {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}
