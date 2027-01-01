process.env.VANGUARD_SANDBOX = 'local'
// End-to-end host API test for product workspaces, per-challenge sessions, SSE and persistence.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import http from 'node:http'
import { startHost } from '../server.mjs'

const home = path.join(os.tmpdir(), 'vanguard-workspace-api-' + Date.now())
const rootA = path.join(os.tmpdir(), 'vanguard-ws-a-' + Date.now())
const rootB = path.join(os.tmpdir(), 'vanguard-ws-b-' + Date.now())

function fakeStream({ reply = 'FAKE_REPLY', delayMs = 0 }) {
  return async function* () {
    yield { type: 'text-delta', text: reply }
    if (delayMs) await new Promise(resolve => setTimeout(resolve, delayMs))
    yield { type: 'usage', usage: { prompt_tokens: 80, completion_tokens: 20, total_tokens: 100 } }
    yield { type: 'finish', reason: { kind: 'completed' } }
  }
}

function sseProbe(port) {
  return new Promise((resolve, reject) => {
    const events = []
    const req = http.get(`http://127.0.0.1:${port}/host/events`, { headers: { accept: 'text/event-stream', 'x-vanguard-token': host.token } }, res => {
      let buffer = ''
      res.setEncoding('utf8')
      res.on('data', chunk => {
        buffer += chunk
        let index
        while ((index = buffer.indexOf('\n\n')) >= 0) {
          const frame = buffer.slice(0, index)
          buffer = buffer.slice(index + 2)
          const event = /(?:^|\n)event: ([^\n]+)/.exec(frame)?.[1]
          const data = /(?:^|\n)data: ([^\n]+)/.exec(frame)?.[1]
          if (event) events.push({ event, data: data ? JSON.parse(data) : null })
        }
      })
      setTimeout(() => { req.destroy(); resolve(events) }, 2200)
    })
    req.on('error', error => {
      if (error.code === 'ECONNRESET') resolve([])
      else reject(error)
    })
  })
}

