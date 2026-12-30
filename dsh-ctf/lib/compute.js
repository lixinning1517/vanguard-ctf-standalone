import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile, execFileSync, spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { findPython } from './export.js'
import { ensureDir, nowIso, randomId, readJsonOrUndefined, writeJsonAtomic } from './util.js'

const NODES_FILE = 'vanguard-ctf-nodes.enc.json'
const COMPUTE_CFG_FILE = 'vanguard-ctf-compute.json'
const VALID_AUTH_TYPES = new Set(['ssh_key', 'password', 'ssh_config', 'winrm'])
const VALID_OS_TYPES = new Set(['linux', 'windows', 'auto'])
const VALID_PERF_PROFILES = new Set(['auto', 'eco', 'balanced', 'turbo'])
const SKIP_GIT_HOSTS = new Set(['github.com', 'gitlab.com', 'gitee.com', 'bitbucket.org', 'ssh.github.com'])

function normalizePerfProfile(raw) {
  const s = String(raw ?? 'auto').trim().toLowerCase()
  return VALID_PERF_PROFILES.has(s) ? s : 'auto'
}

function clampNum(raw, lo, hi, fallback) {
  const n = Number(raw)
  if (!Number.isFinite(n)) return fallback
  return Math.max(lo, Math.min(hi, n))
}

function clampInt(raw, lo, hi, fallback) {
  const n = Number(raw)
  if (!Number.isFinite(n)) return fallback
  return Math.max(lo, Math.min(hi, Math.floor(n)))
}

const PRESSURE_LABELS = {
  normal: '正常',
  elevated: '偏高',
  high: '高负载·建议卸载',
  critical: '内存告警·限流保护',
}

let _lastCpuSample = null

function _sampleCpuLoadPct() {
  const cpus = os.cpus() || []
  let idle = 0
  let total = 0
  for (const c of cpus) {
    const t = c.times || {}
    const sum = (t.user || 0) + (t.nice || 0) + (t.sys || 0) + (t.idle || 0) + (t.irq || 0)
    idle += (t.idle || 0)
    total += sum
  }
  const prev = _lastCpuSample
  _lastCpuSample = { idle, total }
  if (!prev || total <= prev.total) return null
  const dTotal = total - prev.total
  const dIdle = idle - prev.idle
  return Math.max(0, Math.min(100, Math.round((1 - (dIdle / dTotal)) * 100)))
}

