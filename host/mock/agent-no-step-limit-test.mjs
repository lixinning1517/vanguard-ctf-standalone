process.env.VANGUARD_SANDBOX = 'local'
// Verifies the default solver turn has no step ceiling but still finishes on a final answer.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHostContext } from '../context.mjs'

const home = path.join(os.tmpdir(), 'vanguard-no-limit-home-' + Date.now())
const workspaceDir = path.join(home, 'workspace')
fs.mkdirSync(workspaceDir, { recursive: true })
delete process.env.DSH_HOME
delete process.env.VANGUARD_MAX_STEPS
const context = createHostContext({ home })
context.sandbox.authorizeLocal()
try {
  let calls = 0
  context.llm.stream = async function* () {
    calls += 1
    if (calls <= 85) {
      yield { type: 'tool-call-delta', index: 0, id: `call_${calls}`, name: 'list_dir', arguments: '{"path":"."}' }
      yield { type: 'usage', usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }
      yield { type: 'finish', reason: { kind: 'completed' } }
      return
    }
    yield { type: 'text-delta', text: 'FINISHED_AFTER_85_STEPS' }
    yield { type: 'usage', usage: { prompt_tokens: 10, completion_tokens: 5, total_tokens: 15 } }
    yield { type: 'finish', reason: { kind: 'completed' } }
  }
  const workspace = context.workspaceRegistry.create(workspaceDir, 'test')
  const created = await context.sessionController.create({ sessionId: 'no-limit-session', workspaceId: workspace.id })
  const agent = context.agents.get(created.sessionId)
  if (!agent) throw new Error('agent was not created')
  agent.followup('run more than the former 80-step ceiling')
  await agent.whenIdle()
  const lastReason = [...agent._timeline].reverse().find(entry => entry.kind === 'turn-end')?.reason
  const lastAssistant = [...agent._history].reverse().find(message => message.role === 'assistant')
  console.log(JSON.stringify({
    calls,
    history: agent._history.length,
    assistant: lastAssistant?.content,
    endReason: lastReason,
    modelCalls: agent._budgetStatus().modelCalls,
  }))
  if (calls !== 86) throw new Error(`expected 86 model calls, got ${calls}`)
  if (lastAssistant?.content !== 'FINISHED_AFTER_85_STEPS') throw new Error('final answer was not reached')
  if (lastReason?.note === 'max_steps') throw new Error('default run was still capped by max_steps')
  console.log('NO_STEP_LIMIT_PASS')
} finally {
  context.contextDispose()
  try { fs.rmSync(home, { recursive: true, force: true }) } catch { /* ignore */ }
}