let host = null
try {
  fs.mkdirSync(home, { recursive: true })
  host = await startHost({ home, port: 0 })
  host.context.sandbox.authorizeLocal()
  const base = `http://127.0.0.1:${host.port}`
  host.context.llm.stream = fakeStream({ reply: 'FAKE_REPLY', delayMs: 700 })

  async function call(pathname, options = {}) {
    const response = await fetch(base + pathname, {
      method: options.method || 'GET',
      headers: { 'x-vanguard-token': host.token, 'content-type': 'application/json' },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    })
    const data = await response.json()
    return { status: response.status, data }
  }

  const initial = await call('/host/workspaces')
  if (!initial.data.ok || initial.data.workspaces.length !== 0 || initial.data.activeId !== null) throw new Error('fresh workspace registry should be empty')

  const createA = await call('/host/workspaces/create', { method: 'POST', body: { name: 'Alpha', root: rootA, icon: 'shield', color: '#5b8cff' } })
  if (createA.status !== 200 || !createA.data.workspace?.id) throw new Error('create workspace A failed: ' + JSON.stringify(createA))
  const wsA = createA.data.workspace.id

  const sample = Buffer.from('hello attachment\n', 'utf8').toString('base64')
  const challengeA = await call('/host/challenge/create', {
    method: 'POST',
    body: { title: 'Alpha Web', category: 'Web', description: 'Find the flag in this attachment.', points: 300, tags: ['warmup', 'local'], attachments: [{ name: 'note.txt', dataBase64: sample }], startImmediately: true },
  })
  if (challengeA.status !== 200 || !challengeA.data.challengeId) throw new Error('create challenge A failed: ' + JSON.stringify(challengeA))
  const idA = challengeA.data.challengeId

  // A task is running: a switch must be refused without cancelling it.
  await new Promise(resolve => setTimeout(resolve, 120))
  const blocked = await call('/host/workspaces/create', { method: 'POST', body: { name: 'Beta', root: rootB } })
  if (blocked.status !== 409 || blocked.data.code !== 'tasks_running') throw new Error('switch while running should be blocked: ' + JSON.stringify(blocked))
  const nested = path.join(rootA, 'nested')
  const invalid = await call('/host/workspaces/create', { method: 'POST', body: { root: nested, registerOnly: true } })
  if (invalid.status < 400 || fs.existsSync(nested)) throw new Error('nested workspace created')
  const registered = await call('/host/workspaces/create', { method: 'POST', body: { name: 'Beta', root: rootB, registerOnly: true } })
  if (registered.status !== 200 || registered.data.activeId !== wsA || !registered.data.workspaces.some(ws => ws.id === wsA && ws.switchLocked)) throw new Error('registration changed active workspace')
  const denied = await call('/host/workspaces/activate', { method: 'POST', body: { id: registered.data.workspace.id } })
  if (denied.status !== 409 || fs.existsSync(path.join(rootB, '.ctf'))) throw new Error('activated B while A was running')
  const stillA = await call('/host/overview')
  if (stillA.data.activeWorkspace?.id !== wsA) throw new Error('active workspace changed despite refusal')
  const runningChallenge = stillA.data.state.challenges.find(item => item.id === idA)
  if (!runningChallenge?.solverRunning) throw new Error('running task was interrupted by refused switch')

  const probe = sseProbe(host.port)
  host.context.findChallengeId = idA
  let overview = null
  for (let i = 0; i < 80; i++) {
    await new Promise(resolve => setTimeout(resolve, 100))
    overview = await call('/host/overview')
    const ch = overview.data.state.challenges.find(item => item.id === idA)
    if (!ch?.solverRunning) break
  }
  const doneA = overview.data.state.challenges.find(item => item.id === idA)
  for (const key of ['modelCalls', 'activeMs', 'totalTokens']) {
    if (doneA.usage[key] !== overview.data.usage[key]) throw new Error('Inconsistent usage sample: ' + key)
  }
  if (!doneA || doneA.solverRunning) throw new Error('solver did not finish')
  if (doneA.usage?.modelCalls !== 1 || doneA.usage?.totalTokens !== 100 || doneA.usage?.inputTokens !== 80 || doneA.usage?.outputTokens !== 20) {
    throw new Error('usage split not tracked: ' + JSON.stringify(doneA.usage))
  }
  if (!doneA.tags?.includes('warmup') || doneA.points !== 300) throw new Error('tags/points not saved: ' + JSON.stringify({ tags: doneA.tags, points: doneA.points }))
  const sessionA = await call(`/host/session?id=${encodeURIComponent(doneA.solverSessionId)}`)
  if (!sessionA.data.ok || !Array.isArray(sessionA.data.timeline) || sessionA.data.timeline.length < 2) throw new Error('session timeline missing')
  if (!sessionA.data.timeline.some(item => item.kind === 'assistant') || !sessionA.data.timeline.some(item => item.kind === 'turn-end')) throw new Error('timeline missing assistant/turn-end')
  // The controller's initial solving prompt is internal and must not be exposed as a user chat message.
  if (sessionA.data.timeline.some(item => item.kind === 'user' && /你是 (?:DSH|Vanguard) CTF (?:模式|独立解题会话)/.test(item.text || ''))) throw new Error('internal prompt leaked into the timeline')
  const events = await probe
  if (!events.some(item => item.event === 'ready') || !events.some(item => item.event === 'state')) throw new Error('host SSE did not deliver ready/state events')

  await call('/host/challenge/stop', { method: 'POST', body: { challengeId: idA, mode: 'pause' } })
  const createB = await call('/host/workspaces/create', { method: 'POST', body: { name: 'Beta', root: rootB, openExisting: true } })
  if (createB.status !== 200) throw new Error('create workspace B failed: ' + JSON.stringify(createB))
  const wsB = createB.data.workspace.id
  const challengeB = await call('/host/challenge/create', {
    method: 'POST',
    body: { title: 'Beta Crypto', category: 'Crypto', description: 'Beta challenge', attachments: [] },
  })
  if (challengeB.status !== 200) throw new Error('create challenge B failed')
  const idB = challengeB.data.challengeId
  const overviewB = await call('/host/overview')
  if (overviewB.data.state.challenges.length !== 1 || overviewB.data.state.challenges[0].id !== idB) throw new Error('workspace B is not isolated from A')
  const list = await call('/host/workspaces')
  if (list.data.workspaces.length !== 2) throw new Error('expected 2 workspaces')
  const summaryA = list.data.workspaces.find(item => item.id === wsA)
  if (summaryA.challenges.length !== 1 || summaryA.challenges[0].title !== 'Alpha Web') throw new Error('inactive workspace summary lost its challenges')

  // Restart the host: last active workspace, challenges and session history must be restored.
  await host.close()
  host = await startHost({ home, port: 0 })
  host.context.sandbox.authorizeLocal()
  const base2 = `http://127.0.0.1:${host.port}`
  const call2 = async (pathname, options = {}) => {
    const response = await fetch(base2 + pathname, {
      method: options.method || 'GET',
      headers: { 'x-vanguard-token': host.token, 'content-type': 'application/json' },
      body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    })
    return { status: response.status, data: await response.json() }
  }
  const restored = await call2('/host/overview')
  if (restored.data.activeWorkspace?.id !== wsB || restored.data.state.challenges[0].id !== idB) throw new Error('active workspace/challenges not restored')
  const backA = await call2('/host/workspaces/activate', { method: 'POST', body: { id: wsA } })
  if (backA.status !== 200) throw new Error('switch back to A failed: ' + JSON.stringify(backA))
  const restoredA = await call2('/host/overview')
  const chA = restoredA.data.state.challenges.find(item => item.id === idA)
  if (!chA) throw new Error('challenge A missing after restart/switch')
  const sessionA2 = await call2(`/host/session?id=${encodeURIComponent(chA.solverSessionId)}`)
  if (!sessionA2.data.ok || sessionA2.data.messages.length < 2) throw new Error('session A history lost after switching')
  if (sessionA2.data.usage?.totalTokens !== 100) throw new Error('usage lost after restart')

  const wp = await call2(`/host/challenge/export?challengeId=${encodeURIComponent(idA)}`)
  if (wp.status !== 404) throw new Error('export without wp.md should return 404')
  const filesProbe = await call2(`/host/challenge/files?challengeId=${encodeURIComponent(idA)}`)
  if (filesProbe.status !== 200 || !filesProbe.data.root) throw new Error('challenge file tree failed')
  fs.writeFileSync(path.join(filesProbe.data.root, 'wp.md'), '# 真实题解\n\n本文件由测试写入，用于验证导出。\n')
  const exported = await call2(`/host/challenge/export?challengeId=${encodeURIComponent(idA)}`)
  if (exported.status !== 200 || !exported.data.content?.includes('真实题解')) throw new Error('wp export failed')

  const archived = await call2('/host/challenge/archive', { method: 'POST', body: { challengeId: idA, archived: true } })
  if (archived.status !== 200) throw new Error('archive challenge failed')
  const overviewArchived = await call2('/host/overview')
  const chArchived = overviewArchived.data.state.challenges.find(item => item.id === idA)
  if (!chArchived?.archived) throw new Error('archived flag not stored')

  // Delete the active workspace (A) and optionally its Vanguard directories.
  const deleted = await call2('/host/workspaces/delete', {
    method: 'POST',
    body: { id: wsA, deleteFiles: true, confirm: true, confirmName: 'Alpha' },
  })
  if (deleted.status !== 200 || deleted.data.activeId !== wsB) throw new Error('delete workspace A failed: ' + JSON.stringify(deleted))
  if (fs.existsSync(path.join(rootA, 'CTF')) || fs.existsSync(path.join(rootA, '.ctf'))) throw new Error('managed directories were not deleted')
  if (!fs.existsSync(rootA)) throw new Error('workspace root itself must not be deleted')
  const afterDelete = await call2('/host/overview')
  if (afterDelete.data.activeWorkspace?.id !== wsB) throw new Error('active workspace did not fall back after delete')

  console.log('WORKSPACE_API_PASS')
} finally {
  try { if (host) await host.close() } catch { /* ignore */ }
  for (const dir of [home, rootA, rootB]) {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch { /* ignore */ }
  }
}