export function localResourceTelemetry(cfgInput = {}) {
  const cpus = os.cpus() || []
  const cpuThreads = cpus.length || 1
  const totalBytes = os.totalmem()
  const freeBytes = os.freemem()
  const totalRamGb = Math.round((totalBytes / (1024 ** 3)) * 10) / 10
  const freeRamGb = Math.round((freeBytes / (1024 ** 3)) * 10) / 10
  const ramLoadPct = totalBytes > 0 ? Math.max(0, Math.min(100, Math.round((1 - (freeBytes / totalBytes)) * 100))) : 0
  const cpuLoadPct = _sampleCpuLoadPct()

  const perfProfile = normalizePerfProfile(cfgInput.perfProfile)
  const autoOffloadRamGb = Math.round(clampNum(cfgInput.autoOffloadRamGb, 1, 64, 6) * 10) / 10
  const maxLocalWorkers = clampInt(cfgInput.maxLocalWorkers, 0, 32, 0)
  const maxConcurrentSolvers = clampInt(cfgInput.maxConcurrentSolvers, 0, 32, 0)

  let pressure = 'normal'
  if (freeRamGb < 2.0 || ramLoadPct >= 93) pressure = 'critical'
  else if (freeRamGb < autoOffloadRamGb || ramLoadPct >= 84) pressure = 'high'
  else if (freeRamGb < (autoOffloadRamGb + 3.0) || ramLoadPct >= 74) pressure = 'elevated'

  let offloadRecommended = false
  if (perfProfile === 'eco') {
    offloadRecommended = freeRamGb < (autoOffloadRamGb + 3.0) || ramLoadPct >= 75
  } else if (perfProfile === 'turbo') {
    offloadRecommended = freeRamGb < Math.min(3.0, autoOffloadRamGb) || ramLoadPct >= 90
  } else {
    offloadRecommended = freeRamGb < autoOffloadRamGb || ramLoadPct >= 84
  }

  let effectiveLocalWorkers = 2
  if (maxLocalWorkers > 0) {
    effectiveLocalWorkers = Math.max(1, Math.min(32, maxLocalWorkers))
  } else if (perfProfile === 'turbo') {
    effectiveLocalWorkers = pressure === 'critical' ? Math.max(2, Math.floor(cpuThreads / 3)) : cpuThreads
  } else if (perfProfile === 'balanced') {
    effectiveLocalWorkers = pressure === 'critical'
      ? 2
      : (pressure === 'high' ? Math.max(2, Math.floor(cpuThreads / 3)) : Math.max(2, Math.floor(cpuThreads / 2)))
  } else if (perfProfile === 'eco') {
    effectiveLocalWorkers = (pressure === 'high' || pressure === 'critical') ? 2 : Math.max(2, Math.min(4, Math.floor(cpuThreads / 4)))
  } else {
    if (pressure === 'critical') effectiveLocalWorkers = 2
    else if (pressure === 'high') effectiveLocalWorkers = Math.max(2, Math.floor(cpuThreads * 0.30))
    else if (pressure === 'elevated') effectiveLocalWorkers = Math.max(3, Math.floor(cpuThreads * 0.45))
    else effectiveLocalWorkers = Math.max(4, Math.floor(cpuThreads * 0.65))
  }

  let recommendedSolverCap = 0
  if (maxConcurrentSolvers > 0) {
    recommendedSolverCap = maxConcurrentSolvers
  } else if (perfProfile === 'turbo') {
    recommendedSolverCap = 0
  } else if (perfProfile === 'eco') {
    recommendedSolverCap = Math.max(2, Math.min(4, Math.floor(freeRamGb / 1.5) || 2))
  } else if (pressure === 'critical') {
    recommendedSolverCap = Math.max(2, Math.min(4, Math.floor(freeRamGb * 1.5) || 2))
  }

  return {
    cpuThreads,
    cpuModel: String(cpus[0]?.model || 'unknown').trim(),
    cpuLoadPct,
    totalRamGb,
    freeRamGb,
    ramLoadPct,
    perfProfile,
    autoOffloadRamGb,
    maxLocalWorkers,
    maxConcurrentSolvers,
    pressure,
    pressureLabel: PRESSURE_LABELS[pressure] || '正常',
    effectiveLocalWorkers,
    offloadRecommended,
    recommendedSolverCap,
    sampledAt: nowIso(),
  }
}

function normalizeOsType(raw) {
  const s = String(raw ?? 'linux').trim().toLowerCase()
  if (s === 'win' || s === 'win32' || s === 'windows') return 'windows'
  if (s === 'auto') return 'auto'
  return 'linux'
}

export const DEFAULT_COMPUTE_CONFIG = {
  wslEnabled: true,
  wslDistro: 'Kali-Linux',
  wslWorkRoot: '/tmp/ctf-work',
  remoteExecEnabled: true,
  discoverSshConfig: false,
  defaultRemoteNodeId: '',
  perfProfile: 'auto',
  autoOffloadRamGb: 6,
  maxLocalWorkers: 0,
  maxConcurrentSolvers: 0,
}

export function localHardwareSummary() {
  const cpus = os.cpus() || []
  const totalRamGb = Math.round((os.totalmem() / (1024 ** 3)) * 10) / 10
  const freeRamGb = Math.round((os.freemem() / (1024 ** 3)) * 10) / 10
  return {
    cpuThreads: cpus.length || 1,
    cpuModel: String(cpus[0]?.model || 'unknown').trim(),
    totalRamGb,
    freeRamGb,
  }
}

function normalizeTags(raw) {
  if (Array.isArray(raw)) {
    return [...new Set(raw.map(x => String(x ?? '').trim()).filter(Boolean))].slice(0, 12)
  }
  if (typeof raw === 'string') {
    return [...new Set(raw.split(/[,，\s]+/).map(x => x.trim()).filter(Boolean))].slice(0, 12)
  }
  return []
}

function normalizePort(raw, defaultPort = 22) {
  if (raw === undefined || raw === null || String(raw).trim() === '') return defaultPort
  const n = Number(raw)
  if (!Number.isFinite(n) || n < 1 || n > 65535) return defaultPort
  return Math.floor(n)
}

function normalizeWorkdir(raw, osType = 'linux') {
  const ot = normalizeOsType(osType)
  const s = String(raw ?? '').trim().replaceAll('\\', '/')
  if (!s) return ot === 'windows' ? 'C:/ctf-work' : '/tmp/ctf-work'
  if (ot === 'windows') {
    const m = /^\/?([A-Za-z]:)(\/.*)?$/.exec(s)
    if (m) return `${m[1].toUpperCase()}${m[2] || '/ctf-work'}`
    return `C:/${s.replace(/^\/+/, '')}`
  }
  if (!s.startsWith('/')) return `/tmp/${s.replace(/^\/+/, '')}`
  return s
}

