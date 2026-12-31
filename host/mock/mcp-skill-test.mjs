process.env.VANGUARD_SANDBOX = 'local'
// Verifies MCP stdio startup + tool registration + the skill tool without calling any LLM.
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { appHome } from '../config.mjs'
import { createHostContext } from '../context.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const root = path.resolve(here, '..', '..')
const home = process.env.VANGUARD_HOME || path.join(root, '.dev-home-mcp')
process.env.DSH_HOME = home
const context = createHostContext({ home })
context.sandbox.authorizeLocal()

try {
  await context.mcp.start()
  console.log('mcp ready:', context.mcp.ready, '| tools:', context.mcp.tools.length)
  console.log('mcp tool names:', context.mcp.tools.map(tool => tool.name).join(', '))

  const workspace = context.workspaceRegistry.create(path.join(home, 'test-workspace'), 'test')
  const created = await context.sessionController.create({ sessionId: 'mcp-test-' + Date.now(), workspaceId: workspace.id })
  const agent = context.agents.get(created.sessionId)
  const specs = agent._toolSpecs()
  console.log('specs total:', specs.length, '| vanguard_ctf_*:', specs.filter(spec => spec.function.name.startsWith('vanguard_ctf_')).length)
  console.log('skill tool registered:', specs.some(spec => spec.function.name === 'skill'))

  const reference = await agent._executeTool('skill', { name: 'guosai-2026', reference: 'crypto-misc.md' }, '{}')
  console.log('skill reference length:', reference.length, '| head:', reference.slice(0, 70).replace(/\s+/g, ' '))
  const skillMd = await agent._executeTool('skill', { name: 'guosai-2026' }, '{}')
  console.log('skill md length:', skillMd.length, '| mentions references:', skillMd.includes('可加载参考文件'))

  const result = await agent._executeTool('vanguard_ctf_doctor_arsenal', { view: 'doctor' }, '{}')
  console.log('mcp call head:', String(result).slice(0, 320).replace(/\s+/g, ' | '))
  if (!context.mcp.ready || context.mcp.tools.length < 20) process.exitCode = 1
  if (reference.length < 1000 || !skillMd.includes('可加载参考文件')) process.exitCode = 1
} finally {
  context.mcp.dispose()
  context.contextDispose()
  setTimeout(() => process.exit(process.exitCode || 0), 100).unref()
}
