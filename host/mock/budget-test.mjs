import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { startHost } from '../server.mjs'

process.env.VANGUARD_SANDBOX = 'local'
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vanguard-budget-'))
const home = path.join(dir, 'home')
const root = path.join(dir, 'workspace')
let host
async function post(route, body) {
  const res = await fetch(`http://127.0.0.1:${host.port}/host/${route}`, {
    method: 'POST', headers: { 'x-vanguard-token': host.token, 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
  const result = await res.json()
  assert.equal(res.status, 200, result.error)
  return result
}
try {
  host = await startHost({ home, port: 0 })
  const ctx = host.context
  ctx.sandbox.authorizeLocal()
  await post('workspaces/create', { root })
  await post('settings/model', { limits: { sessionTokens: 10, timeoutSeconds: 1 } })
  let requests = 0
  ctx.llm.stream = async function* () {
    requests++
    assert.equal(requests, 1)
    yield { type: 'tool-call-delta', index: 0, id: 'sample', name: 'list_dir', arguments: '{"path":"."}' }
    yield { type: 'usage', usage: { prompt_tokens: 7, completion_tokens: 3, total_tokens: 10 } }
    yield { type: 'finish', reason: { kind: 'completed' } }
  }
  const { challengeId } = await post('challenge/create', { title: 'Fixture', category: 'Misc', startImmediately: true })
  const ch = ctx.controller.state.challenges[challengeId]
  for (let i = 0; i < 80 && !ch.solverSessionId; i++) await sleep(50)
  const agent = ctx.agents.get(ch.solverSessionId)
  await agent.whenIdle()
  assert.equal(ch.status, 'paused')
  assert.equal(requests, 1)
  assert.equal(agent.usageSnapshot().requestStats.reported, 1)
  assert.match(ch.error, /本题/)
  const run = async () => {
    agent.followup('sample')
    await agent.whenIdle()
    return agent._timeline.at(-1).reason
  }
  await post('settings/model', { limits: { sessionTokens: 0, workspaceTokens: 10 } })
  assert.match((await run()).note, /工作空间/)
  assert.equal(requests, 1)
  await post('settings/model', { limits: { workspaceTokens: 0 } })
  let expected
  ctx.llm.stream = async function* (_, { system, messages, tools }) {
    expected = Math.ceil(JSON.stringify({ system, messages, tools }).length / 4)
    yield { type: 'text-delta', text: 'test' }
  }
  await run()
  assert.equal(agent.usageSnapshot().totalTokens, 10 + expected + 1)
  for (const status of [429, 500]) {
    ctx.llm.stream = async function* () { throw Object.assign(new Error('fixture'), { status }) }
    assert.equal((await run()).error.status, status)
  }
  ctx.llm.stream = async function* () {}
  assert.match((await run()).note, /未返回内容/)
  ctx.llm.stream = async function* (_, { signal }) { await sleep(5000, undefined, { signal }) }
  assert.match((await run()).note, /超时/)
  const cancelled = run()
  agent.cancel()
  assert.equal((await cancelled).kind, 'aborted')
  let steps = 0
  ctx.llm.stream = async function* () {
    assert.ok(++steps <= 3)
    yield { type: 'tool-call-delta', index: 0, id: 'fixture-' + steps, name: 'fixture', arguments: '{}' }
    yield { type: 'usage', usage: { total_tokens: 1 } }
  }
  agent._executeTool = async () => '工具执行失败：fixture'
  assert.match((await run()).note, /连续三次/)
  const { requestStats, modelCalls } = agent.usageSnapshot()
  assert.equal(modelCalls, 10)
  assert.deepEqual(requestStats, { reported: 4, estimated: 1, failed: 3, timedOut: 1, cancelled: 1, updatedAt: requestStats.updatedAt })
  assert.ok(Date.parse(requestStats.updatedAt))
  await host.close()
  host = await startHost({ home, port: 0 })
  assert.equal(host.context.llm.config.limits.timeoutSeconds, 1)
  assert.deepEqual(host.context.agents.get(agent.id).usageSnapshot().requestStats, requestStats)
  console.log('BUDGET_PASS')
} finally {
  await host?.close()
  fs.rmSync(dir, { recursive: true, force: true })
}
