import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { LocalLlm } from './llm.mjs'
import { createKeyBrokerClient } from './key-broker-client.mjs'
import { Agent } from './agent.mjs'
import { McpClient } from './mcp.mjs'
import { defaultPython } from './config.mjs'
import { probeHostEnvironment } from './env-probe.mjs'
import { LocalExecution } from './local-execution.mjs'
import { WorkspaceStore } from './workspaces.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const forkRoot = path.resolve(here, '..')

function workspaceIdFor(real) {
  return 'ws_' + crypto.createHash('sha1').update(real.toLowerCase()).digest('hex').slice(0, 16)
}

export function createHostContext({ home, vault, broker }) {
  const listeners = new Map()
  const routes = []
  const workspaces = new Map()
  const byId = new Map()
  const keyBroker = broker || createKeyBrokerClient()
  const llm = new LocalLlm(home, vault, keyBroker)
  const appWorkspaces = new WorkspaceStore(home)
  // Smooth migration from the old single-root layout: ctf-plugin.json points at the last active root.
  try {
    const pointer = JSON.parse(fs.readFileSync(path.join(home, 'ctf-plugin.json'), 'utf8'))
    if (pointer?.root) appWorkspaces.ensureLegacy(pointer.root)
  } catch { /* first run or no legacy workspace */ }
  const workspacesFile = path.join(home, 'workspaces.json')
  const sessionsDir = path.join(home, 'sessions')
  try {
    const persisted = JSON.parse(fs.readFileSync(workspacesFile, 'utf8'))
    if (Array.isArray(persisted)) {
      for (const ws of persisted) {
        if (ws && typeof ws.id === 'string' && typeof ws.path === 'string') {
          workspaces.set(ws.id, { id: ws.id, path: ws.path, title: ws.title || path.basename(ws.path) })
        }
      }
    }
  } catch { /* first run */ }
  function persistWorkspaces() {
    try { fs.writeFileSync(workspacesFile, JSON.stringify([...workspaces.values()], null, 2)) } catch { /* ignore */ }
  }
  const failedSaves = new Set()
  let damagedSessions = 0
  function saveSession(agent) {
    try {
      const role = context.controller && typeof context.controller.roleFor === 'function'
        ? context.controller.roleFor(agent.id)
        : null
      // Platform-access sessions may hold platform credentials in their history; keep them in memory only.
      if (role && String(role.kind || '').includes('platform')) return
      if (!agent.appWorkspaceId) {
        const vanguard = workspaces.get(agent.workspaceId)
        let pathHint = vanguard?.path
        if (!pathHint) {
          try { pathHint = agent._workspacePath?.() } catch { /* ignore */ }
        }
        const owner = appWorkspaces.ownerForPath(pathHint)
        if (owner) agent.appWorkspaceId = owner.id
      }
      fs.mkdirSync(sessionsDir, { recursive: true })
      const file = path.join(sessionsDir, String(agent.id).replace(/[^a-zA-Z0-9_-]/g, '_') + '.json')
      const tmp = file + '.tmp'
      fs.writeFileSync(tmp, JSON.stringify(agent.sessionSnapshot()), { mode: 0o600 })
      fs.renameSync(tmp, file)
      failedSaves.delete(agent.id)
    } catch {
      failedSaves.add(agent.id)
      console.warn('[host] 会话保存失败，保留最近一次成功的记录')
    }
  }

  function on(event, handler) {
    if (typeof handler !== 'function') return () => {}
    if (!listeners.has(event)) listeners.set(event, new Set())
    listeners.get(event).add(handler)
    return () => listeners.get(event)?.delete(handler)
  }

  function emit(event, ...args) {
    const set = listeners.get(event)
    if (!set) return
    for (const handler of [...set]) {
      try { handler(...args) } catch (error) {
        console.error(`[host] listener for ${event} failed:`, error?.message ?? error)
      }
    }
  }

  const effects = []
  function effect(fn, label) {
    try {
      const disposer = fn()
      if (typeof disposer === 'function') effects.push({ disposer, label })
      return disposer
    } catch (error) {
      console.error(`[host] effect ${label || ''} failed:`, error?.message ?? error)
      return undefined
    }
  }

  const agents = {
    get: id => byId.get(id),
    list: () => [...byId.values()],
    register(agent) {
      byId.set(agent.id, agent)
      emit('agent/created', { agent })
    },
    unregister(id) {
      byId.delete(id)
    },
  }

  const skillRoot = path.join(forkRoot, 'dsh-guosai-preset', 'skills')
  const skills = (() => {
    const list = []
    try {
      for (const entry of fs.readdirSync(skillRoot, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue
        const dir = path.join(skillRoot, entry.name)
        const mdPath = path.join(dir, 'SKILL.md')
        if (!fs.existsSync(mdPath)) continue
        let description = ''
        try {
          const lines = fs.readFileSync(mdPath, 'utf8').split(/\r?\n/).map(line => line.trim()).filter(Boolean)
          description = (lines.find(line => !line.startsWith('#')) || lines[0] || '').slice(0, 200)
        } catch { /* ignore */ }
        list.push({ name: entry.name, description })
      }
    } catch { /* ignore */ }
    return list
  })()

  const mcp = new McpClient({
    script: path.join(forkRoot, 'dsh-guosai-preset', 'tools', 'vanguard_mcp.py'),
    python: defaultPython(forkRoot),
    home,
    logFile: path.join(home, 'logs', 'mcp.log'),
  })
  // Keep the existing context key for the controller and the legacy UI.
  const sandbox = new LocalExecution(home)

  const workspaceRegistry = {
    list: () => [...workspaces.values()],
    get: id => workspaces.get(id),
    create(realPath, title) {
      const real = path.resolve(String(realPath))
      const existing = workspaceRegistry.resolveByPath(real)
      if (existing) return existing
      fs.mkdirSync(real, { recursive: true })
      const workspace = { id: workspaceIdFor(real), path: real, title: title || path.basename(real) }
      workspaces.set(workspace.id, workspace)
      persistWorkspaces()
      return workspace
    },
    resolveByPath(p) {
      let real
      try { real = fs.realpathSync.native(path.resolve(String(p))) } catch { real = path.resolve(String(p)) }
      for (const ws of workspaces.values()) {
        if (ws.path.toLowerCase() === real.toLowerCase()) return ws
      }
      return undefined
    },
    environments: {
      mainDirectory: id => workspaces.get(id)?.path || '',
    },
  }

  const sessionController = {
    async create({ sessionId, workspaceId, agentPreset } = {}) {
      const id = sessionId || crypto.randomUUID()
      if (byId.has(id)) return { sessionId: id }
      if (!workspaces.has(workspaceId)) throw new Error('工作区不存在：' + workspaceId)
      const agent = new Agent(context, {
        sessionId: id,
        workspaceId,
        title: agentPreset ? `CTF · ${agentPreset}` : 'CTF 会话',
        appWorkspaceId: appWorkspaces.activeId() || undefined,
      })
      agent.preset = agentPreset || 'default'
      agents.register(agent)
      return { sessionId: id }
    },
    async resolveAgent(sessionId) {
      const agent = byId.get(sessionId)
      return agent ? { agent } : undefined
    },
    async rename({ sessionId, title } = {}) {
      const agent = byId.get(sessionId)
      if (agent) agent.title = String(title ?? agent.title)
    },
    async selectModel({ sessionId, provider, model, reasoningEffort } = {}) {
      const agent = byId.get(sessionId)
      if (!agent) throw new Error('会话不存在：' + sessionId)
      const selection = { provider, model }
      if (reasoningEffort) selection.reasoningEffort = reasoningEffort
      agent.model.select(selection)
    },
  }

  const sessionTitle = {
    async rename(session, title) {
      const id = session?.id
      const agent = id ? byId.get(id) : null
      if (agent) agent.title = String(title ?? agent.title)
    },
  }

  const approval = {
    setPolicy() { return true },
  }

  // The vanguard controller uses this optional service to bind an Agent to its challenge/theory directory.
  const workingDirectory = {
    async set(agent, dir) {
      if (agent && dir) agent.workingDir = path.resolve(String(dir))
    },
    get(agent) {
      return agent?.workingDir || null
    },
  }

  const webServer = {
    register(route) {
      if (!route || typeof route.handler !== 'function' || typeof route.path !== 'string') {
        throw new Error('webServer.register 需要 path 和 handler')
      }
      const entry = { ...route }
      routes.push(entry)
      return () => {
        const index = routes.indexOf(entry)
        if (index >= 0) routes.splice(index, 1)
      }
    },
  }

  const agentDefaultModel = {
    currentSelection: () => llm.currentSelection(),
    saveSelection: selection => llm.saveSelection(selection),
  }

  let systemPrompt = ''
  try {
    systemPrompt = fs.readFileSync(path.join(forkRoot, 'dsh-guosai-preset', 'persona.md'), 'utf8')
  } catch {
    systemPrompt = '你是面向全赛制 CTF 的高效解题 Agent。'
  }
  let solverPersonaTemplate = ''
  try {
    solverPersonaTemplate = fs.readFileSync(path.join(forkRoot, 'dsh-guosai-preset', 'persona.standalone-solver.md'), 'utf8')
  } catch { /* legacy fallback: Agent will use the old system prompt */ }

  const services = {
    agents,
    sessionController,
    sessionTitle,
    approval,
    workingDirectory,
    workspaceRegistry,
    appWorkspaces,
    webServer,
    llm,
    keyBroker,
    agentDefaultModel,
    mcp,
    sandbox,
    wslSupported: false,
  }

  const context = {
    ...services,
    home,
    root: null,
    systemPrompt,
    solverPersonaTemplate,
    toolsDir: path.join(forkRoot, 'dsh-guosai-preset', 'tools'),
    refsDir: path.join(forkRoot, 'dsh-guosai-preset', 'skills', 'guosai-2026', 'references'),
    pythonExe: defaultPython(forkRoot),
    /** Filled by refreshEnvProbe() after MCP is ready (host startup). */
    envProbe: null,
    envSummary() {
      return context.envProbe?.summary || '（启动环境探测尚未完成；以工具实际返回为准）'
    },
    async refreshEnvProbe() {
      const probe = await probeHostEnvironment({
        forkRoot,
        home,
        python: context.pythonExe,
        mcp,
        controller: context.controller || null,
      })
      probe.sandbox = sandbox.describe()
      context.envProbe = probe
      return probe
    },
    maxStepsPerTurn: Number(process.env.VANGUARD_MAX_STEPS || 0),
    maxTokensPerCall: Number(process.env.VANGUARD_MAX_TOKENS || 0) || undefined,
    skillRoot,
    skills,
    saveSession,
    get sessionWarning() {
      return [
        failedSaves.size && `${failedSaves.size} 个会话未保存，请检查磁盘空间和写入权限，暂勿退出。`,
        damagedSessions && `${damagedSessions} 个会话记录无法读取，请检查 sessions 目录及备份。`,
      ].filter(Boolean).join(' ')
    },
    /** Persist the owning product workspace on the agent (legacy sessions only had a vanguard sub-workspace). */
    resolveAppWorkspaceId(agent) {
      if (!agent) return null
      if (agent.appWorkspaceId && appWorkspaces.get(agent.appWorkspaceId)) return agent.appWorkspaceId
      const vanguard = workspaces.get(agent.workspaceId)
      let pathHint = vanguard?.path
      if (!pathHint) {
        try { pathHint = agent._workspacePath?.() } catch { /* ignore */ }
      }
      const owner = appWorkspaces.ownerForPath(pathHint)
      if (owner) agent.appWorkspaceId = owner.id
      return agent.appWorkspaceId || null
    },
    deleteSession(sessionId) {
      if (!sessionId) return false
      try { byId.get(sessionId)?.dispose?.() } catch { /* ignore */ }
      byId.delete(sessionId)
      try {
        const file = path.join(sessionsDir, String(sessionId).replace(/[^a-zA-Z0-9_-]/g, '_') + '.json')
        fs.rmSync(file, { force: true })
      } catch { /* ignore */ }
      return true
    },
    deleteSessionsForWorkspace(appWorkspaceId) {
      if (!appWorkspaceId) return 0
      let removed = 0
      for (const agent of [...byId.values()]) {
        const owner = context.resolveAppWorkspaceId(agent)
        if (owner !== appWorkspaceId) continue
        try { agent.cancel?.() } catch { /* ignore */ }
        context.deleteSession(agent.id)
        removed += 1
      }
      return removed
    },
    on,
    emit,
    effect,
    get(name) { return services[name] ?? null },
    routes,
    contextDispose() {
      for (const item of effects.splice(0)) {
        try { item.disposer?.() } catch { /* ignore */ }
      }
      for (const agent of [...byId.values()]) {
        try { agent.dispose?.() } catch { /* ignore */ }
      }
      try { llm.clearAllSessionKeys?.() } catch { /* ignore */ }
      try { context.sandbox.disposeAll?.() } catch { /* ignore */ }
    },
  }

  // Restore persisted solver conversations so "继续" after a restart keeps the Agent's context.
  try {
    if (fs.existsSync(sessionsDir)) {
      for (const name of fs.readdirSync(sessionsDir)) {
        if (!name.endsWith('.json')) continue
        try {
          const data = JSON.parse(fs.readFileSync(path.join(sessionsDir, name), 'utf8'))
          if (!data || typeof data.id !== 'string' || typeof data.workspaceId !== 'string') throw new Error('invalid session')
          if (byId.has(data.id)) continue
          const agent = new Agent(context, {
            sessionId: data.id,
            workspaceId: data.workspaceId,
            title: data.title || 'CTF 会话',
            appWorkspaceId: data.appWorkspaceId || undefined,
          })
          agent.restoreSnapshot(data)
          byId.set(agent.id, agent)
        } catch { damagedSessions++ }
      }
    }
  } catch { damagedSessions++ }

  return context
}