const _cfgCacheByHome = new Map()

function _statSig(filePath) {
  try {
    const st = fs.statSync(filePath)
    return `${st.mtimeMs}:${st.size}`
  } catch {
    return 'missing'
  }
}

export function readComputeConfig(homeDir) {
  const file = path.join(homeDir, COMPUTE_CFG_FILE)
  const sig = _statSig(file)
  const cached = _cfgCacheByHome.get(homeDir)
  if (cached && cached.sig === sig) return cached.data
  const raw = sig === 'missing' ? undefined : readJsonOrUndefined(file)
  const merged = {
    ...DEFAULT_COMPUTE_CONFIG,
    ...(raw && typeof raw === 'object' ? raw : {}),
  }
  merged.wslEnabled = merged.wslEnabled !== false
  merged.wslDistro = String(merged.wslDistro || 'Kali-Linux').trim() || 'Kali-Linux'
  merged.wslWorkRoot = normalizeWorkdir(merged.wslWorkRoot)
  merged.remoteExecEnabled = merged.remoteExecEnabled !== false
  merged.discoverSshConfig = merged.discoverSshConfig === true
  merged.defaultRemoteNodeId = String(merged.defaultRemoteNodeId || '').trim()
  merged.perfProfile = normalizePerfProfile(merged.perfProfile)
  merged.autoOffloadRamGb = Math.round(clampNum(merged.autoOffloadRamGb, 1, 64, 6) * 10) / 10
  merged.maxLocalWorkers = clampInt(merged.maxLocalWorkers, 0, 32, 0)
  merged.maxConcurrentSolvers = clampInt(merged.maxConcurrentSolvers, 0, 32, 0)
  _cfgCacheByHome.set(homeDir, { sig, data: merged })
  return merged
}

export function writeComputeConfig(homeDir, patch = {}) {
  ensureDir(homeDir)
  const cur = readComputeConfig(homeDir)
  const next = {
    wslEnabled: patch.wslEnabled !== undefined ? Boolean(patch.wslEnabled) : cur.wslEnabled,
    wslDistro: patch.wslDistro !== undefined ? (String(patch.wslDistro || '').trim() || 'Kali-Linux') : cur.wslDistro,
    wslWorkRoot: patch.wslWorkRoot !== undefined ? normalizeWorkdir(patch.wslWorkRoot) : cur.wslWorkRoot,
    remoteExecEnabled: patch.remoteExecEnabled !== undefined ? Boolean(patch.remoteExecEnabled) : cur.remoteExecEnabled,
    discoverSshConfig: patch.discoverSshConfig !== undefined ? Boolean(patch.discoverSshConfig) : Boolean(cur.discoverSshConfig),
    defaultRemoteNodeId: patch.defaultRemoteNodeId !== undefined ? String(patch.defaultRemoteNodeId || '').trim() : cur.defaultRemoteNodeId,
    perfProfile: patch.perfProfile !== undefined ? normalizePerfProfile(patch.perfProfile) : cur.perfProfile,
    autoOffloadRamGb: patch.autoOffloadRamGb !== undefined ? Math.round(clampNum(patch.autoOffloadRamGb, 1, 64, cur.autoOffloadRamGb) * 10) / 10 : cur.autoOffloadRamGb,
    maxLocalWorkers: patch.maxLocalWorkers !== undefined ? clampInt(patch.maxLocalWorkers, 0, 32, cur.maxLocalWorkers) : cur.maxLocalWorkers,
    maxConcurrentSolvers: patch.maxConcurrentSolvers !== undefined ? clampInt(patch.maxConcurrentSolvers, 0, 32, cur.maxConcurrentSolvers) : cur.maxConcurrentSolvers,
    updatedAt: nowIso(),
  }
  const file = path.join(homeDir, COMPUTE_CFG_FILE)
  writeJsonAtomic(file, next, 0o600)
  _cfgCacheByHome.set(homeDir, { sig: _statSig(file), data: next })
  return next
}

export class ComputeNodeStore {
  constructor(homeDir, vault) {
    this.homeDir = homeDir
    this.vault = vault
    this.nodesPath = path.join(homeDir, NODES_FILE)
    this._nodesStatSig = ''
    this._entriesCache = null
    this._maskedCache = null
  }

