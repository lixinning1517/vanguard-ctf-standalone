import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export const WORKSPACE_ICONS = ['folder', 'shield', 'flag', 'target', 'bug', 'terminal', 'book', 'flask', 'rocket', 'trophy', 'globe', 'code']
export const WORKSPACE_COLORS = ['#5b8cff', '#8b7cf6', '#e06c9f', '#e2a04b', '#3fb68b', '#4aa8c2', '#c66b5b', '#9aa4b2']

/** Directories owned by Vanguard inside a workspace root. Never delete the root itself. */
export const VANGUARD_MANAGED_DIRS = ['.ctf', 'CTF', '理论题', '最终题解wp']

function nowIso() {
  return new Date().toISOString()
}

function expandHome(input) {
  const raw = String(input ?? '').trim()
  if (raw === '~') return os.homedir()
  if (raw.startsWith('~/') || raw.startsWith('~\\')) return path.join(os.homedir(), raw.slice(2))
  return raw
}

function normRoot(input) {
  const raw = expandHome(input)
  if (!raw) throw new Error('请选择或填写本地工作目录')
  const resolved = path.resolve(raw)
  let real = resolved
  try { real = fs.realpathSync.native(resolved) } catch { /* directory may not exist yet */ }
  return { resolved, real }
}

// Resolve an existing ancestor too, so a new child through a symlink is checked before mkdir.
function canonicalDestination(dir) {
  try { return fs.realpathSync.native(dir) } catch (err) {
    if (err.code !== 'ENOENT' || path.dirname(dir) === dir) throw err
    return path.join(canonicalDestination(path.dirname(dir)), path.basename(dir))
  }
}

function containsPath(parent, child) {
  const rel = path.relative(parent, child)
  return !path.isAbsolute(rel) && rel !== '..' && !rel.startsWith('..' + path.sep)
}

function normalizeColor(value, fallback) {
  const raw = String(value ?? '').trim()
  return /^#[0-9a-fA-F]{6}$/.test(raw) ? raw.toLowerCase() : fallback
}

function normalizeIcon(value, fallback = 'folder') {
  return WORKSPACE_ICONS.includes(value) ? value : fallback
}

function normalizeName(value, fallback) {
  const name = String(value ?? '').replace(/\s+/g, ' ').trim().slice(0, 60)
  return name || fallback
}

function writeAtomic(file, data, mode = 0o600) {
  const tmp = file + '.tmp'
  fs.writeFileSync(tmp, data, { mode })
  fs.renameSync(tmp, file)
}

/**
 * User-facing workspaces. The legacy `workspaces.json` in the host is a registry of vanguard's
 * internal subdirectories (CTF / 理论题 / 最终题解wp); this store is the product-level container.
 */
export class WorkspaceStore {
  constructor(home) {
    this.home = home
    this.file = path.join(home, 'app-workspaces.json')
    this.data = { version: 1, activeId: null, workspaces: [] }
    this.recoveryWarning = ''
    this.load()
  }

  load() {
    try {
      if (!fs.existsSync(this.file)) return
      const raw = fs.readFileSync(this.file, 'utf8')
      const parsed = JSON.parse(raw)
      if (!parsed || typeof parsed !== 'object' || !Array.isArray(parsed.workspaces)) throw new Error('invalid workspace registry')
      const seen = new Set()
      const list = []
      for (const item of parsed.workspaces) {
        if (!item || typeof item.id !== 'string' || !item.id || seen.has(item.id)) continue
        if (typeof item.root !== 'string' || !item.root.trim()) continue
        seen.add(item.id)
        list.push({
          id: item.id,
          name: normalizeName(item.name, path.basename(item.root) || '工作空间'),
          root: item.root,
          icon: normalizeIcon(item.icon),
          color: normalizeColor(item.color, WORKSPACE_COLORS[0]),
          archived: Boolean(item.archived),
          createdAt: item.createdAt || nowIso(),
          lastOpenedAt: item.lastOpenedAt === "" ? "" : item.lastOpenedAt || item.createdAt || nowIso(),
        })
      }
      this.data = {
        version: 1,
        activeId: list.some(item => item.id === parsed.activeId) ? parsed.activeId : null,
        workspaces: list,
      }
    } catch (error) {
      try {
        const backup = this.file + `.corrupt-${Date.now()}.json`
        fs.copyFileSync(this.file, backup)
        this.recoveryWarning = `工作空间注册表无法读取，已备份为 ${path.basename(backup)}。请重新创建或打开工作空间。`
      } catch {
        this.recoveryWarning = '工作空间注册表无法读取。请重新创建或打开工作空间。'
      }
      this.data = { version: 1, activeId: null, workspaces: [] }
    }
  }

  persist() {
    fs.mkdirSync(this.home, { recursive: true })
    this.data.workspaces = this.data.workspaces.map(item => ({
      id: item.id,
      name: item.name,
      root: item.root,
      icon: item.icon,
      color: item.color,
      archived: Boolean(item.archived),
      createdAt: item.createdAt,
      lastOpenedAt: item.lastOpenedAt,
    }))
    writeAtomic(this.file, JSON.stringify(this.data, null, 2) + '\n')
  }

  list({ includeArchived = true } = {}) {
    return this.data.workspaces
      .filter(item => includeArchived || !item.archived)
      .map(item => ({ ...item }))
  }

  get(id) {
    return this.data.workspaces.find(item => item.id === id) || null
  }

