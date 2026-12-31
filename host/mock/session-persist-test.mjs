process.env.VANGUARD_SANDBOX = 'local'
// Verifies that solver conversations (history, model, budget counters) survive a host restart.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHostContext } from '../context.mjs'

const home = path.join(os.tmpdir(), 'vanguard-session-test-' + Date.now())
fs.mkdirSync(home, { recursive: true })
process.env.DSH_HOME = home

function fakeStream(reply, usageTokens) {
  return async function* () {
    yield { type: 'text-delta', text: reply }
    if (usageTokens) yield { type: 'usage', usage: { total_tokens: usageTokens } }
    yield { type: 'finish', reason: { kind: 'completed' } }
  }
}

try {
  let context = createHostContext({ home })
  context.sandbox.authorizeLocal()
  const workspace = context.workspaceRegistry.create(path.join(home, 'ws'), 'test')
  context.llm.stream = fakeStream('PERSIST_OK', 50)
  const created = await context.sessionController.create({ sessionId: 'persist-session', workspaceId: workspace.id })
  const agent = context.agents.get(created.sessionId)
  agent.followup('first question')
  await agent.whenIdle()
  const first = agent._budgetStatus()
  const sessionFile = path.join(home, 'sessions', 'persist-session.json')
  console.log('after first turn:', JSON.stringify({ calls: first.modelCalls, tokens: first.totalTokens, history: agent._history.length, sessionFile: fs.existsSync(sessionFile) }))
  if (!fs.existsSync(sessionFile)) throw new Error('session file was not written')
  if (first.modelCalls !== 1 || first.totalTokens !== 50) throw new Error('budget counters not tracked')
  context.contextDispose()

  context = createHostContext({ home })
  context.sandbox.authorizeLocal()
  const restored = context.agents.get('persist-session')
  if (!restored) throw new Error('session was not restored')
  console.log('restored:', JSON.stringify({ history: restored._history.length, modelCalls: restored._modelCalls, tokens: restored._totalTokens, workspace: Boolean(context.workspaceRegistry.get(restored.workspaceId)) }))
  if (restored._history.length !== 2) throw new Error('history length mismatch after restore')
  if (restored._modelCalls !== 1 || restored._totalTokens !== 50) throw new Error('budget counters mismatch after restore')
  if (!context.workspaceRegistry.get(restored.workspaceId)) throw new Error('workspace not restored')
  if (restored._history[1].content !== 'PERSIST_OK') throw new Error('assistant content not restored')

  context.llm.stream = fakeStream('SECOND_OK', 10)
  restored.followup('second question')
  await restored.whenIdle()
  console.log('after resume:', JSON.stringify({ history: restored._history.length, modelCalls: restored._modelCalls, tokens: restored._totalTokens }))
  if (restored._history.length !== 4) throw new Error('history did not continue after resume')
  if (restored._history[3].content !== 'SECOND_OK') throw new Error('second answer missing')
  if (restored._modelCalls !== 2 || restored._totalTokens !== 60) throw new Error('budget counters not continuing')
  console.log('SESSION_PERSIST_PASS')
  context.contextDispose()
} finally {
  try { fs.rmSync(home, { recursive: true, force: true }) } catch { /* ignore */ }
}