  loadEntries() {
    const sig = _statSig(this.nodesPath)
    if (sig === 'missing') {
      this._nodesStatSig = 'missing'
      this._entriesCache = []
      this._maskedCache = []
      return []
    }
    if (this._entriesCache && this._nodesStatSig === sig) {
      return this._entriesCache
    }
    const envelope = readJsonOrUndefined(this.nodesPath)
    if (!envelope) return []
    const data = this.vault.decryptSecretObject(envelope)
    const entries = Array.isArray(data?.entries) ? data.entries : []
    this._nodesStatSig = sig
    this._entriesCache = entries
    this._maskedCache = entries.map(e => this.mask(e, 'vault'))
    return entries
  }

  saveEntries(entries) {
    ensureDir(this.homeDir)
    const envelope = this.vault.encryptSecretObject({ entries })
    writeJsonAtomic(this.nodesPath, envelope, 0o600)
    try { fs.chmodSync(this.nodesPath, 0o600) } catch { /* ignore on Windows */ }
    this._nodesStatSig = _statSig(this.nodesPath)
    this._entriesCache = entries
    this._maskedCache = entries.map(e => this.mask(e, 'vault'))
  }

  mask(entry, source = 'vault') {
    const osType = normalizeOsType(entry.osType)
    return {
      id: entry.id,
      name: entry.name || entry.alias || entry.host || '',
      source,
      osType,
      host: entry.host || '',
      port: normalizePort(entry.port, entry.authType === 'winrm' ? 5985 : 22),
      user: entry.user || (osType === 'windows' ? 'Administrator' : 'root'),
      authType: entry.authType || 'ssh_key',
      alias: entry.alias || '',
      identityFile: entry.identityFile || '',
      proxyJump: entry.proxyJump || '',
      workdir: entry.workdir || (osType === 'windows' ? 'C:/ctf-work' : '/tmp/ctf-work'),
      publicHost: entry.publicHost || '',
      tags: normalizeTags(entry.tags),
      notes: entry.notes || '',
      enabled: entry.enabled !== false,
      hasPassword: Boolean(entry.password),
      hasPassphrase: Boolean(entry.passphrase),
      createdAt: entry.createdAt || null,
      updatedAt: entry.updatedAt || null,
    }
  }

  listMasked() {
    try {
      const sig = _statSig(this.nodesPath)
      if (sig === 'missing') {
        this._nodesStatSig = 'missing'
        this._entriesCache = []
        this._maskedCache = []
        return []
      }
      if (this._maskedCache && this._nodesStatSig === sig) {
        return this._maskedCache
      }
      this.loadEntries()
      return this._maskedCache || []
    } catch {
      return []
    }
  }

  getSecret(id) {
    const target = String(id ?? '').trim()
    if (!target) return undefined
    return this.loadEntries().find(item => item.id === target)
  }

