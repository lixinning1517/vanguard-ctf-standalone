import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { VANGUARD_MANAGED_DIRS } from './workspaces.mjs'
import { redactSensitiveText, redactValue } from './redact.mjs'

const TEXT_EXTENSIONS = new Set([
  '.txt', '.md', '.markdown', '.py', '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.json', '.jsonl',
  '.yaml', '.yml', '.xml', '.html', '.htm', '.css', '.scss', '.less', '.sh', '.bash', '.zsh', '.ps1',
  '.bat', '.cmd', '.c', '.h', '.cc', '.cpp', '.cxx', '.hpp', '.java', '.kt', '.go', '.rs', '.rb', '.php',
  '.sql', '.ini', '.cfg', '.conf', '.toml', '.log', '.csv', '.tsv', '.protobuf', '.proto', '.dockerfile',
])
const IMAGE_MIME = {
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp',
  '.bmp': 'image/bmp', '.ico': 'image/x-icon', '.svg': 'image/svg+xml',
}
const LANGUAGE_BY_EXT = {
  '.ts': 'typescript', '.tsx': 'tsx', '.js': 'javascript', '.jsx': 'jsx', '.py': 'python', '.json': 'json',
  '.md': 'markdown', '.ps1': 'powershell', '.sh': 'bash', '.c': 'c', '.cpp': 'cpp', '.java': 'java',
  '.go': 'go', '.rs': 'rust', '.html': 'html', '.css': 'css', '.yml': 'yaml', '.yaml': 'yaml',
  '.sql': 'sql', '.xml': 'xml',
}

function nowIso() {
  return new Date().toISOString()
}

function samePath(a, b) {
  if (!a || !b) return false
  const left = path.resolve(String(a))
  const right = path.resolve(String(b))
  return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
}

function isInside(base, target) {
  let root = base
  let full = target
  try { root = fs.realpathSync.native(base) } catch { /* keep */ }
  try { full = fs.realpathSync.native(target) } catch { /* keep */ }
  const rootKey = process.platform === 'win32' ? root.toLowerCase() : root
  const fullKey = process.platform === 'win32' ? full.toLowerCase() : full
  return fullKey === rootKey || fullKey.startsWith((rootKey.endsWith(path.sep) ? rootKey : rootKey + path.sep))
}

function challengeList(state) {
  if (!state?.challenges) return []
  if (Array.isArray(state.challenges)) return state.challenges
  return Object.values(state.challenges).filter(Boolean)
}

function listLoadingError(error) {
  const code = error?.code
  if (code === 'ENOENT') return '工作空间目录不存在，请确认本地文件是否被移动。'
  if (error instanceof SyntaxError) return '工作空间数据文件损坏，无法读取题目列表。'
  return '读取工作空间失败：' + (error?.message || String(error))
}

function workspaceStateFromDisk(ws) {
  try {
    const file = path.join(ws.root, '.ctf', 'state.json')
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    if (!raw || !raw.root || !samePath(raw.root, ws.root)) return { state: null, error: '工作空间数据与目录不匹配。' }
    return { state: raw, error: '' }
  } catch (error) {
    if (error?.code === 'ENOENT') return { state: null, error: '' }
    return { state: null, error: listLoadingError(error) }
  }
}

function readDirectoryTree(root, current, stats, depth) {
  if (depth > 8 || stats.count >= 2500) {
    stats.truncated = true
    return []
  }
  let entries
  try { entries = fs.readdirSync(current, { withFileTypes: true }) } catch { return [] }
  entries.sort((a, b) => {
    if (a.isDirectory() !== b.isDirectory()) return a.isDirectory() ? -1 : 1
    return a.name.localeCompare(b.name, 'zh-CN')
  })
  const nodes = []
  for (const entry of entries) {
    if (stats.count >= 2500) { stats.truncated = true; break }
    if (entry.isSymbolicLink()) continue
    const abs = path.join(current, entry.name)
    const rel = path.relative(root, abs).split(path.sep).join('/')
    if (entry.isDirectory()) {
      stats.count += 1
      nodes.push({ name: entry.name, path: rel, type: 'dir', children: readDirectoryTree(root, abs, stats, depth + 1) })
    } else if (entry.isFile()) {
      let size = 0
      try { size = fs.statSync(abs).size } catch { /* ignore */ }
      stats.count += 1
      const ext = path.extname(entry.name).toLowerCase()
      nodes.push({
        name: entry.name,
        path: rel,
        type: 'file',
        size,
        extension: ext,
        kind: IMAGE_MIME[ext] ? 'image' : (TEXT_EXTENSIONS.has(ext) ? 'text' : 'binary'),
      })
    }
  }
  return nodes
}