  active() {
    return this.get(this.data.activeId)
  }

  activeId() {
    return this.data.activeId
  }

  setActive(id) {
    if (id && !this.get(id)) throw new Error('工作空间不存在')
    this.data.activeId = id || null
    if (id) {
      const ws = this.get(id)
      ws.lastOpenedAt = nowIso()
    }
    this.persist()
  }

  touch(id) {
    const ws = this.get(id)
    if (!ws) return
    ws.lastOpenedAt = nowIso()
    this.persist()
  }

  findByRoot(rootInput) {
    const { real } = normRoot(rootInput)
    const key = process.platform === 'win32' ? real.toLowerCase() : real
    return this.data.workspaces.find(item => {
      let other = item.root
      try { other = fs.realpathSync.native(item.root) } catch { /* keep stored */ }
      return (process.platform === 'win32' ? other.toLowerCase() : other) === key
    }) || null
  }

  create({ name, root: rootInput, icon, color, activate = false } = {}) {
    let { resolved, real } = normRoot(rootInput)
    if (path.parse(resolved).root === resolved) throw new Error('不能直接把磁盘根目录作为工作空间')
    const checkRoot = dir => {
      if (path.parse(dir).root === dir) throw new Error('不能直接把磁盘根目录作为工作空间')
      for (const ws of this.data.workspaces) {
        if (containsPath(ws.root, dir) || containsPath(dir, ws.root)) {
          throw new Error(`工作目录与「${ws.name}」重叠，请使用独立目录`)
        }
      }
    }
    checkRoot(canonicalDestination(resolved))
    fs.mkdirSync(resolved, { recursive: true })
    real = fs.realpathSync.native(resolved)
    checkRoot(real)
    if (!fs.statSync(real).isDirectory()) throw new Error('本地工作目录必须是文件夹')
    const duplicate = this.findByRoot(real)
    if (duplicate) throw new Error(`这个目录已经属于工作空间「${duplicate.name}」`)
    const ws = {
      id: 'wsp_' + crypto.randomBytes(6).toString('hex'),
      name: normalizeName(name, path.basename(real) || '工作空间'),
      root: real,
      icon: normalizeIcon(icon),
      color: normalizeColor(color, WORKSPACE_COLORS[this.data.workspaces.length % WORKSPACE_COLORS.length]),
      archived: false,
      createdAt: nowIso(),
      lastOpenedAt: activate ? nowIso() : '',
    }
    this.data.workspaces.push(ws)
    if (activate) this.data.activeId = ws.id
    this.persist()
    return { ...ws }
  }

  update(id, patch = {}) {
    const ws = this.get(id)
    if (!ws) throw new Error('工作空间不存在')
    if (patch.name !== undefined) ws.name = normalizeName(patch.name, ws.name)
    if (patch.icon !== undefined) ws.icon = normalizeIcon(patch.icon, ws.icon)
    if (patch.color !== undefined) ws.color = normalizeColor(patch.color, ws.color)
    if (patch.archived !== undefined) ws.archived = Boolean(patch.archived)
    this.persist()
    return { ...ws }
  }

  remove(id) {
    const index = this.data.workspaces.findIndex(item => item.id === id)
    if (index < 0) return null
    const [removed] = this.data.workspaces.splice(index, 1)
    if (this.data.activeId === id) this.data.activeId = null
    this.persist()
    return { ...removed }
  }

  /** Register the legacy active root the first time the new registry is used. */
  ensureLegacy(legacyRoot) {
    if (this.data.workspaces.length > 0) return null
    const root = String(legacyRoot ?? '').trim()
    if (!root) return null
    let real
    try { real = fs.realpathSync.native(root) } catch { return null }
    const ws = {
      id: 'wsp_' + crypto.createHash('sha1').update(real.toLowerCase()).digest('hex').slice(0, 12),
      name: path.basename(real) || '默认工作空间',
      root: real,
      icon: 'folder',
      color: WORKSPACE_COLORS[0],
      archived: false,
      createdAt: nowIso(),
      lastOpenedAt: nowIso(),
    }
    this.data.workspaces.push(ws)
    this.data.activeId = ws.id
    this.persist()
    return { ...ws }
  }

  /** Longest-prefix owner lookup for paths inside workspace roots. */
  ownerForPath(input) {
    if (!input) return null
    let target = path.resolve(String(input))
    try { target = fs.realpathSync.native(target) } catch { /* keep */ }
    const targetKey = process.platform === 'win32' ? target.toLowerCase() : target
    let best = null
    let bestLen = -1
    for (const ws of this.data.workspaces) {
      let root = ws.root
      try { root = fs.realpathSync.native(root) } catch { /* keep stored */ }
      const rootKey = process.platform === 'win32' ? root.toLowerCase() : root
      const prefix = rootKey.endsWith(path.sep) ? rootKey : rootKey + path.sep
      if (targetKey === rootKey || targetKey.startsWith(prefix)) {
        if (rootKey.length > bestLen) {
          best = ws
          bestLen = rootKey.length
        }
      }
    }
    return best
  }

  nextActiveAfter(excludeId) {
    return this.data.workspaces
      .filter(item => !item.archived && item.lastOpenedAt && item.id !== excludeId)
      .sort((a, b) => String(b.lastOpenedAt).localeCompare(String(a.lastOpenedAt)))[0] || null
  }
}