  upsert(input) {
    const entries = this.loadEntries()
    const idInput = String(input?.id ?? '').trim()
    const idx = idInput ? entries.findIndex(item => item.id === idInput) : -1
    const existing = idx >= 0 ? entries[idx] : null

    const rawAuth = String(input?.authType ?? existing?.authType ?? 'ssh_key').trim()
    const authType = VALID_AUTH_TYPES.has(rawAuth) ? rawAuth : 'ssh_key'
    const rawOs = String(input?.osType ?? existing?.osType ?? (authType === 'winrm' ? 'windows' : 'linux')).trim().toLowerCase()
    const osType = authType === 'winrm' ? 'windows' : (VALID_OS_TYPES.has(rawOs) ? rawOs : normalizeOsType(rawOs))
    const alias = String(input?.alias ?? existing?.alias ?? '').trim().slice(0, 120)
    const host = String(input?.host ?? existing?.host ?? (authType === 'ssh_config' ? alias : '')).trim().slice(0, 200)
    if (authType === 'ssh_config' && !alias && !host) {
      throw new Error('使用 SSH Config 别名认证时，Alias 不能为空')
    }
    if (authType !== 'ssh_config' && !host) {
      throw new Error('远程服务器地址（Host）不能为空')
    }
    const name = String((input?.name ?? existing?.name ?? alias) || host).trim().slice(0, 80) || host || alias
    const port = normalizePort(input?.port ?? existing?.port, authType === 'winrm' ? 5985 : 22)
    const user = String(input?.user ?? existing?.user ?? (osType === 'windows' ? 'Administrator' : 'root')).trim().slice(0, 80) || (osType === 'windows' ? 'Administrator' : 'root')
    const identityFile = String(input?.identityFile ?? existing?.identityFile ?? '').trim().slice(0, 320)
    const proxyJump = String(input?.proxyJump ?? existing?.proxyJump ?? '').trim().slice(0, 200)
    const workdir = normalizeWorkdir(input?.workdir ?? existing?.workdir ?? (osType === 'windows' ? 'C:/ctf-work' : '/tmp/ctf-work'), osType)
    const publicHost = String(input?.publicHost ?? existing?.publicHost ?? '').trim().slice(0, 200)
    const tags = input?.tags !== undefined ? normalizeTags(input.tags) : normalizeTags(existing?.tags)
    const notes = String(input?.notes ?? existing?.notes ?? '').trim().slice(0, 400)
    const enabled = input?.enabled !== undefined ? Boolean(input.enabled) : (existing ? existing.enabled !== false : true)

    const password = input?.clearPassword
      ? ''
      : (typeof input?.password === 'string' && input.password.length > 0 ? input.password : (existing?.password ?? ''))
    const passphrase = input?.clearPassphrase
      ? ''
      : (typeof input?.passphrase === 'string' && input.passphrase.length > 0 ? input.passphrase : (existing?.passphrase ?? ''))

    if ((authType === 'password' || authType === 'winrm') && !password) {
      throw new Error('密码/WinRM 认证模式需要填写密码')
    }

    const now = nowIso()
    const record = {
      id: existing ? existing.id : randomId('node_'),
      name,
      osType,
      host,
      port,
      user,
      authType,
      alias: alias || (authType === 'ssh_config' ? host : ''),
      identityFile,
      password,
      passphrase,
      proxyJump,
      workdir,
      publicHost,
      tags,
      notes,
      enabled,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    }
    if (idx >= 0) entries[idx] = record
    else entries.unshift(record)
    this.saveEntries(entries)
    return this.mask(record, 'vault')
  }

  remove(id) {
    const target = String(id ?? '').trim()
    if (!target) throw new Error('缺少远程节点 id')
    const entries = this.loadEntries()
    const next = entries.filter(item => item.id !== target)
    if (next.length === entries.length) throw new Error('未找到指定的远程节点')
    this.saveEntries(next)
    return { removed: true, id: target }
  }

  upsertMany(list) {
    const imported = []
    const errors = []
    for (const [idx, item] of (Array.isArray(list) ? list : []).entries()) {
      try {
        imported.push(this.upsert(item))
      } catch (err) {
        errors.push({ index: idx, error: err?.message ?? String(err) })
      }
    }
    return { imported, errors }
  }
}

export function discoverSshConfigHosts(sshConfigPath) {
  const cp = sshConfigPath || path.join(os.homedir(), '.ssh', 'config')
  let text = ''
  try {
    if (!fs.existsSync(cp)) return []
    text = fs.readFileSync(cp, 'utf8')
  } catch {
    return []
  }
  const blocks = []
  let curAliases = []
  let curOpts = {}
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.split('#', 1)[0].trim()
    if (!line) continue
    const m = /^([A-Za-z][A-Za-z0-9]*)\s+(.*)$/.exec(line)
    if (!m) continue
    const key = m[1].toLowerCase()
    const val = m[2].trim()
    if (key === 'match') {
      if (curAliases.length) blocks.push([curAliases, curOpts])
      curAliases = []
      curOpts = {}
      continue
    }
    if (key === 'host') {
      if (curAliases.length) blocks.push([curAliases, curOpts])
      curAliases = val.split(/\s+/).filter(Boolean)
      curOpts = {}
      continue
    }
    if (curAliases.length && !(key in curOpts)) {
      curOpts[key] = val.replace(/^"|"$/g, '')
    }
  }
  if (curAliases.length) blocks.push([curAliases, curOpts])

  const seen = new Set()
  const out = []
  for (const [aliases, opts] of blocks) {
    for (const alias of aliases) {
      if (alias.includes('*') || alias.includes('?') || alias.startsWith('!')) continue
      const hostname = opts.hostname || alias
      if (SKIP_GIT_HOSTS.has(alias.toLowerCase()) || SKIP_GIT_HOSTS.has(hostname.toLowerCase())) continue
      if (seen.has(alias)) continue
      seen.add(alias)
      const port = normalizePort(opts.port || 22)
      out.push({
        id: `sshcfg:${alias}`,
        name: alias,
        source: 'ssh_config',
        osType: 'linux',
        host: hostname,
        port,
        user: opts.user || 'root',
        authType: 'ssh_config',
        alias,
        identityFile: opts.identityfile || '',
        proxyJump: opts.proxyjump || '',
        workdir: '/tmp/ctf-work',
        publicHost: '',
        tags: ['ssh_config'],
        notes: '',
        enabled: true,
        hasPassword: false,
        hasPassphrase: false,
      })
    }
  }
  return out
}