function openLocalDirectory(target) {
  if (process.platform === 'win32') {
    const child = spawn('explorer.exe', [target], { detached: true, stdio: 'ignore', windowsHide: false })
    child.on('error', () => {})
    child.unref()
    return
  }
  const command = process.platform === 'darwin' ? 'open' : 'xdg-open'
  const child = spawn(command, [target], { detached: true, stdio: 'ignore' })
  child.on('error', () => {})
  child.unref()
}

function safeSession(snapshot) {
  const copy = { ...snapshot }
  copy.messages = redactValue(copy.messages || [])
  copy.timeline = redactValue(copy.timeline || [])
  if (typeof copy.streaming === 'string') copy.streaming = redactSensitiveText(copy.streaming)
  return copy
}

export function createAppApi({ context, home, json, readBody }) {
  const store = context.appWorkspaces
  const controller = () => context.controller

  function runningInfo() {
    const agents = context.agents.list().filter(agent => agent.status === 'running' || agent._running)
    const c = controller()
    const starting = c?.startingSolvers?.size || 0
    return {
      count: agents.length + starting,
      starting,
      sessions: agents.map(agent => agent.id),
    }
  }

  async function ensureWorkspaceIds() {
    const c = controller()
    if (!c || !c.initialized()) return
    const restored = await c.ensureWorkspaces()
    c.state.workspaceIds = { ...(c.state.workspaceIds ?? {}), ...restored }
    c.saveState()
    context.root = c.root
  }

  function assignSessions(ws) {
    if (!ws) return
    for (const agent of context.agents.list()) {
      if (agent.appWorkspaceId && store.get(agent.appWorkspaceId)) continue
      const vanguard = context.workspaceRegistry.get(agent.workspaceId)
      let pathHint = vanguard?.path
      if (!pathHint) {
        try { pathHint = agent._workspacePath?.() } catch { /* ignore */ }
      }
      const owner = store.ownerForPath(pathHint)
      if (owner?.id === ws.id) {
        agent.appWorkspaceId = ws.id
        try { context.saveSession(agent) } catch { /* ignore */ }
      }
    }
  }

  async function activateWorkspace(ws) {
    const c = controller()
    if (!c) throw new Error('控制器尚未就绪')
    if (c.initialized() && c.root && samePath(c.root, ws.root)) {
      await ensureWorkspaceIds()
      assignSessions(ws)
      context.root = c.root
      return
    }
    if (c.initialized()) c.deactivate()
    await c.init(ws.root)
    await ensureWorkspaceIds()
    context.root = c.root
    assignSessions(ws)
  }

  async function bootActiveWorkspace() {
    const c = controller()
    if (!c) return
    let ws = store.active()
    if (ws?.archived) {
      const next = store.nextActiveAfter(ws.id)
      if (next) {
        store.setActive(next.id)
        ws = next
      } else {
        if (c.initialized()) c.deactivate()
        store.setActive(null)
        ws = null
      }
    }
    if (!ws) {
      if (c.initialized()) c.deactivate()
      context.root = null
      return
    }
    await activateWorkspace(ws)
    store.touch(ws.id)
  }

  function usageForWorkspace(id, samples = new Map()) {
    const total = { modelCalls: 0, inputTokens: 0, outputTokens: 0, totalTokens: 0, activeMs: 0, sessions: 0, running: 0 }
    for (const agent of context.agents.list()) {
      try {
        if (context.resolveAppWorkspaceId(agent) !== id) continue
        const usage = samples.get(agent.id) || agent.usageSnapshot()
        total.modelCalls += usage.modelCalls
        total.inputTokens += usage.inputTokens
        total.outputTokens += usage.outputTokens
        total.totalTokens += usage.totalTokens
        total.activeMs += usage.activeMs
        total.sessions += 1
        if (usage.running) total.running += 1
      } catch { /* skip broken session */ }
    }
    return total
  }

  function workspaceSummary(ws) {
    const c = controller()
    const active = store.activeId() === ws.id
    let state = null
    let loadError = ''
    if (active && c?.initialized() && samePath(c.root, ws.root)) {
      state = c.state
    } else {
      const disk = workspaceStateFromDisk(ws)
      state = disk.state
      loadError = disk.error
    }
    const challenges = challengeList(state)
      .filter(ch => !ch.archived)
      .map(ch => {
        const agent = active && ch.solverSessionId ? context.agents.get(ch.solverSessionId) : null
        return {
          id: ch.id,
          title: ch.title,
          category: ch.category,
          status: ch.status,
          solverRunning: Boolean(agent?.status === 'running'),
          awaitingAttention: Boolean(ch.awaitingAttention),
          archived: Boolean(ch.archived),
          updatedAt: ch.updatedAt || ch.createdAt || null,
        }
      })
      .sort((a, b) => String(b.updatedAt || '').localeCompare(String(a.updatedAt || '')))
    const archivedCount = challengeList(state).filter(ch => ch.archived).length
    return {
      ...ws,
      active,
      switchLocked: active && runningInfo().count > 0,
      loadError,
      challenges,
      archivedCount,
      counts: {
        total: challenges.length,
        solved: challenges.filter(ch => ch.status === 'solved').length,
        running: challenges.filter(ch => ch.solverRunning || ch.status === 'creating').length,
      },
      usage: usageForWorkspace(ws.id),
    }
  }

  function buildOverview() {
    const c = controller()
    const ws = store.active()
    if (!ws) return { ok: true, initialized: false, activeWorkspace: null, state: null, usage: null, serverTime: nowIso() }
    if (!c?.initialized() || !samePath(c.root, ws.root)) {
      return {
        ok: true,
        initialized: false,
        activeWorkspace: ws,
        state: null,
        error: '活动工作空间尚未加载到控制器，请重新选择工作空间或重启应用。',
        usage: usageForWorkspace(ws.id),
        serverTime: nowIso(),
      }
    }
    const state = c.uiState()
    const samples = new Map(context.agents.list().map(agent => [agent.id, agent.usageSnapshot()]))
    const challenges = challengeList(state).map(ch => {
      const agent = ch.solverSessionId ? context.agents.get(ch.solverSessionId) : null
      let appWorkspaceId = null
      try { appWorkspaceId = agent ? context.resolveAppWorkspaceId(agent) : ws.id } catch { appWorkspaceId = ws.id }
      return {
        ...ch,
        tags: Array.isArray(ch.tags) ? ch.tags : [],
        archived: Boolean(ch.archived),
        appWorkspaceId,
        solverSessionId: ch.solverSessionId || null,
        solverRunning: Boolean(agent?.status === 'running'),
        currentModel: ch.currentModel || (agent ? agent.model.current() : null),
        usage: agent ? samples.get(agent.id) : null,
        activity: agent ? agent.activitySnapshot() : null,
        sessionExists: Boolean(agent),
      }
    })
    const llm = context.llm
    const selection = llm.currentSelection()
    const provider = llm.provider(selection.provider)
    return {
      ok: true,
      initialized: true,
      activeWorkspace: ws,
      state: { ...state, challenges },
      usage: usageForWorkspace(ws.id, samples),
      model: { selection, configured: Boolean(provider && llm.apiKey(provider)) },
      serverTime: nowIso(),
    }
  }

  function findChallenge(challengeId) {
    const c = controller()
    if (!c?.initialized()) throw Object.assign(new Error('CTF 模式尚未初始化'), { statusCode: 400 })
    const ch = c.state?.challenges?.[String(challengeId ?? '').trim()]
    if (!ch) throw Object.assign(new Error('题目不存在'), { statusCode: 404 })
    return ch
  }

  function listWorkspaces() {
    return {
      ok: true,
      activeId: store.activeId(),
      workspaces: store.list().map(workspaceSummary),
      recoveryWarning: [store.recoveryWarning, controller()?.stateWarning, context.sessionWarning].filter(Boolean).join(' '),
    }
  }

  async function switchBlocked() {
    const info = runningInfo()
    if (!info.count) return null
    return {
      ok: false,
      code: 'tasks_running',
      error: `当前工作空间还有 ${info.count} 个任务正在运行或启动中。为避免中断任务或写入错误目录，请先等待结束或停止后再切换。`,
      running: info,
    }
  }

  async function activateById(id) {
    if (!id) throw new Error('缺少工作空间 ID')
    if (id === store.activeId()) {
      store.touch(id)
      return store.get(id)
    }
    const ws = store.get(id)
    if (!ws) throw Object.assign(new Error('工作空间不存在'), { statusCode: 404 })
    if (ws.archived) throw Object.assign(new Error('该工作空间已归档，请先恢复后再打开'), { statusCode: 400 })
    const blocked = await switchBlocked()
    if (blocked) throw Object.assign(new Error(blocked.error), { statusCode: 409, info: blocked })
    await activateWorkspace(ws)
    store.setActive(ws.id)
    return ws
  }

  async function createWorkspace(body) {
    const registerOnly = body.registerOnly === true
    const blocked = registerOnly ? null : await switchBlocked()
    if (blocked) throw Object.assign(new Error(blocked.error), { statusCode: 409, info: blocked })
    const previous = store.active()
    if (body.openExisting) {
      const existing = store.findByRoot(body.root)
      if (existing) {
        if (existing.archived) throw Object.assign(new Error('该工作空间已归档，请先恢复后再打开'), { statusCode: 409 })
        if (registerOnly) return existing
        if (existing.id === store.activeId()) {
          store.touch(existing.id)
          return existing
        }
        return activateById(existing.id)
      }
    }
    const ws = store.create({
      name: body.name,
      root: body.root,
      icon: body.icon,
      color: body.color,
      activate: false,
    })
    if (registerOnly) return ws
    try {
      await activateWorkspace(ws)
      store.setActive(ws.id)
      return ws
    } catch (error) {
      store.remove(ws.id)
      try {
        if (previous) {
          await activateWorkspace(previous)
          store.setActive(previous.id)
        } else if (controller()?.initialized()) {
          controller().deactivate()
          store.setActive(null)
        }
      } catch { /* best effort rollback */ }
      throw error
    }
  }

  async function archiveWorkspace(body) {
    const id = String(body.id || '')
    const ws = store.get(id)
    if (!ws) throw Object.assign(new Error('工作空间不存在'), { statusCode: 404 })
    const archived = body.archived === undefined ? true : Boolean(body.archived)
    if (!archived) return { ok: true, workspace: store.update(id, { archived: false }), activeId: store.activeId() }
    if (store.activeId() === id) {
      const blocked = await switchBlocked()
      if (blocked) throw Object.assign(new Error(blocked.error), { statusCode: 409, info: blocked })
      const next = store.nextActiveAfter(id)
      const updated = store.update(id, { archived: true })
      if (next) {
        try {
          await activateWorkspace(next)
          store.setActive(next.id)
        } catch (error) {
          store.update(id, { archived: false })
          throw error
        }
      } else {
        controller()?.deactivate()
        store.setActive(null)
        context.root = null
      }
      return { ok: true, workspace: updated, activeId: store.activeId() }
    }
    return { ok: true, workspace: store.update(id, { archived: true }), activeId: store.activeId() }
  }

  function removeManagedDirectories(ws) {
    const removed = []
    const failed = []
    for (const name of VANGUARD_MANAGED_DIRS) {
      const target = path.join(ws.root, name)
      if (!target.startsWith(ws.root + path.sep) && !samePath(path.dirname(target), ws.root)) {
        failed.push({ name, error: '路径校验失败' })
        continue
      }
      let stat
      try { stat = fs.lstatSync(target) } catch (error) {
        if (error?.code === 'ENOENT') continue
        failed.push({ name, error: error?.message || String(error) })
        continue
      }
      try {
        if (stat.isSymbolicLink()) fs.unlinkSync(target)
        else if (stat.isDirectory()) fs.rmSync(target, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 })
        else fs.rmSync(target, { force: true })
        removed.push(name)
      } catch (error) {
        failed.push({ name, error: error?.message || String(error) })
      }
    }
    return { removed, failed }
  }

  async function deleteWorkspace(body) {
    const id = String(body.id || '')
    const ws = store.get(id)
    if (!ws) throw Object.assign(new Error('工作空间不存在'), { statusCode: 404 })
    const deleteFiles = Boolean(body.deleteFiles)
    if (body.confirm !== true) throw Object.assign(new Error('删除工作空间需要明确确认'), { statusCode: 400 })
    if (deleteFiles && String(body.confirmName ?? '').trim() !== ws.name) {
      throw Object.assign(new Error('二次确认失败：请输入完整的工作空间名称'), { statusCode: 400 })
    }
    const active = store.activeId() === id
    if (active) {
      const blocked = await switchBlocked()
      if (blocked) throw Object.assign(new Error(blocked.error), { statusCode: 409, info: blocked })
      const next = store.nextActiveAfter(id)
      if (next) {
        await activateWorkspace(next)
        store.setActive(next.id)
      } else {
        controller()?.deactivate()
        store.setActive(null)
        context.root = null
      }
    }
    const removedSessions = context.deleteSessionsForWorkspace(id)
    let fileResult = { removed: [], failed: [] }
    if (deleteFiles) fileResult = removeManagedDirectories(ws)
    store.remove(id)
    return {
      ok: true,
      activeId: store.activeId(),
      removedSessions,
      deleteFiles,
      deletedDirs: fileResult.removed,
      failedDirs: fileResult.failed,
    }
  }

  function workspaceStats() {
    return store.list().map(workspaceSummary)
  }

  async function handle(req, res, url) {
    const method = req.method || 'GET'
    const p = url.pathname

    if (method === 'GET' && p === '/host/events') {
      // Registered by server.mjs (needs direct access to subscribers).
      return false
    }

    if (method === 'GET' && p === '/app/sandbox/status') {
      try {
        const status = context.sandbox?.sandboxStatus?.() || null
        json(res, 200, status ? { ...status, ok: true } : { ok: false, error: '沙盒管理器尚未就绪' })
      } catch (error) {
        json(res, 500, { ok: false, error: error?.message || String(error) })
      }
      return true
    }
    if (method === 'POST' && p === '/app/sandbox/enable-wsl') {
      try {
        if (!context.sandbox?.installWsl2Support) throw new Error('沙盒管理器尚未就绪')
        const result = await context.sandbox.installWsl2Support()
        json(res, 200, { ...result, ok: true, status: context.sandbox.sandboxStatus?.() || null })
      } catch (error) {
        json(res, error?.statusCode || 400, { ok: false, error: error?.message || String(error) })
      }
      return true
    }
    if (method === 'POST' && p === '/app/sandbox/import-bundled') {
      try {
        if (!context.sandbox?.ensureBundledWslImported) throw new Error('沙盒管理器尚未就绪')
        const promise = context.sandbox.ensureBundledWslImported({ force: true, trigger: 'manual' })
        const status = context.sandbox.sandboxStatus?.() || null
        if (!status?.import?.inProgress) {
          const result = await promise
          if (!result?.ok && !result?.alreadyImported) {
            json(res, 400, {
              ok: false,
              error: result?.message || result?.error || '无法导入离线 WSL2 沙盒',
              code: result?.reason || 'import_failed',
              status,
            })
            return true
          }
          json(res, 200, { ...result, ok: true, status: context.sandbox.sandboxStatus?.() || status })
          return true
        }
        json(res, 202, {
          ok: true,
          started: true,
          message: '已开始导入离线 WSL2 沙盒；首次导入可能需要 1–3 分钟，完成后会自动切换到 WSL2 沙盒。',
          status,
        })
      } catch (error) {
        json(res, error?.statusCode || 500, { ok: false, error: error?.message || String(error) })
      }
      return true
    }

    if (method === 'GET' && p === '/host/workspaces') {
      json(res, 200, listWorkspaces())
      return true
    }
    if (method === 'POST' && p === '/host/workspaces/create') {
      try {
        const body = await readBody(req)
        const ws = await createWorkspace(body)
        json(res, 200, { ok: true, workspace: ws, ...listWorkspaces() })
      } catch (error) {
        json(res, error?.statusCode || 400, { ok: false, error: error?.message || String(error), ...(error?.info || {}) })
      }
      return true
    }
    if (method === 'POST' && p === '/host/workspaces/activate') {
      try {
        const body = await readBody(req)
        const ws = await activateById(String(body.id || ''))
        json(res, 200, { ok: true, activeId: ws.id, workspace: ws })
      } catch (error) {
        json(res, error?.statusCode || 400, { ok: false, error: error?.message || String(error), ...(error?.info || {}) })
      }
      return true
    }
    if (method === 'POST' && p === '/host/workspaces/update') {
      try {
        const body = await readBody(req)
        const ws = store.update(String(body.id || ''), {
          name: body.name,
          icon: body.icon,
          color: body.color,
        })
        json(res, 200, { ok: true, workspace: ws, activeId: store.activeId() })
      } catch (error) {
        json(res, 400, { ok: false, error: error?.message || String(error) })
      }
      return true
    }
    if (method === 'POST' && p === '/host/workspaces/archive') {
      try {
        json(res, 200, await archiveWorkspace(await readBody(req)))
      } catch (error) {
        json(res, error?.statusCode || 400, { ok: false, error: error?.message || String(error), ...(error?.info || {}) })
      }
      return true
    }
    if (method === 'POST' && p === '/host/workspaces/delete') {
      try {
        json(res, 200, await deleteWorkspace(await readBody(req)))
      } catch (error) {
        json(res, error?.statusCode || 400, { ok: false, error: error?.message || String(error), ...(error?.info || {}) })
      }
      return true
    }
    if (method === 'GET' && p === '/host/overview') {
      try {
        json(res, 200, buildOverview())
      } catch (error) {
        json(res, 500, { ok: false, error: error?.message || String(error) })
      }
      return true
    }
    if (method === 'GET' && p === '/host/activity') {
      json(res, 200, { ok: true, running: runningInfo(), serverTime: nowIso() })
      return true
    }

    if (method === 'GET' && p === '/host/session') {
      const id = url.searchParams.get('id') || ''
      const agent = context.agents.get(id)
      if (!agent) {
        // A staged challenge already has a session id but no agent yet. This is an expected state,
        // so return HTTP 200 with ok=false to keep the browser console clean.
        json(res, 200, { ok: false, error: '会话尚未启动', code: 'session_not_started' })
        return true
      }
      const snapshot = safeSession(agent.chatSnapshot())
      snapshot.appWorkspaceId = context.resolveAppWorkspaceId(agent)
      const role = controller()?.roleFor?.(id)
      snapshot.challengeId = role?.challengeId || null
      json(res, 200, { ok: true, ...snapshot })
      return true
    }
    if (method === 'POST' && p === '/host/session/model') {
      try {
        const body = await readBody(req)
        const agent = context.agents.get(String(body.sessionId || ''))
        if (!agent) throw Object.assign(new Error('会话不存在'), { statusCode: 404 })
        const providerId = String(body.provider || '')
        const modelId = String(body.model || '')
        const provider = context.llm.provider(providerId)
        if (!provider || !(provider.models || []).some(model => model.id === modelId)) {
          throw new Error('所选模型不在当前供应商的模型目录中')
        }
        agent.model.select({ provider: providerId, model: modelId })
        context.saveSession(agent)
        json(res, 200, { ok: true, model: agent.model.current() })
      } catch (error) {
        json(res, 400, { ok: false, error: error?.message || String(error) })
      }
      return true
    }

    if (method === 'POST' && p === '/host/challenge/stop') {
      try {
        const body = await readBody(req)
        const c = controller()
        const ch = findChallenge(body.challengeId)
        c.stopChallenge(ch.id)
        const agent = ch.solverSessionId ? context.agents.get(ch.solverSessionId) : null
        if (body.mode === 'stop' && agent) {
          // "停止" also drops queued follow-ups; "暂停" leaves them for later.
          agent._queue = []
        }
        json(res, 200, { ok: true, mode: body.mode === 'stop' ? 'stop' : 'pause' })
      } catch (error) {
        json(res, error?.statusCode || 400, { ok: false, error: error?.message || String(error) })
      }
      return true
    }
    if (method === 'POST' && p === '/host/challenge/remote') {
      try {
        const body = await readBody(req)
        const c = controller()
        const ch = findChallenge(body.challengeId)
        const text = String(body.text || '').trim()
        if (!text) throw new Error('请填写远程环境地址或补充说明')
        await c.provideRemote(ch.id, text, 'user')
        json(res, 200, { ok: true })
      } catch (error) {
        json(res, error?.statusCode || 400, { ok: false, error: error?.message || String(error) })
      }
      return true
    }
    if (method === 'POST' && p === '/host/challenge/archive') {
      try {
        const body = await readBody(req)
        const c = controller()
        const ch = findChallenge(body.challengeId)
        const agent = ch.solverSessionId ? context.agents.get(ch.solverSessionId) : null
        if (Boolean(body.archived) && agent?.status === 'running') {
          throw Object.assign(new Error('该题任务正在运行，请先暂停或停止任务，再归档题目。'), { statusCode: 409 })
        }
        c.updateChallenge(ch.id, { archived: Boolean(body.archived) })
        json(res, 200, { ok: true, archived: Boolean(ch.archived) })
      } catch (error) {
        json(res, error?.statusCode || 400, { ok: false, error: error?.message || String(error) })
      }
      return true
    }
    if (method === 'POST' && p === '/host/challenge/delete') {
      try {
        const body = await readBody(req)
        const c = controller()
        const ch = findChallenge(body.challengeId)
        const agent = ch.solverSessionId ? context.agents.get(ch.solverSessionId) : null
        if (agent?.status === 'running') {
          throw Object.assign(new Error('该题任务正在运行，请先暂停或停止任务，再删除题目。'), { statusCode: 409 })
        }
        if (body.confirm !== true) throw new Error('删除题目需要明确确认')
        const solverSessionId = ch.solverSessionId
        const result = c.deleteChallenge(ch.id)
        if (solverSessionId) context.deleteSession(solverSessionId)
        json(res, 200, { ok: true, dirDeleteWarning: result?.dirDeleteWarning || null })
      } catch (error) {
        json(res, error?.statusCode || 400, { ok: false, error: error?.message || String(error) })
      }
      return true
    }
    if (method === 'GET' && p === '/host/challenge/files') {
      try {
        const ch = findChallenge(url.searchParams.get('challengeId') || '')
        const root = fs.realpathSync.native(ch.absDir)
        const stats = { count: 0, truncated: false }
        const nodes = readDirectoryTree(root, root, stats, 0)
        json(res, 200, {
          ok: true,
          root: ch.absDir,
          title: ch.title,
          nodes,
          count: stats.count,
          truncated: stats.truncated,
          generatedAt: nowIso(),
        })
      } catch (error) {
        json(res, error?.statusCode || 500, { ok: false, error: error?.message || String(error) })
      }
      return true
    }
    if (method === 'GET' && p === '/host/challenge/file') {
      try {
        const ch = findChallenge(url.searchParams.get('challengeId') || '')
        const relative = String(url.searchParams.get('path') || '').replaceAll('\\', '/')
        if (!relative || relative.includes('\0')) throw new Error('缺少文件路径')
        const base = fs.realpathSync.native(ch.absDir)
        const target = path.resolve(base, relative.replaceAll('/', path.sep))
        if (!isInside(base, target)) throw Object.assign(new Error('文件路径超出了题目工作目录'), { statusCode: 400 })
        if (!fs.existsSync(target)) throw Object.assign(new Error('文件不存在，可能已被移动或删除'), { statusCode: 404 })
        const stat = fs.statSync(target)
        if (!stat.isFile()) throw new Error('只能预览文件')
        const realTarget = fs.realpathSync.native(target)
        if (!isInside(base, realTarget)) throw Object.assign(new Error('文件路径超出了题目工作目录'), { statusCode: 400 })
        const ext = path.extname(realTarget).toLowerCase()
        const displayName = path.basename(realTarget)
        if (IMAGE_MIME[ext]) {
          if (stat.size > 8 * 1024 * 1024) {
            json(res, 200, { ok: true, type: 'binary', name: displayName, path: relative, size: stat.size, reason: '图片超过 8MB，无法在界面内预览。' })
            return true
          }
          json(res, 200, {
            ok: true,
            type: 'image',
            name: displayName,
            path: relative,
            size: stat.size,
            mime: IMAGE_MIME[ext],
            dataBase64: fs.readFileSync(realTarget).toString('base64'),
          })
          return true
        }
        let buffer
        try { buffer = fs.readFileSync(realTarget) } catch (error) {
          throw Object.assign(new Error('读取文件失败：' + (error?.message || String(error))), { statusCode: 500 })
        }
        const binary = buffer.subarray(0, 4096).includes(0)
        if (binary || (!TEXT_EXTENSIONS.has(ext) && !/^[\x09\x0a\x0d\x20-\x7e\u0080-\uffff]*$/.test(buffer.subarray(0, 4096).toString('utf8')))) {
          json(res, 200, { ok: true, type: 'binary', name: displayName, path: relative, size: stat.size, reason: '二进制文件暂不支持在界面内预览，可以点击「打开目录」使用本地工具查看。' })
          return true
        }
        const limit = 800 * 1024
        const truncated = buffer.length > limit
        const text = buffer.subarray(0, limit).toString('utf8')
        json(res, 200, {
          ok: true,
          type: 'text',
          name: displayName,
          path: relative,
          size: stat.size,
          truncated,
          language: LANGUAGE_BY_EXT[ext] || 'text',
          content: redactSensitiveText(text),
        })
      } catch (error) {
        json(res, error?.statusCode || 500, { ok: false, error: error?.message || String(error), code: error?.statusCode === 404 ? 'file_not_found' : undefined })
      }
      return true
    }
    if (method === 'POST' && p === '/host/open-dir') {
      try {
        const body = await readBody(req)
        let target = ''
        if (body.challengeId) {
          target = findChallenge(body.challengeId).absDir
        } else if (body.workspaceId) {
          const ws = store.get(String(body.workspaceId))
          if (!ws) throw new Error('工作空间不存在')
          target = ws.root
        } else if (body.kind === 'workspace') {
          const ws = store.active()
          if (!ws) throw new Error('当前没有活动工作空间')
          target = ws.root
        }
        if (!target || !fs.existsSync(target)) throw new Error('目录不存在')
        openLocalDirectory(target)
        json(res, 200, { ok: true })
      } catch (error) {
        json(res, 400, { ok: false, error: error?.message || String(error) })
      }
      return true
    }
    if (method === 'GET' && p === '/host/challenge/export') {
      try {
        const ch = findChallenge(url.searchParams.get('challengeId') || '')
        const wpPath = path.join(ch.absDir, 'wp.md')
        if (!fs.existsSync(wpPath)) {
          throw Object.assign(new Error('该题尚未生成题解文档（wp.md）。可以先在会话中让 Agent 整理题解。'), { statusCode: 404 })
        }
        const content = fs.readFileSync(wpPath, 'utf8')
        const safeTitle = String(ch.title || 'challenge').replace(/[\\/:*?"<>|\r\n]+/g, '_').slice(0, 80)
        json(res, 200, { ok: true, filename: `${safeTitle}-题解.md`, content, bytes: Buffer.byteLength(content), title: ch.title })
      } catch (error) {
        json(res, error?.statusCode || 500, { ok: false, error: error?.message || String(error) })
      }
      return true
    }

    return false
  }

  return {
    handle,
    bootActiveWorkspace,
    runningInfo,
    activateWorkspace,
    buildOverview,
    listWorkspaces,
    safeSession,
  }
}