function parseWslListOutput(buf) {
  const decoded = buf.includes(0) ? buf.toString('utf16le') : buf.toString('utf8')
  const out = []
  for (const raw of decoded.split(/\r?\n/)) {
    const line = raw.replace(/^\uFEFF/, '').trim()
    if (!line || /^NAME\s+STATE\s+VERSION/i.test(line)) continue
    const m = /^(\*)?\s*(\S+)\s+(\S+)\s+(\d+)\s*$/.exec(line)
    if (!m) continue
    out.push({
      name: m[2],
      state: m[3],
      version: Number(m[4]),
      isDefault: Boolean(m[1]),
    })
  }
  return out
}

export function listWslDistros() {
  if (process.platform !== 'win32') return []
  try {
    const buf = execFileSync('wsl.exe', ['-l', '-v'], { timeout: 6000, stdio: ['ignore', 'pipe', 'ignore'] })
    return parseWslListOutput(buf)
  } catch {
    return []
  }
}

export function listWslDistrosAsync() {
  if (process.platform !== 'win32') return Promise.resolve([])
  return new Promise((resolve) => {
    try {
      execFile('wsl.exe', ['-l', '-v'], { encoding: 'buffer', timeout: 6000, windowsHide: true }, (err, stdout) => {
        if (err || !stdout) {
          resolve([])
          return
        }
        resolve(parseWslListOutput(Buffer.isBuffer(stdout) ? stdout : Buffer.from(stdout)))
      })
    } catch {
      resolve([])
    }
  })
}

export function resolveCtfkitPath(homeDir) {
  const candidates = []
  if (process.env.VANGUARD_CTFKIT) candidates.push(process.env.VANGUARD_CTFKIT)
  try {
    const here = path.dirname(fileURLToPath(import.meta.url))
    candidates.push(path.resolve(here, '..', '..', 'bundle', 'tools', 'ctfkit.py'))
  } catch { /* ignore */ }
  if (homeDir) {
    candidates.push(path.join(homeDir, 'local-bundles', 'dsh-guosai-preset', 'tools', 'ctfkit.py'))
  }
  for (const p of candidates) {
    try {
      if (p && fs.existsSync(p)) return p
    } catch { /* ignore */ }
  }
  throw new Error('未找到 ctfkit.py，请检查 VANGUARD 预设包安装路径')
}

export function runCtfkitJson(args, { homeDir, timeoutMs = 90000, env = {} } = {}) {
  const py = findPython()
  if (!py) return Promise.reject(new Error('未找到可用的 Python 环境'))
  const ctfkit = resolveCtfkitPath(homeDir)
  return new Promise((resolve, reject) => {
    const child = spawn(py, ['-X', 'utf8', ctfkit, ...args], {
      env: { ...process.env, ...(homeDir ? { DSH_HOME: homeDir } : {}), ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
    let stdout = ''
    let stderr = ''
    let done = false
    const timer = setTimeout(() => {
      if (done) return
      done = true
      try { child.kill() } catch { /* ignore */ }
      reject(new Error(`ctfkit 执行超时（${Math.round(timeoutMs / 1000)}s）`))
    }, timeoutMs)
    timer.unref?.()
    child.stdout.on('data', (chunk) => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', (chunk) => { stderr += chunk.toString('utf8') })
    child.on('error', (err) => {
      if (done) return
      done = true
      clearTimeout(timer)
      reject(err)
    })
    child.on('close', (code) => {
      if (done) return
      done = true
      clearTimeout(timer)
      const trimmed = stdout.trim()
      if (!trimmed) {
        reject(new Error(stderr.trim() || `ctfkit 退出码 ${code}`))
        return
      }
      try {
        resolve({ code: code ?? 1, data: JSON.parse(trimmed), stderr: stderr.trim() })
      } catch {
        reject(new Error(stderr.trim() || trimmed.slice(0, 300) || `ctfkit 返回非 JSON（exit ${code}）`))
      }
    })
  })
}
